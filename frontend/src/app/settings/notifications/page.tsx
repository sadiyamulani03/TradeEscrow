"use client";

import { useState } from "react";
import { useAccount } from "wagmi";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";

type Contact = { id: number; channel: "email" | "sms" | "push"; destination: string; verified: boolean; consented: boolean; enabled: boolean };
type Contacts = { contacts: Contact[] };

export default function NotificationSettingsPage() {
  const { address, isConnected } = useAccount();
  const queryClient = useQueryClient();
  const [channel, setChannel] = useState<"email" | "sms">("email");
  const [destination, setDestination] = useState("");
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  const [consent, setConsent] = useState(false);
  const [message, setMessage] = useState("");
  const contacts = useQuery({ queryKey: ["notification-contacts", address], enabled: !!address, queryFn: () => api<Contacts>("/api/notifications/contacts") });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["notification-contacts", address] });
  const start = useMutation({
    mutationFn: () => api("/api/notifications/contact/start", { method: "POST", body: JSON.stringify({ channel, destination, consent }) }),
    onSuccess: () => { setPending(true); setMessage("Verification code sent. Check your inbox or phone."); },
    onError: (error: Error) => setMessage(error.message),
  });
  const verify = useMutation({
    mutationFn: () => api("/api/notifications/contact/verify", { method: "POST", body: JSON.stringify({ channel, destination, code }) }),
    onSuccess: () => { setPending(false); setCode(""); setMessage("Contact verified and notifications enabled."); refresh(); },
    onError: (error: Error) => setMessage(error.message),
  });
  const preference = useMutation({
    mutationFn: ({ contactId, enabled }: { contactId: number; enabled: boolean }) => api("/api/notifications/contact/preferences", { method: "PUT", body: JSON.stringify({ contactId, enabled }) }),
    onSuccess: refresh,
    onError: (error: Error) => setMessage(error.message),
  });

  if (!isConnected || !address) return <div className="mx-auto max-w-xl py-16 text-center"><h1 className="display text-3xl">Notification settings</h1><p className="mt-3 text-steel">Connect your wallet to manage verified notification channels.</p></div>;
  return <div className="mx-auto max-w-3xl space-y-7 fade-up">
    <header><p className="eyebrow">Account preferences</p><h1 className="display mt-2 text-4xl">Notification settings</h1><p className="mt-3 max-w-2xl text-steel">Add an email address or phone number, verify that you control it, and choose where TradeEscrow can send deal updates. Consent is required before delivery.</p></header>
    <section className="card glass space-y-4 p-5">
      <h2 className="heading text-xl">Add a notification channel</h2>
      <div className="grid gap-3 sm:grid-cols-[9rem_1fr]">
        <label className="space-y-1 text-sm"><span className="text-steel">Channel</span><select className="field" value={channel} onChange={(e) => { setChannel(e.target.value as "email" | "sms"); setPending(false); setConsent(false); setMessage(""); }}><option value="email">Email</option><option value="sms">SMS</option></select></label>
        <label className="space-y-1 text-sm"><span className="text-steel">{channel === "email" ? "Email address" : "Phone number with country code"}</span><input className="field" value={destination} onChange={(e) => setDestination(e.target.value)} placeholder={channel === "email" ? "name@example.com" : "+919876543210"} autoComplete={channel === "email" ? "email" : "tel"} /></label>
      </div>
      <label className="flex items-start gap-2 text-sm text-steel"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-1 size-4 accent-teal" /><span>I consent to receive TradeEscrow deal notifications through this channel. I can disable them later.</span></label>
      {!pending ? <button className="btn btn-primary" disabled={!destination.trim() || !consent || start.isPending} onClick={() => start.mutate()}>{start.isPending ? "Sending code…" : "Send verification code"}</button> : <div className="flex flex-wrap gap-2"><input className="field max-w-40" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} placeholder="6-digit code" aria-label="Verification code" /><button className="btn btn-primary" disabled={code.length !== 6 || verify.isPending} onClick={() => verify.mutate()}>{verify.isPending ? "Verifying…" : "Verify contact"}</button><button className="btn btn-ghost" onClick={() => { setPending(false); setCode(""); }}>Cancel</button></div>}
      {message && <p role="status" className="text-sm text-steel">{message}</p>}
    </section>
    <section className="card glass space-y-4 p-5">
      <div><h2 className="heading text-xl">Your verified channels</h2><p className="mt-1 text-sm text-steel">Only verified and consented channels receive external notifications.</p></div>
      {contacts.isLoading ? <p className="text-sm text-steel">Loading channels…</p> : contacts.isError ? <p role="alert" className="text-sm text-port">Could not load notification settings.</p> : contacts.data?.contacts.length ? <ul className="divide-y divide-line">{contacts.data.contacts.map((contact) => <li key={contact.id} className="flex flex-wrap items-center justify-between gap-3 py-3"><div><p className="font-semibold">{contact.channel.toUpperCase()} <span className="font-normal text-steel">· {contact.destination}</span></p><p className="mt-1 text-xs text-steel">{contact.verified && contact.consented ? "Verified · consent recorded" : "Not verified"}</p></div><label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-teal" checked={contact.enabled} disabled={!contact.verified || !contact.consented || preference.isPending} onChange={(e) => preference.mutate({ contactId: contact.id, enabled: e.target.checked })} />Enabled</label></li>)}</ul> : <p className="text-sm text-steel">No verified notification channels yet.</p>}
    </section>
    <p className="text-xs text-steel">Push notifications are not yet available in this frontend. In-app notifications remain available from the bell in the navigation bar.</p>
  </div>;
}
