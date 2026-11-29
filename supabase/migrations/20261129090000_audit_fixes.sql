-- Fixes from the November 2026 audit.
--
-- 1. Demo personas are shared by anyone who opens the demo, so the demo
--    world is sealed off: demo and real accounts can't see or act on each
--    other's companies, jobs, applicants or students.
-- 2. Inviting people never changes an existing account. Students who
--    already have one join a school by accepting the invite themselves.
-- 3. Paused staff lose access.
-- 4. Supervisors can only move applicants through the hiring stages; hired
--    and withdrawn are final, and only the student's own RPCs set them.
-- 5. Company checks stay honest: approval keeps a failed check failed, and a
--    work email is only confirmed when it's on the supervisor's own domain.
-- 6. Hours: at most 12 a day, nothing before the application, dates in
--    Philippine time.
-- 7. An MOA can only be signed after the school sends it.
-- 8. Jobs can't be deleted (that deleted hired applications with them).
-- 9. Races: two first sign-ins at once, two last admins leaving at once.
-- 10. Demo: the shared resume can't be deleted, and the hourly interview
--     roll no longer notifies anyone.

-- ---------------------------------------------------------------------------
-- 1. The demo sandbox
-- ---------------------------------------------------------------------------

alter table public.companies add column if not exists demo boolean not null default false;

-- Seeded companies, and any company a demo persona runs or registered.
update public.companies c set demo = true
where not c.demo and (
  c.id::text like '20000000-0000-4000-8000-%'
  or exists (select 1 from public.profiles p where p.company_id = c.id and p.demo)
  or exists (select 1 from public.profiles p where p.id = c.created_by and p.demo)
);

create or replace function private.is_demo()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select demo from public.profiles where id = (select private.me())), false)
$$;

-- The person is on the same side of the demo line as the caller.
create or replace function private.same_world(person uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select demo from public.profiles where id = person), false) = (select private.is_demo())
$$;

create or replace function private.company_in_my_world(company uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.companies c where c.id = company and c.demo = (select private.is_demo()))
$$;

-- ---------------------------------------------------------------------------
-- 3. Access helpers: paused staff count as outsiders, and nobody reaches
--    across the demo line.
-- ---------------------------------------------------------------------------

create or replace function private.is_staff()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles
    where id = (select private.me()) and role in ('coordinator', 'admin') and school_id is not null and status = 'active'
  )
$$;

create or replace function private.is_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles
    where id = (select private.me()) and role = 'admin' and school_id is not null and status = 'active'
  )
$$;

create or replace function private.student_in_my_school(student uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles s
    join public.profiles me on me.id = (select private.me())
    where s.id = student and me.role in ('coordinator', 'admin') and me.status = 'active'
      and me.school_id is not null and s.school_id = me.school_id and s.demo = me.demo
  )
$$;

create or replace function private.student_folder_in_my_school(folder text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles s
    join public.profiles me on me.id = (select private.me())
    where s.id::text = folder and me.role in ('coordinator', 'admin') and me.status = 'active'
      and me.school_id is not null and s.school_id = me.school_id and s.demo = me.demo
  )
$$;

create or replace function private.partner_of_my_school(company uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.school_partners sp
    join public.profiles me on me.id = (select private.me())
    where sp.company_id = company and sp.school_id = me.school_id
      and me.role in ('coordinator', 'admin') and me.status = 'active'
  )
$$;

create or replace function private.applied_to_my_company(student uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.applications a
    join public.jobs j on j.id = a.job_id
    join public.profiles me on me.id = (select private.me())
    join public.profiles s on s.id = a.student_id
    where a.student_id = student and me.role = 'supervisor' and j.company_id = me.company_id and s.demo = me.demo
  )
$$;

-- Policies

alter policy "Read verified companies, your own, or any as admin" on public.companies using (
  id = (select private.my_company())
  or ((verified_at is not null or (select private.is_admin())) and demo = (select private.is_demo()))
);

alter policy "Read yourself, your school, or your applicants" on public.profiles using (
  id = (select private.me())
  or (school_id is not null and school_id = (select private.my_school()) and (select private.is_staff()) and demo = (select private.is_demo()))
  or (role = 'supervisor' and company_id is not null and (select private.is_staff()) and private.partner_of_my_school(company_id))
  or (company_id is not null and company_id = (select private.my_company()))
  or private.applied_to_my_company(id)
);

