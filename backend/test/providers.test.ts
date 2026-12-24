import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { FirebasePushProvider, Msg91SmsProvider, ResendEmailTransport } from "../src/providers.js";

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return {
    ...actual,
    createSign: vi.fn(() => ({
      update: vi.fn().mockReturnThis(),
      end: vi.fn(),
      sign: vi.fn().mockReturnValue(Buffer.from("fakesignature")),
    })),
  };
});

describe("notification provider configuration", () => {
  it("rejects incomplete Resend configuration", () => {
    expect(() => new ResendEmailTransport("", "")).toThrow(/API key and verified sender/);
  });

  it("rejects incomplete MSG91 configuration", () => {
    expect(() => new Msg91SmsProvider("", "")).toThrow(/auth key and approved flow/);
  });

  it("validates international phone numbers before making a request", async () => {
    const provider = new Msg91SmsProvider("test-auth-key", "test-flow-id");
    await expect(provider.send({ to: "not-a-phone", title: "Test", body: "Test" })).rejects.toThrow(/international-format/);
  });

  it("rejects incomplete Firebase service-account configuration", () => {
    expect(() => new FirebasePushProvider({ project_id: "", client_email: "", private_key: "" })).toThrow(/service account JSON is incomplete/);
  });
});

describe("notification provider adapters (mocked HTTP - no live provider contact)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("ResendEmailTransport posts to the Resend API with correct payload", async () => {
    fetchMock.mockResolvedValueOnce(new Response("", { status: 200 }));
    const provider = new ResendEmailTransport("re_test_key", "notifications@example.com");
    await provider.send("user@example.com", "Hello", "<p>Hi</p>");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.resend.com/emails");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({ authorization: "Bearer re_test_key" });
    const body = JSON.parse(init?.body as string);
    expect(body.from).toBe("notifications@example.com");
    expect(body.to).toEqual(["user@example.com"]);
    expect(body.subject).toBe("Hello");
    expect(body.html).toBe("<p>Hi</p>");
  });

  it("ResendEmailTransport throws on non-ok response", async () => {
    fetchMock.mockResolvedValueOnce(new Response("Unauthorized", { status: 401, statusText: "Unauthorized" }));
    const provider = new ResendEmailTransport("re_test_key", "notifications@example.com");
    await expect(provider.send("user@example.com", "Hello", "<p>Hi</p>")).rejects.toThrow(/Resend delivery failed/);
  });

  it("Msg91SmsProvider posts to the MSG91 Flow API with correct payload", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ type: "success", message: "sent" }), { status: 200 }));
    const provider = new Msg91SmsProvider("test-auth-key", "test-flow-id");
    await provider.send({ to: "+14155550123", title: "Test", body: "Body" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://control.msg91.com/api/v5/flow");
    expect(init?.headers).toMatchObject({ authkey: "test-auth-key" });
    const body = JSON.parse(init?.body as string);
    expect(body.template_id).toBe("test-flow-id");
    expect(body.recipients[0].mobiles).toBe("14155550123");
  });

  it("Msg91SmsProvider throws on non-success response type", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ type: "error", message: "rejected" }), { status: 200 }));
    const provider = new Msg91SmsProvider("test-auth-key", "test-flow-id");
    await expect(provider.send({ to: "+14155550123", title: "Test", body: "Body" })).rejects.toThrow(/MSG91 rejected SMS/);
  });

  it("FirebasePushProvider obtains an OAuth token and posts to FCM", async () => {
    // First call: OAuth token exchange
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: "ya29.token", expires_in: 3600 }), { status: 200 }))
      // Second call: FCM message send
      .mockResolvedValueOnce(new Response(JSON.stringify({ name: "projects/x/messages/y" }), { status: 200 }));
    const provider = new FirebasePushProvider({ project_id: "my-project", client_email: "sa@my-project.iam.gserviceaccount.com", private_key: "-----BEGIN PRIVATE KEY-----\nfakepkey\n-----END PRIVATE KEY-----\n" });
    await provider.send({ to: "fcm-token-123", title: "Deal update", body: "Your deal has been updated." });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [oauthUrl] = fetchMock.mock.calls[0]!;
    expect(oauthUrl).toContain("oauth2.googleapis.com/token");
    const [fcmUrl, fcmInit] = fetchMock.mock.calls[1]!;
    expect(fcmUrl).toContain("fcm.googleapis.com/v1/projects/my-project/messages:send");
    expect(fcmInit?.headers).toMatchObject({ authorization: "Bearer ya29.token" });
    const body = JSON.parse(fcmInit?.body as string);
    expect(body.message.token).toBe("fcm-token-123");
    expect(body.message.notification.title).toBe("Deal update");
  });

  it("FirebasePushProvider throws on FCM error", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ access_token: "ya29.token", expires_in: 3600 }), { status: 200 }))
      .mockResolvedValueOnce(new Response("Not Found", { status: 404 }));
    const provider = new FirebasePushProvider({ project_id: "my-project", client_email: "sa@my-project.iam.gserviceaccount.com", private_key: "-----BEGIN PRIVATE KEY-----\nfakepkey\n-----END PRIVATE KEY-----\n" });
    await expect(provider.send({ to: "fcm-token-123", title: "Test", body: "Body" })).rejects.toThrow(/Firebase Cloud Messaging/);
  });
});

