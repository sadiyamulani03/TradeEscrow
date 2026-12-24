import type { Abi } from "viem";

export const traceabilityAbi = [
  { type: "function", name: "registerProduct", stateMutability: "nonpayable", inputs: [{ name: "productId", type: "bytes32" }, { name: "dealId", type: "bytes32" }, { name: "exporter", type: "address" }, { name: "importer", type: "address" }], outputs: [] },
  { type: "function", name: "anchorCheckpoint", stateMutability: "nonpayable", inputs: [{ name: "productId", type: "bytes32" }, { name: "previousHash", type: "bytes32" }, { name: "checkpointHash", type: "bytes32" }], outputs: [] },
  { type: "function", name: "getProduct", stateMutability: "view", inputs: [{ name: "productId", type: "bytes32" }], outputs: [{ name: "product", type: "tuple", components: [{ name: "dealId", type: "bytes32" }, { name: "exporter", type: "address" }, { name: "importer", type: "address" }, { name: "latestHash", type: "bytes32" }, { name: "checkpointCount", type: "uint64" }, { name: "exists", type: "bool" }] }] },
  { type: "event", name: "ProductRegistered", anonymous: false, inputs: [{ indexed: true, name: "productId", type: "bytes32" }, { indexed: true, name: "dealId", type: "bytes32" }, { indexed: false, name: "exporter", type: "address" }, { indexed: false, name: "importer", type: "address" }] },
  { type: "event", name: "CheckpointAnchored", anonymous: false, inputs: [{ indexed: true, name: "productId", type: "bytes32" }, { indexed: true, name: "sequence", type: "uint64" }, { indexed: false, name: "previousHash", type: "bytes32" }, { indexed: false, name: "checkpointHash", type: "bytes32" }, { indexed: true, name: "actor", type: "address" }] },
] as const satisfies Abi;
