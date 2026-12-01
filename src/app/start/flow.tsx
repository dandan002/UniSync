"use client";

import { useAuth, useUser } from "@clerk/nextjs";
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Arrow, CompanyMark, Mark } from "@/components/brand";
import { CodeAuth, toE164 } from "@/components/code-auth";
import { Dictate } from "@/components/dictate";
import { pressProps } from "@/components/motion";
import { ResumeDoc } from "@/components/resume-doc";
import { AgreeLine } from "@/components/site-footer";
import { SyncChat } from "@/components/sync-chat";
import { refreshMatches, saveOnboarding, type MatchSummary } from "@/lib/actions/student";
import type { ImportResult } from "@/lib/import/shared";
import { clearDraft, clearPendingSave, hasDraft, hasPendingSave, loadDraft, markPendingSave, pendingSave, REFINING_KEY, saveDraft } from "@/lib/draft";
import { allowanceLabel, firstName, spell } from "@/lib/format";
import {
  ALLOWANCES,
  EMPTY_DRAFT,
  EXPERIENCE_DEFAULTS,
  EXPERIENCES,
  LANGUAGES,
  PLACES,
  draftToResume,
  followupTopic,
  skillsForCourse,
  type Draft,
  type Experience,
} from "@/lib/resume";
import type { ResumeData, ResumeItem } from "@/lib/types";
import { ImportedNotice, ResumeUpload } from "./upload";

const TOTAL = 8;
// After the questions: 9 is the Sync chat, 10 is "You're ready".
const REFINE = 9;
const READY = 10;
// Set while the student is in the Sync chat, so a reload takes them back to
// it instead of to question one.
function setRefining(on: boolean) {
  try {
    if (on) window.localStorage.setItem(REFINING_KEY, "1");
    else window.localStorage.removeItem(REFINING_KEY);
  } catch {
    // ignore
  }
}

// Returning with a named draft: offer to continue. Coming from the landing
// page with only a course: start at the name question.
function firstStep(draft: Draft): number {
  // Reloaded while signing in to save: go straight back to the save step.
  if (hasPendingSave() && draft.name) return TOTAL;
  // "Upload it" on the landing page: the upload sits on the first question.
  if (new URLSearchParams(window.location.search).get("upload") === "1") return 1;
  if (hasDraft(draft) && draft.name) return 0;
  const resumeAt = Math.min(Math.max(draft.last, 1), TOTAL);
  return draft.course ? Math.max(resumeAt, 2) : 1;
}

type SyncState = "idle" | "writing" | "done";

