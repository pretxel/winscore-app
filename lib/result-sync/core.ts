import { isConfirmedMatch } from "@/lib/match-utils";
import { syncMatchEvents } from "@/lib/result-sync/events";
import { espnProvider } from "@/lib/result-sync/providers/espn";
import { footballDataProvider } from "@/lib/result-sync/providers/football-data";
import { findStaleMatches, isStaleMatch } from "@/lib/result-sync/staleness";
import type {
  LocalMatch,
  ProviderConfig,
  RemoteMatch,
  ResultProvider,
  RunSummary,
} from "@/lib/result-sync/types";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { normalizeTeamName } from "@/lib/team-name-aliases";

// Order matters: first available provider is primary, the rest are fallbacks.
export function defaultProviders(): ResultProvider[] {
  return [footballDataProvider, espnProvider];
}

export function availableProviders(
  providers: ResultProvider[] = defaultProviders(),
): ResultProvider[] {
  return providers.filter((p) => p.available());
}

export type RunSyncOptions = {
  providers?: ResultProvider[];
  now?: Date;
  // Which competition to sync. Defaults to the active competition, so the cron
  // route stays parameterless while admin can sync a non-active draft.
  competitionId?: string;
  // League slug for the `x-league` header, scoping the score recompute + views
  // to this league. The per-league cron loop passes it alongside competitionId.
  leagueSlug?: string;
};

// Per-day fallback sources cost one request per date; during a normal World
// Cup the unresolved backlog is 1-2 days, so this cap only bites when the sync
// has been dead for two weeks. Capped dates are logged, never silently lost.
const MAX_FALLBACK_DATES = 14;

// UTC dates (most recent first) on which a local match could plausibly have a
// result we're missing: confirmed teams, non-terminal status, kickoff in the
// past. Drives the per-date fallback fetches.
function candidateDates(locals: LocalMatch[], now: Date): string[] {
  const dates = new Set<string>();
  for (const m of locals) {
    if (m.status === "final" || m.status === "cancelled") continue;
    if (!isConfirmedMatch(m)) continue;
    const kickoff = Date.parse(m.kickoff_at);
    if (Number.isNaN(kickoff) || kickoff > now.getTime()) continue;
    dates.add(m.kickoff_at.slice(0, 10));
  }
  const sorted = [...dates].sort().reverse();
  if (sorted.length > MAX_FALLBACK_DATES) {
    console.warn(
      `[result-sync] capping fallback dates: ${sorted.length} candidate days, fetching newest ${MAX_FALLBACK_DATES}`,
    );
  }
  return sorted.slice(0, MAX_FALLBACK_DATES);
}

type AdminClient = ReturnType<typeof createAdminSupabaseClient>;

// How far a provider's kickoff may sit from the seeded one and still be the
// same fixture. Seeds carry provisional dates and league games get moved by
// international breaks and TV picks, so this is generous; a team pair only
// repeats within a season for two-legged ties months apart, which the
// nearest-kickoff rule below still keeps apart.
const RESCHEDULE_WINDOW_MS = 120 * 24 * 60 * 60 * 1000;

function pairKey(home: string, away: string): string {
  return `${home}|${away}`;
}

// Resolve the local row a remote row refers to: the exact (home, away, day)
// key first, else the nearest same-pair fixture inside the reschedule window.
// The date-keyed index alone missed every fixture whose seeded day differed
// from the real one, which left whole matchdays permanently stale.
function findLocal(
  byKey: Map<string, LocalMatch>,
  byPair: Map<string, LocalMatch[]>,
  home: string,
  away: string,
  remoteUtc: string,
): LocalMatch | undefined {
  const exact = byKey.get(`${home}|${away}|${remoteUtc.slice(0, 10)}`);
  if (exact) return exact;
  const candidates = byPair.get(pairKey(home, away));
  if (!candidates || candidates.length === 0) return undefined;
  const remoteMs = Date.parse(remoteUtc);
  if (Number.isNaN(remoteMs)) return undefined;
  let best: LocalMatch | undefined;
  let bestDelta = Number.POSITIVE_INFINITY;
  for (const c of candidates) {
    const delta = Math.abs(Date.parse(c.kickoff_at) - remoteMs);
    if (delta < bestDelta) {
      best = c;
      bestDelta = delta;
    }
  }
  return bestDelta <= RESCHEDULE_WINDOW_MS ? best : undefined;
}

