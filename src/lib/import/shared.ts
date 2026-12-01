import { z } from "zod";
import { ItemSchema } from "@/lib/resume-schema";
import type { ResumeItem } from "@/lib/types";

// Uploading an existing resume during onboarding. These pieces are shared by
// the browser, the import route and the save action.

// Vercel caps request bodies at about 4.5 MB.
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
export const MAX_PDF_PAGES = 10;
export const ACCEPT = ".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,image/jpeg,image/png,image/webp";

// What Sync read from the file. Name and course go straight into the draft's
// own fields; everything else waits here until the student saves.
export type ImportedResume = {
  fileName: string;
  school?: string;
  city?: string;
  availability?: string;
  summary?: string;
  projects: ResumeItem[];
  experience: ResumeItem[];
  skills: string[];
  // Personal details found in the file and left out, like "birthday".
  leftOut: string[];
};

export type ImportResult = { name?: string; course?: string; imported: ImportedResume; source: "claude" | "rules" };

// The draft lives on the student's device, so the save action checks this
// again before it builds the resume.
export const ImportedSchema = z.object({
  fileName: z.string().max(120),
  school: z.string().max(160).optional(),
  city: z.string().max(80).optional(),
  availability: z.string().max(60).optional(),
  summary: z.string().max(400).optional(),
  projects: z.array(ItemSchema).max(8),
  experience: z.array(ItemSchema).max(12),
  skills: z.array(z.string().max(40)).max(20),
  leftOut: z.array(z.string().max(40)).max(12),
});

// "two projects, three experience entries and 9 skills"
export function importSummary(im: ImportedResume): string {
  const parts: string[] = [];
  const count = (n: number, one: string, many: string) => `${n < 10 ? ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"][n] : n} ${n === 1 ? one : many}`;
  if (im.projects.length) parts.push(count(im.projects.length, "project", "projects"));
  if (im.experience.length) parts.push(count(im.experience.length, "experience entry", "experience entries"));
  if (im.skills.length) parts.push(count(im.skills.length, "skill", "skills"));
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

// "your birthday, civil status and photo"
export function leftOutPhrase(list: string[]): string {
  const items = list.map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!items.length) return "";
  const joined = items.length === 1 ? items[0] : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
  return `your ${joined}`;
}
