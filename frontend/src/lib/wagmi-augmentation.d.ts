// `createConnector` is exported at runtime by wagmi but ships without type
// declarations. Augment the module so TypeScript can type-check code that
// imports it (used by the Privy embedded wallet connector in lib/privy.ts).
declare module "wagmi" {
  export function createConnector<T>(fn: (config: any) => T): T;
}