// Bring the local kickoff in line with the provider's. Finals and
// cancellations are left alone (their date no longer matters and a final is
// immutable to feeds); everything else follows the feed, which moves the lock
// time and the fixture list with it. Returns false when the write failed.
async function reconcileKickoff(
  admin: AdminClient,
  local: LocalMatch,
  remoteUtc: string,
  providerName: string,
  summary: RunSummary,
): Promise<boolean> {
  if (local.status === "final" || local.status === "cancelled") return true;
  const remoteMs = Date.parse(remoteUtc);
  const localMs = Date.parse(local.kickoff_at);
  if (Number.isNaN(remoteMs) || Number.isNaN(localMs)) return true;
  if (Math.abs(remoteMs - localMs) < 60 * 1000) return true;

  const iso = new Date(remoteMs).toISOString();
  const { error } = await admin
    .from("matches")
    .update({ kickoff_at: iso })
    .eq("id", local.id)
    .neq("status", "final");
  if (error) {
    summary.errors++;
    console.error(
      `[result-sync:${providerName}] kickoff update failed for ${local.id}:`,
      error.message,
    );
    return false;
  }
  console.log(
    `[result-sync:${providerName}] rescheduled ${local.home_team} vs ${local.away_team}: ${local.kickoff_at} -> ${iso}`,
  );
  local.kickoff_at = iso;
  summary.rescheduled++;
  return true;
}

