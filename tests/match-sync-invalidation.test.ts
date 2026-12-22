import { beforeEach, describe, expect, it, vi } from "vitest";

const afterMock = vi.fn();
const runMatchSyncMock = vi.fn();
const revalidateTagMock = vi.fn();

vi.mock("next/server", () => ({ after: afterMock }));
vi.mock("next/cache", () => ({
  revalidateTag: (...args: unknown[]) => revalidateTagMock(...args),
}));
vi.mock("@/lib/result-sync/core", () => ({
  runMatchSync: (...args: unknown[]) => runMatchSyncMock(...args),
  runSync: vi.fn(),
}));

// The debounce lives in module state, so each test gets a fresh module and
// match id.
async function runScheduled(matchId: string) {
  vi.resetModules();
  const { maybeScheduleMatchSync } = await import("@/lib/result-sync/opportunistic");
  expect(maybeScheduleMatchSync({ id: matchId, status: "live" })).toBe(true);
  const task = afterMock.mock.calls[0][0] as () => Promise<void>;
  await task();
}

beforeEach(() => {
  afterMock.mockReset();
  runMatchSyncMock.mockReset();
  revalidateTagMock.mockReset();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("maybeScheduleMatchSync cache invalidation", () => {
  it("drops the match's league tag when the run wrote a score", async () => {
    runMatchSyncMock.mockResolvedValue({ applied: true, leagueSlug: "champions-league-2026-2027" });
    await runScheduled("m1");
    expect(revalidateTagMock).toHaveBeenCalledWith("league:champions-league-2026-2027", "max");
  });

  it("leaves the cache alone when nothing was written", async () => {
    runMatchSyncMock.mockResolvedValue({
      applied: false,
      leagueSlug: "champions-league-2026-2027",
    });
    await runScheduled("m2");
    expect(revalidateTagMock).not.toHaveBeenCalled();
  });
});
