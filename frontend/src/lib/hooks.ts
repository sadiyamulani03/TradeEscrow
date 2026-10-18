"use client";

import { useEffect, useRef, useState } from "react";
import { useAccount, usePublicClient, useReadContract, useReadContracts, useWriteContract } from "wagmi";
import { useQueryClient } from "@tanstack/react-query";
import { zeroAddress, type Abi, type Hex, type TransactionReceipt } from "viem";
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

import { getGoogleProfile, type GoogleProfile } from "./web3auth";

/** Best-effort Google profile for the connected wallet, when it was created via Google sign-in. */
export function useGoogleProfile(connectorId: string | undefined): GoogleProfile | null {
  const [profile, setProfile] = useState<GoogleProfile | null>(null);
  useEffect(() => {
    let live = true;
    if (connectorId !== "web3auth-google") { setProfile(null); return; }
    void getGoogleProfile().then((p) => { if (live) setProfile(p); });
    return () => { live = false; };
  }, [connectorId]);
  return profile;
}

export function useFeeBps(): number {
  const r = useReadContract({ address: ESCROW ?? zeroAddress, abi: escrowAbi, functionName: "feeBps", query: { enabled: DEPLOYED } });
  return r.data !== undefined ? Number(r.data) : 100;
}

export type TxPhase = "idle" | "wallet" | "confirming" | "done" | "error";

/** Send a transaction, wait for it, and report each stage in plain language. */
export function useTx() {
  const { writeContractAsync } = useWriteContract();
  const publicClient = usePublicClient({ chainId: CHAIN.id });
  const qc = useQueryClient();
  const toast = useToast();
  const [phase, setPhase] = useState<TxPhase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [hash, setHash] = useState<Hex | null>(null);

  async function run(
    label: string,
    req: { address: `0x${string}`; abi: Abi; functionName: string; args?: readonly unknown[] },
  ): Promise<TransactionReceipt | null> {
    setPhase("wallet"); setError(null); setHash(null);
    try {
      const h = await writeContractAsync({ ...req, chainId: CHAIN.id } as never);
      setHash(h); setPhase("confirming");
      const receipt = await publicClient!.waitForTransactionReceipt({ hash: h });
      if (receipt.status !== "success") throw new Error("The transaction was included but reverted.");
      setPhase("done");
      toast.push({ kind: "ok", text: `${label}: confirmed.`, href: explorerTx(h) });
      await qc.invalidateQueries();
      return receipt;
    } catch (e) {
      const msg = decodeError(e);
      setPhase("error"); setError(msg);
      toast.push({ kind: "error", text: `${label}: ${msg}` });
      return null;
    }
  }
  const reset = () => { setPhase("idle"); setError(null); setHash(null); };
  return { run, phase, error, hash, busy: phase === "wallet" || phase === "confirming", reset };
}
