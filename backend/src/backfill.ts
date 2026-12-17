import { parseEventLogs, type Abi, type PublicClient } from "viem";
import { exec, tx, type Pool } from "./db.js";
import { applyEvent, type IndexedEvent } from "./deals.js";
import escrowAbi from "./abi/TradeEscrow.json" with { type: "json" };

export interface BackfillResult {
  dealId: string;
  inserted: boolean;
}

const ser = (v: unknown): string => (typeof v === "bigint" ? v.toString() : String(v));

/**
 * One-time targeted backfill: index a single DealOpened event from a
 * specific transaction hash into the deals table without touching the
 * global indexer cursor.
 *
 * Idempotent: running twice produces the same result. Uses INSERT IGNORE
 * on the events table so duplicate execution is a no-op.
 *
 * Does NOT modify the indexer cursor (last_block / last_hash in kv table).
 * The normal indexer can later process the same event safely because
 * INSERT IGNORE skips already-present rows.
 */
export async function backfillDeal(
  pool: Pool,
  client: PublicClient,
  escrow: `0x${string}`,
  txHash: `0x${string}`,
): Promise<BackfillResult> {
  // 1. Fetch the transaction receipt from the chain.
  const receipt = await client.getTransactionReceipt({ hash: txHash });

  // 2. Verify the transaction targeted the escrow contract.
  if (!receipt.to || receipt.to.toLowerCase() !== escrow.toLowerCase()) {
    throw new Error(
      `Transaction ${txHash} targets ${receipt.to ?? "null"}, not escrow contract ${escrow}`,
    );
  }

  // 3. Verify the transaction succeeded on-chain.
  if (receipt.status !== "success") {
    throw new Error(`Transaction ${txHash} did not succeed (status: ${receipt.status}).`);
  }

  // 4. Parse DealOpened events from the receipt logs.
  const parsed = parseEventLogs({
    abi: escrowAbi as Abi,
    logs: receipt.logs,
    eventName: "DealOpened",
  });

  if (parsed.length === 0) {
    throw new Error(`No DealOpened event found in transaction ${txHash}.`);
  }
  if (parsed.length > 1) {
    throw new Error(
      `Expected exactly 1 DealOpened event in transaction ${txHash}, found ${parsed.length}.`,
    );
  }

  const log = parsed[0]!;
  // A matching topic is not enough: only accept logs emitted by the configured
  // escrow contract, even if another contract emits an identical event.
  if (log.address.toLowerCase() !== escrow.toLowerCase()) {
    throw new Error(
      `DealOpened event was emitted by ${log.address}, not escrow contract ${escrow}.`,
    );
  }
  const args = log.args as Record<string, unknown>;
  if (typeof args.dealId !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(args.dealId)) {
    throw new Error(`DealOpened event in transaction ${txHash} has an invalid dealId.`);
  }
  const dealId = args.dealId.toLowerCase();

  // 5. Build the IndexedEvent from receipt + canonical block data. A receipt
  // can become stale during a reorg between receipt lookup and persistence.
  const block = await client.getBlock({ blockNumber: receipt.blockNumber });
  if (block.hash !== receipt.blockHash) {
    throw new Error(
      `Transaction ${txHash} is no longer canonical at block ${receipt.blockNumber}; retry after the chain settles.`,
    );
  }

  const event: IndexedEvent = {
    blockNumber: Number(receipt.blockNumber),
    logIndex: Number(log.logIndex),
    txHash: receipt.transactionHash,
    blockHash: block.hash,
    blockTime: Number(block.timestamp),
    dealId,
    name: log.eventName,
    args: Object.fromEntries(
      Object.entries(args).map(([k, v]) => [k, ser(v)]),
    ),
  };

  // 6. Insert the event and apply it in a single transaction.
  //    INSERT IGNORE makes this idempotent: if the event row already
  //    exists, affectedRows is 0 and applyEvent is not called.
  const inserted = await tx(pool, async (c) => {
    const res = await exec(
      c,
      `INSERT IGNORE INTO events (block_number, log_index, tx_hash, block_hash, block_time, deal_id, name, args)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        event.blockNumber,
        event.logIndex,
        event.txHash,
        event.blockHash,
        event.blockTime,
        event.dealId,
        event.name,
        JSON.stringify(event.args),
      ],
    );
    if (res.affectedRows > 0) {
      await applyEvent(c, event);
      return true;
    }
    return false;
  });

  return { dealId, inserted };
}
