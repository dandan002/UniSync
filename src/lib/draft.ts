"use client";

import { ImportedSchema } from "@/lib/import/shared";
import { EMPTY_DRAFT, type Draft } from "@/lib/resume";

// The onboarding draft lives on this device until the student saves it.
const KEY = "unisync:draft:v1";

export function loadDraft(): Draft {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return { ...EMPTY_DRAFT };
    const d = { ...EMPTY_DRAFT, ...(JSON.parse(raw) as Partial<Draft>) };
    // An uploaded resume is shown as-is, so drop one that's been damaged.
    if (d.imported && !ImportedSchema.safeParse(d.imported).success) d.imported = null;
    return d;
  } catch {
    return { ...EMPTY_DRAFT };
  }
}

export function saveDraft(d: Draft) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ ...d, updatedAt: Date.now() }));
  } catch {
    // Private mode or storage full: the flow still works for this visit.
  }
}

export function clearDraft() {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // ignore
  }
  clearPendingSave();
}

export function hasDraft(d: Draft): boolean {
  return d.updatedAt > 0 && (d.course.length > 0 || d.name.length > 0);
}

// Set when the student submits their sign-in code: "save the draft as soon
// as I'm signed in". Survives a reload during sign-in. Holds the email or
// phone the code went to, so the draft only saves itself into that account,
// never into someone else's on a shared computer. Expires so an old draft
// never overwrites a resume later.
const PENDING_SAVE_KEY = "unisync:pending-save:v2";
const PENDING_SAVE_MS = 10 * 60_000;

export type PendingSave = { at: number; id: string; channel: "email" | "phone" };

export function markPendingSave(id: string, channel: "email" | "phone") {
  try {
    window.localStorage.setItem(PENDING_SAVE_KEY, JSON.stringify({ at: Date.now(), id: id.trim().toLowerCase(), channel }));
  } catch {
    // ignore
  }
}

export function pendingSave(): PendingSave | null {
  try {
    const raw = window.localStorage.getItem(PENDING_SAVE_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<PendingSave>;
    if (typeof p.at !== "number" || typeof p.id !== "string" || !p.id || (p.channel !== "email" && p.channel !== "phone")) return null;
    return Date.now() - p.at < PENDING_SAVE_MS ? (p as PendingSave) : null;
  } catch {
    return null;
  }
}

export function hasPendingSave(): boolean {
  return pendingSave() !== null;
}

export function clearPendingSave() {
  try {
    window.localStorage.removeItem(PENDING_SAVE_KEY);
    window.localStorage.removeItem("unisync:pending-save:v1");
  } catch {
    // ignore
  }
}

// Sync chat transcripts, one per student, and the "mid-chat" marker.
export const CHAT_PREFIX = "unisync:sync-chat:v1:";
export const REFINING_KEY = "unisync:refining:v1";

// After deleting a resume: the old conversation no longer applies.
export function forgetChat(studentId: string) {
  try {
    window.localStorage.removeItem(`${CHAT_PREFIX}${studentId}`);
    window.localStorage.removeItem(REFINING_KEY);
  } catch {
    // ignore
  }
}

// On sign-out, so the next person on a shared computer doesn't see the chat
// or the onboarding answers.
export function clearChats() {
  clearDraft();
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && (k.startsWith(CHAT_PREFIX) || k === REFINING_KEY)) keys.push(k);
    }
    for (const k of keys) window.localStorage.removeItem(k);
  } catch {
    // ignore
  }
}
