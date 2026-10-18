import { describe, expect, it } from "vitest";
import { availableActions, previewSplit, rolesOf, toDealView, yourMove, nextDeadline, type DealView, type Ctx } from "../src/lib/deal";
import { formatAmount, parseAmount, fmtCountdown, shortAddr } from "../src/lib/format";
import { decodeError } from "../src/lib/errors";

const EX = "0x1111111111111111111111111111111111111111";
const IM = "0x2222222222222222222222222222222222222222";
const AR = "0x3333333333333333333333333333333333333333";
const OT = "0x4444444444444444444444444444444444444444";
const NOW = 1_700_000_000;

const mk = (over: Partial<DealView> = {}): DealView => ({
  id: `0x${"ab".repeat(32)}`, exporter: EX, importer: IM, arbiter: AR, amount: 100_000n,
  exportDeadline: NOW + 86400, disputeWindow: 3600, feeBps: 100, status: "Unfunded",
  shippedAt: 0, disputedAt: 0, evidenceHash: null, ...over,
});
const keys = (d: DealView, who: string, ctx: Ctx = { now: NOW }) => availableActions(d, who, ctx).filter((a) => a.enabled).map((a) => a.key);

describe("roles", () => {
  it("is case-insensitive and supports no role", () => {
    expect(rolesOf(mk(), EX.toUpperCase().replace("0X", "0x"))).toEqual(["exporter"]);
    expect(rolesOf(mk(), OT)).toEqual([]);
    expect(rolesOf(mk(), undefined)).toEqual([]);
  });
});

describe("availableActions mirrors the contract", () => {
  it("Unfunded: importer must allow spending, then fund; either party can cancel", () => {
    expect(keys(mk(), IM, { now: NOW, allowance: 0n, balance: 1_000_000n })).toEqual(["approveSpend", "cancel"]);
    expect(keys(mk(), IM, { now: NOW, allowance: 100_000n, balance: 1_000_000n })).toEqual(["fund", "cancel"]);
    expect(keys(mk(), EX)).toEqual(["cancel"]);
    expect(keys(mk(), OT)).toEqual([]);
  });
  it("Unfunded: blocks funding after the deadline or with too little balance, with a reason", () => {
    const late = availableActions(mk({ exportDeadline: NOW - 1 }), IM, { now: NOW, allowance: 1n << 200n, balance: 1n << 100n });
    expect(late.find((a) => a.key === "fund")).toMatchObject({ enabled: false });
    expect(late.find((a) => a.key === "fund")?.reason).toMatch(/ship-by date has passed/);
    const poor = availableActions(mk(), IM, { now: NOW, allowance: 1n << 200n, balance: 5n });
    expect(poor.find((a) => a.key === "fund")?.reason).toMatch(/balance/);
  });
  it("Funded: exporter ships before the deadline; importer can only refund after it", () => {
    const d = mk({ status: "Funded" });
    expect(keys(d, EX)).toEqual(["markShipped"]);
    expect(keys(d, IM)).toEqual([]);
    expect(keys(d, IM, { now: NOW + 86401 })).toEqual(["reclaim"]);
    expect(keys(d, EX, { now: NOW + 86401 })).toEqual([]); // too late to ship
  });
  it("Shipped: importer approves/disputes in window; anyone can release after it", () => {
    const d = mk({ status: "Shipped", shippedAt: NOW });
    expect(keys(d, IM)).toEqual(["approveGoods", "dispute"]);
    expect(keys(d, EX)).toEqual(["dispute"]);
    expect(keys(d, OT)).toEqual([]);
    expect(keys(d, OT, { now: NOW + 3601 })).toEqual(["claim"]);
    expect(keys(d, IM, { now: NOW + 3601 })).toEqual(["approveGoods", "claim"]); // dispute closed
    expect(keys(d, IM, { now: NOW + 3600 })).toContain("dispute"); // boundary inclusive, like the contract
  });
  it("Disputed: only the arbiter rules in time; anyone settles 50/50 after", () => {
    const d = mk({ status: "Disputed", shippedAt: NOW - 100, disputedAt: NOW });
    expect(keys(d, AR)).toEqual(["resolve"]);
    expect(keys(d, EX)).toEqual([]);
    expect(keys(d, OT, { now: NOW + 3601 })).toEqual(["resolveTimeout"]);
    expect(keys(d, AR, { now: NOW + 3601 })).toEqual(["resolveTimeout"]);
  });
  it("terminal states offer nothing", () => {
    for (const s of ["Released", "Reclaimed", "Resolved", "Cancelled"] as const) {
      expect(keys(mk({ status: s }), EX)).toEqual([]);
      expect(keys(mk({ status: s }), IM)).toEqual([]);
    }
  });
});

