import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminSupabaseClient: () => ({ rpc }) }));

import { getActivityReport } from "@/lib/operations/activity-report";

const NOW = new Date("2026-12-27T12:00:00.000Z");

describe("getActivityReport", () => {
  beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));
  afterEach(() => void vi.restoreAllMocks());

  it("returns the report for the given instant", async () => {
    const report = { players: [], months: [] };
    rpc.mockResolvedValue({ data: report, error: null });
    expect(await getActivityReport(NOW)).toEqual({ ok: true, report });
    expect(rpc).toHaveBeenCalledWith("admin_user_activity_report", { p_now: NOW.toISOString() });
  });

  it("returns an error, not an empty report, when the read fails", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    expect(await getActivityReport(NOW)).toEqual({ ok: false });
    rpc.mockRejectedValue(new Error("network"));
    expect(await getActivityReport(NOW)).toEqual({ ok: false });
    rpc.mockResolvedValue({ data: {}, error: null });
    expect(await getActivityReport(NOW)).toEqual({ ok: false });
  });
});
