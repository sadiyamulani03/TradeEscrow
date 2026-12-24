import { parseEventLogs, type Abi, type PublicClient } from "viem";
import { exec, kvGet, kvSet, rows, tx, type Pool } from "./db.js";
import { applyEvent, rebuildDeals, type IndexedEvent } from "./deals.js";
import escrowAbi from "./abi/TradeEscrow.json" with { type: "json" };

export interface IndexerOptions {
  escrow: `0x${string}`;
  startBlock: number;
  confirmations: number;
  chunk: number;
  reorgDepth: number;
  /** ABI used to parse logs; defaults to the V1 escrow ABI. */
  abi?: Abi;
  /** Prefix for cursor keys so V1 and V2 indexers never collide. */
  cursorPrefix?: string;
  /** Address recorded as the source contract on every indexed event and deal row. */
  contractAddress?: `0x${string}`;
}

export interface IndexerStatus {
  lastBlock: number | null;
  head: number | null;
  lag: number | null;
  running: boolean;
  lastError: string | null;
  eventsIndexed: number;
  reorgsDetected: number;
  rpcFailures: number;
  lastSyncAt: number | null;
}

const ser = (v: unknown): string => (typeof v === "bigint" ? v.toString() : String(v));

export class Indexer {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private head: number | null = null;
  private last: number | null = null;
  private lastError: string | null = null;
  private eventsIndexed = 0;
  private reorgsDetected = 0;
  private lastSyncAt: number | null = null;

  constructor(
    private pool: Pool,
    private client: PublicClient,
    private opts: IndexerOptions,
    private log: { info: (o: unknown, m?: string) => void; error: (o: unknown, m?: string) => void } = console as never,
  ) {}

  async lastBlock(): Promise<number> {
    const v = await kvGet(this.pool, `${this.opts.cursorPrefix ?? ""}last_block`);
    this.last = v === undefined ? this.opts.startBlock - 1 : Number(v);
    return this.last;
  }

  status(): IndexerStatus {
    const rpc = (this.client as unknown as { rpcMetrics?: () => { primaryFailures: number; fallbackFailures: number; usingFallback: boolean } } | undefined);
    return {
      lastBlock: this.last,
      head: this.head,
      lag: this.head === null || this.last === null ? null : Math.max(0, this.head - this.last),
      running: this.timer !== null,
      lastError: this.lastError,
      eventsIndexed: this.eventsIndexed,
      reorgsDetected: this.reorgsDetected,
      rpcFailures: rpc?.rpcMetrics ? rpc.rpcMetrics().primaryFailures + rpc.rpcMetrics().fallbackFailures : 0,
      lastSyncAt: this.lastSyncAt,
    };
  }

  /** Detect a reorg by comparing the stored hash of our last block with the chain; rewind if different. */
  private async handleReorg(): Promise<void> {
    const hashKey = `${this.opts.cursorPrefix ?? ""}last_hash`;
    const blockKey = `${this.opts.cursorPrefix ?? ""}last_block`;
    const last = await this.lastBlock();
    const storedHash = await kvGet(this.pool, hashKey);
    if (last < this.opts.startBlock || !storedHash) return;
    // A temporary RPC failure is not evidence of a chain reorganisation.
    // Let the polling loop retry instead of deleting valid indexed history.
    const onChain = await this.client.getBlock({ blockNumber: BigInt(last) });
    if (onChain.hash === storedHash) return;

    const newLast = Math.max(this.opts.startBlock - 1, last - this.opts.reorgDepth);
    this.log.info({ last, newLast }, "reorg detected, rewinding");
    this.reorgsDetected++;
    await tx(this.pool, async (c) => {
      const affected = await rows<{ deal_id: string }>(c, "SELECT DISTINCT deal_id FROM events WHERE block_number > ? AND contract_address = ?", [newLast, this.opts.contractAddress ?? this.opts.escrow]);
      await exec(c, "DELETE FROM events WHERE block_number > ? AND contract_address = ?", [newLast, this.opts.contractAddress ?? this.opts.escrow]);
      await rebuildDeals(c, affected.map((r) => r.deal_id));
      await kvSet(c, blockKey, String(newLast));
      await kvSet(c, hashKey, ""); // hash at newLast is unknown; accept it and re-sync forward
    });
    this.last = newLast;
  }

