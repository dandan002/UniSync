"use client";

import { useEffect } from "react";
import { Mark } from "@/components/brand";

// Shown when a page or an action fails in a way nothing else caught, like a
// lost connection or an app update mid-visit. Retrying usually fixes it.
export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main className="mx-auto flex min-h-[70vh] max-w-[560px] flex-col justify-center gap-5 px-6 py-16">
      <Mark size={40} color="var(--ink)" />
      <h1 className="display m-0" style={{ fontSize: 36 }}>
        Something went wrong.
      </h1>
      <p className="m-0" style={{ fontSize: 17, lineHeight: 1.6, color: "var(--muted)" }}>
        Check your connection and try again. If Unisync just updated, reloading the page fixes it. Anything you saved is still saved.
      </p>
      <div className="flex flex-wrap gap-2">
        <button className="btn btn-p" onClick={() => retry()}>
          Try again
        </button>
        <button className="btn" onClick={() => window.location.reload()}>
          Reload the page
        </button>
      </div>
    </main>
  );
}
