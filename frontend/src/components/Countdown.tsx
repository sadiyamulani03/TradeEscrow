"use client";
import { useNow } from "@/lib/hooks";
import { fmtCountdown } from "@/lib/format";

export function Countdown({ to, passedText = "passed" }: { to: number; passedText?: string }) {
  const now = useNow();
  if (!now) return <span className="num">…</span>;
  const left = to - now;
  return <span className="num">{left <= 0 ? passedText : fmtCountdown(left)}</span>;
}
