"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { keccak256, toBytes } from "viem";
import { useAccount, usePublicClient, useWriteContract } from "wagmi";
import { CHAIN_ID, IDENTITY_ARBITER_REGISTRY } from "@/lib/chain";
import { identityArbiterRegistryAbi } from "@/lib/identity-registry-abi";

export function ArbiterProfileSetup() {
  const { address, chainId } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync, isPending } = useWriteContract();
  const queryClient = useQueryClient();
  const [active, setActive] = useState(false);
  const [available, setAvailable] = useState(false);
  const [capacity, setCapacity] = useState("3");
  const [skills, setSkills] = useState("");
  const registry = IDENTITY_ARBITER_REGISTRY;

  const profile = useQuery({
    queryKey: ["identity-arbiter-profile", address, registry],
    enabled: !!address && !!registry && !!publicClient,
    retry: false,
    queryFn: async () => {
      const approved = await publicClient!.readContract({
        address: registry!,
        abi: identityArbiterRegistryAbi,
        functionName: "hasApprovedRole",
        args: [address!, keccak256(toBytes("arbiter"))],
      });
      if (!approved) return { approved: false, active: false, available: false, capacity: 0, activeCases: 0 };
      const state = await publicClient!.readContract({
        address: registry!,
        abi: identityArbiterRegistryAbi,
        functionName: "arbiterProfiles",
        args: [address!],
      }) as readonly [boolean, boolean, number | bigint, number | bigint];
      return {
        approved: true,
        active: state[0],
        available: state[1],
        capacity: Number(state[2]),
        activeCases: Number(state[3]),
      };
    },
  });

  useEffect(() => {
    if (!profile.data?.approved) return;
    setActive(profile.data.active);
    setAvailable(profile.data.available);
    setCapacity(String(Math.max(profile.data.capacity, profile.data.activeCases, 1)));
  }, [profile.data]);

  const save = useMutation({
    mutationFn: async () => {
      if (!registry || !publicClient || !address || chainId !== CHAIN_ID || !profile.data?.approved) {
        throw new Error("An approved arbiter credential and the configured chain are required.");
      }
      const limit = Number(capacity);
      if (!Number.isInteger(limit) || limit < 1 || limit > 65535 || limit < profile.data.activeCases) {
        throw new Error("Capacity must be an integer from 1 to 65,535 and cannot be below active cases.");
      }
      const skillNames = skills.split(",").map((skill) => skill.trim().toLowerCase()).filter(Boolean);
      if (skillNames.length > 8 || new Set(skillNames).size !== skillNames.length) {
        throw new Error("Enter up to eight unique skills, separated by commas.");
      }
      const skillHashes = skillNames.map((skill) => keccak256(toBytes(skill)));
      const hash = await writeContractAsync({
        address: registry,
        abi: identityArbiterRegistryAbi,
        functionName: "setArbiterProfile",
        args: [active, available, limit, skillHashes],
      });
      await publicClient.waitForTransactionReceipt({ hash });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["identity-arbiter-profile"] });
    },
  });

  if (!registry) return null;
  if (!address) return null;

  return <section className="card glass space-y-4 p-5">
    <div>
      <h2 className="heading text-xl">Arbiter profile</h2>
      <p className="mt-1 text-sm text-steel">Only a wallet with an approved, unexpired arbiter credential can join the neutral selection pool. Your profile and skill hashes are written on-chain.</p>
    </div>
    {profile.isLoading ? <p className="text-sm text-steel">Checking on-chain arbiter eligibility…</p>
      : profile.isError ? <p role="alert" className="text-sm text-port">{profile.error.message}</p>
      : !profile.data?.approved ? <p className="text-sm text-steel">This wallet does not currently have an approved on-chain arbiter role. Complete independent role review and registry synchronization first.</p>
      : <>
        <p className="text-xs text-steel">Active cases: {profile.data.activeCases} · Current capacity: {profile.data.capacity || "Not configured"}</p>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} /> Active in the vetted arbiter pool</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={available} onChange={(event) => setAvailable(event.target.checked)} /> Available to receive new cases</label>
        <label className="block text-sm">Maximum concurrent cases
          <input className="field mt-1" type="number" min="1" max="65535" value={capacity} onChange={(event) => setCapacity(event.target.value)} />
        </label>
        <label className="block text-sm">Expertise (up to 8, comma-separated)
          <input className="field mt-1" value={skills} onChange={(event) => setSkills(event.target.value)} placeholder="electronics, textiles, customs" />
          <span className="mt-1 block text-xs text-steel">Use the same lowercase skill names that exporters/importers select when requesting a TradeEscrow deal.</span>
        </label>
        <button className="btn btn-primary" disabled={isPending || save.isPending || chainId !== CHAIN_ID} onClick={() => save.mutate()}>
          {isPending || save.isPending ? "Confirm profile transaction…" : "Save on-chain arbiter profile"}
        </button>
      </>}
    {chainId !== undefined && chainId !== CHAIN_ID && <p className="text-xs text-port">Switch your wallet to chain {CHAIN_ID} before updating the profile.</p>}
    {save.isError && <p role="alert" className="text-sm text-port">{save.error.message}</p>}
    {save.isSuccess && <p role="status" className="text-sm text-steel">Arbiter profile transaction confirmed.</p>}
  </section>;
}
