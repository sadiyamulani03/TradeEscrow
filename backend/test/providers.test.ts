import { describe, expect, it } from "vitest";
import { FirebasePushProvider, Msg91SmsProvider, ResendEmailTransport } from "../src/providers.js";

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
