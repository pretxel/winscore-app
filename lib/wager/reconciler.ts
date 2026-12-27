/**
 * Records deposits that landed on chain without the app hearing about it: a
 * closed tab, a lost callback, or a player who never reported the transaction.
 *
 * The proof is the Entry account itself, compared field by field with the intent.
 * Idempotent: an entry already recorded is left as it is.
 *
 * Runs as a cron job, as a manual operation, and before settling a round.
 */

import { createHash } from "node:crypto";
import { address, createSolanaRpc } from "@solana/kit";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { requireBytea } from "./bytea";
import { entryAccountMismatch } from "./entry-account";
import { getWagerEnv } from "./env";
import { addressFromBytes, deriveEntryPda, deriveWagerRoundPda } from "./pda";
import { persistVerifiedEntry } from "./verify-entry";

/** getMultipleAccounts accepts at most 100 addresses. */
const BATCH_SIZE = 100;
const SCHEDULED_LIMIT = 100;
/** How long the scheduled run keeps looking for a signature nobody reported. */
const UNREPORTED_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

export interface ReconcileOptions {
  /**
   * Check every unconfirmed intent of this round, whatever its state. A deposit
   * can land after its intent was marked failed or expired.
   */
  wagerRoundId?: string;
}

export async function reconcileWagerEntries(
  options: ReconcileOptions = {},
): Promise<{ reconciled: number; errors: number }> {
  const admin = createAdminSupabaseClient();
  const env = getWagerEnv();
  const rpc = createSolanaRpc(env.rpcUrl);

  const query = admin
    .from("wager_intents")
    .select(
      "id, pick_commitment, group_id, round_id, wallet_links!inner(wallet_address), wager_rounds!inner(stake_base_units)",
    )
    .order("created_at", { ascending: true });
  const since = new Date(Date.now() - UNREPORTED_WINDOW_MS).toISOString();
  const { data: pending, error } = await (options.wagerRoundId
    ? query.eq("wager_round_id", options.wagerRoundId).neq("state", "confirmed")
    : query
        .or(
          `state.in.(submitted,reconciliation_required),and(state.eq.awaiting_signature,updated_at.gte.${since})`,
        )
        .limit(SCHEDULED_LIMIT));
  if (error) throw new Error(`Failed to read pending intents: ${error.message}`);

  let reconciled = 0;
  let errors = 0;

  for (let start = 0; start < pending.length; start += BATCH_SIZE) {
    const batch = await Promise.all(
      pending.slice(start, start + BATCH_SIZE).map(async (intent) => {
        const entrant = addressFromBytes(
          requireBytea(intent.wallet_links.wallet_address, 32, "wallet_address"),
        );
        const wagerRound = await deriveWagerRoundPda(intent.group_id, intent.round_id);
        const entry = await deriveEntryPda(wagerRound.address, entrant);
        return { intent, entrant, wagerRound: wagerRound.address, entry: entry.address };
      }),
    );

    const { value: accounts, context } = await rpc
      .getMultipleAccounts(
        batch.map((b) => address(b.entry)),
        { encoding: "base64", commitment: "confirmed" },
      )
      .send();

    for (const [i, account] of accounts.entries()) {
      if (!account) continue; // no deposit
      const { intent, entrant, wagerRound, entry } = batch[i];
      try {
        const pickCommitment = requireBytea(intent.pick_commitment, 32, "pick_commitment");
        const intentHash = new Uint8Array(createHash("sha256").update(intent.id).digest());
        const stakeBaseUnits = BigInt(intent.wager_rounds.stake_base_units);
        const mismatch = entryAccountMismatch(
          account.owner,
          env.programId,
          new Uint8Array(Buffer.from(account.data[0], "base64")),
          { wagerRound, entrant, pickCommitment, intentHash, stakeBaseUnits },
        );
        if (mismatch) throw new Error(mismatch);

        await persistVerifiedEntry(intent.id, null, {
          entryPda: entry,
          stakeBaseUnits: stakeBaseUnits.toString(),
          walletAddress: entrant,
          wagerRoundKey: wagerRound,
          intentHash: Buffer.from(intentHash).toString("hex"),
          pickCommitment: Buffer.from(pickCommitment).toString("hex"),
          blockSlot: Number(context.slot),
        });
        reconciled++;
      } catch (err) {
        errors++;
        console.error(`[wager] intent ${intent.id} not reconciled:`, err);
      }
    }
  }

  return { reconciled, errors };
}
