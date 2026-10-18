/** Turn wallet/RPC/contract errors into one plain sentence that says what to do. */
const CONTRACT_ERRORS: Record<string, string> = {
  DealExists: "A deal with these exact terms already exists. Try again to generate a fresh deal.",
  DealNotFound: "This deal doesn't exist on this network.",
  InvalidParams: "One of the deal terms is not allowed (addresses must be different, amount above zero, dates in range).",
  NotAuthorized: "This wallet isn't allowed to do that on this deal. Check that you're connected with the right account.",
  WrongStatus: "The deal isn't in the right stage for that action. Refresh to see its current state.",
  TooLate: "The deadline for this action has passed.",
  TooEarly: "It's too early for this action. Check the countdown on the deal.",
  FeeTooHigh: "That fee is above the allowed maximum.",
  UnexpectedTransferAmount: "The token delivered a different amount than expected, so the payment was refused.",
  EnforcedPause: "New deals are paused right now.",
  MintTooLarge: "That is more test tokens than one request allows.",
  ERC20InsufficientBalance: "Your mDDSC balance is too low. Use “Get test mDDSC” on the dashboard.",
  ERC20InsufficientAllowance: "Allow the escrow to hold the payment first, then lock it.",
};

interface MaybeViemError {
  name?: string; shortMessage?: string; message?: string; cause?: unknown;
  data?: { errorName?: string };
  code?: number;
}

export function decodeError(err: unknown): string {
  let cur: MaybeViemError | undefined = err as MaybeViemError;
  const seen = new Set<unknown>();
  let text = "";
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    if (cur.data?.errorName && CONTRACT_ERRORS[cur.data.errorName]) return CONTRACT_ERRORS[cur.data.errorName]!;
    if (cur.name === "UserRejectedRequestError" || cur.code === 4001) return "You declined the request in your wallet. Nothing was sent.";
    text += ` ${cur.shortMessage ?? ""} ${cur.message ?? ""}`;
    cur = cur.cause as MaybeViemError | undefined;
  }
  for (const [name, msg] of Object.entries(CONTRACT_ERRORS)) {
    if (text.includes(`${name}(`) || text.includes(`reverted with the following custom error: ${name}`) || text.includes(`"${name}"`)) return msg;
  }
  if (/user rejected|user denied|rejected the request/i.test(text)) return "You declined the request in your wallet. Nothing was sent.";
  if (/insufficient funds for gas|exceeds the balance of the account|insufficient funds/i.test(text)) {
    return "Your wallet doesn't have enough gas token to pay the network fee. Get some from the faucet and try again.";
  }
  if (/chain mismatch|does not match the target chain|wrong network|chain id/i.test(text)) return "Your wallet is on a different network. Switch network and try again.";
  if (/network|fetch|timeout|failed to fetch|http request failed/i.test(text)) return "Couldn't reach the network. Check your connection and try again.";
  const short = (err as MaybeViemError)?.shortMessage;
  return short ? `Transaction failed: ${short}` : "Something went wrong and nothing was sent. Try again.";
}
