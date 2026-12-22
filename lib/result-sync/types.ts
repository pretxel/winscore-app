// Shared shapes for the result-sync pipeline. Every provider normalizes its
// payload to RemoteMatch (Football-Data.org's vocabulary) so the matching and
// write logic in core.ts stays provider-agnostic.

export type RemoteMatch = {
  id: number;
  utcDate: string;
  status: string;
  homeTeam?: { name?: string | null } | null;
  awayTeam?: { name?: string | null } | null;
  score?: {
    fullTime?: { home: number | null; away: number | null } | null;
  } | null;
  /** Provider's round key (e.g. football-data "Regular Season - 1", "Matchday 3").
   *  Preserved verbatim for admin round assignment review. Never inferred from dates. */
  stage?: string | null;
};

export type LocalMatch = {
  id: string;
  home_team: string;
  away_team: string;
  kickoff_at: string;
  home_score: number | null;
  away_score: number | null;
  status: string;
};

export type SyncSource = "football-data" | "espn";

// Per-competition provider settings, sourced from competitions.providers JSONB.
// Providers fall back to the World Cup 2026 defaults when a field is absent.
export type ProviderConfig = {
  footballData?: { code?: string; season?: string };
  espn?: { leaguePath?: string };
};

export type RunSummary = {
  fetched: number;
  matched: number;
  live: number;
  final: number;
  recomputed: number;
  unmatched: number;
  errors: number;
  source: SyncSource | "none";
  stale: number;
  staleResolved: number;
  // Local kickoffs corrected to the provider's schedule this run.
  rescheduled: number;
  // Fixtures the provider cancelled, written as status='cancelled' this run.
  cancelled: number;
  // Fixtures the provider reports postponed. They stay 'scheduled' (there is
  // no local postponed status) and are left out of `stale`.
  postponed: number;
};

/** Round review state surfaced when provider round data conflicts with existing assignments. */
export type RoundReviewState =
  | "unmapped" // No provider round key mapped to a competition_round
  | "mapped" // Provider round key matches existing assignment
  | "conflict" // Provider round key differs from existing assignment
  | "changed" // Previously reviewed, now different
  | "reviewed"; // Admin has confirmed the assignment

/** Per-match round metadata preserved during sync for admin review. */
export type MatchRoundContext = {
  matchId: string;
  providerRoundKey: string | null;
  assignedRoundId: string | null;
  reviewState: RoundReviewState;
};

export interface ResultProvider {
  name: SyncSource;
  // False when the provider's required env vars are absent; such providers are
  // skipped without counting as an error.
  available(): boolean;
  // `dates` (UTC YYYY-MM-DD) scopes the fetch when the provider supports it;
  // providers that always return the full competition may ignore it. `config`
  // carries the active competition's provider settings (endpoint codes/paths);
  // providers fall back to the World Cup 2026 defaults when it is absent.
  // `now` lets date-ranged providers extend the fetch window to today, so a
  // fixture that moved past its seeded date is still seen once it is played.
  fetchMatches(dates?: string[], config?: ProviderConfig, now?: Date): Promise<RemoteMatch[]>;
}