// Mirror one batch of remote rows into the matched local rows. Mutates
// `summary` and the in-memory `locals` (via byKey) so staleness re-checks and
// later batches see what this batch wrote. Ids of fixtures the feed reports
// postponed are collected into `postponed`. Returns how many rows were written.
async function applyRemote(
  admin: AdminClient,
  byKey: Map<string, LocalMatch>,
  byPair: Map<string, LocalMatch[]>,
  remote: RemoteMatch[],
  providerName: string,
  summary: RunSummary,
  postponed: Set<string> = new Set(),
): Promise<number> {
  let written = 0;

  for (const r of remote) {
    const home = normalizeTeamName(r.homeTeam?.name ?? null);
    const away = normalizeTeamName(r.awayTeam?.name ?? null);
    const utc = r.utcDate ?? "";
    const date = utc.slice(0, 10);
    if (!home || !away || !date) continue;

    const local = findLocal(byKey, byPair, home, away, utc);
    if (!local) {
      summary.unmatched++;
      console.warn(`[result-sync:${providerName}] unmatched remote: ${home} vs ${away} @ ${date}`);
      continue;
    }
    summary.matched++;

    // Schedule first, result second: a moved fixture must carry its real
    // kickoff even when its result is not in yet.
    if (!(await reconcileKickoff(admin, local, utc, providerName, summary))) continue;

    const status = (r.status ?? "").toUpperCase();
    const fullTime = r.score?.fullTime;
    let touched = false;

    // Postponed: there is no local status for it, so the row stays scheduled
    // and follows the feed's kickoff once a new date is published. Recorded so
    // the run does not report it as an overdue result.
    if (status === "POSTPONED") {
      if (local.status === "scheduled") postponed.add(local.id);
      continue;
    }

    // FINISHED / AWARDED → write score + status='final'.
    if (
      (status === "FINISHED" || status === "AWARDED") &&
      fullTime?.home != null &&
      fullTime.away != null
    ) {
      if (local.status === "final") {
        // A final is immutable to every provider — score corrections go
        // through the admin form, never through a feed. Identical payloads
        // skip the redundant UPDATE but still recompute, healing a
        // previously failed compute_match_scores call (the idempotent
        // re-run contract: public.scores must converge even if a past
        // run's RPC errored after its write succeeded).
        const identical = local.home_score === fullTime.home && local.away_score === fullTime.away;
        if (identical) {
          const { error: rpcErr } = await admin.rpc("compute_match_scores", {
            p_match_id: local.id,
          });
          if (rpcErr) {
            summary.errors++;
            console.error(
              `[result-sync:${providerName}] recompute failed for ${local.id}:`,
              rpcErr.message,
            );
          } else {
            summary.recomputed++;
          }
        }
        continue;
      }
      // .neq guards the race with a concurrent admin edit: the local
      // snapshot was loaded at run start, so the DB — not the snapshot —
      // has the final word on whether the row is already final.
      const { error } = await admin
        .from("matches")
        .update({
          home_score: fullTime.home,
          away_score: fullTime.away,
          status: "final",
        })
        .eq("id", local.id)
        .neq("status", "final");
      if (error) {
        summary.errors++;
        console.error(
          `[result-sync:${providerName}] update final failed for ${local.id}:`,
          error.message,
        );
        continue;
      }
      local.home_score = fullTime.home;
      local.away_score = fullTime.away;
      local.status = "final";
      summary.final++;
      touched = true;
    } else if (
      (status === "IN_PLAY" || status === "PAUSED") &&
      local.status !== "final" &&
      local.status !== "live"
    ) {
      // Flip to live, but never downgrade a final — including one written
      // by an admin after this run's snapshot was loaded (hence .neq).
      const { error } = await admin
        .from("matches")
        .update({ status: "live" })
        .eq("id", local.id)
        .neq("status", "final");
      if (error) {
        summary.errors++;
        console.error(
          `[result-sync:${providerName}] update live failed for ${local.id}:`,
          error.message,
        );
        continue;
      }
      local.status = "live";
      summary.live++;
      touched = true;
    } else if (status === "CANCELLED" && local.status !== "final" && local.status !== "cancelled") {
      // Never cancel a final — a result is immutable to feeds (hence .neq).
      // The recompute below clears any scores the fixture had.
      const { error } = await admin
        .from("matches")
        .update({ status: "cancelled" })
        .eq("id", local.id)
        .neq("status", "final");
      if (error) {
        summary.errors++;
        console.error(
          `[result-sync:${providerName}] update cancelled failed for ${local.id}:`,
          error.message,
        );
        continue;
      }
      local.status = "cancelled";
      summary.cancelled++;
      touched = true;
    }

    if (touched) {
      written++;
      const { error: rpcErr } = await admin.rpc("compute_match_scores", {
        p_match_id: local.id,
      });
      if (rpcErr) {
        summary.errors++;
        console.error(
          `[result-sync:${providerName}] recompute failed for ${local.id}:`,
          rpcErr.message,
        );
        continue;
      }
      summary.recomputed++;
    }
  }

  return written;
}

