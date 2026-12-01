"use client";

import { motion } from "motion/react";
import { useRef, useState } from "react";
import { Mark } from "@/components/brand";
import { ACCEPT, importSummary, leftOutPhrase, MAX_UPLOAD_BYTES, type ImportedResume, type ImportResult } from "@/lib/import/shared";

const TOO_BIG = "That file is over 4 MB. Upload a smaller file, or a photo of just your resume.";

// Phone photos are often several megabytes. Shrink them to a size that's
// still easy to read before they go over mobile data.
async function shrinkPhoto(file: File): Promise<Blob | null> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size <= 1_500_000) {
      bitmap.close();
      return null;
    }
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
  } catch {
    // A format this browser can't draw: send the original and let the server decide.
    return null;
  }
}

// "Already have a resume?" on the first question.
export function ResumeUpload({ onRead }: { onRead: (r: ImportResult) => void }) {
  const input = useRef<HTMLInputElement | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");

  async function read(file: File) {
    setError("");
    let body: Blob = file;
    let name = file.name;
    if (file.type.startsWith("image/")) {
      const smaller = await shrinkPhoto(file);
      if (smaller) {
        body = smaller;
        name = `${name.replace(/\.[^.]+$/, "") || "resume"}.jpg`;
      }
    }
    if (body.size > MAX_UPLOAD_BYTES) {
      setError(TOO_BIG);
      return;
    }
    setReading(true);
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 75_000);
    try {
      const form = new FormData();
      form.append("file", body, name);
      const res = await fetch("/api/sync/import", { method: "POST", body: form, signal: stop.signal });
      const out = (await res.json().catch(() => ({}))) as Partial<ImportResult> & { error?: string };
      if (!res.ok || !out.imported) {
        setError(out.error ?? "Sync couldn't read that file. Try again, or answer the questions instead.");
        return;
      }
      onRead(out as ImportResult);
    } catch {
      setError("That took too long, or you're offline. Try again, or answer the questions instead.");
    } finally {
      clearTimeout(timer);
      setReading(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div className="panel flex flex-col gap-3 p-5">
      <div className="flex flex-col gap-1">
        <span style={{ fontWeight: 600, fontSize: 17 }}>Already have a resume?</span>
        <span style={{ fontSize: 15, color: "var(--muted)", lineHeight: 1.5 }}>Upload it and Sync fills in what it can. PDF, Word or a photo, up to 4 MB.</span>
      </div>
      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        className="sr-only"
        aria-label="Resume file"
        tabIndex={-1}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void read(file);
        }}
      />
      <motion.button type="button" className="btn self-start" disabled={reading} onClick={() => input.current?.click()} whileTap={{ scale: 0.97 }}>
        {reading ? (
          <>
            <motion.span animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 2.4, ease: "linear" }} className="inline-flex">
              <Mark size={16} color="var(--mark)" />
            </motion.span>
            Sync is reading your resume…
          </>
        ) : (
          <>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 16V4M7 9l5-5 5 5" />
              <path d="M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3" />
            </svg>
            Upload my resume
          </>
        )}
      </motion.button>
      {error ? (
        <p role="alert" className="m-0" style={{ fontSize: 14, color: "var(--lilac-ink)", lineHeight: 1.5 }}>
          {error}
        </p>
      ) : null}
      <span style={{ fontSize: 13, color: "var(--muted)" }}>Sync reads the file once and doesn&apos;t keep it.</span>
    </div>
  );
}

// What Sync took from the file, with a way to undo it.
export function ImportedNotice({ imported, full, onRemove }: { imported: ImportedResume; full?: boolean; onRemove: () => void }) {
  const summary = importSummary(imported);
  const left = leftOutPhrase(imported.leftOut);
  return (
    <div role="status" className="flex flex-col gap-2 rounded-[10px] px-4 py-3" style={{ background: "var(--soft-2)", fontSize: 15, lineHeight: 1.5 }}>
      <div className="flex items-start justify-between gap-3">
        <span>
          <span style={{ fontWeight: 600 }}>Using {imported.fileName}</span>
          {summary ? <span style={{ color: "var(--muted)" }}> · {summary}</span> : null}
        </span>
        <button type="button" className="link-btn flex-none" style={{ height: 24, fontSize: 14 }} onClick={onRemove}>
          Remove
        </button>
      </div>
      {full ? (
        <span style={{ color: "var(--muted)" }}>
          Check your course and name, then tap Next. We&apos;ll skip the questions your resume already answers.
          {left ? ` We left out ${left}. Companies on Unisync don't see or use them.` : ""}
        </span>
      ) : null}
    </div>
  );
}
