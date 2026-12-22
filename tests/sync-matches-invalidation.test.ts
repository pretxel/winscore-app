import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The sync is the only writer of results most days. Without it invalidating
// each league's cache tag, the cached leaderboard and fixture list kept
// serving pre-result data until the entries aged out.

const CRON_SECRET = "test-secret";
const revalidateTagMock = vi.fn();
const runSyncMock = vi.fn();

vi.mock("next/cache", () => ({
  revalidateTag: (...args: unknown[]) => revalidateTagMock(...args),
}));

vi.mock("@/lib/env", () => ({
  env: { cronSecret: CRON_SECRET, footballDataToken: "test-token" },
}));

vi.mock("@/lib/operations/settings", () => ({ isOperationEnabled: vi.fn(async () => true) }));
vi.mock("@/lib/operations/record-run", () => ({
  recordRun: async (_kind: string, _trigger: string, fn: () => Promise<unknown>) => ({
    summary: await fn(),
  }),
}));

vi.mock("@/lib/cron/for-each-league", () => ({
  forEachLiveLeague: async <T>(fn: (ctx: unknown) => Promise<T>) => {
    const results: T[] = [];
    for (const slug of ["liga-mx-apertura-2026", "la-liga-2026-2027"]) {
      results.push(
        await fn({ slug, competitionId: `comp-${slug}`, branding: { emailFromName: "x" } }),
      );
    }
    return { results, leaguesProcessed: results.length };
  },
}));

vi.mock("@/lib/result-sync/core", () => ({
  availableProviders: () => [{ name: "espn" }],
  runSync: (...args: unknown[]) => runSyncMock(...args),
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminSupabaseClient: vi.fn(() => ({})) }));
vi.mock("@/lib/notifications/rank-snapshot", () => ({ captureRankSnapshot: vi.fn() }));
vi.mock("@/lib/result-sync/events", () => ({ syncLiveEvents: vi.fn(async () => 0) }));
vi.mock("@/lib/notifications/result-emails", () => ({
  dispatchResultEmails: vi.fn(async () => ({ emailed: 0 })),
  dispatchStandingChangedPush: vi.fn(async () => ({ pushed: 0 })),
}));
vi.mock("@/lib/matches/match-summary", () => ({
  generatePendingSummaries: vi.fn(async () => ({ generated: 0, errors: 0 })),
}));
vi.mock("@/lib/matches/match-image-prompt", () => ({
  generatePendingImagePrompts: vi.fn(async () => ({ generated: 0 })),
}));
vi.mock("@/lib/matches/match-image-render", () => ({
  requestPendingRenders: vi.fn(async () => ({ requested: 0 })),
}));

function request(): Request {
  return new Request("http://localhost/api/cron/sync-matches", {
    headers: { authorization: `Bearer ${CRON_SECRET}` },
  });
}

beforeEach(() => {
  revalidateTagMock.mockReset();
  runSyncMock.mockReset();
  runSyncMock.mockResolvedValue({
    fetched: 0,
    matched: 0,
    live: 0,
    final: 1,
    recomputed: 1,
    unmatched: 0,
    errors: 0,
    source: "espn",
    stale: 0,
    staleResolved: 0,
    rescheduled: 0,
    cancelled: 0,
    postponed: 0,
  });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("GET /api/cron/sync-matches — cache invalidation", () => {
  it("invalidates every synced league's cache tag", async () => {
    const { GET } = await import("@/app/api/cron/sync-matches/route");
    const res = await GET(request() as never);

    expect(res.status).toBe(200);
    expect(revalidateTagMock).toHaveBeenCalledWith("league:liga-mx-apertura-2026", "max");
    expect(revalidateTagMock).toHaveBeenCalledWith("league:la-liga-2026-2027", "max");
  });

  it("still returns the summary when invalidation throws", async () => {
    revalidateTagMock.mockImplementation(() => {
      throw new Error("static generation store missing");
    });
    const { GET } = await import("@/app/api/cron/sync-matches/route");
    const res = await GET(request() as never);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { final: number; leaguesProcessed: number };
    expect(body.final).toBe(2);
    expect(body.leaguesProcessed).toBe(2);
  });
});
