import { exec, one, parseJson, rows, type Q } from "./db.js";

export const STATUS = [
  "None", "Unfunded", "Funded", "Shipped", "Released", "Reclaimed", "Disputed", "Resolved", "Cancelled",
] as const;
export type StatusName = (typeof STATUS)[number];

export interface IndexedEvent {
  blockNumber: number;
  logIndex: number;
  txHash: string;
  blockHash: string;
  blockTime: number;
  dealId: string;
  name: string;
  args: Record<string, string>; // bigints serialised as decimal strings
  sourceAddress?: string | null;
}

const lower = (s: string) => s.toLowerCase();

/** One indexed escrow event -> the in-app notifications it should create. */
const NOTIFICATIONS: Record<string, {
  title: string;
  message: string;
  recipients: (deal: { exporter: string; importer: string; arbiter: string }) => string[];
}> = {
  DealOpened: { title: "New escrow deal", message: "A new TradeEscrow deal has been opened.", recipients: (d) => [d.exporter, d.importer, d.arbiter] },
  DealFunded: { title: "Escrow funded", message: "The importer has funded the escrow.", recipients: (d) => [d.exporter, d.importer] },
  DealShipped: { title: "Shipment recorded", message: "The exporter has recorded shipment evidence.", recipients: (d) => [d.exporter, d.importer] },
  DealReleased: { title: "Payment released", message: "The escrow payment has been released.", recipients: (d) => [d.exporter, d.importer] },
  DealReclaimed: { title: "Escrow refunded", message: "The escrow has been refunded to the importer.", recipients: (d) => [d.exporter, d.importer] },
  DealDisputed: { title: "Dispute raised", message: "A dispute has been raised. The assigned arbiter should review the case.", recipients: (d) => [d.exporter, d.importer, d.arbiter] },
  DealResolved: { title: "Dispute resolved", message: "The arbiter or timeout process has settled the dispute.", recipients: (d) => [d.exporter, d.importer, d.arbiter] },
  DealCancelled: { title: "Deal cancelled", message: "The escrow deal was cancelled before funding.", recipients: (d) => [d.exporter, d.importer] },
};

