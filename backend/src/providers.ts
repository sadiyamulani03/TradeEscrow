import { createSign } from "node:crypto";

export interface DeliveryMessage {
  to: string;
  title: string;
  body: string;
  data?: Record<string, string>;
}

export interface DeliveryProvider {
  readonly name: string;
  send(message: DeliveryMessage): Promise<void>;
}

async function assertHttpOk(response: Response, provider: string): Promise<void> {
  if (response.ok) return;
  const detail = (await response.text()).slice(0, 500);
  throw new Error(`${provider} delivery failed (${response.status}): ${detail}`);
}

/** Resend's documented email REST API; no SDK/runtime dependency required. */
export class ResendEmailTransport {
  private readonly apiKey: string;
  private readonly from: string;
  constructor(apiKey: string, from: string) {
    this.apiKey = apiKey;
    this.from = from;
    if (!apiKey || !from) throw new Error("Resend requires an API key and verified sender address");
  }

  async send(to: string, subject: string, html: string): Promise<void> {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ from: this.from, to: [to], subject, html }),
      signal: AbortSignal.timeout(15_000),
    });
    await assertHttpOk(response, "Resend");
  }
}

/** MSG91 Flow API. The flow/template must be approved in the MSG91 dashboard. */
export class Msg91SmsProvider implements DeliveryProvider {
  readonly name = "msg91";
  private readonly authKey: string;
  private readonly templateId: string;
  constructor(authKey: string, templateId: string) {
    this.authKey = authKey;
    this.templateId = templateId;
    if (!authKey || !templateId) throw new Error("MSG91 requires auth key and approved flow/template ID");
  }

  async send(message: DeliveryMessage): Promise<void> {
    const mobile = message.to.replace(/[+\s()-]/g, "");
    if (!/^\d{10,15}$/.test(mobile)) throw new Error("MSG91 recipient must be an international-format phone number");
    const response = await fetch("https://control.msg91.com/api/v5/flow", {
      method: "POST",
      headers: { accept: "application/json", authkey: this.authKey, "content-type": "application/json" },
      body: JSON.stringify({ template_id: this.templateId, recipients: [{ mobiles: mobile, VAR1: message.title, VAR2: message.body }] }),
      signal: AbortSignal.timeout(15_000),
    });
    await assertHttpOk(response, "MSG91");
    const result = await response.json() as { type?: string; message?: string };
    if (result.type && result.type.toLowerCase() !== "success") throw new Error(`MSG91 rejected SMS: ${result.message ?? "unknown error"}`);
  }
}

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
  token_uri?: string;
}

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

/** FCM HTTP v1 sender using a service-account JWT OAuth assertion. */
export class FirebasePushProvider implements DeliveryProvider {
  readonly name = "firebase";
  private accessToken: { value: string; expiresAt: number } | null = null;

  private readonly account: ServiceAccount;
  constructor(account: ServiceAccount) {
    this.account = account;
    if (!account.project_id || !account.client_email || !account.private_key) throw new Error("Firebase service account JSON is incomplete");
  }

  private async token(): Promise<string> {
    if (this.accessToken && this.accessToken.expiresAt > Date.now() + 60_000) return this.accessToken.value;
    const now = Math.floor(Date.now() / 1000);
    const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const claims = base64url(JSON.stringify({
      iss: this.account.client_email,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: this.account.token_uri ?? "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    }));
    const unsigned = `${header}.${claims}`;
    const signer = createSign("RSA-SHA256");
    signer.update(unsigned);
    signer.end();
    const assertion = `${unsigned}.${signer.sign(this.account.private_key).toString("base64url")}`;
    const response = await fetch(this.account.token_uri ?? "https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
      signal: AbortSignal.timeout(15_000),
    });
    await assertHttpOk(response, "Google OAuth");
    const result = await response.json() as { access_token: string; expires_in: number };
    this.accessToken = { value: result.access_token, expiresAt: Date.now() + result.expires_in * 1000 };
    return result.access_token;
  }

  async send(message: DeliveryMessage): Promise<void> {
    const response = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(this.account.project_id)}/messages:send`, {
      method: "POST",
      headers: { authorization: `Bearer ${await this.token()}`, "content-type": "application/json" },
      body: JSON.stringify({ message: { token: message.to, notification: { title: message.title, body: message.body }, data: message.data ?? {} } }),
      signal: AbortSignal.timeout(15_000),
    });
    await assertHttpOk(response, "Firebase Cloud Messaging");
  }
}
