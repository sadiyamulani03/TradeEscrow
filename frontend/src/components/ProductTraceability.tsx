"use client";

import { useState } from "react";
import { useAccount } from "wagmi";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import { keccak256, toBytes, zeroHash, type Address, type Hex } from "viem";
import { CHAIN, TRACEABILITY_ANCHOR } from "@/lib/chain";
import { traceabilityAbi } from "@/lib/traceability-abi";
import { useTx } from "@/lib/hooks";
import { api } from "@/lib/api";
import type { DealView } from "@/lib/deal";

type Product = { id: string; trackingToken: string; name: string; description: string | null; quantity: number; unit: string; originCountry: string | null; createdAt: number };
type Checkpoint = { id: number; type: string; eventAt: number; receivedAt: number; actor: string; actorDid: string | null; location: string | null; countryCode: string | null; notes: string | null; evidenceHash: string | null; visibility: string; previousHash: string | null; checkpointHash: string; correctionOf: number | null };
type Trace = { product: { id: string; name: string; description: string | null; quantity: number; unit: string; initialCheckpointHash: string | null }; anchor: { registered: boolean; latestHash: string | null; checkpointCount: number; matchesOffchain: boolean; unavailable?: boolean } | null; checkpoints: Checkpoint[] };
type CheckpointForm = { type: string; location: string; countryCode: string; notes: string; visibility: "public" | "participants" };

const EXPORT_EVENTS = ["manufactured", "quality_checked", "packed", "handed_to_carrier", "departed_origin", "export_cleared"];
const IMPORT_EVENTS = ["arrived_transit", "import_cleared", "received", "delivered", "exception"];
const title = (s: string) => s.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());