export function Flow() {
  const router = useRouter();
  const { isSignedIn } = useAuth();
  const { user } = useUser();
  // This component only renders in the browser (see page.tsx), so the draft
  // can be read straight from localStorage.
  const [d, setD] = useState<Draft>(() => loadDraft());
  const [step, setStep] = useState(() => firstStep(loadDraft()));
  const [dir, setDir] = useState(1);
  const [saved, setSaved] = useState(false);
  const [capSync, setCapSync] = useState<SyncState>("idle");
  const [fupSync, setFupSync] = useState<SyncState>("idle");
  const [channel, setChannel] = useState<"phone" | "email">("phone");
  const [phone, setPhone] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<MatchSummary | null>(null);
  const [chat, setChat] = useState<{ resume: ResumeData; studentId: string; kept: boolean } | null>(null);
  const [finalResume, setFinalResume] = useState<ResumeData | null>(null);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savingRef = useRef(false);
  // The draft as of the latest update, for code that runs after an await.
  const latest = useRef(d);
  // Sync rewrites still on their way. The save waits for them, and once the
  // save starts, late ones are dropped so they can't bring the draft back.
  const rewrites = useRef(new Set<Promise<void>>());
  const sealed = useRef(false);

  // Reloaded mid-chat: the draft is gone but the resume is saved, so continue there.
  useEffect(() => {
    let refining = false;
    try {
      refining = window.localStorage.getItem(REFINING_KEY) === "1";
    } catch {
      // ignore
    }
    if (!refining) return;
    setRefining(false);
    router.replace("/resume/sync");
  }, [router]);

  // Signed in with a save pending (just verified a code, or reloaded during
  // sign-in): save without waiting for another tap, but only into the account
  // the code went to. Anyone else signed in on this device taps Save.
  useEffect(() => {
    if (!isSignedIn || !user || step !== TOTAL) return;
    const pending = pendingSave();
    if (!pending) return;
    const mine = [...user.emailAddresses.map((e) => e.emailAddress), ...user.phoneNumbers.map((p) => p.phoneNumber)].map((x) => x.trim().toLowerCase());
    if (mine.includes(pending.id)) void finish();
    else clearPendingSave();
    // finish reads the latest draft from a ref; rerun only on these.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSignedIn, user?.id, step]);

  const update = useCallback((patch: Partial<Draft> | ((prev: Draft) => Partial<Draft>)) => {
    setD((prev) => {
      const next = { ...prev, ...(typeof patch === "function" ? patch(prev) : patch) };
      latest.current = next;
      saveDraft(next);
      return next;
    });
  }, []);

  const topic = followupTopic(d);

  function go(to: number, direction: number) {
    setDir(direction);
    setStep(to);
    setError("");
    if (to >= 1 && to <= TOTAL) update({ step: to, last: to });
    if (to > 0) {
      setSaved(true);
      if (savedTimer.current) clearTimeout(savedTimer.current);
      savedTimer.current = setTimeout(() => setSaved(false), 1600);
    }
  }

  function runSync(kind: "project" | "experience") {
    const job = rewrite(kind);
    rewrites.current.add(job);
    void job.finally(() => rewrites.current.delete(job));
  }

  async function rewrite(kind: "project" | "experience") {
    const answer = kind === "project" ? d.capstone : d.followup;
    if (answer.trim().length < 3) return;
    const set = kind === "project" ? setCapSync : setFupSync;
    set("writing");
    try {
      const res = await fetch("/api/sync", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind,
          topic: kind === "experience" ? (topic ?? "") : "",
          question: kind === "project" ? "What did you build for your capstone?" : topic ? EXPERIENCE_DEFAULTS[topic].ask : "",
          answer,
          course: d.course,
        }),
      });
      if (!res.ok) throw new Error("sync failed");
      const out = (await res.json()) as { title: string; line: string; skills: string[] };
      if (sealed.current) return;
      const item: ResumeItem = { title: out.title, line: out.line };
      if (kind === "project") update({ capstoneItem: item, capstoneSkills: out.skills });
      else update({ followupItem: item, followupSkills: out.skills });
    } catch {
      if (sealed.current) return;
      // Keep the student's own words if Sync can't help.
      const item: ResumeItem = { title: kind === "project" ? "Capstone project" : (topic ?? "Experience"), line: answer.trim() };
      if (kind === "project") update({ capstoneItem: item });
      else update({ followupItem: item });
    } finally {
      set("done");
    }
  }

  // Questions that don't apply: the follow-up without an activity to ask
  // about, and whatever an uploaded resume already covers.
  function skipped(s: number): boolean {
    if (s === 4) return !!d.imported?.projects.length;
    if (s === 5) return !!d.imported?.experience.length;
    if (s === 6) return !topic || !!d.imported?.experience.length;
    return false;
  }

  function next() {
    if (step === 4 && d.capstone.trim()) void runSync("project");
    if (step === 6 && d.followup.trim()) void runSync("experience");
    let to = step + 1;
    while (to < TOTAL && skipped(to)) to++;
    go(Math.min(to, TOTAL), 1);
  }

  function back() {
    let to = step - 1;
    while (to > 1 && skipped(to)) to--;
    go(Math.max(to, 1), -1);
  }

  // Sync read an uploaded resume: fill in what it found and stay on the
  // course question so the student can check it.
  function readUpload(r: ImportResult) {
    update((prev) => ({ imported: r.imported, course: r.course || prev.course, name: r.name || prev.name }));
  }

  const canNext =
    (step === 1 && d.course.trim().length > 2) ||
    (step === 2 && d.name.trim().length > 1) ||
    step === 3 ||
    step === 4 ||
    (step === 5 && d.experiences.length > 0) ||
    step === 6 ||
    (step === 7 && d.places.length > 0);

  // Saves the draft to the signed-in account. Runs once at a time; called by
  // the code form, the Save button, and the effect below.
  async function finish() {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError("");
    // Let a Sync rewrite that's still running land first, for up to a few
    // seconds. Past that, the student's own words are saved instead.
    if (rewrites.current.size) {
      await Promise.race([Promise.allSettled([...rewrites.current]), new Promise((r) => setTimeout(r, 8_000))]);
    }
    sealed.current = true;
    const draft = latest.current;
    // The number the code went to, even if the page reloaded mid-sign-in.
    const pending = pendingSave();
    const tel = channel === "phone" && phone ? toE164(phone) : pending?.channel === "phone" ? pending.id : undefined;
    let res;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    try {
      // A save normally takes a few seconds. Never leave "Saving…" up forever.
      const tooSlow = new Promise<never>((_, reject) => {
        watchdog = setTimeout(() => reject(new Error("timeout")), 30_000);
      });
      res = await Promise.race([
        saveOnboarding(
          {
            course: draft.course,
            name: draft.name,
            language: draft.language,
            capstone: draft.capstone,
            capstoneItem: draft.capstoneItem,
            capstoneSkills: draft.capstoneSkills,
            experiences: draft.experiences,
            followup: draft.followup,
            followupItem: draft.followupItem,
            followupSkills: draft.followupSkills,
            places: draft.places,
            minAllowance: draft.minAllowance,
            imported: draft.imported,
          },
          tel,
        ),
        tooSlow,
      ]);
    } catch {
      // Never reached the server or lost the answer. Keep the pending save so
      // a reload tries again by itself.
      sealed.current = false;
      savingRef.current = false;
      setSaving(false);
      setError("We couldn't reach Unisync. Check your connection, then tap Save my resume.");
      return;
    } finally {
      clearTimeout(watchdog);
    }
    savingRef.current = false;
    setSaving(false);
    if (!res.ok) {
      sealed.current = false;
      clearPendingSave();
      setError(res.error);
      return;
    }
    clearDraft();
    const { resume: saved, studentId, kept, ...matches } = res.data;
    setResult(matches);
    setChat({ resume: saved, studentId, kept });
    setRefining(true);
    setDir(1);
    setStep(REFINE);
  }

  function ready(final: ResumeData) {
    setRefining(false);
    setFinalResume(final);
    setDir(1);
    setStep(READY);
    void refreshMatches().then((r) => {
      if (r.ok) setResult(r.data);
    });
  }

  const resume = draftToResume(d);
  const answered = step === 0 ? d.last - 1 : step - 1;
  const inFlow = step >= 1 && step <= TOTAL;

  return (
    <div className="flex min-h-screen flex-col bg-paper text-ink">
      <header className="flex flex-col gap-4 px-6 pt-5">
        <div className="flex items-center gap-4">
          {inFlow && step > 1 ? (
            <button className="icon-btn" aria-label="Back" onClick={back}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M15 18l-6-6 6-6" />
              </svg>
            </button>
          ) : (
            <Link href="/" aria-label="Unisync home" className="flex items-center gap-2 text-ink no-underline" style={{ fontWeight: 600, fontSize: 18, letterSpacing: "-0.01em" }}>
              <Mark size={26} />
              unisync
            </Link>
          )}
          <div className="flex-1" />
          <AnimatePresence>
            {saved && inFlow ? (
              <motion.span role="status" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} style={{ fontSize: 14, color: "var(--accent)", fontWeight: 600 }}>
                Saved
              </motion.span>
            ) : null}
          </AnimatePresence>
          {inFlow ? (
            <button className="link-btn" onClick={() => go(0, -1)}>
              Save and exit
            </button>
          ) : null}
        </div>
        {inFlow ? (
          <div className="flex items-center gap-3">
            <div role="progressbar" aria-label="Progress" aria-valuemin={1} aria-valuemax={TOTAL} aria-valuenow={step} className="h-1.5 flex-1 overflow-hidden rounded" style={{ background: "var(--skeleton)" }}>
              <motion.span className="block h-full rounded" style={{ background: "var(--mark)" }} animate={{ width: `${Math.round((step / TOTAL) * 100)}%` }} transition={{ type: "spring", stiffness: 120, damping: 20 }} />
            </div>
            <span style={{ fontSize: 14, fontWeight: 600, color: "var(--muted)", whiteSpace: "nowrap" }}>
              {step} of {TOTAL}
            </span>
          </div>
        ) : null}
      </header>

      {step === REFINE && chat ? (
        <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ type: "spring", stiffness: 260, damping: 28 }} style={{ paddingTop: 24 }}>
          {chat.kept ? <KeptNotice /> : null}
          <SyncChat studentId={chat.studentId} initial={chat.resume} firstName={firstName(chat.resume.name)} fresh top={112} onDone={ready} />
        </motion.div>
      ) : (
        <div className="mx-auto flex w-full max-w-[1200px] flex-1 flex-wrap items-start gap-16 px-6 pb-12" style={{ paddingTop: "7vh", boxSizing: "border-box" }}>
          <main className="flex min-w-0 max-w-[560px] flex-col gap-6" style={{ flex: "1 1 440px" }}>
            <AnimatePresence mode="wait" custom={dir}>
              <motion.div
                key={step}
                custom={dir}
                initial={{ opacity: 0, x: dir * 36, filter: "blur(6px)" }}
                animate={{ opacity: 1, x: 0, filter: "blur(0px)" }}
                exit={{ opacity: 0, x: dir * -24, filter: "blur(4px)" }}
                transition={{ type: "spring", stiffness: 260, damping: 28 }}
                className="flex flex-col gap-5"
              >
                {step === 0 ? (
                  <>
                    <h1 className="display m-0" style={{ fontSize: "clamp(40px,5.4vw,58px)" }}>
                      Welcome back{d.name ? `, ${firstName(d.name)}` : ""}.
                    </h1>
                    <p className="m-0" style={{ fontSize: 18, color: "var(--muted)", lineHeight: 1.5 }}>
                      Saved on this phone. {spell(Math.max(TOTAL - d.last + 1, 0), true)} {TOTAL - d.last + 1 === 1 ? "question" : "questions"} left.
                    </p>
                    <div className="flex flex-wrap gap-2 pt-2">
                      <motion.button className="btn btn-p" {...pressProps} onClick={() => go(Math.max(d.last, 1), 1)}>
                        Continue
                      </motion.button>
                      <button
                        className="btn"
                        onClick={() => {
                          clearDraft();
                          setD(EMPTY_DRAFT);
                          latest.current = EMPTY_DRAFT;
                          go(1, 1);
                        }}
                      >
                        Start over
                      </button>
                    </div>
                  </>
                ) : null}

                {step === 1 ? (
                  <>
                    <Q id="q1">What&apos;s your course?</Q>
                    <input aria-labelledby="q1" className="big" value={d.course} autoFocus placeholder="BS Information Technology" onChange={(e) => update({ course: e.target.value })} onKeyDown={(e) => e.key === "Enter" && canNext && next()} />
                    <div className="flex flex-wrap gap-2">
                      {["BS Information Technology", "BS Computer Science", "BS Business Admin", "BS Accountancy", "BS Psychology"].map((c) => (
                        <button key={c} className="chip" onClick={() => update({ course: c })}>
                          {c.replace("BS ", "")}
                        </button>
                      ))}
                    </div>
                    {d.imported ? <ImportedNotice imported={d.imported} full onRemove={() => update({ imported: null })} /> : <ResumeUpload onRead={readUpload} />}
                  </>
                ) : null}

                {step >= 2 && step <= TOTAL && d.imported ? <ImportedNotice imported={d.imported} onRemove={() => update({ imported: null })} /> : null}

                {step === 2 ? (
                  <>
                    <Q id="q2">What&apos;s your full name?</Q>
                    <input aria-labelledby="q2" className="big" value={d.name} autoFocus autoComplete="name" placeholder="Bea Santos" onChange={(e) => update({ name: e.target.value })} onKeyDown={(e) => e.key === "Enter" && canNext && next()} />
                    <span style={{ fontSize: 15, color: "var(--muted)" }}>This goes on your resume.</span>
                  </>
                ) : null}

                {step === 3 ? (
                  <>
                    <Q id="q3">Which language do you prefer?</Q>
                    <div role="radiogroup" aria-labelledby="q3" className="flex flex-col gap-2">
                      {LANGUAGES.map((l) => (
                        <button key={l} className="opt" role="radio" aria-checked={d.language === l} onClick={() => update({ language: l })}>
                          {l}
                          <span className="dot" />
                        </button>
                      ))}
                    </div>
                    <span style={{ fontSize: 15, color: "var(--muted)" }}>Your resume will be in English.</span>
                  </>
                ) : null}

                {step === 4 ? (
                  <>
                    <Q id="q4">{d.language === "Filipino" ? "Ano ang ginawa mo sa capstone mo?" : "What did you build for your capstone?"}</Q>
                    <textarea
                      aria-labelledby="q4"
                      className="area"
                      autoFocus
                      value={d.capstone}
                      placeholder="Inventory system para sa school canteen. Ako yung gumawa ng database, 4 kami sa team."
                      onChange={(e) => update({ capstone: e.target.value, capstoneItem: null })}
                    />
                    <Dictate lang={d.language === "English" ? "en-PH" : "fil-PH"} onText={(t) => update((p) => ({ capstone: `${p.capstone} ${t}`.trim(), capstoneItem: null }))} />
                  </>
                ) : null}

                {step === 5 ? (
                  <>
                    <Q id="q5">What else have you done?</Q>
                    <span style={{ fontSize: 16, color: "var(--muted)" }}>Select all that apply.</span>
                    <div role="group" aria-labelledby="q5" className="flex flex-wrap gap-2">
                      {EXPERIENCES.map((e) => {
                        const on = d.experiences.includes(e);
                        return (
                          <motion.button
                            key={e}
                            className="chip chip-lg"
                            aria-pressed={on}
                            {...pressProps}
                            onClick={() => {
                              let list: Experience[];
                              if (e === "None yet") list = on ? [] : ["None yet"];
                              else list = on ? d.experiences.filter((x) => x !== e) : [...d.experiences.filter((x) => x !== "None yet"), e];
                              const topicChanged = followupTopic({ experiences: list }) !== topic;
                              update({ experiences: list, ...(topicChanged ? { followup: "", followupItem: null, followupSkills: [] } : {}) });
                            }}
                          >
                            {e}
                          </motion.button>
                        );
                      })}
                    </div>
                  </>
                ) : null}

                {step === 6 && topic ? (
                  <>
                    <Q id="q6">{EXPERIENCE_DEFAULTS[topic].ask}</Q>
                    <textarea
                      aria-labelledby="q6"
                      className="area"
                      autoFocus
                      value={d.followup}
                      placeholder={topic === "Club officer" ? "Treasurer ako ng IT Society. Nag-collect ng fees from mga 120 members, tapos monthly report sa Google Sheets." : "Tell Sync in your own words."}
                      onChange={(e) => update({ followup: e.target.value, followupItem: null })}
                    />
                    <Dictate lang={d.language === "English" ? "en-PH" : "fil-PH"} onText={(t) => update((p) => ({ followup: `${p.followup} ${t}`.trim(), followupItem: null }))} />
                  </>
                ) : null}

                {step === 7 ? (
                  <>
                    <Q id="q7">Where can you intern?</Q>
                    <div role="group" aria-labelledby="q7" className="flex flex-wrap gap-2">
                      {PLACES.map((p) => {
                        const on = d.places.includes(p);
                        return (
                          <motion.button key={p} className="chip chip-lg" aria-pressed={on} {...pressProps} onClick={() => update({ places: on ? d.places.filter((x) => x !== p) : [...d.places, p] })}>
                            {p}
                          </motion.button>
                        );
                      })}
                    </div>
                    <span id="pay" style={{ fontSize: 16, fontWeight: 600, paddingTop: 4 }}>
                      Minimum allowance
                    </span>
                    <div role="radiogroup" aria-labelledby="pay" className="flex flex-wrap gap-2">
                      {ALLOWANCES.map((a) => (
                        <button key={a.label} className="chip chip-lg" role="radio" aria-checked={d.minAllowance === a.value} onClick={() => update({ minAllowance: a.value })}>
                          {a.label}
                        </button>
                      ))}
                    </div>
                  </>
                ) : null}

                {step === 8 ? (
                  <>
                    <Q id="q8">Save your resume.</Q>
                    {isSignedIn ? (
                      <>
                        <p className="m-0" style={{ fontSize: 18, color: "var(--muted)", lineHeight: 1.5 }}>
                          You&apos;re signed in{user?.primaryEmailAddress ? ` as ${user.primaryEmailAddress.emailAddress}` : ""}. We&apos;ll save it to your account.
                        </p>
                        <motion.button className="btn btn-p" {...pressProps} disabled={saving} onClick={() => void finish()}>
                          {saving ? "Saving…" : "Save my resume"}
                        </motion.button>
                        <AgreeLine action="saving" />
                      </>
                    ) : (
                      <>
                        <p className="m-0" style={{ fontSize: 18, color: "var(--muted)", lineHeight: 1.5 }}>
                          Add your number so you can come back and companies can reach you.
                        </p>
                        <PhoneCapture channel={channel} onPhone={setPhone}>
                          <CodeAuth key={channel} channel={channel} fullName={d.name} onVerifying={(id) => markPendingSave(id, channel)} onFailed={clearPendingSave} onDone={() => finish()} submitLabel={channel === "phone" ? "Text me a code" : "Email me a code"} />
                        </PhoneCapture>
                        <div className="flex items-center gap-3" style={{ fontSize: 14, color: "var(--faint)" }}>
                          <span className="hairline flex-1" />
                          or
                          <span className="hairline flex-1" />
                        </div>
                        <button className="btn" onClick={() => setChannel(channel === "phone" ? "email" : "phone")}>
                          {channel === "phone" ? (
                            <>
                              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <rect x="3" y="5" width="18" height="14" rx="2" />
                                <path d="M3 7l9 6 9-6" />
                              </svg>
                              Use my school email
                            </>
                          ) : (
                            "Use my mobile number"
                          )}
                        </button>
                        <span className="text-center" style={{ fontSize: 14, color: "var(--muted)" }}>
                          Only your school and companies you apply to can see your number.
                        </span>
                        <AgreeLine action="continuing" className="text-center" />
                      </>
                    )}
                    {error ? (
                      <p role="alert" className="m-0" style={{ fontSize: 14, color: "var(--lilac-ink)" }}>
                        {error}
                      </p>
                    ) : null}
                  </>
                ) : null}

                {step === READY ? (
                  <>
                    <motion.div initial={{ scale: 0.3, rotate: -90, opacity: 0 }} animate={{ scale: 1, rotate: 0, opacity: 1 }} transition={{ type: "spring", stiffness: 180, damping: 14 }}>
                      <Mark size={88} color="#7C88DC" />
                    </motion.div>
                    <h1 className="display m-0" style={{ fontSize: "clamp(40px,5.4vw,58px)" }}>
                      You&apos;re ready, {firstName(finalResume?.name ?? resume.name) || "friend"}.
                    </h1>
                    <p className="m-0" style={{ fontSize: 18, color: "var(--muted)" }}>
                      {result && result.matches > 0
                        ? `${spell(result.matches, true)} ${result.matches === 1 ? "internship matches" : "internships match"} your resume. Here's the closest match.`
                        : "We'll show you new internships as companies post them."}
                    </p>
                    {result?.top ? (
                      <Link href={`/jobs?open=${result.top.id}`} className="card flex w-full items-center gap-4 p-4 text-ink no-underline" style={{ boxSizing: "border-box" }}>
                        <CompanyMark logo={result.top.logo} bg={result.top.logo_bg} size={52} />
                        <span className="flex flex-1 flex-col gap-0.5">
                          <span style={{ fontWeight: 600, fontSize: 16 }}>{result.top.title}</span>
                          <span style={{ fontSize: 15, color: "var(--muted)" }}>
                            {result.top.company} · {result.top.mode === "Remote" ? "Remote" : result.top.city} · {allowanceLabel(result.top.allowance)}
                          </span>
                        </span>
                        <span aria-hidden="true" style={{ fontSize: 20 }}>
                          →
                        </span>
                      </Link>
                    ) : null}
                    <div className="flex flex-wrap gap-2">
                      <motion.button className="btn btn-p" {...pressProps} onClick={() => router.push("/jobs")}>
                        View all internships
                      </motion.button>
                      <Link href="/resume" className="btn">
                        Review my resume
                      </Link>
                    </div>
                  </>
                ) : null}
              </motion.div>
            </AnimatePresence>

            {step >= 1 && step <= 7 ? (
              <div className="flex items-center justify-end gap-4 pt-1">
                {step === 4 || step === 6 ? (
                  <button className="link-btn" onClick={() => go(step + 1, 1)}>
                    Skip
                  </button>
                ) : null}
                <motion.button
                  className="flex h-[60px] w-[60px] cursor-pointer items-center justify-center rounded-full border-0 text-ink"
                  style={{ background: canNext ? "var(--primary)" : "var(--line)", color: canNext ? "var(--ink)" : "var(--faint)" }}
                  aria-label="Next"
                  disabled={!canNext}
                  {...pressProps}
                  onClick={next}
                >
                  <Arrow />
                </motion.button>
              </div>
            ) : null}
          </main>

          {step === READY && finalResume ? (
            <aside aria-label="Your resume" className="hidden min-w-0 max-w-[520px] min-[1000px]:block" style={{ flex: "1 1 400px" }}>
              <ResumeDoc data={finalResume} />
            </aside>
          ) : (
            <LivePaper d={d} answered={answered} capSync={capSync} fupSync={fupSync} />
          )}
        </div>
      )}
    </div>
  );
}

