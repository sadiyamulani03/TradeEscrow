export const identityArbiterRegistryAbi = [
  {
    type: "function",
    name: "didController",
    stateMutability: "view",
    inputs: [{ name: "didHash", type: "bytes32" }],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "roleCredentials",
    stateMutability: "view",
    inputs: [
      { name: "didHash", type: "bytes32" },
      { name: "role", type: "bytes32" },
    ],
    outputs: [
      { name: "status", type: "uint8" },
      { name: "proofHash", type: "bytes32" },
      { name: "expiresAt", type: "uint40" },
    ],
  },
  {
    type: "function",
    name: "reviewers",
    stateMutability: "view",
    inputs: [{ name: "reviewer", type: "address" }],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "registerIdentity",
    stateMutability: "nonpayable",
    inputs: [
      { name: "wallet", type: "address" },
      { name: "didHash", type: "bytes32" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "reviewRole",
    stateMutability: "nonpayable",
    inputs: [
      { name: "wallet", type: "address" },
      { name: "role", type: "bytes32" },
      { name: "approved", type: "bool" },
      { name: "proofHash", type: "bytes32" },
      { name: "expiresAt", type: "uint40" },
    ],
    outputs: [],
  },
] as const;
