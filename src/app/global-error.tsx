"use client";

import { useEffect } from "react";

// Replaces the root layout when even that fails, so it brings its own
// html and body and plain styles.
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <html lang="en">
      <body style={{ margin: 0, fontFamily: "system-ui, sans-serif", color: "#1E2140", background: "#ffffff" }}>
        <main style={{ maxWidth: 560, margin: "0 auto", padding: "96px 24px", display: "flex", flexDirection: "column", gap: 20 }}>
          <h1 style={{ margin: 0, fontSize: 36, fontWeight: 400, letterSpacing: "-0.02em" }}>Something went wrong.</h1>
          <p style={{ margin: 0, fontSize: 17, lineHeight: 1.6, color: "#5E6280" }}>
            Check your connection and try again. Anything you saved is still saved.
          </p>
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={() => retry()} style={{ font: "inherit", fontSize: 15, fontWeight: 500, padding: "10px 16px", borderRadius: 8, border: "none", background: "#D4DAFF", color: "#1E2140", cursor: "pointer" }}>
              Try again
            </button>
            <button onClick={() => window.location.reload()} style={{ font: "inherit", fontSize: 15, fontWeight: 500, padding: "10px 16px", borderRadius: 8, border: "1px solid #E6E7F2", background: "#ffffff", color: "#1E2140", cursor: "pointer" }}>
              Reload the page
            </button>
          </div>
        </main>
      </body>
    </html>
  );
}
