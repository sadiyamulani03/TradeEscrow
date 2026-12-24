"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isAddress, keccak256, toBytes, zeroAddress } from "viem";
import { useAccount, usePublicClient, useWriteContract } from "wagmi";
import { api, ApiError } from "@/lib/api";
import { CHAIN_ID, IDENTITY_ARBITER_REGISTRY } from "@/lib/chain";
import { identityArbiterRegistryAbi } from "@/lib/identity-registry-abi";

type RegistryEntry = {
  did: string;
  wallet: `0x${string}`;
  role: "importer" | "exporter" | "arbiter";
  expiresAt: number;
  proofHash: `0x${string}`;
};
type RegistryState = RegistryEntry & {
  didHash: `0x${string}`;
  controller: `0x${string}`;
  synced: boolean;
  state: "register" | "role" | "synced" | "unauthorized" | "blocked";
  onchainStatus?: number;
};

export function IdentityRegistrySync() {
  const { address, chainId } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync, isPending } = useWriteContract();
  const queryClient = useQueryClient();
  const registry = IDENTITY_ARBITER_REGISTRY;
  const [targetWallet, setTargetWallet] = useState("");

  const queue = useQuery({
    queryKey: ["identity-registry-approved", address],
    enabled: !!address && !!registry,
    retry: false,
    queryFn: () => api<{ entries: RegistryEntry[] }>("/api/identity/registry/approved"),
  });

  const walletLink = useQuery({
    queryKey: ["identity-registry-wallet-link", address, registry],
    enabled: !!address && !!registry && !!publicClient,
    retry: false,
    queryFn: async () => {
      const [didHash, pendingDidHash] = await Promise.all([
        publicClient!.readContract({ address: registry!, abi: identityArbiterRegistryAbi, functionName: "walletDid", args: [address!] }),
        publicClient!.readContract({ address: registry!, abi: identityArbiterRegistryAbi, functionName: "pendingWalletDid", args: [address!] }),
      ]);
      return { didHash, pendingDidHash };
    },
  });

  const requestWalletLink = useMutation({
    mutationFn: async () => {
      if (!registry || !publicClient || !address || chainId !== CHAIN_ID || !isAddress(targetWallet)) {
        throw new Error("Enter a valid destination wallet and connect the registered wallet on the configured chain.");
      }
      const hash = await writeContractAsync({
        address: registry,
        abi: identityArbiterRegistryAbi,
        functionName: "requestWalletLink",
        args: [targetWallet as `0x${string}`],
      });
      await publicClient.waitForTransactionReceipt({ hash });
    },
    onSuccess: async () => {
      setTargetWallet("");
      await queryClient.invalidateQueries({ queryKey: ["identity-registry-wallet-link"] });
    },
  });

  const acceptWalletLink = useMutation({
    mutationFn: async () => {
      if (!registry || !publicClient || !address || chainId !== CHAIN_ID) {
        throw new Error("Connect the destination wallet on the configured chain.");
      }
      const hash = await writeContractAsync({
        address: registry,
        abi: identityArbiterRegistryAbi,
        functionName: "acceptWalletLink",
      });
      await publicClient.waitForTransactionReceipt({ hash });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["identity-registry-wallet-link"] });
    },
  });

  const states = useQuery({
    queryKey: ["identity-registry-chain-state", address, registry, queue.data?.entries],
    enabled: !!address && !!registry && !!publicClient && !!queue.data,
    retry: false,
    queryFn: async (): Promise<RegistryState[]> => {
      const entries = queue.data?.entries ?? [];
      const reviewer = await publicClient!.readContract({
        address: registry!,
        abi: identityArbiterRegistryAbi,
        functionName: "reviewers",
        args: [address!],
      });
      return Promise.all(entries.map(async (entry) => {
        const didHash = keccak256(toBytes(entry.did));
        const controller = await publicClient!.readContract({
          address: registry!,
          abi: identityArbiterRegistryAbi,
          functionName: "didController",
          args: [didHash],
        });
        if (!reviewer) {
          return { ...entry, didHash, controller, synced: false, state: "unauthorized" as const };
        }
        if (controller === zeroAddress) {
          return { ...entry, didHash, controller, synced: false, state: "register" as const };
        }
        const roleHash = keccak256(toBytes(entry.role));
        const credential = await publicClient!.readContract({
          address: registry!,
          abi: identityArbiterRegistryAbi,
          functionName: "roleCredentials",
          args: [didHash, roleHash],
        });
        const [status, proofHash, expiresAt] = credential as readonly [number, `0x${string}`, number];
        const onchainStatus = Number(status);
        const synced = onchainStatus === 2
          && proofHash.toLowerCase() === entry.proofHash.toLowerCase()
          && Number(expiresAt) === entry.expiresAt;
        const blocked = [3, 4, 5].includes(onchainStatus);
        return { ...entry, didHash, controller, synced, onchainStatus, state: synced ? "synced" as const : blocked ? "blocked" as const : "role" as const };
      }));
    },
  });

  const sync = useMutation({
    mutationFn: async (entry: RegistryState) => {
      if (!registry || !publicClient || !address || chainId !== CHAIN_ID) {
        throw new Error("Connect the authorized reviewer wallet to the configured chain.");
      }
      // Re-read immediately before writing: multiple roles for one DID can be queued
      // at once, and another reviewer action may have registered the DID since render.
      let controller = await publicClient.readContract({
        address: registry,
        abi: identityArbiterRegistryAbi,
        functionName: "didController",
        args: [entry.didHash],
      });
      if (controller === zeroAddress) {
        const registerHash = await writeContractAsync({
          address: registry,
          abi: identityArbiterRegistryAbi,
          functionName: "registerIdentity",
          args: [entry.wallet, entry.didHash],
        });
        await publicClient.waitForTransactionReceipt({ hash: registerHash });
        controller = entry.wallet;
      }
      const roleHash = keccak256(toBytes(entry.role));
      const currentCredential = await publicClient.readContract({
        address: registry,
        abi: identityArbiterRegistryAbi,
        functionName: "roleCredentials",
        args: [entry.didHash, roleHash],
      }) as readonly [number, `0x${string}`, number];
      const currentStatus = Number(currentCredential[0]);
      if ([3, 4, 5].includes(currentStatus)) {
        throw new Error("This on-chain role was rejected, suspended or revoked. A fresh provider credential and independent off-chain review are required before it can be registered again.");
      }
      if (currentStatus === 2
        && currentCredential[1].toLowerCase() === entry.proofHash.toLowerCase()
        && Number(currentCredential[2]) === entry.expiresAt) return null;
      const roleHashTx = await writeContractAsync({
        address: registry,
        abi: identityArbiterRegistryAbi,
        functionName: "reviewRole",
        args: [controller, roleHash, true, entry.proofHash, entry.expiresAt],
      });
      await publicClient.waitForTransactionReceipt({ hash: roleHashTx });
      return roleHashTx;
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["identity-registry-approved"] });
      await queryClient.invalidateQueries({ queryKey: ["identity-registry-chain-state"] });
    },
  });

  if (!registry) {
    return <section className="card glass space-y-2 p-5">
      <h2 className="heading text-xl">On-chain identity registry sync</h2>
      <p className="text-sm text-steel">The identity registry address is not configured for this deployment. Registry synchronization is unavailable until the registry is deployed.</p>
    </section>;
  }

  const denied = queue.error instanceof ApiError && queue.error.status === 403;
  return <section className="card glass space-y-4 p-5">
    <div>
      <h2 className="heading text-xl">On-chain identity registry sync</h2>
      <p className="mt-1 text-sm text-steel">Authorized reviewers can publish approved DID and role commitments to the deployed identity registry. The wallet prompts and on-chain transaction are the final authorization; the API never signs or submits transactions for you.</p>
      <p className="mt-2 break-all text-xs text-steel">Registry: {registry}</p>
    </div>
    {denied ? <p className="text-sm text-steel">This wallet is not on the backend reviewer allowlist.</p>
      : queue.isLoading || states.isLoading ? <p className="text-sm text-steel">Loading approved registry entries…</p>
      : queue.isError ? <p role="alert" className="text-sm text-port">{queue.error.message}</p>
      : states.isError ? <p role="alert" className="text-sm text-port">{states.error.message}</p>
      : !states.data?.length ? <p className="text-sm text-steel">No currently approved role credentials are waiting for on-chain registration.</p>
      : <ul className="space-y-3">{states.data.map((entry) => <li key={entry.did + entry.role} className="rounded-card border border-line p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-semibold capitalize">{entry.role}</p>
          <span className="text-xs text-steel">{entry.synced ? "On-chain synchronized" : entry.state === "register" ? "DID not registered" : entry.state === "unauthorized" ? "Wallet not an on-chain reviewer" : entry.state === "blocked" ? `On-chain credential blocked (status ${entry.onchainStatus}); fresh review required` : "Role commitment not synchronized"}</span>
        </div>
        <p className="hash mt-2 break-all text-xs">{entry.did}</p>
        <p className="mt-1 break-all text-xs text-steel">Registry wallet: {entry.wallet} · Expires {new Date(entry.expiresAt * 1000).toLocaleDateString()}</p>
        {!entry.synced && entry.state !== "unauthorized" && entry.state !== "blocked" && <button
          className="btn btn-primary mt-3"
          disabled={isPending || sync.isPending || chainId !== CHAIN_ID}
          onClick={() => sync.mutate(entry)}
        >{isPending || sync.isPending ? "Confirm transaction in wallet…" : entry.state === "register" ? "Register DID and role on-chain" : "Synchronize approved role on-chain"}</button>}
      </li>)}</ul>}
    {chainId !== undefined && chainId !== CHAIN_ID && <p className="text-xs text-port">Switch your wallet to chain {CHAIN_ID} before synchronizing registry records.</p>}
    <div className="space-y-3 rounded-card border border-line p-4">
      <div>
        <h3 className="font-semibold">Link a wallet on-chain</h3>
        <p className="mt-1 text-xs text-steel">The registered wallet requests the link. The destination wallet must connect separately and accept it; both steps are signed by the wallet owner.</p>
      </div>
      {walletLink.isLoading ? <p className="text-xs text-steel">Checking wallet registry status…</p>
        : walletLink.isError ? <p role="alert" className="text-xs text-port">{walletLink.error.message}</p>
        : walletLink.data && walletLink.data.pendingDidHash !== `0x${"0".repeat(64)}` ? <>
          <p className="break-all text-xs text-steel">Pending DID hash: {walletLink.data?.pendingDidHash}</p>
          <button className="btn btn-primary" disabled={isPending || acceptWalletLink.isPending || chainId !== CHAIN_ID} onClick={() => acceptWalletLink.mutate()}>
            {acceptWalletLink.isPending ? "Confirm acceptance in wallet…" : "Accept wallet link"}
          </button>
        </> : walletLink.data && walletLink.data.didHash !== `0x${"0".repeat(64)}` ? <>
          <p className="break-all text-xs text-steel">This wallet is registered to DID hash {walletLink.data?.didHash}.</p>
          <label className="block text-sm">Destination wallet address
            <input className="field mt-1" value={targetWallet} onChange={(event) => setTargetWallet(event.target.value)} placeholder="0x…" />
          </label>
          <button className="btn btn-ghost" disabled={!isAddress(targetWallet) || isPending || requestWalletLink.isPending || chainId !== CHAIN_ID} onClick={() => requestWalletLink.mutate()}>
            {requestWalletLink.isPending ? "Confirm request in wallet…" : "Request wallet link"}
          </button>
        </> : <p className="text-xs text-steel">This wallet has no registered DID. A wallet already registered to a DID must request a link before this wallet can accept it.</p>}
      {requestWalletLink.isError && <p role="alert" className="text-xs text-port">{requestWalletLink.error.message}</p>}
      {acceptWalletLink.isError && <p role="alert" className="text-xs text-port">{acceptWalletLink.error.message}</p>}
    </div>
    {sync.isError && <p role="alert" className="text-sm text-port">{sync.error.message}</p>}
    {sync.isSuccess && <p role="status" className="text-sm text-steel">Registry transaction confirmed. The on-chain state has been refreshed.</p>}
  </section>;
}
