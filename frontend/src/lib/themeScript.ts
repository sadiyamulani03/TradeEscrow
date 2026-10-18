/**
 * Inline script, run before paint, so the page never flashes the wrong theme.
 *
 * This lives in its own plain module (no "use client") on purpose: layout.tsx is a Server
 * Component, and a Server Component can't reliably read a plain constant exported from a
 * "use client" file (only components cross that boundary) — it rendered as an empty string on
 * the server while the client saw the real script, which is exactly a hydration mismatch.
 */
export const themeBootScript = `(function(){try{var m=localStorage.getItem('te-theme');if(!m){m=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';}if(m==='dark')document.documentElement.classList.add('dark');}catch(e){}})();`;
