import "server-only";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

/**
 * Recompute a round's pot and participant count from its recorded entries.
 * Recomputing instead of incrementing keeps retries from counting twice.
 */
export async function refreshRoundTotals(
  wagerRoundId: string,
): Promise<{ potTotal: bigint; participantCount: number }> {
  const admin = createAdminSupabaseClient();

  const { data: entries, error } = await admin
    .from("wager_entries")
    .select("stake_base_units")
    .eq("wager_round_id", wagerRoundId)
    .in("state", ["confirmed", "locked", "settled"]);
  if (error) throw new Error(`Failed to read round entries: ${error.message}`);

  const potTotal = entries.reduce((sum, e) => sum + BigInt(e.stake_base_units), BigInt(0));
  const { error: updateError } = await admin
    .from("wager_rounds")
    .update({ pot_total_base_units: Number(potTotal), participant_count: entries.length })
    .eq("id", wagerRoundId);
  if (updateError) throw new Error(`Failed to update round totals: ${updateError.message}`);

  return { potTotal, participantCount: entries.length };
}
