"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { keccak256, toBytes, zeroAddress } from "viem";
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
  state: "register" | "role" | "synced" | "unauthorized";
};

export function IdentityRegistrySync() {
  const { address, chainId } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync, isPending } = useWriteContract();
  const queryClient = useQueryClient();
  const registry = IDENTITY_ARBITER_REGISTRY;

  const queue = useQuery({
    queryKey: ["identity-registry-approved", address],
    enabled: !!address && !!registry,
    retry: false,
    queryFn: () => api<{ entries: RegistryEntry[] }>("/api/identity/registry/approved"),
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
        const [status, proofHash, expiresAt] = credential as readonly [number, `0x${string}`, bigint];
        const synced = Number(status) === 2
          && proofHash.toLowerCase() === entry.proofHash.toLowerCase()
          && expiresAt === BigInt(entry.expiresAt);
        return { ...entry, didHash, controller, synced, state: synced ? "synced" as const : "role" as const };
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
      }) as readonly [number, `0x${string}`, bigint];
      if (Number(currentCredential[0]) === 2
        && currentCredential[1].toLowerCase() === entry.proofHash.toLowerCase()
        && currentCredential[2] === BigInt(entry.expiresAt)) return null;
      const roleHashTx = await writeContractAsync({
        address: registry,
        abi: identityArbiterRegistryAbi,
        functionName: "reviewRole",
        args: [controller, roleHash, true, entry.proofHash, BigInt(entry.expiresAt)],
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
      <p className="text-sm text-steel">The V2 identity registry address is not configured in the frontend. Registry synchronization is unavailable until V2 is deployed.</p>
    </section>;
  }

  const denied = queue.error instanceof ApiError && queue.error.status === 403;
  return <section className="card glass space-y-4 p-5">
    <div>
      <h2 className="heading text-xl">On-chain identity registry sync</h2>
      <p className="mt-1 text-sm text-steel">Authorized reviewers can publish approved DID and role commitments to the deployed V2 registry. The wallet prompts and on-chain transaction are the final authorization; the API never signs or submits transactions for you.</p>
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
          <span className="text-xs text-steel">{entry.synced ? "On-chain synchronized" : entry.state === "register" ? "DID not registered" : entry.state === "unauthorized" ? "Wallet not an on-chain reviewer" : "Role commitment not synchronized"}</span>
        </div>
        <p className="hash mt-2 break-all text-xs">{entry.did}</p>
        <p className="mt-1 break-all text-xs text-steel">Registry wallet: {entry.wallet} · Expires {new Date(entry.expiresAt * 1000).toLocaleDateString()}</p>
        {!entry.synced && entry.state !== "unauthorized" && <button
          className="btn btn-primary mt-3"
          disabled={isPending || sync.isPending || chainId !== CHAIN_ID}
          onClick={() => sync.mutate(entry)}
        >{isPending || sync.isPending ? "Confirm transaction in wallet…" : entry.state === "register" ? "Register DID and role on-chain" : "Synchronize approved role on-chain"}</button>}
      </li>)}</ul>}
    {chainId !== undefined && chainId !== CHAIN_ID && <p className="text-xs text-port">Switch your wallet to chain {CHAIN_ID} before synchronizing registry records.</p>}
    {sync.isError && <p role="alert" className="text-sm text-port">{sync.error.message}</p>}
    {sync.isSuccess && <p role="status" className="text-sm text-steel">Registry transaction confirmed. The on-chain state has been refreshed.</p>}
  </section>;
}
