import type { StatusName } from "@/lib/deal";

const LOOK: Record<StatusName, { text: string; cls: string }> = {
  None: { text: "Unknown", cls: "text-steel" },
  Unfunded: { text: "Awaiting payment", cls: "text-steel" },
  Funded: { text: "Funded", cls: "text-teal-deep" },
  Shipped: { text: "Shipped", cls: "text-harbor" },
  Released: { text: "Paid out", cls: "text-leaf" },
  Reclaimed: { text: "Refunded", cls: "text-steel" },
  Disputed: { text: "Disputed", cls: "text-buoy-ink" },
  Resolved: { text: "Settled", cls: "text-teal-deep" },
  Cancelled: { text: "Cancelled", cls: "text-steel" },
};

export const statusText = (s: StatusName) => LOOK[s].text;

export function Stamp({ status, size = "lg", animate = false }: { status: StatusName; size?: "sm" | "lg"; animate?: boolean }) {
  const l = LOOK[status];
  return (
    <span className={`stamp ${size === "sm" ? "stamp-sm" : ""} ${animate ? "stamp-thud" : ""} ${l.cls}`} aria-label={`Status: ${l.text}`}>
      {l.text}
    </span>
  );
}
