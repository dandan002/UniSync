import { z } from "zod";
import { cleanText, LIMITS } from "@/lib/agent/edits";
import type { ImportResult } from "@/lib/import/shared";
import type { ResumeItem } from "@/lib/types";

// What reading a resume produces, from Claude or from the rule-based reader,
// before it's cleaned. Claude fills this exact shape as structured output.

const SECTIONS = ["Leadership", "Work", "Volunteer", "Activities"] as const;

const Entry = z.object({
  title: z.string(),
  line: z.string(),
  bullets: z.array(z.string()),
  when: z.string().nullable(),
});

export const Extracted = z.object({
  is_resume: z.boolean().describe("False if the file isn't a resume or CV."),
  name: z.string().nullable(),
  course: z.string().nullable().describe('Degree program, like "BS Information Technology".'),
  school: z.string().nullable(),
  city: z.string().nullable().describe("City or province only."),
  availability: z.string().nullable(),
  summary: z.string().nullable(),
  projects: z.array(Entry),
  experience: z.array(Entry.extend({ section: z.enum(SECTIONS) })),
  skills: z.array(z.string()),
  left_out: z.array(z.string()).describe('Kinds of personal details left out, like "birthday" or "civil status".'),
});
export type Extracted = z.infer<typeof Extracted>;

// Contact details never come through an import: the account supplies them.
const CONTACT = [
  /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g,
  /\bhttps?:\/\/\S+|\bwww\.\S+/gi,
  /(?:\+?63[\s-]?|\b0)9\d{2}[\s-]?\d{3}[\s-]?\d{4}\b/g,
  /\(\d{2,3}\)\s?\d{3}[\s-]?\d{4}\b/g,
];

function scrub(s: string | null | undefined, max: number): string {
  let t = s ?? "";
  for (const re of CONTACT) t = t.replace(re, " ");
  return cleanText(t.replace(/\s+([,.;])/g, "$1").replace(/^[\s,;|·•-]+|[\s,;|·•-]+$/g, ""), max);
}

function titleCase(s: string): string {
  return s.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_, sep: string, c: string) => sep + c.toUpperCase());
}

// A name is letters, spaces and . ' - only. Shouting is lowered.
function cleanName(s: string | null): string | undefined {
  const t = scrub(s, 80);
  if (!/^[\p{L}][\p{L} .'-]{1,79}$/u.test(t)) return undefined;
  return t === t.toUpperCase() ? titleCase(t) : t;
}

// "Bachelor of Science in Information Technology" → "BS Information
// Technology", the way courses are written everywhere else in Unisync.
export function shortCourse(course: string): string {
  return course
    .replace(/^bachelor of science\s+(?:in\s+)?/i, "BS ")
    .replace(/^bachelor of arts\s+(?:in\s+)?/i, "AB ")
    .replace(/^b\.\s?s\.?\s+(?:in\s+)?/i, "BS ")
    .replace(/^(?:a\.\s?b\.?|b\.\s?a\.?)\s+(?:in\s+)?/i, "AB ")
    .replace(/^(BS|AB) in\s+/i, "$1 ")
    .trim();
}

function cleanItem(e: z.infer<typeof Entry> & { section?: (typeof SECTIONS)[number] }): ResumeItem | null {
  const title = scrub(e.title, LIMITS.title);
  if (title.length < 2) return null;
  const bullets = e.bullets.map((b) => scrub(b.replace(/^\s*(?:[-•*·▪●◦‣]|\d+[.)])\s*/, ""), LIMITS.bullet)).filter((b) => b.length > 1);
  let line = scrub(e.line, LIMITS.line);
  // An entry with only bullets leads with the first one.
  if (!line && bullets.length) line = bullets.shift()!;
  const item: ResumeItem = { title, line };
  const kept = [...new Set(bullets)].filter((b) => b !== line).slice(0, LIMITS.bullets);
  if (kept.length) item.bullets = kept;
  const when = scrub(e.when, LIMITS.when);
  if (when) item.when = when;
  if (e.section) item.section = e.section;
  return item;
}

function uniq(list: string[]): string[] {
  const seen = new Set<string>();
  return list.filter((s) => {
    const k = s.toLowerCase();
    if (!s || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// Cleans, caps and checks what was read. Returns null when there's nothing
// a resume could use.
export function tidy(ex: Extracted, fileName: string, source: ImportResult["source"]): ImportResult | null {
  if (!ex.is_resume) return null;
  const projects = ex.projects.map(cleanItem).filter((x): x is ResumeItem => !!x).slice(0, LIMITS.projects);
  const experience = ex.experience.map(cleanItem).filter((x): x is ResumeItem => !!x).slice(0, LIMITS.experience);
  // A "skill" longer than a few words is a sentence that landed in the list; drop it.
  const skills = uniq(ex.skills.map((s) => scrub(s, 200)).filter((s) => s.length > 1 && s.length <= LIMITS.skill)).slice(0, LIMITS.skills);
  const name = cleanName(ex.name);
  const course = shortCourse(scrub(ex.course, 120)) || undefined;
  if (!name && !course && !projects.length && !experience.length && !skills.length) return null;

  const optional = (v: string) => (v ? v : undefined);
  return {
    name,
    course,
    source,
    imported: {
      fileName: cleanText(fileName.replace(/[\\/]/g, " "), 80) || "your resume",
      school: optional(scrub(ex.school, 120)),
      city: optional(scrub(ex.city, LIMITS.city)),
      availability: optional(scrub(ex.availability, LIMITS.availability)),
      summary: optional(scrub(ex.summary, LIMITS.summary)),
      projects,
      experience,
      skills,
      leftOut: uniq(ex.left_out.map((s) => cleanText(s.toLowerCase(), 30))).slice(0, 8),
    },
  };
}