describe("yourMove", () => {
  it("picks the one thing this wallet should do", () => {
    expect(yourMove(mk({ status: "Funded" }), EX, { now: NOW })?.key).toBe("markShipped");
    expect(yourMove(mk({ status: "Shipped", shippedAt: NOW }), IM, { now: NOW })?.key).toBe("approveGoods");
    expect(yourMove(mk({ status: "Disputed", disputedAt: NOW }), AR, { now: NOW })?.key).toBe("resolve");
    expect(yourMove(mk({ status: "Funded" }), IM, { now: NOW })).toBeNull();
  });
  it("does not nag strangers with 'anyone' actions", () => {
    expect(yourMove(mk({ status: "Shipped", shippedAt: NOW - 9999 }), OT, { now: NOW })).toBeNull();
    expect(yourMove(mk({ status: "Shipped", shippedAt: NOW - 9999 }), EX, { now: NOW })?.key).toBe("claim");
  });
});

describe("previewSplit matches the contract's integer math", () => {
  it("splits and charges the fee only on the exporter's share", () => {
    expect(previewSplit(100_000n, 3000, 100)).toEqual({ toImporter: 30_000n, toExporter: 69_300n, fee: 700n });
    expect(previewSplit(100_000n, 10_000, 100)).toEqual({ toImporter: 100_000n, toExporter: 0n, fee: 0n });
    expect(previewSplit(100_000n, 0, 100)).toEqual({ toImporter: 0n, toExporter: 99_000n, fee: 1_000n });
  });
  it("never creates or loses a unit", () => {
    for (const amt of [1n, 7n, 12_345n, 99_999_999n]) for (const bps of [0, 1, 3333, 5000, 9999, 10_000]) {
      const p = previewSplit(amt, bps, 300);
      expect(p.toImporter + p.toExporter + p.fee).toBe(amt);
    }
  });
});

describe("nextDeadline + toDealView", () => {
  it("labels the active clock", () => {
    expect(nextDeadline(mk({ status: "Funded" }), NOW)?.label).toBe("Ship by");
    expect(nextDeadline(mk({ status: "Shipped", shippedAt: NOW }), NOW)?.at).toBe(NOW + 3600);
    expect(nextDeadline(mk({ status: "Released" }), NOW)).toBeNull();
  });
  it("normalises chain tuples and treats a zero evidence hash as none", () => {
    const v = toDealView(`0x${"01".repeat(32)}`, {
      exporter: EX.toUpperCase().replace("0X", "0x"), importer: IM, arbiter: AR, amount: 5n, exportDeadline: 10n, disputeWindow: 60n,
      feeBps: 100, status: 3, shippedAt: 7n, disputedAt: 0n, evidenceHash: `0x${"00".repeat(32)}`,
    });
    expect(v).toMatchObject({ status: "Shipped", amount: 5n, evidenceHash: null, exporter: EX });
  });
});

describe("format", () => {
  it("formats 2-decimal amounts", () => {
    expect(formatAmount(123_456_78n, 2)).toBe("123,456.78");
    expect(formatAmount(5n, 2)).toBe("0.05");
    expect(formatAmount(100n, 2)).toBe("1.00");
    expect(formatAmount(0n, 2)).toBe("0.00");
  });
  it("parses user input strictly", () => {
    expect(parseAmount("1,250.5", 2)).toBe(125_050n);
    expect(parseAmount("100", 2)).toBe(10_000n);
    expect(parseAmount("0.001", 2)).toBeNull(); // too precise
    expect(parseAmount("-5", 2)).toBeNull();
    expect(parseAmount("abc", 2)).toBeNull();
    expect(parseAmount("", 2)).toBeNull();
    expect(parseAmount("1e5", 2)).toBeNull();
  });
  it("countdowns and addresses", () => {
    expect(fmtCountdown(0)).toBe("now");
    expect(fmtCountdown(65)).toBe("1m 05s");
    expect(fmtCountdown(3 * 3600 + 120)).toBe("3h 2m");
    expect(fmtCountdown(2 * 86400 + 3600)).toBe("2d 1h");
    expect(shortAddr("0x1234567890abcdef1234567890abcdef12345678")).toBe("0x1234…5678");
  });
});

describe("decodeError", () => {
  it("maps wallet rejections, gas, and custom errors to plain language", () => {
    expect(decodeError({ name: "UserRejectedRequestError", message: "x" })).toMatch(/declined/);
    expect(decodeError({ code: 4001, message: "x" })).toMatch(/declined/);
    expect(decodeError({ message: "insufficient funds for gas * price + value" })).toMatch(/gas/);
    expect(decodeError({ shortMessage: "reverted", cause: { data: { errorName: "TooEarly" } } })).toMatch(/too early/i);
    expect(decodeError({ message: 'The contract function "fund" reverted with the following custom error: NotAuthorized()' })).toMatch(/isn't allowed/);
    expect(decodeError({ message: "HTTP request failed" })).toMatch(/reach the network/);
    expect(decodeError("weird")).toMatch(/nothing was sent/);
  });
});
