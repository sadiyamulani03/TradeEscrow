"use client";

import { createContext, useCallback, useContext, useState, type ReactNode } from "react";

interface ToastItem { id: number; kind: "ok" | "error"; text: string; href?: string | null }
const Ctx = createContext<{ push: (t: Omit<ToastItem, "id">) => void }>({ push: () => {} });
export const useToast = () => useContext(Ctx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const push = useCallback((t: Omit<ToastItem, "id">) => {
    const id = Date.now() + Math.random();
    setItems((xs) => [...xs, { ...t, id }]);
    setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), 9000);
  }, []);
  return (
    <Ctx.Provider value={{ push }}>
      {children}
      <div aria-live="polite" className="fixed bottom-4 right-4 z-50 flex w-[min(92vw,22rem)] flex-col gap-2">
        {items.map((t) => (
          <div key={t.id} role="status" className={`card border-l-4 p-3 text-sm ${t.kind === "ok" ? "border-l-teal" : "border-l-port"}`}>
            <p>{t.text}</p>
            {t.href && <a href={t.href} target="_blank" rel="noreferrer" className="mt-1 inline-block font-semibold underline">View transaction</a>}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}
