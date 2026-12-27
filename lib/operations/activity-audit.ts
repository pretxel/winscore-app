// Pure rules behind the admin user-activity audit: windows, rates, segments and
// the player list. DB-free so they are unit-testable; the report itself is read
// in activity-report.ts.

import { type PageInfo, paginate } from "@/lib/pagination";

const DAY_MS = 24 * 60 * 60 * 1000;

export const AUDIT_WINDOWS = [7, 30, 90] as const;
export type AuditWindow = (typeof AUDIT_WINDOWS)[number];

// The window that decides "active", "new player" and "came back".
const RECENT_DAYS = 30;

export const SEGMENTS = ["active", "not_activated", "dormant"] as const;
export type Segment = (typeof SEGMENTS)[number];

export const PLAYERS_PAGE_SIZE = 20;

export interface AuditPlayer {
  id: string;
  display_name: string | null;
  signed_up_at: string;
  last_seen_at: string | null;
  last_participated_at: string | null;
  prediction_count: number;
}

export interface AuditMonth {
  /** Calendar month in UTC, `YYYY-MM`. */
  month: string;
  signups: number;
  predicting_players: number;
  predictions: number;
}

export interface ActivityReport {
  players: AuditPlayer[];
  months: AuditMonth[];
}

export interface Rate {
  count: number;
  total: number;
  /** 0–1, or null when nobody is eligible. */
  ratio: number | null;
}

// Rolling window, inclusive of its lower bound.
function within(at: string | null, days: number, now: Date): boolean {
  return at !== null && Date.parse(at) >= now.getTime() - days * DAY_MS;
}

export function windowCounts(
  players: AuditPlayer[],
  now: Date,
): { days: AuditWindow; seen: number; participating: number }[] {
  return AUDIT_WINDOWS.map((days) => ({
    days,
    seen: players.filter((p) => within(p.last_seen_at, days, now)).length,
    participating: players.filter((p) => within(p.last_participated_at, days, now)).length,
  }));
}

function rate(eligible: AuditPlayer[], matches: (p: AuditPlayer) => boolean): Rate {
  const count = eligible.filter(matches).length;
  const total = eligible.length;
  return { count, total, ratio: total === 0 ? null : count / total };
}

// Of the players who signed up recently, how many have made a prediction.
export function activationRate(players: AuditPlayer[], now: Date): Rate {
  return rate(
    players.filter((p) => within(p.signed_up_at, RECENT_DAYS, now)),
    (p) => p.prediction_count > 0,
  );
}

// Of the older players, how many were seen recently.
export function returnRate(players: AuditPlayer[], now: Date): Rate {
  return rate(
    players.filter((p) => !within(p.signed_up_at, RECENT_DAYS, now)),
    (p) => within(p.last_seen_at, RECENT_DAYS, now),
  );
}

export function segmentOf(player: AuditPlayer, now: Date): Segment {
  if (within(player.last_participated_at, RECENT_DAYS, now)) return "active";
  return player.prediction_count === 0 ? "not_activated" : "dormant";
}

export function segmentCounts(players: AuditPlayer[], now: Date): Record<Segment, number> {
  const counts: Record<Segment, number> = { active: 0, not_activated: 0, dormant: 0 };
  for (const p of players) counts[segmentOf(p, now)]++;
  return counts;
}

export function parseSegment(raw: string | string[] | undefined): Segment | undefined {
  return SEGMENTS.find((s) => s === raw);
}

// Most recently seen first; never-seen players last, then by id so pages are stable.
export function listPlayers(
  players: AuditPlayer[],
  { segment, page, now }: { segment?: Segment; page: number; now: Date },
): { rows: (AuditPlayer & { segment: Segment })[]; info: PageInfo } {
  const time = (at: string | null) => (at === null ? Number.NEGATIVE_INFINITY : Date.parse(at));
  const matching = players
    .map((p) => ({ ...p, segment: segmentOf(p, now) }))
    .filter((p) => !segment || p.segment === segment)
    .sort((a, b) => {
      const ta = time(a.last_seen_at);
      const tb = time(b.last_seen_at);
      if (ta !== tb) return tb > ta ? 1 : -1;
      return a.id < b.id ? -1 : 1;
    });
  const info = paginate(matching.length, page, PLAYERS_PAGE_SIZE);
  return { rows: matching.slice(info.start, info.end), info };
}
