import { describe, expect, it } from "vitest";
import { selectArbiter, type ArbiterCandidate } from "../src/arbiter-selection.js";

const address = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const candidate = (n: number, overrides: Partial<ArbiterCandidate> = {}): ArbiterCandidate => ({
  wallet: address(n), verified: true, active: true, available: true,
  capacityUsed: 0, capacityLimit: 5, expertise: ["electronics"], conflicts: [], ...overrides,
});

describe("neutral arbiter eligibility and VRF mapping", () => {
  it("excludes parties and unverified, unavailable, conflicted or full arbiters", () => {
    const candidates = [
      candidate(1), candidate(2, { verified: false }), candidate(3, { available: false }),
      candidate(4, { capacityUsed: 5 }), candidate(5, { conflicts: [address(9)] }),
      candidate(6), candidate(9),
    ];
    const selected = selectArbiter({ exporter: address(1), importer: address(9), candidates, randomWord: 0n });
    expect(selected?.wallet).toBe(address(6));
  });

  it("requires every requested expertise category", () => {
    const result = selectArbiter({ exporter: address(1), importer: address(2), candidates: [candidate(3)], requiredExpertise: ["electronics", "food"], randomWord: 0n });
    expect(result).toBeNull();
  });

  it("sorts eligible wallets before mapping the VRF word", () => {
    const result = selectArbiter({ exporter: address(1), importer: address(2), candidates: [candidate(9), candidate(3)], randomWord: 0n });
    expect(result?.wallet).toBe(address(3));
  });

  it("returns no selection for an empty pool or rejection-sampling overflow", () => {
    expect(selectArbiter({ exporter: address(1), importer: address(2), candidates: [], randomWord: 0n })).toBeNull();
    const max = (1n << 256n) - 1n;
    expect(selectArbiter({ exporter: address(1), importer: address(2), candidates: [candidate(3), candidate(4), candidate(5)], randomWord: max })).toBeNull();
  });

  it("rejects values outside uint256", () => {
    expect(() => selectArbiter({ exporter: address(1), importer: address(2), candidates: [], randomWord: 1n << 256n })).toThrow(/uint256/);
  });
});
