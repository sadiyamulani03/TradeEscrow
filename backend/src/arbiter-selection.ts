/**
 * Pure eligibility and entropy mapping shared by tests and the selection service.
 * Production selection MUST only call this with randomness delivered by the
 * versioned on-chain VRF consumer; never pass timestamps or Math.random output.
 */
export interface ArbiterCandidate {
  wallet: string;
  verified: boolean;
  active: boolean;
  available: boolean;
  capacityUsed: number;
  capacityLimit: number;
  expertise: readonly string[];
  conflicts: readonly string[];
}

export interface ArbiterSelectionInput {
  exporter: string;
  importer: string;
  requiredExpertise?: readonly string[];
  candidates: readonly ArbiterCandidate[];
  randomWord: bigint;
}

const UINT256_RANGE = 1n << 256n;

/**
 * Selects uniformly from the eligible set using a VRF uint256.
 * Returns null for an empty set or a rejection-sampling overflow; the caller
 * must request another VRF word rather than falling back to weaker entropy.
 */
export function selectArbiter(input: ArbiterSelectionInput): ArbiterCandidate | null {
  if (input.randomWord < 0n || input.randomWord >= UINT256_RANGE) {
    throw new RangeError("VRF random word must be uint256");
  }
  const exporter = input.exporter.toLowerCase();
  const importer = input.importer.toLowerCase();
  const required = new Set((input.requiredExpertise ?? []).map((v) => v.trim().toLowerCase()).filter(Boolean));
  const eligible = input.candidates
    .filter((candidate) => {
      const wallet = candidate.wallet.toLowerCase();
      const conflicts = new Set(candidate.conflicts.map((v) => v.toLowerCase()));
      return /^0x[0-9a-f]{40}$/.test(wallet)
        && wallet !== exporter && wallet !== importer
        && candidate.verified && candidate.active && candidate.available
        && Number.isSafeInteger(candidate.capacityUsed) && Number.isSafeInteger(candidate.capacityLimit)
        && candidate.capacityUsed >= 0 && candidate.capacityLimit > 0
        && candidate.capacityUsed < candidate.capacityLimit
        && !conflicts.has(exporter) && !conflicts.has(importer)
        && [...required].every((skill) => candidate.expertise.some((item) => item.trim().toLowerCase() === skill));
    })
    .sort((a, b) => a.wallet.toLowerCase().localeCompare(b.wallet.toLowerCase()));

  if (eligible.length === 0) return null;
  const count = BigInt(eligible.length);
  const acceptedRange = UINT256_RANGE - (UINT256_RANGE % count);
  if (input.randomWord >= acceptedRange) return null;
  return eligible[Number(input.randomWord % count)] ?? null;
}
