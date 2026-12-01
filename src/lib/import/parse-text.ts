import type { Extracted } from "@/lib/import/extracted";

// Reads a resume's plain text with rules, for when Claude isn't available.
// It looks for the usual headings, splits entries from their bullets, and
// drops the personal-information and references sections that Filipino
// resumes often carry.

type Section = "summary" | "education" | "work" | "projects" | "leadership" | "volunteer" | "activities" | "skills" | "languages" | "personal" | "references" | "contact";

const HEADINGS: Array<[RegExp, Section]> = [
  [/^(career )?(objective|summary|profile|about me)$/, "summary"],
  [/^(educational (background|attainment)|education|academic background)$/, "education"],
  [/^((work|professional|relevant|internship|job) )?(experience|experiences|employment|work history)$/, "work"],
  [/^((academic|school|personal|capstone) )?(projects?|capstone( project)?|thesis)$/, "projects"],
  [/^(leadership( experience)?|organizations?|org(anizational)? involvement|extra ?curricular( activities)?|affiliations|campus involvement)$/, "leadership"],
  [/^(volunteer( work| experience)?|community (service|involvement|work))$/, "volunteer"],
  [/^((technical|key|core|relevant) )?(skills|competencies)( and (tools|abilities|competencies))?$|^(tools|technical proficiency)$/, "skills"],
  [/^(awards?( and achievements)?|achievements|honors( and awards)?|certifications?|seminars?( and trainings)?( attended)?|trainings?( attended)?)$/, "activities"],
  [/^languages?( spoken)?$/, "languages"],
  [/^personal (information|data|details|background|profile)$/, "personal"],
  [/^(character )?references?$/, "references"],
  [/^contact( (information|details))?$/, "contact"],
];

