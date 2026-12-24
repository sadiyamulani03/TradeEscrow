export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const BACKEND_URL = process.env.NEXT_PUBLIC_BACKEND_URL || "";

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const url = BACKEND_URL ? `${BACKEND_URL}${path}` : path;
  const res = await fetch(url, {
    ...init,
    credentials: "include",
    headers: { ...(init?.body ? { "content-type": "application/json" } : {}), ...init?.headers },
  });
  const text = await res.text();
  const json = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) throw new ApiError(res.status, (json as { error?: string } | null)?.error ?? `Request failed (${res.status})`);
  return json as T;
}

export interface ApiDeal {
  id: `0x${string}`; exporter: string; importer: string; arbiter: string; amount: string;
  exportDeadline: number; disputeWindow: number; feeBps: number; status: string;
  shippedAt: number | null; disputedAt: number | null; evidenceHash: string | null;
  settlement: Record<string, string | number | boolean> | null; openedAt: number; updatedAt: number;
  contractAddress?: string | null;
}
export interface ApiTimelineEvent { event: string; blockNumber: number; txHash: string; time: number; args: Record<string, string> }
export interface ApiStats { totalDeals: number; byStatus: Record<string, number>; lockedAmount: string; settledAmount: string; feesCollected: string; tokenDecimals: number }
