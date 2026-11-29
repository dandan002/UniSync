// Numbers on a resume have to come from the student. Sync's edits are
// checked against every number the student has said, so a made-up "35%"
// or "1,500 users" goes back to Sync as an error instead of onto the resume.

// Number words in English and Filipino. Sync writes the resume in English,
// so only the English words are checked in its output.
const EN_UNITS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const FIL_UNITS: Record<string, number> = {
  isa: 1, isang: 1, dalawa: 2, dalawang: 2, tatlo: 3, tatlong: 3, apat: 4, lima: 5, limang: 5, anim: 6,
  pito: 7, pitong: 7, walo: 8, walong: 8, siyam: 9, sampu: 10, sampung: 10,
};
const EN_TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const FIL_TENS: Record<string, number> = {
  dalawampu: 20, dalawampung: 20, tatlumpu: 30, tatlumpung: 30, apatnapu: 40, apatnapung: 40, limampu: 50, limampung: 50,
  animnapu: 60, animnapung: 60, pitumpu: 70, pitumpung: 70, walumpu: 80, walumpung: 80, siyamnapu: 90, siyamnapung: 90,
};
// Multiply the group they follow ("two hundred", "apat na raan", "a dozen").
const EN_GROUP: Record<string, number> = { hundred: 100, dozen: 12 };
const FIL_GROUP: Record<string, number> = { daan: 100, raan: 100 };
// Close the group and add it to the total ("two thousand five hundred").
const EN_THOUSAND = new Set(["thousand"]);
const FIL_THOUSAND = new Set(["libo"]);
// Whole numbers on their own ("sandaan", "sanlibo").
const FIL_WHOLE: Record<string, number> = { sandaan: 100, isandaan: 100, sanlibo: 1000, isanlibo: 1000 };
// Words that join number words without ending the number ("apat na raan", "dalawampu't lima").
const LINKERS = new Set(["a", "and", "at", "na", "ng", "t"]);

type Lexicon = { units: Record<string, number>; tens: Record<string, number>; group: Record<string, number>; thousand: Set<string>; whole: Record<string, number> };
const ENGLISH: Lexicon = { units: EN_UNITS, tens: EN_TENS, group: EN_GROUP, thousand: EN_THOUSAND, whole: {} };
const ALL: Lexicon = {
  units: { ...EN_UNITS, ...FIL_UNITS },
  tens: { ...EN_TENS, ...FIL_TENS },
  group: { ...EN_GROUP, ...FIL_GROUP },
  thousand: new Set([...EN_THOUSAND, ...FIL_THOUSAND]),
  whole: FIL_WHOLE,
};

// Each spelled-out number in a text: its value, plus the values along the
// way ("twenty-five" passes 20). "One and two" is two numbers, not three.
function wordNumbers(text: string, lex: Lexicon): Array<{ value: number; partials: number[] }> {
  const out: Array<{ value: number; partials: number[] }> = [];
  let total = 0;
  let group: number | null = null;
  let last: "unit" | "tens" | "group" | "thousand" | null = null;
  let partials: number[] = [];
  const end = () => {
    if (last) out.push({ value: total + (group ?? 0), partials });
    total = 0;
    group = null;
    last = null;
    partials = [];
  };
  for (const word of text.toLowerCase().split(/[^a-z]+/)) {
    if (!word) continue;
    if (word in lex.units) {
      if (last === "unit") end();
      group = (group ?? 0) + lex.units[word]!;
      last = "unit";
    } else if (word in lex.tens) {
      if (last === "unit" || last === "tens") end();
      group = (group ?? 0) + lex.tens[word]!;
      last = "tens";
    } else if (word in lex.group) {
      group = (group ?? 1) * lex.group[word]!;
      last = "group";
    } else if (lex.thousand.has(word)) {
      total += (group ?? 1) * 1000;
      group = null;
      last = "thousand";
    } else if (word in lex.whole) {
      if (last === "unit" || last === "tens" || last === "group") end();
      if (lex.whole[word]! >= 1000) total += lex.whole[word]!;
      else group = (group ?? 0) + lex.whole[word]!;
      last = lex.whole[word]! >= 1000 ? "thousand" : "group";
    } else if (LINKERS.has(word)) {
      continue;
    } else {
      end();
      continue;
    }
    partials.push(total + (group ?? 0));
  }
  end();
  return out;
}

function numerals(text: string): number[] {
  return Array.from(text.matchAll(/\d[\d,]*(?:\.\d+)?/g), (m) => Number(m[0].replace(/,/g, ""))).filter(Number.isFinite);
}

// Every number a text mentions, as digits ("120", "1,500", "5k") or as words
// in English or Filipino ("four", "apat na raan", "dalawang daan"). Generous
// on purpose: this is what the student has said.
export function numbersIn(text: string): Set<number> {
  const found = new Set<number>(numerals(text));
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s*k\b/gi)) found.add(Number(m[1]) * 1000);
  for (const n of wordNumbers(text, ALL)) for (const v of [...n.partials, n.value]) found.add(v);
  return found;
}

// Numbers in Sync's text that aren't among the known numbers, as digits or
// as English words (AP style has Sync spell out one through nine, so "led
// five volunteers" needs a five from the student too). Years pass, since Sync
// may turn "last year" or "2024 to 2026" into one, and so do "zero" and "one",
// which are as often words as counts ("one of the organizers").
export function ungrounded(texts: Array<string | undefined>, known: Set<number>): number[] {
  const said = texts.flatMap((t) => (t ? [...numerals(t), ...wordNumbers(t, ENGLISH).map((n) => n.value).filter((n) => n > 1)] : []));
  const bad = said.filter((n) => !known.has(n) && !(Number.isInteger(n) && n >= 1990 && n <= 2099));
  return [...new Set(bad)];
}

export function ungroundedError(bad: number[]): string {
  const list = bad.map((n) => n.toLocaleString("en-US")).join(", ");
  return `The student never gave ${bad.length === 1 ? "this number" : "these numbers"}: ${list}. Don't estimate or round up. Ask the student for the real figure, or leave the number out, and send it again.`;
}
