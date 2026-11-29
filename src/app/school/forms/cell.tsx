"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { formFileUrl, reviewForm } from "@/lib/actions/school";
import type { FormKey, FormStatus } from "@/lib/types";

export function FormCell({ studentId, formKey, status, path }: { studentId: string; formKey: FormKey; status: FormStatus; path: string | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState("");
  if (status === "approved") return <span style={{ color: "var(--accent)", fontWeight: 500 }}>Approved</span>;
  if (status === "missing") return <span style={{ color: "var(--faint)" }}>Missing</span>;
  return (
    <span className="flex items-center gap-2">
      {path ? (
        <button
          className="link-btn"
          style={{ height: 32, color: "var(--accent)", fontWeight: 500 }}
          onClick={() => {
            setErr("");
            // Open the tab during the click, so Safari doesn't block it as a
            // pop-up, then point it at the file once the link is ready.
            const tab = window.open("", "_blank");
            if (tab) tab.opener = null;
            start(async () => {
              try {
                const res = await formFileUrl(path);
                if (res.ok) {
                  if (tab) tab.location.href = res.data.url;
                  else window.location.assign(res.data.url);
                  return;
                }
                setErr(res.error);
              } catch {
                setErr("Couldn't open the file. Try again.");
              }
              tab?.close();
            });
          }}
        >
          View
        </button>
      ) : (
        <span style={{ color: "var(--ink-2)" }}>Submitted</span>
      )}
      <button
        className="btn btn-sm"
        style={{ height: 32, padding: "0 10px" }}
        disabled={pending}
        onClick={() =>
          start(async () => {
            try {
              const res = await reviewForm(studentId, formKey, true);
              if (!res.ok) setErr(res.error);
            } catch {
              setErr("Couldn't approve it. Try again.");
            }
            router.refresh();
          })
        }
      >
        Approve
      </button>
      {err ? (
        <span role="alert" style={{ fontSize: 12, color: "var(--lilac-ink)" }}>
          {err}
        </span>
      ) : null}
    </span>
  );
}
