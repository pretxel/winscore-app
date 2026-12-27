import { describe, expect, it } from "vitest";
import {
  type AuditPlayer,
  activationRate,
  listPlayers,
  parseSegment,
  returnRate,
  segmentCounts,
  segmentOf,
  windowCounts,
} from "@/lib/operations/activity-audit";

const NOW = new Date("2026-12-27T12:00:00.000Z");
const daysAgo = (d: number, extraMs = 0) =>
  new Date(NOW.getTime() - d * 86_400_000 - extraMs).toISOString();

let n = 0;
function player(over: Partial<AuditPlayer> = {}): AuditPlayer {
  n += 1;
  return {
    id: `p${String(n).padStart(4, "0")}`,
    display_name: "P",
    signed_up_at: daysAgo(200),
    last_seen_at: null,
    last_participated_at: null,
    prediction_count: 0,
    ...over,
  };
}

describe("windowCounts", () => {
  it("counts a sign-in without participation as seen only", () => {
    expect(windowCounts([player({ last_seen_at: daysAgo(3) })], NOW)).toEqual([
      { days: 7, seen: 1, participating: 0 },
      { days: 30, seen: 1, participating: 0 },
      { days: 90, seen: 1, participating: 0 },
    ]);
  });

  it("places a 20-day-old prediction in the 30 and 90 day windows", () => {
    const at = daysAgo(20);
    const counts = windowCounts([player({ last_seen_at: at, last_participated_at: at })], NOW);
    expect(counts.map((c) => [c.seen, c.participating])).toEqual([
      [0, 0],
      [1, 1],
      [1, 1],
    ]);
  });

  it("includes the exact lower bound and excludes 1 ms before it", () => {
    for (const [i, days] of [7, 30, 90].entries()) {
      expect(windowCounts([player({ last_seen_at: daysAgo(days) })], NOW)[i].seen).toBe(1);
      expect(windowCounts([player({ last_seen_at: daysAgo(days, 1) })], NOW)[i].seen).toBe(0);
    }
  });
});

describe("rates", () => {
  it("activation is 2 of 5 new players, ignoring older ones", () => {
    const fresh = [1, 1, 0, 0, 0].map((prediction_count) =>
      player({ signed_up_at: daysAgo(5), prediction_count }),
    );
    expect(activationRate([...fresh, player({ prediction_count: 9 })], NOW)).toEqual({
      count: 2,
      total: 5,
      ratio: 0.4,
    });
  });

  it("return rate covers only older players", () => {
    const players = [
      player({ last_seen_at: daysAgo(2) }),
      player({ last_seen_at: daysAgo(60) }),
      player({ signed_up_at: daysAgo(1), last_seen_at: daysAgo(1) }),
    ];
    expect(returnRate(players, NOW)).toEqual({ count: 1, total: 2, ratio: 0.5 });
  });

  it("has no ratio when nobody is eligible", () => {
    expect(activationRate([player()], NOW).ratio).toBeNull();
    expect(returnRate([], NOW).ratio).toBeNull();
  });
});

describe("segments", () => {
  it("recent participation wins even without a prediction", () => {
    expect(segmentOf(player({ last_participated_at: daysAgo(30) }), NOW)).toBe("active");
  });

  it("a recent sign-in does not make a lapsed predictor active", () => {
    const p = player({
      prediction_count: 57,
      last_participated_at: daysAgo(54),
      last_seen_at: daysAgo(18),
    });
    expect(segmentOf(p, NOW)).toBe("dormant");
  });

  it("is not activated without a prediction, even after old participation", () => {
    expect(segmentOf(player(), NOW)).toBe("not_activated");
    expect(segmentOf(player({ last_participated_at: daysAgo(60) }), NOW)).toBe("not_activated");
  });

  it("counts add up to the total", () => {
    const players = [
      player(),
      player({ prediction_count: 1 }),
      player({ prediction_count: 1, last_participated_at: daysAgo(1) }),
      player(),
    ];
    const counts = segmentCounts(players, NOW);
    expect(counts).toEqual({ active: 1, not_activated: 2, dormant: 1 });
    expect(Object.values(counts).reduce((a, b) => a + b)).toBe(players.length);
  });

  it("ignores an unknown segment", () => {
    expect(parseSegment("dormant")).toBe("dormant");
    expect(parseSegment("nope")).toBeUndefined();
    expect(parseSegment(["dormant"])).toBeUndefined();
    expect(parseSegment(undefined)).toBeUndefined();
  });
});

describe("listPlayers", () => {
  it("orders by last seen with never-seen players last", () => {
    const never = player();
    const old = player({ last_seen_at: daysAgo(40) });
    const recent = player({ last_seen_at: daysAgo(1) });
    const { rows } = listPlayers([never, old, recent], { page: 1, now: NOW });
    expect(rows.map((r) => r.id)).toEqual([recent.id, old.id, never.id]);
  });

  it("filters by segment", () => {
    const dormant = player({ prediction_count: 3 });
    const { rows, info } = listPlayers([player(), dormant], {
      segment: "dormant",
      page: 1,
      now: NOW,
    });
    expect(rows.map((r) => r.id)).toEqual([dormant.id]);
    expect(info.totalPages).toBe(1);
  });

  it("clamps an out-of-range page and handles an empty segment", () => {
    const players = Array.from({ length: 45 }, () => player());
    const last = listPlayers(players, { page: 99, now: NOW });
    expect(last.info.page).toBe(3);
    expect(last.rows).toHaveLength(5);
    expect(listPlayers(players, { segment: "active", page: 4, now: NOW })).toMatchObject({
      rows: [],
      info: { page: 1, totalPages: 1 },
    });
  });
});