// A student who already had a resume keeps it; these answers weren't added.
function KeptNotice() {
  return (
    <p role="status" className="mx-auto m-0 max-w-[720px] px-6 pb-3" style={{ fontSize: 15, lineHeight: 1.5, color: "var(--muted)" }}>
      You already had a resume, so we kept it and didn&apos;t add these answers. Sync will help you improve it.
    </p>
  );
}

function Q({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <h1 id={id} className="display m-0" style={{ fontSize: "clamp(32px,4vw,44px)", lineHeight: 1.05 }}>
      {children}
    </h1>
  );
}

function PhoneCapture({ channel, onPhone, children }: { channel: "phone" | "email"; onPhone: (p: string) => void; children: React.ReactNode }) {
  // Watch the phone input inside CodeAuth so the number lands on the resume.
  return (
    <div
      onInput={(e) => {
        const t = e.target as HTMLInputElement;
        if (channel === "phone" && t.type === "tel") onPhone(t.value);
      }}
    >
      {children}
    </div>
  );
}

function LivePaper({ d, answered, capSync, fupSync }: { d: Draft; answered: number; capSync: SyncState; fupSync: SyncState }) {
  const r = draftToResume(d);
  const skills = r.skills.length ? r.skills : skillsForCourse(d.course);
  const lead = r.experience;
  // From an uploaded resume: show what Sync read right away.
  const fileProjects = d.imported?.projects.length ? r.projects : null;
  const fileExperience = !!d.imported?.experience.length;
  return (
    <aside aria-label="Your resume, live" className="relative hidden min-w-0 max-w-[480px] min-[1000px]:block" style={{ flex: "1 1 400px" }}>
      <div aria-hidden="true" className="absolute rounded-xl" style={{ inset: "24px -16px -16px 24px", background: "var(--surface)" }} />
      <div className="card relative flex min-h-[520px] flex-col gap-4 p-10" style={{ boxSizing: "border-box" }}>
        <div className="flex items-center justify-between">
          <span style={{ fontSize: 13, fontWeight: 600, color: "var(--accent)" }}>Your resume</span>
          <span style={{ fontSize: 13, color: "var(--muted)" }}>{d.imported ? "Read from your file" : "Updates as you answer"}</span>
        </div>
        {r.name ? (
          <span key={r.name.length > 0 ? "n" : "x"} className="display pop" style={{ fontSize: 30 }}>
            {r.name}
          </span>
        ) : (
          <span className="display" style={{ fontSize: 30, color: "var(--ghost)" }}>
            Your name
          </span>
        )}
        <span style={{ fontSize: 16, fontWeight: 500, color: r.course ? "var(--ink)" : "var(--ghost)" }}>{[r.course || "Your course", d.imported ? r.school : ""].filter(Boolean).join(" · ")}</span>
        <span style={{ height: 2, background: "var(--ink)" }} />
        {d.imported && r.summary ? (
          <span className="pop" style={{ fontSize: 14, color: "var(--muted)", lineHeight: 1.5 }}>
            {r.summary}
          </span>
        ) : null}

        <div className="flex flex-col gap-2">
          <span className="eyebrow">Projects</span>
          {fileProjects ? (
            fileProjects.map((p, i) => <PaperEntry key={`${p.title}-${i}`} item={p} />)
          ) : null}
          {!fileProjects && capSync === "writing" && !d.capstoneItem ? <Writing /> : null}
          {fileProjects ? null : d.capstoneItem ? (
            <div className="pop flex flex-col gap-0.5">
              <span style={{ fontWeight: 600 }}>{d.capstoneItem.title}</span>
              <span style={{ fontSize: 14, color: "var(--muted)" }}>{d.capstoneItem.line}</span>
            </div>
          ) : capSync !== "writing" ? (
            <>
              <span className="sk" style={{ width: "70%" }} />
              <span className="sk" style={{ width: "90%" }} />
            </>
          ) : null}
        </div>

        <div className="flex flex-col gap-2">
          <span className="eyebrow">Experience</span>
          {!fileExperience && fupSync === "writing" && !d.followupItem ? <Writing /> : null}
          {lead.length && (fileExperience || answered >= 5) ? (
            lead.map((e, i) => <PaperEntry key={`${e.title}-${i}`} item={e} />)
          ) : (
            <>
              <span className="sk" style={{ width: "60%" }} />
              <span className="sk" style={{ width: "84%" }} />
            </>
          )}
        </div>

        <div className="flex flex-col gap-2">
          <span className="eyebrow">Skills</span>
          <div className="flex flex-wrap gap-1">
            {skills.map((k) => (
              <span key={k} className="tag pop">
                {k}
              </span>
            ))}
            {skills.length === 0 ? <span className="sk" style={{ width: "50%" }} /> : null}
          </div>
        </div>

        {d.places.length ? (
          <div className="pop mt-auto rounded-[10px] px-4 py-3" style={{ background: "var(--surface)", fontSize: 14, lineHeight: 1.5 }}>
            <span style={{ fontWeight: 600 }}>Preferences:</span> {d.places.join(", ")} · {d.minAllowance ? `₱${d.minAllowance.toLocaleString("en-US")}+ allowance minimum` : "any allowance"}
          </div>
        ) : null}
      </div>
    </aside>
  );
}

function PaperEntry({ item }: { item: ResumeItem }) {
  return (
    <div className="pop flex flex-col gap-0.5">
      <span style={{ fontWeight: 600 }}>{item.title}</span>
      {item.line ? <span style={{ fontSize: 14, color: "var(--muted)" }}>{item.line}</span> : null}
      {item.bullets?.length ? (
        <span style={{ fontSize: 13, color: "var(--faint)" }}>
          + {item.bullets.length} {item.bullets.length === 1 ? "detail" : "details"}
        </span>
      ) : null}
    </div>
  );
}

function Writing() {
  return (
    <span className="flex items-center gap-2" style={{ fontSize: 14, color: "var(--accent)", fontWeight: 600 }}>
      <motion.span animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 2.4, ease: "linear" }} className="inline-flex">
        <Mark size={16} color="var(--mark)" />
      </motion.span>
      Sync is writing…
    </span>
  );
}
