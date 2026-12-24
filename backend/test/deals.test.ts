import { describe, expect, it } from "vitest";
import { serializeDeal, toOnChainDealView, type DealRow } from "../src/deals.js";

describe("deal source contract compatibility", () => {
  it("preserves the source escrow address in API serialization", () => {
    const row: DealRow = {
      id: `0x${"1".repeat(64)}`,
      exporter: `0x${"2".repeat(40)}`,
      importer: `0x${"3".repeat(40)}`,
      arbiter: `0x${"4".repeat(40)}`,
      amount: "10000",
      export_deadline: 1_900_000_000,
      dispute_window: 86_400,
      fee_bps: 100,
      status: "Unfunded",
      shipped_at: null,
      disputed_at: null,
      evidence_hash: null,
      settlement: null,
      opened_block: 100,
      opened_at: 1_800_000_000,
      updated_block: 100,
      updated_at: 1_800_000_000,
      contract_address: `0x${"5".repeat(40)}`,
    };

    expect(serializeDeal(row).contractAddress).toBe(row.contract_address);
  });

  it("marks an on-chain fallback deal without an indexed source address", () => {
    const view = toOnChainDealView(`0x${"1".repeat(64)}`, {
      exporter: `0x${"2".repeat(40)}`,
      amount: 10000n,
      importer: `0x${"3".repeat(40)}`,
      exportDeadline: 1_900_000_000n,
      disputeWindow: 86_400n,
      status: 1,
      arbiter: `0x${"4".repeat(40)}`,
      shippedAt: 0n,
      disputedAt: 0n,
      feeBps: 100,
      evidenceHash: `0x${"0".repeat(64)}`,
    });
    expect(view.contract_address).toBeNull();
  });
});
