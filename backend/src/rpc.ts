import { type PublicClient } from "viem";

export interface RpcMetrics {
  primaryFailures: number;
  fallbackFailures: number;
  usingFallback: boolean;
}

export function createFailoverRpcClient(
  primary: PublicClient,
  fallback: PublicClient | null,
): PublicClient & { rpcMetrics: () => RpcMetrics } {
  const metrics = { primaryFailures: 0, fallbackFailures: 0, usingFallback: false };

  const handler: ProxyHandler<PublicClient> = {
    get(target, prop, receiver) {
      if (prop === "rpcMetrics") {
        return () => ({ ...metrics });
      }
      if (typeof prop !== "string") return Reflect.get(target, prop, receiver);
      const value = (target as unknown as Record<string, unknown>)[prop];
      if (typeof value === "function") {
        return async (...args: unknown[]) => {
          const clients: PublicClient[] = [target];
          if (fallback) clients.push(fallback);
          let lastErr: unknown = null;
          for (let i = 0; i < clients.length; i++) {
            try {
              metrics.usingFallback = i > 0;
              const fn = (clients[i] as unknown as Record<string, (...args: unknown[]) => unknown>)[prop as string];
              if (!fn) throw new Error(`Method ${prop as string} not found`);
              return await fn.apply(clients[i], args);
            } catch (err) {
              lastErr = err;
              if (i === 0) metrics.primaryFailures++;
              else metrics.fallbackFailures++;
            }
          }
          throw lastErr;
        };
      }
      return value;
    },
  };

  return new Proxy(primary, handler) as PublicClient & { rpcMetrics: () => RpcMetrics };
}