/** Apply one event to the deals table. Deterministic, so it can be replayed after a reorg. */
export async function applyEvent(q: Q, ev: IndexedEvent): Promise<void> {
  const a = ev.args;
  const touch = (set: string, ...params: unknown[]) =>
    exec(q, `UPDATE deals SET ${set}, updated_block = ?, updated_at = ? WHERE id = ?`, [...params, ev.blockNumber, ev.blockTime, ev.dealId]);

  switch (ev.name) {
    case "DealOpened":
      await exec(
        q,
        `REPLACE INTO deals
          (id, exporter, importer, arbiter, amount, export_deadline, dispute_window, fee_bps, status,
           opened_block, opened_at, updated_block, updated_at, contract_address)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Unfunded', ?, ?, ?, ?, ?)`,
        [
          ev.dealId, lower(a.exporter!), lower(a.importer!), lower(a.arbiter!), a.amount!,
          Number(a.exportDeadline), Number(a.disputeWindow), Number(a.feeBps),
          ev.blockNumber, ev.blockTime, ev.blockNumber, ev.blockTime, ev.sourceAddress ?? null,
        ],
      );
      break;
    case "DealFunded":
      await touch("status = 'Funded'");
      break;
    case "DealShipped":
      await touch("status = 'Shipped', shipped_at = ?, evidence_hash = ?", Number(a.shippedAt), lower(a.evidenceHash!));
      break;
    case "DealReleased":
      await touch("status = 'Released', fee_paid = ?, settlement = ?", a.fee!, JSON.stringify({ toExporter: a.toExporter, fee: a.fee }));
      break;
    case "DealReclaimed":
      await touch("status = 'Reclaimed', settlement = ?", JSON.stringify({ toImporter: a.toImporter }));
      break;
    case "DealDisputed":
      await touch("status = 'Disputed', disputed_at = ?", ev.blockTime);
      break;
    case "DealResolved":
      await touch(
        "status = 'Resolved', fee_paid = ?, settlement = ?",
        a.fee!,
        JSON.stringify({
          importerBps: Number(a.importerBps), toImporter: a.toImporter, toExporter: a.toExporter,
          fee: a.fee, byTimeout: a.byTimeout === "true",
        }),
      );
      break;
    case "DealCancelled":
      await touch("status = 'Cancelled'");
      break;
    default:
      break;
  }

  const copy = NOTIFICATIONS[ev.name];
  if (copy) {
    const deal = await one<{ exporter: string; importer: string; arbiter: string }>(
      q, "SELECT exporter, importer, arbiter FROM deals WHERE id = ?", [ev.dealId]);
    if (deal) {
      const now = ev.blockTime;
      for (const recipient of [...new Set(copy.recipients(deal).map(lower))]) {
        await exec(q,
          `INSERT IGNORE INTO in_app_notifications (deal_id, event, recipient, title, message, created_at, contract_address)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [ev.dealId, ev.name, recipient, copy.title, copy.message, now, ev.sourceAddress ?? null]);
      }
    }
  }
}

/** Drop and re-derive the given deals from the stored event log (used after a reorg rewind). */
export async function rebuildDeals(q: Q, dealIds: string[]): Promise<void> {
  for (const id of dealIds) {
    await exec(q, "DELETE FROM deals WHERE id = ?", [id]);
    const evs = await rows<Record<string, unknown>>(q, "SELECT * FROM events WHERE deal_id = ? ORDER BY block_number, log_index", [id]);
    for (const r of evs) {
      await applyEvent(q, {
        blockNumber: Number(r.block_number), logIndex: Number(r.log_index), txHash: String(r.tx_hash),
        blockHash: String(r.block_hash), blockTime: Number(r.block_time), dealId: String(r.deal_id),
        name: String(r.name), args: parseJson<Record<string, string>>(r.args),
        sourceAddress: r.contract_address ? String(r.contract_address) : null,
      });
    }
  }
}

/** Shape of the contract's `getDeal(bytes32)` return, matching the Solidity Deal struct field order. */
export interface OnChainDeal {
  exporter: string;
  amount: bigint;
  importer: string;
  exportDeadline: bigint;
  disputeWindow: bigint;
  status: number;
  arbiter: string;
  shippedAt: bigint;
  disputedAt: bigint;
  feeBps: number;
  evidenceHash: string;
}

/**
 * Build a DealRow-shaped view from live on-chain data when no database row exists yet.
 * All synthesized fields default to zero/null: there is no indexed event history to report.
 */
export function toOnChainDealView(id: string, d: OnChainDeal): DealRow {
  const status = STATUS[Number(d.status)] ?? "None";
  const ev = d.evidenceHash && /^0x0+$/.test(d.evidenceHash) ? null : d.evidenceHash;
  return {
    id,
    exporter: d.exporter.toLowerCase(),
    importer: d.importer.toLowerCase(),
    arbiter: d.arbiter.toLowerCase(),
    amount: String(d.amount),
    export_deadline: Number(d.exportDeadline),
    dispute_window: Number(d.disputeWindow),
    fee_bps: Number(d.feeBps),
    status: status as StatusName,
    shipped_at: Number(d.shippedAt) === 0 ? null : Number(d.shippedAt),
    disputed_at: Number(d.disputedAt) === 0 ? null : Number(d.disputedAt),
    evidence_hash: ev,
    settlement: null,
    opened_block: 0,
    opened_at: 0,
    updated_block: 0,
    updated_at: 0,
    contract_address: null,
  } as unknown as DealRow;
}

export interface DealRow {
  id: string; exporter: string; importer: string; arbiter: string; amount: string;
  export_deadline: number; dispute_window: number; fee_bps: number; status: StatusName;
  shipped_at: number | null; disputed_at: number | null; evidence_hash: string | null;
  settlement: unknown; opened_block: number; opened_at: number;
  updated_block: number; updated_at: number; contract_address?: string | null;
}

export function serializeDeal(r: DealRow) {
  return {
    id: r.id,
    exporter: r.exporter,
    importer: r.importer,
    arbiter: r.arbiter,
    amount: String(r.amount),
    exportDeadline: Number(r.export_deadline),
    disputeWindow: Number(r.dispute_window),
    feeBps: Number(r.fee_bps),
    status: r.status,
    shippedAt: r.shipped_at === null ? null : Number(r.shipped_at),
    disputedAt: r.disputed_at === null ? null : Number(r.disputed_at),
    evidenceHash: r.evidence_hash,
    settlement: r.settlement ? parseJson<Record<string, unknown>>(r.settlement) : null,
    openedBlock: Number(r.opened_block),
    openedAt: Number(r.opened_at),
    updatedAt: Number(r.updated_at),
    contractAddress: r.contract_address ?? null,
  };
}
