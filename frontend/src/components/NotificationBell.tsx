"use client";

import Link from "next/link";
import { useState } from "react";
import { useAccount } from "wagmi";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { ESCROW_V2 } from "@/lib/chain";

type Notification = { id: number; event: string; title: string; message: string; dealId: string; contractAddress?: string | null; createdAt: number; readAt: number | null };
type Inbox = { notifications: Notification[]; unreadCount: number };

export function NotificationBell() {
  const { address } = useAccount();
  const [open, setOpen] = useState(false);
  const queryClient = useQueryClient();
  const inbox = useQuery({
    queryKey: ["notifications", address],
    enabled: !!address,
    refetchInterval: 15000,
    queryFn: () => api<Inbox>("/api/notifications?limit=8"),
  });
  const markRead = useMutation({
    mutationFn: (id: number) => api(`/api/notifications/${id}/read`, { method: "POST" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["notifications", address] }),
  });

  if (!address) return null;
  const items = inbox.data?.notifications ?? [];
  return (
    <div className="relative">
      <button type="button" className="relative inline-flex size-10 items-center justify-center rounded-lg border border-line text-ink hover:bg-sheet/70" aria-label={`Notifications${inbox.data?.unreadCount ? `, ${inbox.data.unreadCount} unread` : ""}`} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" strokeLinecap="round" strokeLinejoin="round" /></svg>
        {!!inbox.data?.unreadCount && <span className="absolute -right-1 -top-1 flex min-w-5 items-center justify-center rounded-full bg-port px-1 text-[10px] font-bold text-white">{inbox.data.unreadCount > 9 ? "9+" : inbox.data.unreadCount}</span>}
      </button>
      {open && <div className="absolute right-0 z-50 mt-2 w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-xl border border-line bg-paper shadow-xl">
        <div className="flex items-center justify-between border-b border-line px-4 py-3"><strong className="text-sm">Notifications</strong><span className="text-xs text-steel">{inbox.data?.unreadCount ?? 0} unread</span></div>
        {inbox.isLoading ? <p className="p-4 text-sm text-steel">Loading notifications…</p> : inbox.isError ? <p className="p-4 text-sm text-port">Could not load notifications.</p> : items.length === 0 ? <p className="p-4 text-sm text-steel">You’re all caught up.</p> : <ul className="max-h-96 divide-y divide-line overflow-y-auto">{items.map((item) => <li key={item.id} className={`px-4 py-3 ${item.readAt ? "opacity-70" : "bg-primary/5"}`}>
          <div className="flex items-start justify-between gap-2"><strong className="text-sm">{item.title}</strong>{!item.readAt && <span className="mt-1 size-2 shrink-0 rounded-full bg-primary" aria-label="Unread" />}</div>
          <p className="mt-1 text-xs text-steel">{item.message}</p>
          <div className="mt-2 flex items-center justify-between gap-2"><Link href={ESCROW_V2 && item.contractAddress?.toLowerCase() === ESCROW_V2.toLowerCase() ? `/deals/assigned/${item.dealId}` : `/deals/${item.dealId}`} onClick={() => setOpen(false)} className="text-xs font-semibold text-primary underline">Open deal</Link>{!item.readAt && <button className="text-xs text-steel underline" disabled={markRead.isPending} onClick={() => markRead.mutate(item.id)}>Mark read</button>}</div>
        </li>)}</ul>}
      </div>}
    </div>
  );
}
