import { exec, one, type Pool } from "./db.js";

export type EmailEvent =
  | "deal.created"
  | "deal.funded"
  | "deal.shipped"
  | "deal.approved"
  | "deal.refunded"
  | "deal.disputed"
  | "deal.settled"
  | "deal.deadline_approaching";

export interface EmailPayload {
  to: string;
  dealId: string;
  dealAmount?: string;
  tokenSymbol?: string;
  event: EmailEvent;
  summary: string;
  exploredUrl?: string;
}

export interface EmailProvider {
  name: string;
  send(payload: EmailPayload): Promise<void>;
}

export class NoopEmailProvider implements EmailProvider {
  readonly name = "noop";
  async send(_payload: EmailPayload): Promise<void> {
    // Intentionally does nothing. No email provider configured.
  }
}

/** Resend email provider backed by the Resend REST API (no SDK dependency). */
export class ResendEmailProvider implements EmailProvider {
  readonly name = "resend";
  private readonly apiKey: string;
  private readonly from: string;

  constructor(apiKey: string, from: string) {
    if (!apiKey || !from) throw new Error("Resend requires an API key and verified sender address");
    this.apiKey = apiKey;
    this.from = from;
  }

  async send(payload: EmailPayload): Promise<void> {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from: this.from,
        to: [payload.to],
        subject: `TradeEscrow · ${payload.summary}`,
        html: this.renderHtml(payload),
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 500);
      throw new Error(`Resend email delivery failed (${response.status}): ${detail}`);
    }
  }

  private renderHtml(p: EmailPayload): string {
    const dealLink = p.exploredUrl ? `<a href="${p.exploredUrl}">view deal</a>` : "";
    return `
      <h2>TradeEscrow notification</h2>
      <p>${p.summary}</p>
      <p>Deal: <code>${p.dealId}</code>${dealLink ? ` · ${dealLink}` : ""}</p>
      ${p.dealAmount ? `<p>Amount: ${p.dealAmount} ${p.tokenSymbol ?? ""}</p>` : ""}
      <hr />
      <p style="font-size:11px;color:#666">You received this because you are a participant in TradeEscrow deal ${p.dealId}.</p>
    `;
  }
}

export class EmailNotifier {
  private provider: EmailProvider;
  private db: Pool;

  constructor(db: Pool, provider: EmailProvider) {
    this.db = db;
    this.provider = provider;
  }

  async notify(payload: EmailPayload): Promise<boolean> {
    const already = await one<{ n: number }>(
      this.db,
      "SELECT COUNT(*) AS n FROM email_notifications WHERE deal_id = ? AND event = ?",
      [payload.dealId, payload.event],
    );
    if (already && Number(already.n) > 0) return false;

    await this.provider.send(payload);

    const now = Math.floor(Date.now() / 1000);
    await exec(
      this.db,
      `INSERT INTO email_notifications (deal_id, event, recipient, sent_at)
       VALUES (?, ?, ?, ?)`,
      [payload.dealId, payload.event, payload.to, now],
    );
    return true;
  }
}

export function makeNotifier(db: Pool, configured: EmailProvider | null): EmailNotifier {
  return new EmailNotifier(db, configured ?? new NoopEmailProvider());
}
