-- Trust the email in a session token only when Clerk says it's verified.
-- The token template sends "email_verified": "{{user.email_verified}}"
-- (see README). Everything that keys off an email (claiming a seeded or
-- invited profile, joining a school by domain, accepting an invite,
-- confirming a company's work email) now uses verified_email(). Apply
-- this only after both Clerk instances send the claim.

create or replace function private.verified_email()
returns text language sql stable security definer set search_path = '' as $$
  select case when lower(coalesce((select auth.jwt() ->> 'email_verified'), '')) = 'true'
    then lower(nullif(trim((select auth.jwt() ->> 'email')), '')) end
$$;

create or replace function public.ensure_profile(p_full_name text default null, p_account_type text default null)
returns table (id uuid, role public.app_role, is_new boolean)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_sub text := (select auth.jwt() ->> 'sub');
  v_email text := private.verified_email();
  v_name text := left(coalesce(nullif(trim(p_full_name), ''), nullif(trim((select auth.jwt() ->> 'name')), ''), ''), 120);
  v_id uuid;
  v_role public.app_role := 'student';
  v_school uuid;
  v_company uuid;
  v_scope text;
  inv public.invites%rowtype;
begin
  if v_sub is null then raise exception 'Sign in first.'; end if;
  -- Two first page loads at once: the second waits, then finds the profile.
  perform pg_advisory_xact_lock(hashtextextended('ensure_profile:' || v_sub, 0));

  -- The app treats this hint as signed out.
  if exists (select 1 from private.deleted_accounts d where d.clerk_id = v_sub) then
    raise exception 'This account was deleted.' using errcode = '42501', hint = 'account_deleted';
  end if;

  select p.id, p.role into v_id, v_role from public.profiles p where p.clerk_id = v_sub;
  if v_id is not null then
    update public.profiles p set last_active_at = now(), email = coalesce(v_email, p.email),
      full_name = case when p.full_name = '' then v_name else p.full_name end
    where p.id = v_id;
    return query select v_id, v_role, false;
    return;
  end if;

  -- A profile made before sign-up (an invite applied to an existing record, or demo data).
  if v_email is not null then
    update public.profiles p set clerk_id = v_sub, last_active_at = now(),
      full_name = case when p.full_name = '' then v_name else p.full_name end
    where p.clerk_id is null and lower(p.email) = v_email
    returning p.id, p.role into v_id, v_role;
    if v_id is not null then
      return query select v_id, v_role, false;
      return;
    end if;

    select * into inv from public.invites i
    where lower(i.email) = v_email and i.accepted_at is null
    order by i.created_at desc limit 1;
  end if;

  if inv.id is not null then
    v_role := inv.role;
    v_school := inv.school_id;
    v_company := inv.company_id;
    v_scope := inv.scope;
    update public.invites set accepted_at = now() where lower(invites.email) = v_email and invites.accepted_at is null;
  elsif p_account_type = 'employer' then
    v_role := 'supervisor';
  else
    v_role := 'student';
    if v_email is not null then
      select s.id into v_school from public.schools s where s.email_domain = split_part(v_email, '@', 2);
    end if;
  end if;

  -- An unverified address isn't stored either, so nothing can match on it later.
  insert into public.profiles (clerk_id, role, full_name, email, school_id, company_id, scope)
  values (v_sub, v_role, v_name, v_email, v_school, v_company, v_scope)
  returning profiles.id into v_id;

  if v_role = 'student' then
    insert into public.student_forms (student_id, form_key)
    select v_id, k from unnest(array['resume', 'consent', 'medical', 'orientation', 'endorsement', 'training_plan']) as k;
  end if;

  if inv.id is not null and v_school is not null then
    perform private.log(v_school, 'joined as ' || v_role::text, coalesce(nullif(v_name, ''), v_email));
  end if;

  return query select v_id, v_role, true;
end;
$$;

create or replace function public.accept_my_invite()
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_email text := private.verified_email();
  me public.profiles%rowtype;
  inv public.invites%rowtype;
  v_school_name text;
begin
  select * into me from public.profiles where id = (select private.me());
  if me.id is null or me.role <> 'student' or me.school_id is not null or v_email is null then return null; end if;

  select * into inv from public.invites i
  where lower(i.email) = v_email and i.accepted_at is null and i.role = 'student' and i.school_id is not null
  order by i.created_at desc limit 1;
  if inv.id is null then return null; end if;

  update public.profiles set school_id = inv.school_id, scope = coalesce(inv.scope, scope) where id = me.id;
  update public.invites set accepted_at = now() where lower(email) = v_email and accepted_at is null and role = 'student';
  insert into public.student_forms (student_id, form_key)
  select me.id, k from unnest(array['resume', 'consent', 'medical', 'orientation', 'endorsement', 'training_plan']) as k
  on conflict do nothing;
  perform private.log(inv.school_id, 'joined as student', coalesce(nullif(me.full_name, ''), me.email));
  select name into v_school_name from public.schools where id = inv.school_id;
  return v_school_name;
end;
$$;

create or replace function public.register_company(
  p_name text, p_registration_type text, p_registration_no text,
  p_work_email text, p_phone text, p_city text, p_about text default null
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_domain text := lower(split_part(coalesce(p_work_email, ''), '@', 2));
  v_own_domain text := split_part(coalesce(private.verified_email(), ''), '@', 2);
  v_free boolean;
begin
  if private.my_role() is distinct from 'supervisor'
     or exists (select 1 from public.profiles where id = (select private.me()) and company_id is not null) then
    raise exception 'Sign up as an employer to register a company.';
  end if;
  if char_length(coalesce(trim(p_name), '')) < 2 then raise exception 'Add your company name.'; end if;
  if char_length(coalesce(p_registration_no, '')) < 4 then raise exception 'Add your SEC or DTI registration number.'; end if;
  if v_domain = '' then raise exception 'Add a work email.'; end if;
  if char_length(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g')) < 7 then raise exception 'Add a phone number.'; end if;

  v_free := v_domain in ('gmail.com', 'yahoo.com', 'yahoo.com.ph', 'outlook.com', 'hotmail.com', 'icloud.com', 'proton.me', 'protonmail.com', 'live.com', 'ymail.com');

  -- Confirmed only when it's the verified domain the supervisor signed in
  -- with; anything else waits for a person to check.
  insert into public.companies (name, city, about, registration_type, registration_no, work_email, phone, email_check, created_by, demo)
  values (trim(p_name), p_city, p_about, p_registration_type, trim(p_registration_no), lower(trim(p_work_email)), trim(p_phone),
          case when v_free then 'failed'::public.check_status
               when v_own_domain <> '' and v_domain = v_own_domain then 'confirmed'::public.check_status
               else 'pending'::public.check_status end,
          (select private.me()), private.is_demo())
  returning id into v_id;

  update public.profiles set company_id = v_id, scope = trim(p_name) where id = (select private.me());
  return v_id;
end;
$$;

revoke all on all functions in schema private from public, anon;
grant execute on all functions in schema private to authenticated;
revoke all on function private.roll_demo_interviews() from public, anon, authenticated;