const SENSITIVE: Array<[RegExp, string]> = [
  [/\b(birth ?date|date of birth|birthday|born)\b/i, "birthday"],
  [/^\s*age\b|\bage\s*:/i, "age"],
  [/\b(gender|sex)\s*:/i, "gender"],
  [/\b(civil|marital) status\b/i, "civil status"],
  [/\breligion\b/i, "religion"],
  [/\b(nationality|citizenship)\b/i, "nationality"],
  [/\bheight\b/i, "height"],
  [/\bweight\b/i, "weight"],
  [/\b(father|mother|parents?|guardian)('s)?\b/i, "parents' details"],
  [/\b(SSS|TIN|PhilHealth|Pag-?IBIG|GSIS)\b/i, "ID numbers"],
  [/^\s*((home|permanent|present|current) )?address\b/i, "home address"],
];

const BULLET = /^\s*(?:[•*·▪●◦‣-]|\d+[.)])\s+/;
const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?";
const DATE = new RegExp(`(?:${MONTH}\\s+)?(?:19|20)\\d{2}(?:\\s*(?:-|–|—|to)\\s*(?:(?:${MONTH}\\s+)?(?:19|20)\\d{2}|present|current|now))?`, "i");
const CONTACT_LINE = /@|https?:\/\/|www\.|(?:\+?63|\b0)9\d{2}[\s-]?\d{3}[\s-]?\d{4}/i;
const COURSE = /\b(Bachelor of [A-Za-z ]+?(?: in [A-Za-z ]+)?|B\.?S\.? ?(?:in )?[A-Z][A-Za-z ]+|BS[A-Z]{1,5}|A\.?B\.? (?:in )?[A-Z][A-Za-z ]+)(?=$|[,(|–—-]|\s{2})/;
const COLLEGE = /\b(University|College|Institute|Polytechnic|Pamantasan|Colegio|Universidad)\b/i;

function heading(line: string): Section | null {
  if (line.length > 40 || BULLET.test(line)) return null;
  const key = line.toLowerCase().replace(/[^a-z ]+/g, " ").replace(/\s+/g, " ").trim();
  for (const [re, section] of HEADINGS) if (re.test(key)) return section;
  return null;
}

type Entry = { title: string; line: string; bullets: string[]; when: string | null };

// "Cashier — 7-Eleven Calamba   June 2023 - Present" → title and dates.
function splitDates(text: string): { rest: string; when: string | null } {
  const m = text.match(DATE);
  if (!m) return { rest: text, when: null };
  const rest = text.replace(m[0], " ").replace(/[|,–—-]\s*$/, "").replace(/\(\s*\)/g, "").trim();
  return { rest, when: m[0].trim() };
}

function roleTitle(text: string): string {
  return text.replace(/\s+(?:[|–—]|-)\s+/, ", ").replace(/\s{2,}/g, " ").trim();
}

function entries(lines: string[]): Entry[] {
  const out: Entry[] = [];
  let cur: Entry | null = null;
  for (const raw of lines) {
    if (BULLET.test(raw)) {
      const text = raw.replace(BULLET, "").trim();
      if (!cur) {
        cur = { title: text, line: "", bullets: [], when: null };
        out.push(cur);
      } else cur.bullets.push(text);
      continue;
    }
    const { rest, when } = splitDates(raw);
    if (cur && !cur.bullets.length && !rest && when) {
      cur.when ??= when;
      continue;
    }
    if (!cur || cur.bullets.length || cur.line) {
      cur = { title: roleTitle(rest || raw), line: "", bullets: [], when };
      out.push(cur);
    } else {
      cur.line = rest || raw;
      cur.when ??= when;
    }
  }
  return out;
}

function words(text: string): string[] {
  return text
    .split(/[,;•|·\t\n]|\s{2,}/)
    .map((s) => s.replace(BULLET, "").replace(/^[^:]{2,30}:\s*/, "").trim())
    .filter((s) => s.length > 1 && s.length <= 32);
}

function looksLikeName(line: string): boolean {
  const parts = line.trim().split(/\s+/);
  return parts.length >= 2 && parts.length <= 5 && /^[\p{L} .'-]+$/u.test(line) && !heading(line);
}

export function parseResumeText(text: string): Extracted {
  const all = text
    .split(/\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const leftOut = new Set<string>();
  const sections = new Map<Section, string[]>();
  let section: Section | null = null;
  let name: string | null = null;

  for (const [i, line] of all.entries()) {
    const h = heading(line);
    if (h) {
      section = h;
      if (h === "references") leftOut.add("references");
      continue;
    }
    if (section === "personal" || section === "references" || section === "contact") {
      let matched = false;
      for (const [re, label] of SENSITIVE) {
        if (re.test(line)) {
          leftOut.add(label);
          matched = true;
        }
      }
      if (!matched && section === "personal") leftOut.add("personal details");
      continue;
    }
    if (CONTACT_LINE.test(line)) continue;
    const sensitive = SENSITIVE.find(([re]) => re.test(line));
    if (sensitive) {
      leftOut.add(sensitive[1]);
      continue;
    }
    if (!section) {
      if (!name && i < 4 && looksLikeName(line)) name = line;
      continue;
    }
    sections.set(section, [...(sections.get(section) ?? []), line]);
  }

  const education = sections.get("education") ?? [];
  const courseLine = [...education, ...all.slice(0, 6)].find((l) => COURSE.test(l));
  const course = courseLine?.match(COURSE)?.[1]?.trim() ?? null;
  const school = education.find((l) => COLLEGE.test(l) && !/high school|senior high|elementary/i.test(l)) ?? null;

  const experience: Extracted["experience"] = [];
  const add = (key: Section, group: Extracted["experience"][number]["section"]) => {
    for (const e of entries(sections.get(key) ?? [])) experience.push({ ...e, section: group });
  };
  add("work", "Work");
  add("leadership", "Leadership");
  add("volunteer", "Volunteer");
  add("activities", "Activities");

  const skills = [...(sections.get("skills") ?? []), ...(sections.get("languages") ?? [])].flatMap(words);
  const summary = (sections.get("summary") ?? []).join(" ") || null;

  return {
    is_resume: !!name || sections.size > 0,
    name,
    course,
    school: school ? splitDates(school).rest : null,
    city: null,
    availability: null,
    summary,
    projects: entries(sections.get("projects") ?? []),
    experience,
    skills,
    left_out: [...leftOut],
  };
}