  /** Index everything up to (head - confirmations). Safe to call repeatedly; idempotent. */
  async syncOnce(): Promise<{ from: number; to: number; events: number }> {
    const headBig = await this.client.getBlockNumber({ cacheTime: 0 }); // viem caches this by default; we need the real head
    this.head = Number(headBig);
    const safe = this.head - this.opts.confirmations;

    await this.handleReorg();

    let from = (await this.lastBlock()) + 1;
    let total = 0;
    const startedAt = from;
    const abi = this.opts.abi ?? escrowAbi as Abi;
    const contractAddress = this.opts.contractAddress ?? this.opts.escrow;
    while (from <= safe) {
      const initialTo = Math.min(from + this.opts.chunk - 1, safe);
      const { logs, toBlock } = await this.fetchLogsWithRetry(from, initialTo);
      const parsed = parseEventLogs({ abi, logs, strict: false });

      const blockNums = [...new Set([...parsed.map((l) => Number(l.blockNumber)), toBlock])];
      const blocks = new Map<number, { time: number; hash: string }>();
      await Promise.all(
        blockNums.map(async (n) => {
          const b = await this.client.getBlock({ blockNumber: BigInt(n) });
          blocks.set(n, { time: Number(b.timestamp), hash: b.hash });
        }),
      );

      const events: IndexedEvent[] = [];
      for (const l of parsed) {
        const name = (l as { eventName?: string }).eventName;
        const args = (l as { args?: Record<string, unknown> }).args ?? {};
        if (!name || !args.dealId) continue; // FeeUpdated / TreasuryUpdated carry no deal
        const b = blocks.get(Number(l.blockNumber))!;
        events.push({
          blockNumber: Number(l.blockNumber),
          logIndex: Number(l.logIndex),
          txHash: l.transactionHash as string,
          blockHash: b.hash,
          blockTime: b.time,
          dealId: String(args.dealId).toLowerCase(),
          sourceAddress: contractAddress.toLowerCase(),
          name,
          args: Object.fromEntries(Object.entries(args).map(([k, v]) => [k, ser(v)])),
        });
      }
      events.sort((x, y) => x.blockNumber - y.blockNumber || x.logIndex - y.logIndex);

      await tx(this.pool, async (c) => {
        for (const ev of events) {
          const res = await exec(
            c,
            `INSERT IGNORE INTO events (block_number, log_index, tx_hash, block_hash, block_time, deal_id, name, args, contract_address)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [ev.blockNumber, ev.logIndex, ev.txHash, ev.blockHash, ev.blockTime, ev.dealId, ev.name, JSON.stringify(ev.args), ev.sourceAddress ?? contractAddress],
          );
          if (res.affectedRows > 0) await applyEvent(c, ev);
        }
        await kvSet(c, `${this.opts.cursorPrefix ?? ""}last_block`, String(toBlock));
        await kvSet(c, `${this.opts.cursorPrefix ?? ""}last_hash`, blocks.get(toBlock)!.hash);
      });
      this.last = toBlock;
      total += events.length;
      from = toBlock + 1;
    }
    this.lastError = null;
    this.lastSyncAt = Date.now();
    this.eventsIndexed += total;
    return { from: startedAt, to: Math.max(startedAt - 1, Math.min(safe, this.head)), events: total };
  }

  /**
   * Fetch logs with bounded exponential backoff retries (1s, 2s, 4s).
   * Before every retry the block height is refreshed and toBlock is recalculated
   * so the range never exceeds the responding node's safe head.
   * Returns only on success; throws after all retries are exhausted so the
   * outer polling handler records the error without advancing the cursor.
   */
  private async fetchLogsWithRetry(
    from: number,
    initialTo: number,
  ): Promise<{ logs: Awaited<ReturnType<PublicClient["getLogs"]>>; toBlock: number }> {
    const backoffMs = [1000, 2000, 4000];
    let currentTo = initialTo;
    let lastErr: unknown = null;

    const sanitizeError = (err: unknown): unknown => {
      if (err instanceof Error) return { name: err.name, message: err.message };
      return String(err);
    };

    for (let attempt = 0; attempt <= backoffMs.length; attempt++) {
      const attemptNum = attempt + 1;
      try {
        this.log.info(
          { attempt: attemptNum, fromBlock: from, toBlock: currentTo, phase: "getLogs", result: "attempting" },
          "indexer getLogs attempt",
        );
        const logs = await this.client.getLogs({ address: this.opts.escrow, fromBlock: BigInt(from), toBlock: BigInt(currentTo) });
        this.log.info(
          { attempt: attemptNum, fromBlock: from, toBlock: currentTo, phase: "getLogs", result: "success" },
          "indexer getLogs success",
        );
        return { logs, toBlock: currentTo };
      } catch (err) {
        lastErr = err;
        const safeErr = sanitizeError(err);
        this.log.info(
          { attempt: attemptNum, fromBlock: from, toBlock: currentTo, phase: "getLogs", result: "error", error: safeErr },
          "indexer getLogs attempt failed",
        );
        if (attempt === backoffMs.length) {
          this.log.info(
            { attempt: "exhausted", fromBlock: from, toBlock: initialTo, phase: "getLogs", error: safeErr },
            "indexer getLogs retries exhausted",
          );
          break;
        }

        let refreshedHead: number | null = null;
        let safe: number | null = null;
        try {
          const headBig = await this.client.getBlockNumber({ cacheTime: 0 });
          refreshedHead = Number(headBig);
          this.head = refreshedHead;
          safe = refreshedHead - this.opts.confirmations;
          this.log.info(
            { attempt: attemptNum, fromBlock: from, toBlock: currentTo, phase: "getBlockNumber", refreshedHead, safe, result: "success" },
            "indexer getBlockNumber refresh success",
          );
        } catch (headErr) {
          this.log.info(
            { attempt: attemptNum, fromBlock: from, toBlock: currentTo, phase: "getBlockNumber", result: "error", error: sanitizeError(headErr) },
            "indexer getBlockNumber refresh failed",
          );
          throw err;
        }

        if (safe !== null && safe < from) {
          this.log.info(
            { attempt: attemptNum, fromBlock: from, toBlock: currentTo, phase: "getLogs", refreshedHead, safe, result: "skipped", reason: "safeHeadBelowFromBlock" },
            "indexer getLogs range skipped",
          );
          throw err;
        }
        currentTo = Math.min(from + this.opts.chunk - 1, safe ?? initialTo, initialTo);

        await new Promise((resolve) => setTimeout(resolve, backoffMs[attempt]));
      }
    }
    throw lastErr;
  }

  start(intervalMs: number): void {
    if (this.timer) return;
    const tick = async () => {
      if (this.busy) return;
      this.busy = true;
      try {
        const r = await this.syncOnce();
        if (r.events > 0) this.log.info(r, "indexed events");
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : String(err);
        this.log.error({ err: this.lastError }, "index sync failed");
      } finally {
        this.busy = false;
      }
    };
    void tick();
    this.timer = setInterval(tick, intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
