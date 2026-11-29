import "server-only";
import { after } from "next/server";
import type { Viewer } from "@/lib/viewer";

// Sends email after the response is out. Demo personas are shared by anyone
// who opens the demo, so nothing they do ever reaches a real inbox.
export function mailAfter(viewer: Viewer, send: () => Promise<unknown>): void {
  if (viewer.profile.demo) return;
  after(send);
}