alter policy "Read open jobs at verified companies, plus your own" on public.jobs using (
  (status = 'open' and private.company_verified(company_id) and private.company_in_my_world(company_id))
  or company_id = (select private.my_company())
  or ((select private.is_admin()) and private.company_in_my_world(company_id))
  or private.partner_of_my_school(company_id)
);

alter policy "Read your applications, your applicants, or your students'" on public.applications using (
  student_id = (select private.me())
  or (private.is_my_company_job(job_id) and private.same_world(student_id))
  or private.student_in_my_school(student_id)
);

alter policy "Students apply to open jobs" on public.applications with check (
  student_id = (select private.me())
  and (select private.my_role()) = 'student'
  and exists (
    select 1 from public.jobs j
    where j.id = job_id and j.status = 'open' and private.company_verified(j.company_id)
      and private.company_in_my_world(j.company_id)
  )
);

alter policy "Supervisors move their applicants" on public.applications
  using (private.is_my_company_job(job_id) and private.same_world(student_id))
  with check (private.is_my_company_job(job_id) and private.same_world(student_id));

alter policy "Read your hours, your interns' hours, or your students' hours" on public.time_logs using (
  student_id = (select private.me())
  or (company_id = (select private.my_company()) and private.same_world(student_id))
  or private.student_in_my_school(student_id)
);