// One sync run: fetch through the provider chain, mirror into public.matches,
// recompute touched scores, and report staleness. Escalates to the fallback
// provider when the primary hard-fails, returns nothing, or leaves stale
// matches behind. Never throws on provider failures — only on the local DB
// being unreachable.
export async function runSync(opts: RunSyncOptions = {}): Promise<RunSummary> {
  const now = opts.now ?? new Date();
  const providers = availableProviders(opts.providers ?? defaultProviders());

  const summary: RunSummary = {
    fetched: 0,
    matched: 0,
    live: 0,
    final: 0,
    recomputed: 0,
    unmatched: 0,
    errors: 0,
    source: "none",
    stale: 0,
    staleResolved: 0,
    rescheduled: 0,
    cancelled: 0,
    postponed: 0,
  };

  const admin = createAdminSupabaseClient(opts.leagueSlug);

  // Resolve the competition to sync (default: the active one) and its provider
  // config. Loading and the dedupe key are scoped to this competition so two
  // competitions sharing a date/teams cannot collide.
  const compQuery = admin.from("competitions").select("id, providers");
  const { data: comp } = opts.competitionId
    ? await compQuery.eq("id", opts.competitionId).maybeSingle()
    : await compQuery.eq("status", "active").maybeSingle();
  const competitionId = comp?.id ?? opts.competitionId;
  const providerConfig = (comp?.providers ?? undefined) as ProviderConfig | undefined;

  let matchesQuery = admin
    .from("matches")
    .select("id, home_team, away_team, kickoff_at, home_score, away_score, status");
  if (competitionId) matchesQuery = matchesQuery.eq("competition_id", competitionId);
  const { data: localRows, error: loadErr } = await matchesQuery;
  if (loadErr) {
    throw new Error(`Failed to load local matches: ${loadErr.message}`);
  }
  const locals = (localRows ?? []) as LocalMatch[];

  // Index local matches by (home|away|YYYY-MM-DD) for O(1) lookup. The set is
  // already competition-scoped by the query above, so this key is unambiguous.
  const byKey = new Map<string, LocalMatch>();
  const byPair = new Map<string, LocalMatch[]>();
  for (const m of locals) {
    byKey.set(`${m.home_team}|${m.away_team}|${m.kickoff_at.slice(0, 10)}`, m);
    const pair = pairKey(m.home_team, m.away_team);
    const list = byPair.get(pair);
    if (list) list.push(m);
    else byPair.set(pair, [m]);
  }

  const staleAtStart = findStaleMatches(locals, now);
  const postponed = new Set<string>();
  // Overdue and not reported postponed by any feed this run.
  const overdue = () => findStaleMatches(locals, now).filter((m) => !postponed.has(m.id));
  const dates = candidateDates(locals, now);
  const [primary, fallback] = providers;

  // Main fetch: primary first; full fallback run on hard failure or an empty
  // payload (an empty competition feed mid-tournament is a failure in
  // disguise, not a result).
  let remote: RemoteMatch[] = [];
  if (primary) {
    try {
      remote = await primary.fetchMatches(dates, providerConfig, now);
      if (remote.length > 0) {
        summary.source = primary.name;
      } else {
        console.warn(`[result-sync] ${primary.name} returned 0 matches`);
      }
    } catch (err) {
      summary.errors++;
      console.error(`[result-sync] ${primary.name} fetch failed:`, err);
    }
  }
  if (summary.source === "none" && fallback) {
    try {
      remote = await fallback.fetchMatches(dates, providerConfig, now);
      // `source` means "whose data was applied" — an empty fallback payload
      // applied nothing, so the run stays source: "none".
      if (remote.length > 0) {
        summary.source = fallback.name;
      } else {
        console.warn(`[result-sync] ${fallback.name} returned 0 matches`);
      }
    } catch (err) {
      summary.errors++;
      console.error(`[result-sync] ${fallback.name} fetch failed:`, err);
      remote = [];
    }
  }

  if (summary.source !== "none") {
    summary.fetched += remote.length;
    await applyRemote(admin, byKey, byPair, remote, summary.source, summary, postponed);
  }

  // Targeted escalation: the primary "succeeded" but left overdue matches
  // unresolved — ask the fallback about just those days.
  if (primary && fallback && summary.source === primary.name) {
    const staleAfterMain = overdue();
    if (staleAfterMain.length > 0) {
      const staleDates = [...new Set(staleAfterMain.map((m) => m.kickoff_at.slice(0, 10)))];
      try {
        const extra = await fallback.fetchMatches(staleDates, providerConfig, now);
        summary.fetched += extra.length;
        const written = await applyRemote(
          admin,
          byKey,
          byPair,
          extra,
          fallback.name,
          summary,
          postponed,
        );
        if (written > 0) summary.source = fallback.name;
      } catch (err) {
        summary.errors++;
        console.error(`[result-sync] ${fallback.name} escalation fetch failed:`, err);
      }
    }
  }

  summary.stale = overdue().length;
  summary.postponed = postponed.size;
  summary.staleResolved = staleAtStart.filter((m) => !isStaleMatch(m, now)).length;

  return summary;
}

