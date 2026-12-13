"use client";

import { useEffect, useState } from "react";

type Mode = "light" | "dark";

function apply(mode: Mode) {
  document.documentElement.classList.toggle("dark", mode === "dark");
  window.localStorage.setItem("te-theme", mode);
}

export function ThemeToggle() {
  const [mode, setMode] = useState<Mode | null>(null);

  useEffect(() => {
    const saved = window.localStorage.getItem("te-theme") as Mode | null;
    setMode(saved ?? (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
  }, []);

  if (!mode) return <span className="btn btn-ghost !px-2.5 opacity-0" aria-hidden />;

  return (
    <button
      className="btn btn-ghost !px-2.5"
      aria-label={mode === "dark" ? "Switch to light mode" : "Switch to dark mode"}
      title={mode === "dark" ? "Switch to light mode" : "Switch to dark mode"}
      onClick={() => { const next = mode === "dark" ? "light" : "dark"; setMode(next); apply(next); }}
    >
      {mode === "dark" ? (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden><circle cx="12" cy="12" r="4.2" stroke="currentColor" strokeWidth="1.8" /><path d="M12 2.5v2M12 19.5v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M2.5 12h2M19.5 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
      ) : (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden><path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" /></svg>
      )}
    </button>
  );
}

/** Inline script, run before paint, so the page never flashes the wrong theme. */
export const themeBootScript = `(function(){try{var m=localStorage.getItem('te-theme');if(!m){m=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';}if(m==='dark')document.documentElement.classList.add('dark');}catch(e){}})();`;
