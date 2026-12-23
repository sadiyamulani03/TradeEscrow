import type { StatusName } from "@/lib/deal";

const LOOK: Record<StatusName, { text: string; cls: string }> = {
  None: { text: "Unknown", cls: "stamp-unknown" },
  Unfunded: { text: "Awaiting payment", cls: "stamp-unfunded" },
  Funded: { text: "Funded", cls: "stamp-funded" },
  Shipped: { text: "Shipped", cls: "stamp-shipped" },
  Released: { text: "Paid", cls: "stamp-paid" },
  Reclaimed: { text: "Refunded", cls: "stamp-refunded" },
  Disputed: { text: "Disputed", cls: "stamp-disputed" },
  Resolved: { text: "Settled", cls: "stamp-resolved" },
  Cancelled: { text: "Cancelled", cls: "stamp-cancelled" },
};

export const statusText = (s: StatusName) => LOOK[s].text;

export function Stamp({ status, size = "lg", animate = false }: { status: StatusName; size?: "sm" | "lg"; animate?: boolean }) {
  const l = LOOK[status];
  return (
    <span
      className={`stamp ${size === "sm" ? "stamp-sm" : "stamp-lg"} ${animate ? "stamp-thud" : ""} ${l.cls}`}
      role="status"
      aria-label={`Status: ${l.text}`}
      data-status={status}
    >
      {l.text}
    </span>
  );
}
