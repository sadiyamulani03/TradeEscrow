import type { Hex } from "viem";

export const STATUS = [
  "None", "Unfunded", "Funded", "Shipped", "Released", "Reclaimed", "Disputed", "Resolved", "Cancelled",
] as const;
export type StatusName = (typeof STATUS)[number];
export type Role = "exporter" | "importer" | "arbiter";

/** One shape for a deal, whether it came from the chain (truth) or the indexer (lists). */
export interface DealView {
  id: Hex;
  exporter: string;
  importer: string;
  arbiter: string;
  amount: bigint;
  exportDeadline: number;
  disputeWindow: number;
  feeBps: number;
  status: StatusName;
  shippedAt: number;
  disputedAt: number;
  evidenceHash: string | null;
}

export type ActionKey =
  | "approveSpend" | "fund" | "cancel" | "markShipped" | "reclaim"
  | "approveGoods" | "dispute" | "claim" | "resolve" | "resolveTimeout";

export interface Action {
  key: ActionKey;
  /** Which role this action belongs to, or "anyone". */
  role: Role | "any";
  label: string;
  /** Can the connected wallet press it right now? */
  enabled: boolean;
  /** Plain-language reason when disabled. */
  reason?: string;
}

export interface Ctx {
  now: number; // unix seconds
  /** Token allowance the importer has given the escrow (for the fund step). */
  allowance?: bigint;
  balance?: bigint;
}

const same = (a: string, b?: string) => !!b && a.toLowerCase() === b.toLowerCase();

export function rolesOf(deal: DealView, who?: string): Role[] {
  const r: Role[] = [];
  if (same(deal.exporter, who)) r.push("exporter");
  if (same(deal.importer, who)) r.push("importer");
  if (same(deal.arbiter, who)) r.push("arbiter");
  return r;
}

