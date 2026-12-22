"use client";

import { useEffect, useRef, useState } from "react";
import { useAccount, usePublicClient, useReadContract, useReadContracts, useWriteContract } from "wagmi";
import { useQueryClient } from "@tanstack/react-query";
import { parseGwei, zeroAddress, type Abi, type Hex, type TransactionReceipt } from "viem";
import escrowAbiJson from "./abi/TradeEscrow.json";
import tokenAbiJson from "./abi/MockDDSC.json";
import { CHAIN, DEPLOYED, ESCROW, TOKEN, explorerTx } from "./chain";
import { decodeError } from "./errors";
import { useToast } from "@/components/Toast";

export const escrowAbi = escrowAbiJson as Abi;
export const tokenAbi = tokenAbiJson as Abi;

/** Current unix time in seconds, ticking. Starts at 0 until mounted to avoid SSR/hydration mismatch. */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Math.floor(Date.now() / 1000));
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export function useMounted(): boolean {
  const [m, setM] = useState(false);
  useEffect(() => setM(true), []);
  return m;
}

/** True once, right after a value changes (not on first render). Used to play the stamp animation on a real status change. */
export function useChanged<T>(value: T): boolean {
  const prev = useRef<T | undefined>(undefined);
  const [changed, setChanged] = useState(false);
  useEffect(() => {
    if (prev.current !== undefined && prev.current !== value) setChanged(true);
    prev.current = value;
  }, [value]);
  return changed;
}

export function useTokenInfo() {
  const { address } = useAccount();
  const r = useReadContracts({
    contracts: [
      { address: TOKEN ?? zeroAddress, abi: tokenAbi, functionName: "decimals" },
      { address: TOKEN ?? zeroAddress, abi: tokenAbi, functionName: "balanceOf", args: [address ?? zeroAddress] },
      { address: TOKEN ?? zeroAddress, abi: tokenAbi, functionName: "allowance", args: [address ?? zeroAddress, ESCROW ?? zeroAddress] },
    ],
    query: { enabled: DEPLOYED, refetchInterval: 5000 },
  });
  const [d, b, a] = r.data ?? [];
  return {
    decimals: d?.status === "success" ? Number(d.result) : 2,
    symbol: "mDDSC",
    balance: address && b?.status === "success" ? (b.result as bigint) : undefined,
    allowance: address && a?.status === "success" ? (a.result as bigint) : undefined,
  };
}

export function useFeeBps(): number {
  const r = useReadContract({ address: ESCROW ?? zeroAddress, abi: escrowAbi, functionName: "feeBps", query: { enabled: DEPLOYED } });
  return r.data !== undefined ? Number(r.data) : 100;
}

export type TxPhase =
  | "idle"
  | "preparing"
  | "awaiting_wallet"
  | "submitted"
  | "confirming"
  | "confirmed"
  | "reverted"
  | "replaced"
  | "cancelled"
  | "error";

export interface TxError {
  message: string;
  type: "user_rejection" | "insufficient_balance" | "insufficient_gas" | "wrong_network" | "rpc_timeout" | "receipt_failed" | "unknown";
}

