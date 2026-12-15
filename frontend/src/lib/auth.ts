/**
 * Bind the Privy session to the backend session cookie so protected API
 * routes (e.g. private deal notes) see an authenticated session. The backend
 * verifies the Privy identity token and only mints a cookie for the verified
 * wallet address -- it never trusts an address supplied by the frontend.
 *
 * The backend extracts the Ethereum address from the verified Privy token's
 * linked accounts, so we do NOT need the wagmi-connected address here.
 * Wagmi connection and `step === "ready"` are not prerequisites for
 * Privy-to-backend binding.
 */
export const MAX_BINDING_RETRIES = 3;

export async function bindPrivySession(
  identityToken: string | null,
  backendUrl: string,
  invalidateQueries: (key: string[]) => Promise<void>,
  onNavigate: (path: string) => void,
  onBound: () => void,
  onFailure: () => void,
  signal?: AbortSignal,
  expectedGeneration?: number,
  generationRef?: { current: number },
): Promise<void> {
  if (!identityToken) return;
  if (signal?.aborted) return;

  const assertLive = () => {
    if (signal?.aborted) return true;
    if (generationRef && expectedGeneration !== undefined && generationRef.current !== expectedGeneration) return true;
    return false;
  };

  try {
    const res = await fetch(`${backendUrl}/api/auth/privy`, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identityToken }),
      signal,
    });
    if (assertLive()) return;
    if (res.ok) {
      await invalidateQueries(["me"]);
      if (assertLive()) return;
      await invalidateQueries(["meta"]);
      if (assertLive()) return;
      onBound();
      onNavigate("/dashboard");
    } else {
      if (assertLive()) return;
      onFailure();
    }
  } catch (err) {
    if (assertLive()) return;
    onFailure();
  }
}

/**
 * Determine the display label for a Privy authentication method based on the
 * user object returned by Privy.
 */
export function authMethodLabel(user: { email?: unknown; google?: unknown; linkedAccounts?: Array<{ type: string }> } | null): string {
  if (!user) return "Privy";
  if (user.google) return "Google";
  if (user.email) return "Email";
  const linked = user.linkedAccounts ?? [];
  if (linked.find((a) => a.type === "google")) return "Google";
  if (linked.find((a) => a.type === "email")) return "Email";
  return "Privy";
}