export function dur(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 90) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m} min`;
  const h = Math.round(s / 3600);
  if (h < 48) return `${h} h`;
  return `${Math.round(s / 86400)} days`;
}

export const shipDeadlineEnd = (d: DealView) => d.exportDeadline;
export const inspectionEnd = (d: DealView) => d.shippedAt + d.disputeWindow;
export const arbiterEnd = (d: DealView) => d.disputedAt + d.disputeWindow;

/** The next time-based thing that matters for this deal, for countdowns. */
export function nextDeadline(d: DealView, now: number): { label: string; at: number; passed: boolean } | null {
  switch (d.status) {
    case "Unfunded":
    case "Funded":
      return { label: d.status === "Funded" ? "Ship by" : "Fund by", at: d.exportDeadline, passed: now > d.exportDeadline };
    case "Shipped":
      return { label: "Inspection window ends", at: inspectionEnd(d), passed: now > inspectionEnd(d) };
    case "Disputed":
      return { label: "Arbiter must rule by", at: arbiterEnd(d), passed: now > arbiterEnd(d) };
    default:
      return null;
  }
}

/**
 * Mirrors the contract's preconditions exactly, so the UI never offers a button
 * that would revert, and explains why a button is unavailable.
 * (The contract is still the authority; this is guidance.)
 */
export function availableActions(deal: DealView, who: string | undefined, ctx: Ctx): Action[] {
  const roles = rolesOf(deal, who);
  const isExporter = roles.includes("exporter");
  const isImporter = roles.includes("importer");
  const isArbiter = roles.includes("arbiter");
  const { now } = ctx;
  const out: Action[] = [];

  const add = (a: Action) => out.push(a);

  switch (deal.status) {
    case "Unfunded": {
      if (isImporter) {
        const expired = now > deal.exportDeadline;
        const needsApproval = (ctx.allowance ?? 0n) < deal.amount;
        const poor = ctx.balance !== undefined && ctx.balance < deal.amount;
        if (needsApproval) {
          add({ key: "approveSpend", role: "importer", label: "Allow escrow to hold the payment", enabled: !expired && !poor,
            reason: expired ? "The ship-by date has passed, so this deal can no longer be funded." : poor ? "Your mDDSC balance is lower than the deal amount." : undefined });
        } else {
          add({ key: "fund", role: "importer", label: "Lock payment in escrow", enabled: !expired && !poor,
            reason: expired ? "The ship-by date has passed, so this deal can no longer be funded." : poor ? "Your mDDSC balance is lower than the deal amount." : undefined });
        }
      }
      if (isExporter || isImporter) add({ key: "cancel", role: isExporter ? "exporter" : "importer", label: "Cancel deal", enabled: true });
      break;
    }
    case "Funded": {
      if (isExporter) {
        const late = now > deal.exportDeadline;
        add({ key: "markShipped", role: "exporter", label: "Mark as shipped", enabled: !late,
          reason: late ? "The ship-by date has passed. The importer can now take a refund." : undefined });
      }
      if (isImporter) {
        const early = now <= deal.exportDeadline;
        add({ key: "reclaim", role: "importer", label: "Take refund (not shipped)", enabled: !early,
          reason: early ? `Available after the ship-by date (in ${dur(deal.exportDeadline - now)}).` : undefined });
      }
      break;
    }
    case "Shipped": {
      const end = inspectionEnd(deal);
      const open = now <= end;
      if (isImporter) add({ key: "approveGoods", role: "importer", label: "Approve goods and pay exporter", enabled: true });
      if (isExporter || isImporter) {
        add({ key: "dispute", role: isExporter ? "exporter" : "importer", label: "Raise a dispute", enabled: open,
          reason: open ? undefined : "The inspection window has closed." });
      }
      add({ key: "claim", role: "any", label: "Release payment to exporter", enabled: !open,
        reason: open ? `Opens when the inspection window ends (${dur(end - now)} from now), if there is no dispute.` : undefined });
      break;
    }
    case "Disputed": {
      const end = arbiterEnd(deal);
      const open = now <= end;
      if (isArbiter) add({ key: "resolve", role: "arbiter", label: "Rule on the dispute", enabled: open,
        reason: open ? undefined : "The arbiter window has closed. Anyone can now settle 50/50." });
      add({ key: "resolveTimeout", role: "any", label: "Settle 50/50 (arbiter did not rule)", enabled: !open,
        reason: open ? `Opens if the arbiter has not ruled in ${dur(end - now)}.` : undefined });
      break;
    }
    default:
      break;
  }
  return out;
}

/** The single most important thing for THIS wallet to do right now, if any. */
export function yourMove(deal: DealView, who: string | undefined, ctx: Ctx): Action | null {
  const actions = availableActions(deal, who, ctx).filter((a) => a.enabled);
  const priority: ActionKey[] = ["approveSpend", "fund", "markShipped", "approveGoods", "resolve", "reclaim", "claim", "resolveTimeout"];
  for (const k of priority) {
    const a = actions.find((x) => x.key === k);
    if (!a) continue;
    // "anyone" actions only count as "your move" for a participant
    if (a.role === "any" && rolesOf(deal, who).length === 0) continue;
    return a;
  }
  return null;
}

/** What each side receives if the arbiter rules `importerBps` (0..10000). Mirrors the contract's integer math. */
export function previewSplit(amount: bigint, importerBps: number, feeBps: number) {
  const bps = BigInt(importerBps);
  const toImporter = (amount * bps) / 10_000n;
  const exporterGross = amount - toImporter;
  const fee = (exporterGross * BigInt(feeBps)) / 10_000n;
  return { toImporter, toExporter: exporterGross - fee, fee };
}

export const isTerminal = (s: StatusName) => ["Released", "Reclaimed", "Resolved", "Cancelled"].includes(s);

export function toDealView(id: Hex, d: {
  exporter: string; importer: string; arbiter: string; amount: bigint | string | number;
  exportDeadline: number | bigint; disputeWindow: number | bigint; feeBps: number | bigint;
  status: number | StatusName; shippedAt?: number | bigint | null; disputedAt?: number | bigint | null; evidenceHash?: string | null;
}): DealView {
  const status = typeof d.status === "number" ? (STATUS[d.status] ?? "None") : d.status;
  const ev = d.evidenceHash && /^0x0+$/.test(d.evidenceHash) ? null : (d.evidenceHash ?? null);
  return {
    id,
    exporter: d.exporter.toLowerCase(), importer: d.importer.toLowerCase(), arbiter: d.arbiter.toLowerCase(),
    amount: BigInt(d.amount), exportDeadline: Number(d.exportDeadline), disputeWindow: Number(d.disputeWindow),
    feeBps: Number(d.feeBps), status, shippedAt: Number(d.shippedAt ?? 0), disputedAt: Number(d.disputedAt ?? 0),
    evidenceHash: ev,
  };
}
