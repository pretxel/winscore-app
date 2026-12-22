import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(
  "supabase/migrations/20261014120000_leaderboard_segments_security_definer.sql",
  "utf8",
);

// The leaderboard page reads these through the anon public client so the
// result can be cached; as security invoker they returned no rows to anon.
describe("leaderboard segment functions migration", () => {
  for (const signature of [
    "public.leaderboard_for_window(timestamptz, timestamptz)",
    "public.leaderboard_for_stage(text)",
  ]) {
    it(`runs ${signature} as its owner with a pinned search_path`, () => {
      expect(sql).toContain(`alter function ${signature} security definer;`);
      expect(sql).toContain(`alter function ${signature} set search_path = public;`);
    });
  }

  it("does not widen who may execute them", () => {
    expect(sql).not.toMatch(/\bgrant\b/i);
  });
});
