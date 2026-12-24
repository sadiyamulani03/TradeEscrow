import { exec, rows, type Pool } from "./db.js";
import type { DeliveryProvider } from "./providers.js";

export interface EmailDeliveryProvider {
  readonly name?: string;
  send(to: string, title: string, body: string): Promise<void>;
}

export interface NotificationProviders {
  email: EmailDeliveryProvider | null;
  sms: DeliveryProvider | null;
  push: DeliveryProvider | null;
}

interface DueDelivery {
  id: number;
  notification_id: number;
  contact_id: number;
  channel: "email" | "sms" | "push";
  destination: string;
  title: string;
  message: string;
  deal_id: string;
  attempts: number;
}

/**
 * Durable, idempotent notification delivery. Only verified, consented contacts
 * are eligible. Failed sends are retried with bounded exponential backoff.
 */
export class NotificationDeliveryWorker {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(private readonly db: Pool, private readonly providers: NotificationProviders) {}

  start(intervalMs = 15_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.runOnce().catch(() => undefined), intervalMs);
    this.timer.unref?.();
    void this.runOnce().catch(() => undefined);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async runOnce(): Promise<number> {
    if (this.busy) return 0;
    this.busy = true;
    try {
      const now = Math.floor(Date.now() / 1000);
      // Recover claims left behind by a process crash after the lease window.
      await exec(this.db, "UPDATE notification_deliveries SET status='pending', updated_at=? WHERE status='sending' AND updated_at < ?", [now, now - 600]);
      // Create one durable delivery per notification/contact pair. The unique key
      // makes repeated polling and process restarts safe.
      await exec(this.db, `INSERT IGNORE INTO notification_deliveries
        (notification_id, contact_id, status, attempts, next_attempt_at, created_at, updated_at)
        SELECT n.id, c.id, 'pending', 0, ?, ?, ?
        FROM in_app_notifications n
        JOIN notification_contacts c ON c.wallet_address = n.recipient
        WHERE c.enabled = TRUE AND c.verified_at IS NOT NULL AND c.consent_at IS NOT NULL
          AND n.created_at >= c.created_at`, [now, now, now]);

      const due = await rows<DueDelivery>(this.db, `SELECT d.id, d.notification_id, d.contact_id, c.channel,
          c.destination, n.title, n.message, n.deal_id, d.attempts
        FROM notification_deliveries d
        JOIN notification_contacts c ON c.id = d.contact_id
        JOIN in_app_notifications n ON n.id = d.notification_id
        WHERE d.status = 'pending' AND d.next_attempt_at <= ?
          AND c.enabled = TRUE AND c.verified_at IS NOT NULL AND c.consent_at IS NOT NULL
        ORDER BY d.id ASC LIMIT 25`, [now]);

      let sent = 0;
      for (const item of due) {
        const claim = await exec(this.db, "UPDATE notification_deliveries SET status='sending', updated_at=? WHERE id=? AND status='pending' AND next_attempt_at<=?", [now, item.id, now]);
        if (claim.affectedRows !== 1) continue;
        try {
          if (item.channel === "email") {
            if (!this.providers.email) throw new Error("Email delivery is not configured");
            await this.providers.email.send(item.destination, item.title, `${item.message} Deal: ${item.deal_id}`);
          } else {
            const provider = item.channel === "sms" ? this.providers.sms : this.providers.push;
            if (!provider) throw new Error(`${item.channel} delivery is not configured`);
            await provider.send({ to: item.destination, title: item.title, body: item.message, data: { dealId: item.deal_id } });
          }
          await exec(this.db, `UPDATE notification_deliveries SET status='sent', attempts=attempts+1,
            provider=?, sent_at=?, updated_at=?, last_error=NULL WHERE id=? AND status='sending'`,
            [item.channel === "email" ? (this.providers.email?.name ?? "email") : (item.channel === "sms" ? this.providers.sms?.name : this.providers.push?.name) ?? item.channel, now, now, item.id]);
          sent++;
        } catch (error) {
          const attempts = Number(item.attempts) + 1;
          const terminal = attempts >= 5;
          const delay = Math.min(30 * (2 ** (attempts - 1)), 3600);
          const message = (error instanceof Error ? error.message : "Delivery failed").replace(/[\r\n\t]/g, " ").slice(0, 500);
          await exec(this.db, `UPDATE notification_deliveries SET status=?, attempts=?, next_attempt_at=?,
            last_error=?, updated_at=? WHERE id=? AND status='sending'`,
            [terminal ? "failed" : "pending", attempts, now + delay, message, now, item.id]);
        }
      }
      return sent;
    } finally {
      this.busy = false;
    }
  }
}
