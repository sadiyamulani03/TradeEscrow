"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isAddress } from "viem";
import { useAccount, usePublicClient, useWriteContract } from "wagmi";
import { CHAIN_ID, IDENTITY_ARBITER_REGISTRY } from "@/lib/chain";
import { identityArbiterRegistryAbi } from "@/lib/identity-registry-abi";

export function ArbiterConflictManager() {
  const { address, chainId } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync, isPending } = useWriteContract();
  const queryClient = useQueryClient();
  const [arbiter, setArbiter] = useState("");
  const [party, setParty] = useState("");
  const [conflicted, setConflicted] = useState(true);
  const registry = IDENTITY_ARBITER_REGISTRY;

  const reviewer = useQuery({
    queryKey: ["identity-registry-reviewer", address, registry],
    enabled: !!address && !!registry && !!publicClient,
    retry: false,
    queryFn: () => publicClient!.readContract({
      address: registry!,
      abi: identityArbiterRegistryAbi,
      functionName: "reviewers",
      args: [address!],
    }),
  });

  const current = useQuery({
    queryKey: ["identity-registry-conflict", arbiter, party, registry],
    enabled: !!registry && !!publicClient && isAddress(arbiter) && isAddress(party),
    retry: false,
    queryFn: async () => {
      const partyDid = await publicClient!.readContract({
        address: registry!, abi: identityArbiterRegistryAbi, functionName: "walletDid", args: [party as `0x${string}`],
      });
      if (partyDid === `0x${"0".repeat(64)}`) return false;
      return publicClient!.readContract({
        address: registry!, abi: identityArbiterRegistryAbi, functionName: "identityConflicts",
        args: [arbiter as `0x${string}`, partyDid],
      });
    },
  });

  const save = useMutation({
    mutationFn: async () => {
      if (!registry || !publicClient || !address || chainId !== CHAIN_ID || !reviewer.data
        || !isAddress(arbiter) || !isAddress(party) || arbiter.toLowerCase() === party.toLowerCase()) {
        throw new Error("An on-chain reviewer must enter two different valid wallets on the configured chain.");
      }
      const hash = await writeContractAsync({
        address: registry,
        abi: identityArbiterRegistryAbi,
        functionName: "setConflict",
        args: [arbiter as `0x${string}`, party as `0x${string}`, conflicted],
      });
      await publicClient.waitForTransactionReceipt({ hash });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["identity-registry-conflict"] });
    },
  });

  if (!registry || !address || reviewer.data !== true) return null;

  return <section className="card glass space-y-4 p-5">
    <div>
      <h2 className="heading text-xl">Arbiter conflict controls</h2>
      <p className="mt-1 text-sm text-steel">On-chain reviewers can mark an arbiter as conflicted with an exporter or importer. The VRF selector automatically excludes conflicted candidates.</p>
    </div>
    <label className="block text-sm">Arbiter wallet
      <input className="field mt-1" value={arbiter} onChange={(event) => setArbiter(event.target.value)} placeholder="0x…" />
    </label>
    <label className="block text-sm">Party wallet
      <input className="field mt-1" value={party} onChange={(event) => setParty(event.target.value)} placeholder="0x…" />
    </label>
    {current.data !== undefined && <p className="text-xs text-steel">Current conflict status: {current.data ? "Conflict recorded" : "No conflict recorded"}</p>}
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={conflicted} onChange={(event) => setConflicted(event.target.checked)} /> Mark as conflicted (uncheck to clear)</label>
    <button className="btn btn-primary" disabled={!isAddress(arbiter) || !isAddress(party) || arbiter.toLowerCase() === party.toLowerCase() || isPending || save.isPending || chainId !== CHAIN_ID} onClick={() => save.mutate()}>
      {isPending || save.isPending ? "Confirm conflict update…" : "Save conflict status on-chain"}
    </button>
    {reviewer.isError && <p role="alert" className="text-xs text-port">{reviewer.error.message}</p>}
    {current.isError && <p role="alert" className="text-xs text-port">{current.error.message}</p>}
    {save.isError && <p role="alert" className="text-xs text-port">{save.error.message}</p>}
    {save.isSuccess && <p role="status" className="text-xs text-steel">Conflict status transaction confirmed.</p>}
    {chainId !== undefined && chainId !== CHAIN_ID && <p className="text-xs text-port">Switch your wallet to chain {CHAIN_ID} before updating conflicts.</p>}
  </section>;
}