/** Send a transaction, wait for it, and report each stage in plain language. */
export function useTx() {
  const { writeContractAsync } = useWriteContract();
  const publicClient = usePublicClient({ chainId: CHAIN.id });
  const { address } = useAccount();
  const qc = useQueryClient();
  const toast = useToast();
  const [phase, setPhase] = useState<TxPhase>("idle");
  const [error, setError] = useState<TxError | null>(null);
  const [hash, setHash] = useState<`0x${string}` | null>(null);
  const [confirmations, setConfirmations] = useState(0);
  const confirmationTarget = 1;

  /**
   * Polygon Amoy public RPCs may enforce a minimum 25 Gwei priority fee.
   * Keep a 30 Gwei floor to avoid submitting transactions that are rejected
   * before they reach the mempool. Derive maxFeePerGas from the live base fee.
   */
  async function getFeeOverrides() {
    if (CHAIN.id !== 80002 || !publicClient) return {};

    const [estimate, block] = await Promise.all([
      publicClient.estimateFeesPerGas({ type: "eip1559" }).catch(() => null),
      publicClient.getBlock({ blockTag: "latest" }),
    ]);

    const minimumPriorityFee = parseGwei("30");
    const estimatedPriorityFee = estimate?.maxPriorityFeePerGas ?? 0n;
    const maxPriorityFeePerGas =
      estimatedPriorityFee > minimumPriorityFee
        ? estimatedPriorityFee
        : minimumPriorityFee;

    // EIP-1559 max fee must cover the priority fee plus a buffer for base-fee
    // movement while the transaction is pending.
    const baseFeePerGas = block.baseFeePerGas ?? parseGwei("30");
    const minimumMaxFee = baseFeePerGas * 2n + maxPriorityFeePerGas;
    const estimatedMaxFee = estimate?.maxFeePerGas ?? 0n;
    const maxFeePerGas =
      estimatedMaxFee > minimumMaxFee ? estimatedMaxFee : minimumMaxFee;

    return { maxPriorityFeePerGas, maxFeePerGas };
  }

  const statusMessage = (): string => {
    switch (phase) {
      case "idle": return "Ready";
      case "preparing": return "Preparing transaction…";
      case "awaiting_wallet": return "Confirm in your wallet…";
      case "submitted": return "Transaction submitted, waiting for confirmation…";
      case "confirming": return `Confirming (${confirmations}/${confirmationTarget})…`;
      case "confirmed": return "Confirmed on-chain.";
      case "reverted": return "Transaction reverted on-chain.";
      case "replaced": return "Transaction replaced by a newer one.";
      case "cancelled": return "Transaction cancelled.";
      case "error": return error?.message ?? "Transaction failed.";
    }
  };

  const busy = phase === "preparing" || phase === "awaiting_wallet" || phase === "submitted" || phase === "confirming";

  function classifyError(e: unknown): TxError {
    const msg = decodeError(e);
    const lower = msg.toLowerCase();
    if (lower.includes("user rejected") || lower.includes("rejected") || lower.includes("denied")) {
      return { message: "Transaction rejected by your wallet.", type: "user_rejection" };
    }
    if (lower.includes("insufficient balance") || lower.includes("insufficient funds")) {
      return { message: "Insufficient balance for this transaction.", type: "insufficient_balance" };
    }
    if (
      lower.includes("gas tip cap") ||
      lower.includes("gas price below minimum") ||
      lower.includes("priority fee") && lower.includes("minimum")
    ) {
      return {
        message: "Amoy rejected the transaction fee. The app will use a higher priority fee on the next attempt.",
        type: "insufficient_gas",
      };
    }
    if (lower.includes("gas") && (lower.includes("insufficient") || lower.includes("max"))) {
      return { message: "Insufficient gas for this transaction.", type: "insufficient_gas" };
    }
    if (lower.includes("wrong chain") || lower.includes("chain") || lower.includes("network")) {
      return { message: "Wrong network. Switch to Polygon Amoy.", type: "wrong_network" };
    }
    if (lower.includes("timeout") || lower.includes("rpc") || lower.includes("network")) {
      return { message: "RPC request timed out. Please try again.", type: "rpc_timeout" };
    }
    return { message: msg, type: "unknown" };
  }

  async function run(
    label: string,
    req: { address: `0x${string}`; abi: Abi; functionName: string; args?: readonly unknown[] },
  ): Promise<TransactionReceipt | null> {
    setPhase("preparing"); setError(null); setHash(null); setConfirmations(0);
    try {
      setPhase("awaiting_wallet");
      const feeOverrides = await getFeeOverrides();
      const h = await writeContractAsync({ ...req, ...feeOverrides, chainId: CHAIN.id } as never);
      setHash(h); setPhase("submitted");

      const receipt = await publicClient!.waitForTransactionReceipt({ hash: h });
      setPhase("confirming"); setConfirmations(1);

      if (receipt.status !== "success") {
        setPhase("reverted");
        const err: TxError = { message: "The transaction was included but reverted on-chain.", type: "receipt_failed" };
        setError(err);
        toast.push({ kind: "error", text: `${label}: ${err.message}` });
        return null;
      }

      setPhase("confirmed");
      toast.push({ kind: "ok", text: `${label}: confirmed.`, href: explorerTx(h) });
      await qc.invalidateQueries();
      return receipt;
    } catch (e) {
      const err = classifyError(e);
      setPhase("error"); setError(err);
      toast.push({ kind: "error", text: `${label}: ${err.message}` });
      return null;
    }
  }
  const reset = () => { setPhase("idle"); setError(null); setHash(null); setConfirmations(0); };
  return { run, phase, error, hash, confirmations, confirmationTarget, busy, statusMessage: statusMessage(), reset };
}
