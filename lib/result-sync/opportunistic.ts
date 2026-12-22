import { revalidateTag } from "next/cache";
import { after } from "next/server";
import { leagueTag } from "@/lib/cache-tags";
import { runMatchSync, runSync } from "@/lib/result-sync/core";
import { findStaleMatches, type StalenessShape } from "@/lib/result-sync/staleness";

// Per-instance, per-league debounce. Fluid Compute reuses instances across
// requests, so this meaningfully caps the trigger rate; the worst case (many
// cold instances) is a handful of extra idempotent runs, which the sources and
// the write path tolerate. Keyed by competition so traffic on one league's
// pages never holds back another league's run.
const MIN_INTERVAL_MS = 5 * 60 * 1000;
const lastAttemptAt = new Map<string, number>();

export type OpportunisticLeague = { slug: string; competitionId: string };

// Decide-and-claim: returns true at most once per MIN_INTERVAL_MS per league
// when the already-loaded match list contains a stale match. Claiming the slot
// before the run starts (rather than after it finishes) keeps concurrent
// renders from piling up runs.
export function shouldAttemptOpportunisticSync(
  matches: StalenessShape[],
  competitionId: string,
  now: Date = new Date(),
): boolean {
  if (!competitionId) return false;
  if (findStaleMatches(matches, now).length === 0) return false;
  const last = lastAttemptAt.get(competitionId) ?? 0;
  if (now.getTime() - last < MIN_INTERVAL_MS) return false;
  lastAttemptAt.set(competitionId, now.getTime());
  return true;
}

// Cron-not-firing safety net: piggyback on page traffic. Call from a dynamic
// server component render with the match list it already loaded and the
// league that list belongs to; the sync runs after the response is sent
// (next/server `after`) so the page pays only for the in-memory staleness
// scan. The run is scoped to that league — unscoped, runSync looks for a
// single active competition and, with several active, never reaches this
// league's feed. A run that wrote anything drops the league's cached reads;
// `after` callbacks run outside the render phase, where that is allowed.
export function maybeScheduleOpportunisticSync(
  matches: StalenessShape[],
  league: OpportunisticLeague,
  now: Date = new Date(),
): boolean {
  if (!shouldAttemptOpportunisticSync(matches, league.competitionId, now)) return false;
  after(async () => {
    try {
      const summary = await runSync({
        competitionId: league.competitionId,
        leagueSlug: league.slug,
      });
      console.log(`[result-sync:opportunistic] ${league.slug} summary:`, JSON.stringify(summary));
      if (summary.final + summary.live + summary.cancelled + summary.rescheduled > 0) {
        revalidateTag(leagueTag(league.slug), "max");
      }
    } catch (err) {
      console.error(`[result-sync:opportunistic] ${league.slug} run failed:`, err);
    }
  });
  return true;
}

// Per-match debounce, distinct from the matches-page 5-min window above. The
// live API hits this on a ~15s client poll while a match is in progress, so a
// tight window keeps ESPN fan-out to roughly one fetch per match per window
// per instance.
const MATCH_MIN_INTERVAL_MS = 15 * 1000;
const matchLastAttemptAt = new Map<string, number>();

type MatchSyncShape = { id: string; status: string };

// Schedule a per-match ESPN event+score sync after the response is sent. Never
// runs for terminal matches; debounced per match id. Returns whether a run was
// scheduled. Call from the per-match live API when the match isLive — a route
// handler, where invalidating a cache tag from `after` is allowed. A run that
// flipped the match live or final drops its league's cached reads, so the
// fixture list and leaderboard pick up the new score.
export function maybeScheduleMatchSync(match: MatchSyncShape, now: Date = new Date()): boolean {
  if (match.status === "final" || match.status === "cancelled") return false;
  const last = matchLastAttemptAt.get(match.id) ?? 0;
  if (now.getTime() - last < MATCH_MIN_INTERVAL_MS) return false;
  matchLastAttemptAt.set(match.id, now.getTime());
  after(async () => {
    try {
      const summary = await runMatchSync(match.id);
      console.log("[result-sync:match] summary:", JSON.stringify(summary));
      if (summary.applied && summary.leagueSlug) {
        revalidateTag(leagueTag(summary.leagueSlug), "max");
      }
    } catch (err) {
      console.error(`[result-sync:match] run failed for ${match.id}:`, err);
    }
  });
  return true;
}
