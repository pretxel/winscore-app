import type { ProviderConfig, RemoteMatch, ResultProvider } from "@/lib/result-sync/types";

// Keyless fallback source. ESPN's unofficial scoreboard returns one UTC day
// per request, so callers must pass the dates they care about; core.ts derives
// them from the local matches that could plausibly have a result. The league
// path is competition-specific (World Cup default below).
const DEFAULT_LEAGUE_PATH = "fifa.world";

function espnScoreboardUrl(config?: ProviderConfig): string {
  const leaguePath = config?.espn?.leaguePath ?? DEFAULT_LEAGUE_PATH;
  return `https://site.api.espn.com/apis/site/v2/sports/soccer/${leaguePath}/scoreboard`;
}

type EspnCompetitor = {
  homeAway?: string;
  score?: string | null;
  team?: { displayName?: string | null } | null;
};

type EspnEvent = {
  id?: string;
  date?: string;
  status?: {
    type?: { name?: string; state?: string; completed?: boolean } | null;
  } | null;
  competitions?: Array<{ competitors?: EspnCompetitor[] | null }> | null;
};

// Every YYYYMM month from `from` to `to` (ISO dates, inclusive), oldest first.
function monthsBetween(from: string, to: string): string[] {
  const months: string[] = [];
  let year = Number(from.slice(0, 4));
  let month = Number(from.slice(5, 7));
  const last = to.slice(0, 7);
  for (;;) {
    const key = `${year}-${String(month).padStart(2, "0")}`;
    months.push(key.replace("-", ""));
    if (key >= last) break;
    month++;
    if (month > 12) {
      month = 1;
      year++;
    }
  }
  return months;
}

function addUtcDays(isoDate: string, days: number): string {
  const ms = Date.parse(`${isoDate}T00:00:00Z`) + days * 24 * 60 * 60 * 1000;
  return new Date(ms).toISOString().slice(0, 10);
}

function toScore(raw: string | null | undefined): number | null {
  if (raw == null || raw === "") return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

// ESPN state machine: `state` is "pre" | "in" | "post". Map onto the
// Football-Data vocabulary RemoteMatch uses so core.ts needs no special cases.
// Postponed and canceled fixtures also report state "post" (not completed), so
// the status name is checked first.
function toRemoteStatus(
  name: string | undefined,
  state: string | undefined,
  completed: boolean | undefined,
): string {
  if (name === "STATUS_POSTPONED") return "POSTPONED";
  if (name === "STATUS_CANCELED") return "CANCELLED";
  if (state === "post" && completed) return "FINISHED";
  if (state === "in") return "IN_PLAY";
  return "SCHEDULED";
}

export function normalizeEspnEvents(events: EspnEvent[]): RemoteMatch[] {
  const out: RemoteMatch[] = [];
  for (const event of events) {
    const competitors = event.competitions?.[0]?.competitors ?? [];
    const home = competitors.find((c) => c.homeAway === "home");
    const away = competitors.find((c) => c.homeAway === "away");
    if (!home?.team?.displayName || !away?.team?.displayName || !event.date) {
      continue;
    }
    const status = toRemoteStatus(
      event.status?.type?.name,
      event.status?.type?.state,
      event.status?.type?.completed,
    );
    out.push({
      id: Number(event.id ?? 0),
      // ESPN dates omit seconds ("2026-06-11T19:00Z"); the pipeline only
      // slices the date portion, so pass through as-is.
      utcDate: event.date,
      status,
      homeTeam: { name: home.team.displayName },
      awayTeam: { name: away.team.displayName },
      score:
        status === "FINISHED"
          ? { fullTime: { home: toScore(home.score), away: toScore(away.score) } }
          : null,
    });
  }
  return out;
}

export const espnProvider: ResultProvider = {
  name: "espn",

  // Keyless — always available.
  available() {
    return true;
  },

  async fetchMatches(
    dates: string[] = [],
    config?: ProviderConfig,
    now: Date = new Date(),
  ): Promise<RemoteMatch[]> {
    if (dates.length === 0) return [];
    // ESPN buckets days by US Eastern time, not UTC: a UTC date D's
    // late-night kickoffs (00:00–04:00Z) live under Eastern day D-1
    // (verified live: 2026-06-13T01:00Z is served by dates=20260612, not
    // 20260613). Widen the range one day back so UTC-dated targets are
    // always covered; extra events are matched by their own utcDate or
    // logged as unmatched.
    // The range runs up to today, not just the latest candidate date: the
    // candidates come from seeded kickoffs, and a fixture that was moved later
    // than its seed is only found by asking about the days after it.
    // The window is asked for one YYYYMM month at a time: ESPN answers a
    // YYYYMMDD-YYYYMMDD range with HTTP 400 ("Failed to get events endpoint."),
    // which silently killed this fallback for every league. A month page is
    // a superset of its days; events outside the window are matched by their
    // own utcDate or logged as unmatched, same as before.
    const sorted = [...dates].sort();
    const today = now.toISOString().slice(0, 10);
    const from = addUtcDays(sorted[0], -1);
    const last = sorted[sorted.length - 1];
    const to = last > today ? last : today;
    const pages = await Promise.all(
      monthsBetween(from, to).map(async (month) => {
        const resp = await fetch(`${espnScoreboardUrl(config)}?dates=${month}&limit=1000`, {
          cache: "no-store",
        });
        if (!resp.ok) {
          throw new Error(`ESPN fetch failed for ${month}: ${resp.status} ${resp.statusText}`);
        }
        const body = (await resp.json()) as { events?: EspnEvent[] };
        return body.events ?? [];
      }),
    );
    // A fixture straddling a month edge can be served by both pages; keep one.
    const seen = new Set<string>();
    const events = pages.flat().filter((e) => {
      if (!e.id) return true;
      if (seen.has(e.id)) return false;
      seen.add(e.id);
      return true;
    });
    return normalizeEspnEvents(events);
  },
};