export type MatchSyncSummary = {
  matchId: string;
  // score/status flipped to live/final this run
  applied: boolean;
  // resulting status after the run
  status: string;
  // match_events rows upserted
  events: number;
  // match was final/cancelled (or missing) → nothing fetched
  skipped: boolean;
  errors: number;
  // Slug of the match's league, so the caller can invalidate its cache tag.
  leagueSlug: string | null;
};

// Per-match sync scoped to a single match id, distinct from the full runSync.
// Applies that match's ESPN score/status (keyless scoreboard) AND its
// play-by-play events. Both steps are isolated: an event-ingestion failure
// never blocks or rolls back the score write, and vice versa. Never runs for
// final/cancelled matches. Used by the live API's opportunistic refresh.
export async function runMatchSync(
  matchId: string,
  opts: { now?: Date } = {},
): Promise<MatchSyncSummary> {
  void opts;
  const admin = createAdminSupabaseClient();
  const out: MatchSyncSummary = {
    matchId,
    applied: false,
    status: "",
    events: 0,
    skipped: false,
    errors: 0,
    leagueSlug: null,
  };

  const { data: row, error } = await admin
    .from("matches")
    .select("id, home_team, away_team, kickoff_at, home_score, away_score, status, competition_id")
    .eq("id", matchId)
    .maybeSingle();
  if (error) {
    throw new Error(`Failed to load match ${matchId}: ${error.message}`);
  }
  if (!row) {
    out.skipped = true;
    return out;
  }

  const local = row as LocalMatch & { competition_id: string };
  out.status = local.status;
  if (local.status === "final" || local.status === "cancelled") {
    out.skipped = true;
    return out;
  }

  // Provider config from the match's own competition (not necessarily active).
  const { data: comp } = await admin
    .from("competitions")
    .select("providers, slug")
    .eq("id", local.competition_id)
    .maybeSingle();
  const providerConfig = (comp?.providers ?? undefined) as ProviderConfig | undefined;
  out.leagueSlug = comp?.slug ?? null;

  const byKey = new Map<string, LocalMatch>();
  byKey.set(`${local.home_team}|${local.away_team}|${local.kickoff_at.slice(0, 10)}`, local);
  const byPair = new Map<string, LocalMatch[]>([
    [pairKey(local.home_team, local.away_team), [local]],
  ]);

  // 1) Score/status via ESPN scoreboard. Isolated.
  const scoreSummary: RunSummary = {
    fetched: 0,
    matched: 0,
    live: 0,
    final: 0,
    recomputed: 0,
    unmatched: 0,
    errors: 0,
    source: "espn",
    stale: 0,
    staleResolved: 0,
    rescheduled: 0,
    cancelled: 0,
    postponed: 0,
  };
  try {
    const date = local.kickoff_at.slice(0, 10);
    const remote = await espnProvider.fetchMatches([date], providerConfig);
    await applyRemote(admin, byKey, byPair, remote, "espn", scoreSummary);
    out.applied = scoreSummary.live > 0 || scoreSummary.final > 0;
    out.status = local.status; // applyRemote mutated `local` in place
  } catch (err) {
    out.errors++;
    console.error(`[match-sync] score sync failed for ${matchId}:`, err);
  }

  // 2) Play-by-play events. Isolated: never blocks the score write above.
  try {
    out.events = await syncMatchEvents(
      admin,
      {
        id: local.id,
        home_team: local.home_team,
        away_team: local.away_team,
        kickoff_at: local.kickoff_at,
      },
      providerConfig,
    );
  } catch (err) {
    out.errors++;
    console.error(`[match-sync] event sync failed for ${matchId}:`, err);
  }

  return out;
}