export function ProductTraceability({ deal }: { deal: DealView }) {
  const { address } = useAccount();
  const queryClient = useQueryClient();
  const anchorTx = useTx();
  const exporter = !!address && address.toLowerCase() === deal.exporter.toLowerCase();
  const importer = !!address && address.toLowerCase() === deal.importer.toLowerCase();
  const arbiter = !!address && address.toLowerCase() === deal.arbiter.toLowerCase();
  const participant = exporter || importer || arbiter;
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [unit, setUnit] = useState("units");
  const [originCountry, setOriginCountry] = useState("");
  const [checkpointForms, setCheckpointForms] = useState<Record<string, { type: string; location: string; countryCode: string; notes: string; visibility: "public" | "participants" }>>({});
  const products = useQuery({ queryKey: ["products", deal.id], enabled: participant, queryFn: () => api<{ products: Product[] }>(`/api/deals/${deal.id}/products`) });
  async function anchorProduct(productId: string, initialHash: string) {
    if (!TRACEABILITY_ANCHOR) return;
    const productKey = keccak256(toBytes(productId));
    const registered = await anchorTx.run("Register product commitment", { address: TRACEABILITY_ANCHOR, abi: traceabilityAbi, functionName: "registerProduct", args: [productKey, deal.id, deal.exporter as Address, deal.importer as Address] });
    if (!registered) throw new Error("Product was saved, but on-chain registration did not complete. Retry after checking the transaction status.");
    const anchored = await anchorTx.run("Anchor initial checkpoint", { address: TRACEABILITY_ANCHOR, abi: traceabilityAbi, functionName: "anchorCheckpoint", args: [productKey, zeroHash, `0x${initialHash}` as Hex] });
    if (!anchored) throw new Error("Product is registered on-chain, but its initial checkpoint still needs anchoring.");
  }
  const createProduct = useMutation({
    mutationFn: async () => {
      const result = await api<{ product: Product & { initialCheckpointHash: string } }>(`/api/deals/${deal.id}/products`, { method: "POST", body: JSON.stringify({ name, description: description || undefined, quantity: Number(quantity), unit, originCountry: originCountry || undefined }) });
      await anchorProduct(result.product.id, result.product.initialCheckpointHash);
      return result;
    },
    onSuccess: () => { setName(""); setDescription(""); setQuantity("1"); setUnit("units"); setOriginCountry(""); },
    onSettled: () => { queryClient.invalidateQueries({ queryKey: ["products", deal.id] }); },
  });
  const addCheckpoint = useMutation({
    mutationFn: async ({ productId, form }: { productId: string; form: CheckpointForm }) => {
      const result = await api<{ checkpoint: { previousHash: string | null; checkpointHash: string } }>(`/api/products/${productId}/checkpoints`, { method: "POST", body: JSON.stringify({ type: form.type, location: form.location || undefined, countryCode: form.countryCode || undefined, notes: form.notes || undefined, visibility: form.visibility }) });
      if (TRACEABILITY_ANCHOR) {
        const previousHash = result.checkpoint.previousHash ? `0x${result.checkpoint.previousHash}` as Hex : zeroHash;
        const checkpointHash = `0x${result.checkpoint.checkpointHash}` as Hex;
        const receipt = await anchorTx.run("Anchor product checkpoint", { address: TRACEABILITY_ANCHOR, abi: traceabilityAbi, functionName: "anchorCheckpoint", args: [keccak256(toBytes(productId)), previousHash, checkpointHash] });
        if (!receipt) throw new Error("Checkpoint was saved off-chain, but its on-chain anchor failed. Do not submit a duplicate checkpoint; retry anchoring from the product trace.");
      }
      return result;
    },
    onSuccess: (_data, variables) => { setCheckpointForms((old) => ({ ...old, [variables.productId]: { type: exporter ? EXPORT_EVENTS[0]! : IMPORT_EVENTS[0]!, location: "", countryCode: "", notes: "", visibility: "participants" } })); },
    onSettled: (_data, _error, variables) => { queryClient.invalidateQueries({ queryKey: ["trace", variables.productId] }); },
  });

  if (!participant) return <p className="text-sm text-steel">Connect a deal participant wallet to view product traceability.</p>;
  return <div className="space-y-5">
    {exporter && <form className="card space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); createProduct.mutate(); }}>
      <h3 className="heading">Register a product or batch</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm">Product / batch name<input className="field mt-1" required minLength={2} maxLength={160} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label className="text-sm">Quantity<input className="field mt-1" required type="number" min="0.000001" step="0.000001" value={quantity} onChange={(e) => setQuantity(e.target.value)} /></label>
        <label className="text-sm">Unit<input className="field mt-1" required maxLength={32} value={unit} onChange={(e) => setUnit(e.target.value)} /></label>
        <label className="text-sm">Origin country (ISO-2)<input className="field mt-1" maxLength={2} placeholder="IN" value={originCountry} onChange={(e) => setOriginCountry(e.target.value.toUpperCase())} /></label>
      </div>
      <label className="block text-sm">Description (optional)<textarea className="field mt-1" rows={2} maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} /></label>
      <button className="btn btn-primary" disabled={createProduct.isPending || !name.trim() || !(Number(quantity) > 0) || !unit.trim()}>{createProduct.isPending ? "Registering…" : "Register product"}</button>
      {createProduct.isError && <p role="alert" className="text-sm text-port">{createProduct.error.message}</p>}
      <p className="text-xs text-steel">Only the deal exporter can register a product. {TRACEABILITY_ANCHOR ? "Product and checkpoint hashes are committed to the configured Polygon anchor contract; documents and personal data remain off-chain." : "On-chain anchoring is not configured yet; checkpoints currently use the off-chain hash chain only."}</p>
    </form>}

    {products.isLoading && <p className="text-sm text-steel">Loading products…</p>}
    {products.isError && <p role="alert" className="text-sm text-port">Product traceability could not be loaded: {products.error.message}</p>}
    {(products.data?.products ?? []).map((product) => <ProductCard key={product.id} product={product} exporter={exporter} importer={importer} dealId={deal.id} dealExporter={deal.exporter} dealImporter={deal.importer} form={checkpointForms[product.id]} setForm={(form) => setCheckpointForms((old) => ({ ...old, [product.id]: form }))} addCheckpoint={(form) => addCheckpoint.mutate({ productId: product.id, form })} saving={addCheckpoint.isPending} error={addCheckpoint.isError ? addCheckpoint.error.message : null} />)}
    {!products.isLoading && !products.isError && products.data?.products.length === 0 && <p className="rounded-card border border-dashed border-line p-5 text-sm text-steel">No products or batches have been registered for this deal yet.</p>}
  </div>;
}

