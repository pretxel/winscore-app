import { beforeEach, describe, expect, it, vi } from "vitest";

const NOW = new Date("2026-06-12T12:00:00Z");

const afterMock = vi.fn();
const runSyncMock = vi.fn();
const revalidateTagMock = vi.fn();

vi.mock("next/server", () => ({ after: afterMock }));
vi.mock("next/cache", () => ({
  revalidateTag: (...args: unknown[]) => revalidateTagMock(...args),
}));
vi.mock("@/lib/result-sync/core", () => ({ runSync: runSyncMock, runMatchSync: vi.fn() }));

// Kicked off 5h before NOW with no result — stale.
const staleMatch = {
  kickoff_at: "2026-06-12T07:00:00+00:00",
  status: "scheduled",
  home_team: "Mexico",
  away_team: "South Africa",
};

const finalMatch = { ...staleMatch, status: "final" };

const UCL = { slug: "champions-league-2026-2027", competitionId: "comp-ucl" };
const LIGA = { slug: "la-liga-2026-2027", competitionId: "comp-liga" };

function summary(overrides: Record<string, unknown> = {}) {
  return { source: "espn", final: 0, live: 0, cancelled: 0, rescheduled: 0, ...overrides };
}

// The debounce lives in module state, so each test gets a fresh module.
async function freshModule() {
  vi.resetModules();
  return import("@/lib/result-sync/opportunistic");
}

beforeEach(() => {
  afterMock.mockReset();
  runSyncMock.mockReset();
  revalidateTagMock.mockReset();
  runSyncMock.mockResolvedValue(summary());
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("maybeScheduleOpportunisticSync", () => {
  it("schedules a post-response run when a stale match is present", async () => {
    const { maybeScheduleOpportunisticSync } = await freshModule();

    expect(maybeScheduleOpportunisticSync([staleMatch], UCL, NOW)).toBe(true);
    expect(afterMock).toHaveBeenCalledTimes(1);

    // The scheduled callback actually runs the sync.
    await afterMock.mock.calls[0][0]();
    expect(runSyncMock).toHaveBeenCalledTimes(1);
  });

  // Unscoped, runSync looked for the single active competition; with several
  // active leagues it fell back to the World Cup feed, so a Champions page
  // never fetched Champions results.
  it("syncs the league whose page triggered it", async () => {
    const { maybeScheduleOpportunisticSync } = await freshModule();

    maybeScheduleOpportunisticSync([staleMatch], UCL, NOW);
    await afterMock.mock.calls[0][0]();

    expect(runSyncMock).toHaveBeenCalledWith({
      competitionId: "comp-ucl",
      leagueSlug: "champions-league-2026-2027",
    });
  });

  it("does nothing when no match is stale", async () => {
    const { maybeScheduleOpportunisticSync } = await freshModule();

    expect(maybeScheduleOpportunisticSync([finalMatch], UCL, NOW)).toBe(false);
    expect(maybeScheduleOpportunisticSync([], UCL, NOW)).toBe(false);
    expect(afterMock).not.toHaveBeenCalled();
  });

  it("does nothing without a competition to scope the run to", async () => {
    const { maybeScheduleOpportunisticSync } = await freshModule();

    expect(
      maybeScheduleOpportunisticSync([staleMatch], { slug: "x", competitionId: "" }, NOW),
    ).toBe(false);
    expect(afterMock).not.toHaveBeenCalled();
  });

  it("debounces repeat triggers within five minutes per league", async () => {
    const { maybeScheduleOpportunisticSync } = await freshModule();

    expect(maybeScheduleOpportunisticSync([staleMatch], UCL, NOW)).toBe(true);
    const fourMinLater = new Date(NOW.getTime() + 4 * 60 * 1000);
    expect(maybeScheduleOpportunisticSync([staleMatch], UCL, fourMinLater)).toBe(false);
    const sixMinLater = new Date(NOW.getTime() + 6 * 60 * 1000);
    expect(maybeScheduleOpportunisticSync([staleMatch], UCL, sixMinLater)).toBe(true);
    expect(afterMock).toHaveBeenCalledTimes(2);
  });

  // A shared window let traffic on one league's pages starve every other
  // league of its safety-net run.
  it("does not let one league's run hold back another's", async () => {
    const { maybeScheduleOpportunisticSync } = await freshModule();

    expect(maybeScheduleOpportunisticSync([staleMatch], LIGA, NOW)).toBe(true);
    expect(maybeScheduleOpportunisticSync([staleMatch], UCL, NOW)).toBe(true);
    expect(afterMock).toHaveBeenCalledTimes(2);
  });

  it("drops the league's cached reads when the run wrote a result", async () => {
    const { maybeScheduleOpportunisticSync } = await freshModule();
    runSyncMock.mockResolvedValue(summary({ final: 3 }));

    maybeScheduleOpportunisticSync([staleMatch], UCL, NOW);
    await afterMock.mock.calls[0][0]();

    expect(revalidateTagMock).toHaveBeenCalledWith("league:champions-league-2026-2027", "max");
  });

  it("leaves the cache alone when the run wrote nothing", async () => {
    const { maybeScheduleOpportunisticSync } = await freshModule();

    maybeScheduleOpportunisticSync([staleMatch], UCL, NOW);
    await afterMock.mock.calls[0][0]();

    expect(revalidateTagMock).not.toHaveBeenCalled();
  });

  it("survives a failing sync run without surfacing the error", async () => {
    const { maybeScheduleOpportunisticSync } = await freshModule();
    runSyncMock.mockRejectedValueOnce(new Error("providers down"));

    maybeScheduleOpportunisticSync([staleMatch], UCL, NOW);
    await expect(afterMock.mock.calls[0][0]()).resolves.toBeUndefined();
  });

  it("survives a failing invalidation without surfacing the error", async () => {
    const { maybeScheduleOpportunisticSync } = await freshModule();
    runSyncMock.mockResolvedValue(summary({ final: 1 }));
    revalidateTagMock.mockImplementation(() => {
      throw new Error("static generation store missing");
    });

    maybeScheduleOpportunisticSync([staleMatch], UCL, NOW);
    await expect(afterMock.mock.calls[0][0]()).resolves.toBeUndefined();
  });
});
