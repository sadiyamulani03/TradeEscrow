"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isAddress } from "viem";
import { useAccount, usePublicClient, useWriteContract } from "wagmi";
import { CHAIN_ID, IDENTITY_ARBITER_REGISTRY } from "@/lib/chain";
import { identityArbiterRegistryAbi } from "@/lib/identity-registry-abi";

export function IdentityReviewerAdmin() {
  const { address, chainId } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync, isPending } = useWriteContract();
  const queryClient = useQueryClient();
  const [reviewerWallet, setReviewerWallet] = useState("");
  const [enabled, setEnabled] = useState(true);
  const registry = IDENTITY_ARBITER_REGISTRY;

  const owner = useQuery({
    queryKey: ["identity-registry-owner", registry],
    enabled: !!registry && !!publicClient,
    retry: false,
    queryFn: () => publicClient!.readContract({
      address: registry!,
      abi: identityArbiterRegistryAbi,
      functionName: "owner",
    }),
  });

  const reviewerStatus = useQuery({
    queryKey: ["identity-registry-reviewer-status", reviewerWallet, registry],
    enabled: !!registry && !!publicClient && isAddress(reviewerWallet),
    retry: false,
    queryFn: () => publicClient!.readContract({
      address: registry!,
      abi: identityArbiterRegistryAbi,
      functionName: "reviewers",
      args: [reviewerWallet as `0x${string}`],
    }),
  });

  const save = useMutation({
    mutationFn: async () => {
      if (!registry || !publicClient || !address || chainId !== CHAIN_ID
        || !owner.data || owner.data.toLowerCase() !== address.toLowerCase() || !isAddress(reviewerWallet)) {
        throw new Error("Only the registry owner can update reviewers. Check the connected wallet and address.");
      }
      const hash = await writeContractAsync({
        address: registry,
        abi: identityArbiterRegistryAbi,
        functionName: "setReviewer",
        args: [reviewerWallet as `0x${string}`, enabled],
      });
      await publicClient.waitForTransactionReceipt({ hash });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["identity-registry-reviewer-status"] });
    },
  });

  if (!registry || !address || !owner.data || owner.data.toLowerCase() !== address.toLowerCase()) return null;

  return <section className="card glass space-y-4 p-5">
    <div>
      <h2 className="heading text-xl">On-chain reviewer administration</h2>
      <p className="mt-1 text-sm text-steel">The registry owner controls the on-chain reviewer allowlist. Every reviewer wallet must also be included in the backend's IDENTITY_REVIEWER_WALLETS setting on Render.</p>
    </div>
    <label className="block text-sm">Reviewer wallet
      <input className="field mt-1" value={reviewerWallet} onChange={(event) => setReviewerWallet(event.target.value)} placeholder="0x…" />
    </label>
    {reviewerStatus.data !== undefined && <p className="text-xs text-steel">Current on-chain status: {reviewerStatus.data ? "Reviewer enabled" : "Not a reviewer"}</p>}
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} /> Enable reviewer</label>
    <button className="btn btn-primary" disabled={!isAddress(reviewerWallet) || isPending || save.isPending || chainId !== CHAIN_ID} onClick={() => save.mutate()}>
      {isPending || save.isPending ? "Confirm reviewer update…" : "Update reviewer allowlist"}
    </button>
    {reviewerStatus.isError && <p role="alert" className="text-xs text-port">{reviewerStatus.error.message}</p>}
    {save.isError && <p role="alert" className="text-xs text-port">{save.error.message}</p>}
    {save.isSuccess && <p role="status" className="text-xs text-steel">On-chain reviewer update confirmed.</p>}
    {chainId !== undefined && chainId !== CHAIN_ID && <p className="text-xs text-port">Switch your wallet to chain {CHAIN_ID} before updating reviewers.</p>}
  </section>;
}
