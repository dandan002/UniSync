import "server-only";
import type { ReactElement } from "react";
import { Resend } from "resend";

// Sends through Resend. Skips (and logs) when no key is set, and never mails
// reserved demo domains (example.com and .test). Never throws: email is a
// side effect, so a failure is logged and the caller carries on.
const RESERVED = /@([a-z0-9-]+\.)*(example\.(com|org|net)|test|invalid|localhost)$/i;
// Resend's batch endpoint takes up to 100 emails per call.
const BATCH = 100;

let resend: Resend | null = null;

function client(): Resend | null {
  if (!process.env.RESEND_API_KEY) return null;
  resend ??= new Resend(process.env.RESEND_API_KEY);
  return resend;
}

function from(): string {
  return process.env.EMAIL_FROM || "Unisync <onboarding@resend.dev>";
}

function deliverable(to: string | Array<string | null | undefined> | null | undefined): string[] {
  const list = (Array.isArray(to) ? to : [to]).filter((e): e is string => !!e && /@/.test(e)).map((e) => e.trim().toLowerCase());
  return [...new Set(list)].filter((e) => !RESERVED.test(e));
}

export async function sendEmail(to: string | Array<string | null | undefined> | null | undefined, subject: string, react: ReactElement) {
  const recipients = deliverable(to);
  if (!recipients.length) return { skipped: "no deliverable recipients" as const };
  const r = client();
  if (!r) {
    console.info(`[email skipped, no RESEND_API_KEY] ${subject} -> ${recipients.length} recipient(s)`);
    return { skipped: "no key" as const };
  }
  try {
    const { data, error } = await r.emails.send({ from: from(), to: recipients, subject, react });
    if (error) {
      console.error(`[email failed] ${subject}: ${error.message}`);
      return { error: error.message };
    }
    return { id: data?.id };
  } catch (e) {
    console.error(`[email failed] ${subject}:`, e);
    return { error: e instanceof Error ? e.message : "send failed" };
  }
}

export type OutgoingEmail = { to: string | null | undefined; subject: string; react: ReactElement };

// Many separate emails (reminders, invites, MOAs), each to one person, sent
// in batches so a long list doesn't run into Resend's per-second rate limit.
export async function sendEmails(emails: OutgoingEmail[]): Promise<{ sent: number; failed: number; skipped: number }> {
  const ready = emails.flatMap((e) => deliverable(e.to).map((to) => ({ ...e, to })));
  const skipped = emails.length - ready.length;
  if (!ready.length) return { sent: 0, failed: 0, skipped };
  const r = client();
  if (!r) {
    console.info(`[email skipped, no RESEND_API_KEY] ${ready.length} email(s): ${ready[0]!.subject}`);
    return { sent: 0, failed: 0, skipped: emails.length };
  }
  let sent = 0;
  let failed = 0;
  for (let i = 0; i < ready.length; i += BATCH) {
    const chunk = ready.slice(i, i + BATCH);
    try {
      // Permissive: one bad address doesn't hold back the rest of the batch.
      const { data, error } = await r.batch.send(
        chunk.map((e) => ({ from: from(), to: [e.to], subject: e.subject, react: e.react })),
        { batchValidation: "permissive" },
      );
      if (error) throw new Error(error.message);
      const bad = data?.errors?.length ?? 0;
      if (bad) console.error(`[email batch] ${bad} of ${chunk.length} refused: ${data!.errors[0]!.message}`);
      sent += chunk.length - bad;
      failed += bad;
    } catch (e) {
      failed += chunk.length;
      console.error(`[email batch failed] ${chunk.length} email(s): ${chunk[0]!.subject}:`, e instanceof Error ? e.message : e);
    }
  }
  return { sent, failed, skipped };
}
