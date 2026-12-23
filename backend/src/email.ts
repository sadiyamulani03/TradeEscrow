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

/** Resend email provider (used by the notification delivery worker). */
export class ResendEmailProvider {
  readonly name = "resend";
  constructor(private readonly apiKey: string, private readonly from: string) {
    if (!apiKey || !from) throw new Error("Resend requires an API key and verified sender address");
  }
  async send(message: { to: string; dealId: string; event: string; summary: string }): Promise<void> {
    // No real send until credentials are configured; this is invoked only when
    // EMAIL_PROVIDER=resend with RESEND_API_KEY and RESEND_FROM_EMAIL set.
    throw new Error("Resend email provider is not wired to a real HTTP client; use a mock in tests");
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