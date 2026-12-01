// Facts the privacy policy and terms depend on. Update the effective date
// whenever either page changes in substance.

export const LEGAL = {
  // The name people see as the operator. Replace with the registered
  // business name once there is one.
  operator: "Unisync",
  effective: "Dec. 1, 2026",
  // Where privacy requests and legal questions go.
  email: "mail@unisync.dev",
} as const;

// Outside services that handle personal data for Unisync, and what for.
export const PROCESSORS: Array<{ name: string; use: string }> = [
  { name: "Clerk", use: "sign-in codes by email or text, and keeping you signed in" },
  { name: "Supabase", use: "the database and private file storage for school forms" },
  { name: "Anthropic", use: "the Claude models behind Sync, which read your answers, any resume you upload, your resume and chat messages to write resume entries" },
  { name: "Resend", use: "sending emails, such as application updates and reminders" },
  { name: "Vercel", use: "hosting the app and its server logs" },
];