function ProductCard({ product, exporter, importer, dealId, dealExporter, dealImporter, form, setForm, addCheckpoint, saving, error }: { product: Product; exporter: boolean; importer: boolean; dealId: Hex; dealExporter: string; dealImporter: string; form?: CheckpointForm; setForm: (form: CheckpointForm) => void; addCheckpoint: (form: CheckpointForm) => void; saving: boolean; error: string | null }) {
  const queryClient = useQueryClient();
  const anchorTx = useTx();
  const trace = useQuery({ queryKey: ["trace", product.id], queryFn: () => api<Trace>(`/api/products/${product.id}/trace`), refetchOnWindowFocus: false });
  const [showForm, setShowForm] = useState(false);
  async function anchorMissingCheckpoints() {
    if (!TRACEABILITY_ANCHOR || !trace.data) return;
    const productKey = keccak256(toBytes(product.id));
    const initialHash = trace.data.product.initialCheckpointHash;
    if (!initialHash || !/^[a-f0-9]{64}$/i.test(initialHash.replace(/^0x/, ""))) {
      throw new Error("The initial product commitment is missing or invalid. Manual review is required.");
    }

    let count = trace.data.anchor?.checkpointCount ?? 0;
    let head = (trace.data.anchor?.latestHash ?? zeroHash) as Hex;
    if (!trace.data.anchor?.registered) {
      if (!exporter) throw new Error("The exporter must register this product on-chain first.");
      const registered = await anchorTx.run("Register product commitment", { address: TRACEABILITY_ANCHOR, abi: traceabilityAbi, functionName: "registerProduct", args: [productKey, dealId, dealExporter as Address, dealImporter as Address] });
      if (!registered) { await queryClient.invalidateQueries({ queryKey: ["trace", product.id] }); return; }
      count = 0;
      head = zeroHash;
    }

    // The initial product hash is checkpoint 1 on-chain but is represented as
    // the predecessor of the first shipment checkpoint in the off-chain chain.
    if (count === 0) {
      const initialReceipt = await anchorTx.run("Anchor initial product commitment", {
        address: TRACEABILITY_ANCHOR, abi: traceabilityAbi, functionName: "anchorCheckpoint",
        args: [productKey, zeroHash, `0x${initialHash.replace(/^0x/, "")}` as Hex],
      });
      if (!initialReceipt) { await queryClient.invalidateQueries({ queryKey: ["trace", product.id] }); return; }
      count = 1;
      head = `0x${initialHash.replace(/^0x/, "")}` as Hex;
    }

    const anchoredOffchainCount = count - 1;
    if (anchoredOffchainCount > trace.data.checkpoints.length) {
      throw new Error("On-chain checkpoint count is ahead of the off-chain record. Manual review is required.");
    }
    if (anchoredOffchainCount === trace.data.checkpoints.length) {
      const finalHash = anchoredOffchainCount === 0
        ? `0x${initialHash.replace(/^0x/, "")}`.toLowerCase()
        : `0x${trace.data.checkpoints[anchoredOffchainCount - 1]!.checkpointHash.replace(/^0x/, "")}`.toLowerCase();
      if (finalHash !== head.toLowerCase()) throw new Error("The on-chain head differs from the final off-chain checkpoint. Automatic repair is unsafe.");
    }
    for (const checkpoint of trace.data.checkpoints.slice(anchoredOffchainCount)) {
      const expectedPrevious = checkpoint.previousHash ? `0x${checkpoint.previousHash.replace(/^0x/, "")}`.toLowerCase() : zeroHash;
      if (expectedPrevious !== head.toLowerCase()) throw new Error("The checkpoint chain does not continue from the on-chain hash. Anchoring stopped for safety.");
      const receipt = await anchorTx.run("Anchor product checkpoint", { address: TRACEABILITY_ANCHOR, abi: traceabilityAbi, functionName: "anchorCheckpoint", args: [productKey, head, `0x${checkpoint.checkpointHash.replace(/^0x/, "")}` as Hex] });
      if (!receipt) { await queryClient.invalidateQueries({ queryKey: ["trace", product.id] }); return; }
      head = `0x${checkpoint.checkpointHash.replace(/^0x/, "")}` as Hex;
    }
    await queryClient.invalidateQueries({ queryKey: ["trace", product.id] });
  }
  const events = exporter ? EXPORT_EVENTS : importer ? IMPORT_EVENTS : [];
  const current = form ?? { type: events[0] ?? "exception", location: "", countryCode: "", notes: "", visibility: "participants" as const };
  const publicUrl = typeof window !== "undefined" ? `${window.location.origin}/track/${product.trackingToken}` : `/track/${product.trackingToken}`;
  return <article className="card space-y-4 p-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h3 className="heading text-lg">{product.name}</h3><p className="mt-1 text-sm text-steel">{product.quantity} {product.unit}{product.originCountry ? ` · Origin ${product.originCountry}` : ""}</p>{product.description && <p className="mt-2 text-sm">{product.description}</p>}</div>
      <div className="rounded-lg border border-line bg-white p-2"><QRCodeSVG value={publicUrl} size={88} /></div>
    </div>
    <div className="flex flex-wrap items-center gap-3 text-xs"><span className="hash text-steel">Batch {product.id}</span><a className="font-semibold text-primary underline" href={publicUrl} target="_blank" rel="noreferrer">Public tracking page</a></div>
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="heading text-sm">Product journey</h4>{TRACEABILITY_ANCHOR && trace.data?.anchor && !trace.data.anchor.matchesOffchain && <button type="button" className="btn btn-ghost text-xs" disabled={anchorTx.busy || !!trace.data.anchor.unavailable || (!trace.data.anchor.registered && !exporter)} onClick={() => void anchorMissingCheckpoints()}>{anchorTx.busy ? anchorTx.statusMessage : trace.data.anchor.registered ? "Anchor missing checkpoints" : "Register & anchor product"}</button>}</div>
      {trace.data?.anchor?.unavailable && <p className="text-xs text-port">Could not read the on-chain anchor. Check the RPC and anchor address.</p>}
      {trace.isLoading && <p className="text-sm text-steel">Loading checkpoints…</p>}
      {trace.isError && <p className="text-sm text-port">Could not load checkpoints.</p>}
      {anchorTx.error && <p role="alert" className="text-xs text-port">{anchorTx.error.message}</p>}
      {trace.data?.anchor?.matchesOffchain && <p className="text-xs text-teal-deep">On-chain checkpoint chain verified ({trace.data.anchor.checkpointCount} checkpoints).</p>}
      {trace.data?.checkpoints.map((c) => <div key={c.id} className="border-l-2 border-primary/30 pl-3">
        <div className="flex flex-wrap items-center justify-between gap-2"><strong className="text-sm">{title(c.type)}</strong><time className="text-xs text-steel" dateTime={new Date(c.eventAt * 1000).toISOString()}>{new Date(c.eventAt * 1000).toLocaleString()}</time></div>
        <p className="text-xs text-steel">{[c.location, c.countryCode].filter(Boolean).join(" · ") || "Location not provided"} · {c.visibility === "public" ? "Public" : "Participants only"}</p>
        {c.notes && <p className="mt-1 text-sm">{c.notes}</p>}
        <p className="mt-1 break-all font-mono text-[10px] text-steel">SHA-256 {c.checkpointHash}</p>
      </div>)}
    </div>
    {events.length > 0 && <div><button type="button" className="btn btn-ghost" onClick={() => setShowForm((v) => !v)}>{showForm ? "Close checkpoint form" : "Add journey checkpoint"}</button>
      {showForm && <form className="mt-3 grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); addCheckpoint(current); setShowForm(false); }}>
        <label className="text-sm">Checkpoint type<select className="field mt-1" value={current.type} onChange={(e) => setForm({ ...current, type: e.target.value })}>{events.map((ev) => <option key={ev} value={ev}>{title(ev)}</option>)}</select></label>
        <label className="text-sm">Location<input className="field mt-1" maxLength={200} value={current.location} onChange={(e) => setForm({ ...current, location: e.target.value })} /></label>
        <label className="text-sm">Country (ISO-2)<input className="field mt-1" maxLength={2} value={current.countryCode} onChange={(e) => setForm({ ...current, countryCode: e.target.value.toUpperCase() })} /></label>
        <label className="text-sm">Visibility<select className="field mt-1" value={current.visibility} onChange={(e) => setForm({ ...current, visibility: e.target.value as "public" | "participants" })}><option value="participants">Deal participants only</option><option value="public">Public tracking page</option></select></label>
        <label className="text-sm sm:col-span-2">Notes<textarea className="field mt-1" rows={2} maxLength={1000} value={current.notes} onChange={(e) => setForm({ ...current, notes: e.target.value })} /></label>
        <div className="sm:col-span-2"><button className="btn btn-primary" disabled={saving}>{saving ? "Saving…" : "Save checkpoint"}</button>{error && <p role="alert" className="mt-2 text-sm text-port">{error}</p>}</div>
      </form>}
    </div>}
    <p className="text-xs text-steel">{TRACEABILITY_ANCHOR ? "Checkpoint commitments are anchored on Polygon; evidence and personal data stay off-chain." : "Checkpoint hashes are linked off-chain. Configure the traceability anchor address to publish commitments on Polygon."} QR visibility includes only checkpoints marked public.</p>
  </article>;
}