create or replace function public.send_message(p_application uuid, p_body text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_student uuid;
  v_school uuid;
  v_company_name text;
begin
  select a.student_id into v_student from public.applications a where a.id = p_application;
  if not private.is_my_company_job((select job_id from public.applications where id = p_application))
     or not private.same_world(v_student) then
    raise exception 'You can only message your own applicants.';
  end if;
  if char_length(coalesce(p_body, '')) not between 1 and 1000 then
    raise exception 'Write a message up to 1,000 characters.';
  end if;
  select a.student_id, p.school_id, c.name into v_student, v_school, v_company_name
  from public.applications a
  join public.profiles p on p.id = a.student_id
  join public.jobs j on j.id = a.job_id
  join public.companies c on c.id = j.company_id
  where a.id = p_application;

  if p_body ~* '(deposit|processing fee|placement fee|training fee|reservation fee|bayad|magbayad|send money|gcash|maya|bank transfer|remit)' then
    perform private.log(v_school, 'blocked a message from ' || v_company_name || ' asking for money', 'Unisync');
    return 'blocked';
  end if;

  perform private.notify(v_student, v_company_name || ': ' || left(p_body, 180), 'message');
  return 'sent';
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Invites
-- ---------------------------------------------------------------------------

-- One open invite per school and address, so one school can't cancel
-- another's.
drop index if exists public.invites_open_email_idx;
create unique index if not exists invites_open_email_idx on public.invites (school_id, lower(email)) where accepted_at is null;

-- Returns the addresses that got an invite, so the app emails only those.
-- Existing accounts are never changed here: people already in the school
-- change roles through set_member, and students with an account but no
-- school get an invite they accept themselves (accept_my_invite).
drop function if exists public.invite_people(text[], public.app_role, text);
create function public.invite_people(p_emails text[], p_role public.app_role, p_scope text default null)
returns text[] language plpgsql security definer set search_path = '' as $$
declare
  v_school uuid := private.my_school();
  v_demo boolean := private.is_demo();
  v_email text;
  v_sent text[] := '{}';
  p public.profiles%rowtype;
begin
  if not private.is_staff() then raise exception 'Only school staff can invite people.'; end if;
  if p_role = 'supervisor' then raise exception 'Supervisors join through their company.'; end if;
  if p_role <> 'student' and not private.is_admin() then raise exception 'Only admins can invite staff.'; end if;
  if coalesce(array_length(p_emails, 1), 0) > 500 then raise exception 'Invite up to 500 people at a time.'; end if;

  foreach v_email in array p_emails loop
    v_email := lower(trim(v_email));
    continue when v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or v_email = any (v_sent);
    -- The demo school only invites reserved demo addresses.
    continue when v_demo and v_email !~ '@([a-z0-9-]+\.)*example\.(com|org|net)$';

    p := null;
    select * into p from public.profiles where lower(email) = v_email limit 1;
    -- Only new people, or students with no school yet (as students).
    continue when p.id is not null and (p.school_id is not null or p.role <> 'student' or p_role <> 'student');

    update public.invites set accepted_at = now()
    where school_id = v_school and lower(email) = v_email and accepted_at is null;
    insert into public.invites (email, role, school_id, scope, invited_by)
    values (v_email, p_role, v_school, p_scope, (select private.me()));
    v_sent := v_sent || v_email;
  end loop;

  if cardinality(v_sent) > 0 then
    perform private.log(v_school, 'invited ' || cardinality(v_sent) || ' ' || p_role::text || case when cardinality(v_sent) = 1 then '' else 's' end);
  end if;
  return v_sent;
end;
$$;

-- A student with an account but no school accepts their school's invite.
-- Called when they follow the invite link. Returns the school's name, or
-- null when there's nothing to accept.
create or replace function public.accept_my_invite()
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_email text := lower(nullif(trim((select auth.jwt() ->> 'email')), ''));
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

-- ---------------------------------------------------------------------------
-- 4. Hiring stages
-- ---------------------------------------------------------------------------

-- Deliberately not security definer: current_user is "authenticated" for a
-- direct API write, and the function owner inside RPCs like accept_offer.
create or replace function private.guard_application_status()
returns trigger language plpgsql set search_path = '' as $$
begin
  if current_user = 'authenticated' and new.status is distinct from old.status
     and (old.status in ('hired', 'withdrawn') or new.status not in ('new', 'reviewing', 'interview', 'offer', 'declined')) then
    raise exception 'That stage change isn''t allowed.' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists applications_guard_status on public.applications;
create trigger applications_guard_status
  before update of status on public.applications
  for each row execute function private.guard_application_status();

-- ---------------------------------------------------------------------------
-- 5. Company checks
-- ---------------------------------------------------------------------------

create or replace function public.register_company(
  p_name text, p_registration_type text, p_registration_no text,
  p_work_email text, p_phone text, p_city text, p_about text default null
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_domain text := lower(split_part(coalesce(p_work_email, ''), '@', 2));
  v_own_domain text := lower(split_part(coalesce((select auth.jwt() ->> 'email'), ''), '@', 2));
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

  -- Confirmed only when it's the domain the supervisor signed in with;
  -- anything else waits for a person to check.
  insert into public.companies (name, city, about, registration_type, registration_no, work_email, phone, email_check, created_by, demo)
  values (trim(p_name), p_city, p_about, p_registration_type, trim(p_registration_no), lower(trim(p_work_email)), trim(p_phone),
          case when v_free then 'failed'::public.check_status
               when v_domain = v_own_domain then 'confirmed'::public.check_status
               else 'pending'::public.check_status end,
          (select private.me()), private.is_demo())
  returning id into v_id;

  update public.profiles set company_id = v_id, scope = trim(p_name) where id = (select private.me());
  return v_id;
end;
$$;

-- Approval verifies the company, but a check that failed stays failed so the
-- record shows what was overridden. Demo admins only approve demo companies.
create or replace function public.approve_company(p_company uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_name text;
begin
  if not private.is_admin() then raise exception 'Only admins can approve companies.'; end if;
  update public.companies
  set verified_at = coalesce(verified_at, now()), verified_by = (select private.me()),
      registration_check = case when registration_check = 'failed' then registration_check else 'confirmed' end,
      email_check = case when email_check = 'failed' then email_check else 'confirmed' end,
      phone_check = case when phone_check = 'failed' then phone_check else 'confirmed' end
  where id = p_company and demo = private.is_demo()
  returning name into v_name;
  if v_name is null then raise exception 'Company not found.'; end if;
  insert into public.school_partners (school_id, company_id) values (private.my_school(), p_company)
  on conflict do nothing;
  perform private.notify_company(p_company, 'Unisync verified ' || v_name || '. Your jobs are live.', 'verified');
  perform private.log(private.my_school(), 'approved ' || v_name);
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Hours
-- ---------------------------------------------------------------------------

create or replace function public.log_hours(p_date date, p_hours numeric, p_note text default '')
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := private.me();
  v_company uuid;
  v_applied date;
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_day numeric;
begin
  if v_me is null then raise exception 'Sign in first.'; end if;
  -- One log at a time per student, so the daily total holds.
  perform pg_advisory_xact_lock(hashtextextended('log_hours:' || v_me::text, 0));

  select j.company_id, (a.created_at at time zone 'Asia/Manila')::date into v_company, v_applied
  from public.applications a join public.jobs j on j.id = a.job_id
  where a.student_id = v_me and a.status = 'hired'
  order by a.updated_at desc limit 1;
  if v_company is null then raise exception 'You can log hours once you start an internship.'; end if;
  if p_date is null or p_date > v_today then raise exception 'You can''t log future hours.'; end if;
  if p_date < v_applied then raise exception 'That date is before you applied for this internship.'; end if;
  if p_hours is null or p_hours < 0.5 or p_hours > 12 then raise exception 'Log between 0.5 and 12 hours.'; end if;

  select coalesce(sum(hours), 0) into v_day from public.time_logs where student_id = v_me and work_date = p_date;
  if v_day + p_hours > 12 then
    raise exception 'A day can have up to 12 hours, and you''ve already logged % for that date.',
      rtrim(rtrim(v_day::text, '0'), '.');
  end if;

  insert into public.time_logs (student_id, company_id, work_date, hours, note)
  values (v_me, v_company, p_date, p_hours, left(coalesce(p_note, ''), 300));
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. MOAs
-- ---------------------------------------------------------------------------

create or replace function public.sign_moa(p_school uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_company uuid := private.my_company();
begin
  if v_company is null then raise exception 'Only company supervisors can sign MOAs.'; end if;
  update public.school_partners set moa_status = 'signed', updated_at = now()
  where school_id = p_school and company_id = v_company and moa_status = 'sent';
  if not found then raise exception 'There''s no MOA to sign.'; end if;
  perform private.log(p_school, 'signed the MOA for ' || (select name from public.companies where id = v_company));
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Jobs are closed, never deleted
-- ---------------------------------------------------------------------------

drop policy if exists "Supervisors delete their company's jobs" on public.jobs;
revoke delete on public.jobs from authenticated;

-- ---------------------------------------------------------------------------
-- 9. Races
-- ---------------------------------------------------------------------------

create or replace function public.ensure_profile(p_full_name text default null, p_account_type text default null)
returns table (id uuid, role public.app_role, is_new boolean)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_sub text := (select auth.jwt() ->> 'sub');
  v_email text := lower(nullif(trim((select auth.jwt() ->> 'email')), ''));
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

create or replace function public.delete_my_account()
returns void language plpgsql security definer set search_path = '' as $$
declare
  me public.profiles%rowtype;
  v_company uuid;
  v_name text;
begin
  select * into me from public.profiles where id = (select private.me());
  if me.id is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  if me.demo then raise exception 'Demo accounts can''t be deleted.' using errcode = '42501'; end if;

  -- A school always keeps at least one admin. Lock the school's admins first
  -- so two admins leaving at once can't both pass this check.
  if me.role = 'admin' and me.school_id is not null then
    perform 1 from public.profiles where school_id = me.school_id and role = 'admin' for update;
    if not exists (
      select 1 from public.profiles
      where school_id = me.school_id and role = 'admin' and status = 'active' and id <> me.id
    ) then
      raise exception 'You''re the only admin for your school. Make someone else an admin first.';
    end if;
  end if;

  v_name := coalesce(nullif(me.full_name, ''), me.email, 'Someone');

  -- Companies still considering this student hear that they've left.
  if me.role = 'student' then
    for v_company in
      select distinct j.company_id
      from public.applications a join public.jobs j on j.id = a.job_id
      where a.student_id = me.id and a.status not in ('declined', 'withdrawn')
    loop
      perform private.notify_company(v_company, v_name || ' deleted their Unisync account', 'info');
    end loop;
  end if;

  -- The last supervisor leaving closes the company's open jobs, so students
  -- don't apply to postings nobody reads.
  if me.role = 'supervisor' and me.company_id is not null and not exists (
    select 1 from public.profiles where company_id = me.company_id and role = 'supervisor' and id <> me.id
  ) then
    update public.jobs set status = 'closed' where company_id = me.company_id and status = 'open';
  end if;

  perform private.log(me.school_id, 'deleted their account', v_name);

  if me.clerk_id is not null then
    insert into private.deleted_accounts (clerk_id) values (me.clerk_id) on conflict (clerk_id) do nothing;
  end if;
  delete from private.deleted_accounts where deleted_at < now() - interval '1 day';

  delete from public.profiles where id = me.id;
end;
$$;

-- set_member: also lock the school's admins before checking there's another.
create or replace function public.set_member(p_user uuid, p_role public.app_role default null, p_status text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_name text;
  v_old public.app_role;
begin
  if not private.is_admin() then raise exception 'Only admins can change roles.'; end if;
  if p_user = (select private.me()) then raise exception 'Ask another admin to change your own role.'; end if;
  select coalesce(nullif(full_name, ''), email), role into v_name, v_old
  from public.profiles where id = p_user and school_id = private.my_school();
  if v_name is null then raise exception 'That person isn''t in your school.'; end if;
  if p_role = 'supervisor' or v_old = 'supervisor' then raise exception 'Supervisor roles belong to their company.'; end if;

  update public.profiles
  set role = coalesce(p_role, role), status = coalesce(p_status, status)
  where id = p_user;

  if p_role is not null and p_role <> v_old then
    perform private.log(private.my_school(), 'made ' || v_name || ' ' ||
      case p_role when 'admin' then 'an admin' else 'a ' || p_role::text end);
  end if;
  if p_status is not null then
    perform private.log(private.my_school(), case p_status when 'paused' then 'paused ' else 'reactivated ' end || v_name);
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. Demo upkeep
-- ---------------------------------------------------------------------------

create or replace function public.delete_my_resume()
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := private.me();
begin
  if v_me is null or private.my_role() is distinct from 'student' then
    raise exception 'Only students have a resume to delete.' using errcode = '42501';
  end if;
  if private.is_demo() then raise exception 'The demo resume can''t be deleted.' using errcode = '42501'; end if;
  delete from public.resumes where student_id = v_me;
  update public.student_forms set status = 'missing', file_path = null, updated_at = now()
  where student_id = v_me and form_key = 'resume';
end;
$$;

-- The hourly roll moves demo interviews without telling anyone.
create or replace function private.roll_demo_interviews()
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_count integer;
begin
  perform set_config('unisync.silent', 'on', true);
  update public.applications a
  set interview_at = a.interview_at
    + ceil(extract(epoch from (now() + interval '1 day' - a.interview_at)) / 604800) * interval '7 days'
  from public.profiles p
  where p.id = a.student_id
    and p.demo
    and a.status = 'interview'
    and a.interview_at is not null
    and a.interview_at < now() + interval '1 day';
  get diagnostics v_count = row_count;
  perform set_config('unisync.silent', 'off', true);
  return v_count;
end;
$$;

create or replace function private.on_application_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_company uuid;
  v_company_name text;
  v_title text;
  v_student text;
begin
  if tg_op = 'UPDATE' and current_setting('unisync.silent', true) = 'on' then return new; end if;

  select j.company_id, c.name, j.title into v_company, v_company_name, v_title
  from public.jobs j join public.companies c on c.id = j.company_id where j.id = new.job_id;

  if tg_op = 'INSERT' then
    select coalesce(nullif(full_name, ''), 'A student') into v_student from public.profiles where id = new.student_id;
    perform private.notify_company(v_company, v_student || ' applied to ' || v_title, 'applicant');
    return new;
  end if;

  if new.status is distinct from old.status then
    new.updated_at := now();
    if new.status = 'interview' then
      perform private.notify(new.student_id, v_company_name || ' wants to interview you', 'interview');
    elsif new.status = 'offer' then
      perform private.notify(new.student_id, v_company_name || ' sent you an offer', 'offer');
    elsif new.status = 'declined' then
      perform private.notify(new.student_id, v_company_name || ' filled the ' || v_title || ' role', 'info');
    elsif new.status = 'reviewing' and old.status = 'new' then
      perform private.notify(new.student_id, v_company_name || ' viewed your application', 'info');
    end if;
  end if;
  if new.interview_at is distinct from old.interview_at and new.interview_at is not null and new.status = old.status then
    perform private.notify(new.student_id, v_company_name || ' changed your interview time', 'interview');
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants: signed-in users only, as everywhere else.
-- ---------------------------------------------------------------------------

revoke all on function public.invite_people(text[], public.app_role, text) from public, anon;
grant execute on function public.invite_people(text[], public.app_role, text) to authenticated;
revoke all on function public.accept_my_invite() from public, anon;
grant execute on function public.accept_my_invite() to authenticated;
revoke all on all functions in schema private from public, anon;
grant execute on all functions in schema private to authenticated;
revoke all on function private.roll_demo_interviews() from public, anon, authenticated;
