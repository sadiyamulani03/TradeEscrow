"use client";

import { useState } from "react";
import { useAccount } from "wagmi";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";

type Contact = { id: number; channel: "email" | "sms" | "push"; destination: string; verifiedAt: number | null; consentAt: number | null; enabled: boolean };
type Contacts = { contacts: Contact[] };

export default function NotificationSettingsPage() {
  const { address, isConnected } = useAccount();
  const queryClient = useQueryClient();
  const [channel, setChannel] = useState<"email" | "sms">("email");
  const [destination, setDestination] = useState("");
  const [registering, setRegistering] = useState(false);
  const [consent, setConsent] = useState(false);
  const [message, setMessage] = useState("");
  const [codes, setCodes] = useState<Record<number, string>>({});
  const contacts = useQuery({ queryKey: ["notification-contacts", address], enabled: !!address, queryFn: () => api<Contacts>("/api/notifications/contacts") });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["notification-contacts", address] });
  const register = useMutation({
    mutationFn: () => api("/api/notifications/contacts", { method: "POST", body: JSON.stringify({ channel, destination, consent }) }),
    onSuccess: () => { refresh(); setMessage("Contact registered. Request a verification code to confirm control."); setRegistering(false); },
    onError: (error: Error) => { setRegistering(false); setMessage(error.message); },
  });
  const sendCode = useMutation({
    mutationFn: (contactId: number) => api<{ ok: boolean; expiresIn: number; resendAfter: number }>(`/api/notifications/contacts/${contactId}/send-code`, { method: "POST" }),
    onSuccess: () => setMessage("Verification code sent. Check your email or SMS."),
    onError: (error: Error) => setMessage(error.message),
  });
  const verifyCode = useMutation({
    mutationFn: ({ contactId, code }: { contactId: number; code: string }) => api<{ ok: boolean; verifiedAt: number }>(`/api/notifications/contacts/${contactId}/verify-code`, { method: "POST", body: JSON.stringify({ code }) }),
    onSuccess: (_result, variables) => {
      setCodes((old) => ({ ...old, [variables.contactId]: "" }));
      setMessage("Contact verified. External notifications are now available for this channel.");
      refresh();
    },
    onError: (error: Error) => setMessage(error.message),
  });
  const preference = useMutation({
    mutationFn: ({ contactId, enabled }: { contactId: number; enabled: boolean }) => api(`/api/notifications/contacts/${contactId}`, { method: "PUT", body: JSON.stringify({ enabled }) }),
    onSuccess: refresh,
    onError: (error: Error) => setMessage(error.message),
  });

  if (!isConnected || !address) return <div className="mx-auto max-w-xl py-16 text-center"><h1 className="display text-3xl">Notification settings</h1><p className="mt-3 text-steel">Connect your wallet to manage verified notification channels.</p></div>;
  return <div className="mx-auto max-w-3xl space-y-7 fade-up">
    <header><p className="eyebrow">Account preferences</p><h1 className="display mt-2 text-4xl">Notification settings</h1><p className="mt-3 max-w-2xl text-steel">Add an email address or phone number, verify that you control it with a one-time code, and choose where TradeEscrow can send deal updates. Browser push will be enabled after its provider integration is configured. Consent is required before delivery.</p></header>
    <section className="card glass space-y-4 p-5">
      <h2 className="heading text-xl">Add a notification channel</h2>
      <div className="grid gap-3 sm:grid-cols-[9rem_1fr]">
        <label className="space-y-1 text-sm"><span className="text-steel">Channel</span><select className="field" value={channel} onChange={(e) => { setChannel(e.target.value as "email" | "sms"); setRegistering(false); setConsent(false); setMessage(""); }}><option value="email">Email</option><option value="sms">SMS</option></select></label>
        <label className="space-y-1 text-sm"><span className="text-steel">{channel === "email" ? "Email address" : "Phone number with country code"}</span><input className="field" value={destination} onChange={(e) => setDestination(e.target.value)} placeholder={channel === "email" ? "name@example.com" : "+919876543210"} autoComplete={channel === "email" ? "email" : "tel"} /></label>
      </div>
      <label className="flex items-start gap-2 text-sm text-steel"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-1 size-4 accent-teal" /><span>I consent to receive TradeEscrow deal notifications through this channel. I can disable them later.</span></label>
      <button className="btn btn-primary" disabled={!destination.trim() || !consent || registering || register.isPending} onClick={() => { setRegistering(true); register.mutate(); }}>{registering || register.isPending ? "Registering…" : "Register contact"}</button>
      {message && <p role="status" className="text-sm text-steel">{message}</p>}
    </section>
    <section className="card glass space-y-4 p-5">
      <div><h2 className="heading text-xl">Your verified channels</h2><p className="mt-1 text-sm text-steel">Only verified and consented channels receive external notifications. Contact verification must be completed before a channel can be enabled for delivery.</p></div>
      {contacts.isLoading ? <p className="text-sm text-steel">Loading channels…</p> : contacts.isError ? <p role="alert" className="text-sm text-port">Could not load notification settings.</p> : contacts.data?.contacts.length ? <ul className="divide-y divide-line">{contacts.data.contacts.map((contact) => <li key={contact.id} className="space-y-3 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><p className="font-semibold">{contact.channel.toUpperCase()} <span className="font-normal text-steel">· {contact.destination.length > 40 ? contact.destination.slice(0, 20) + "…" + contact.destination.slice(-20) : contact.destination}</span></p><p className="mt-1 text-xs text-steel">{contact.verifiedAt ? "Verified" : contact.consentAt ? "Consent recorded · verification pending" : "Consent not recorded"}</p></div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-teal" checked={contact.enabled} disabled={!contact.verifiedAt || !contact.consentAt || preference.isPending} onChange={(e) => preference.mutate({ contactId: contact.id, enabled: e.target.checked })} />Enabled</label>
        </div>
        {!contact.verifiedAt && contact.channel !== "push" && <div className="flex flex-wrap items-center gap-2">
          <button className="btn btn-ghost text-xs" disabled={!contact.consentAt || sendCode.isPending} onClick={() => sendCode.mutate(contact.id)}>{sendCode.isPending ? "Sending…" : "Send verification code"}</button>
          <input className="field max-w-36" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="6-digit code" value={codes[contact.id] ?? ""} onChange={(event) => setCodes((old) => ({ ...old, [contact.id]: event.target.value.replace(/\D/g, "").slice(0, 6) }))} aria-label={`Verification code for ${contact.channel}`} />
          <button className="btn btn-primary text-xs" disabled={(codes[contact.id] ?? "").length !== 6 || verifyCode.isPending} onClick={() => verifyCode.mutate({ contactId: contact.id, code: codes[contact.id]! })}>Verify</button>
        </div>}
        {contact.channel === "push" && <p className="text-xs text-steel">Browser push delivery is not configured yet. This channel cannot be enabled.</p>}
      </li>)}</ul> : <p className="text-sm text-steel">No notification channels yet.</p>}
    </section>
    <p className="text-xs text-steel">In-app notifications remain available from the bell in the navigation bar regardless of external channel settings.</p>
  </div>;
}

