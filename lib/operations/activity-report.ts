import "server-only";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import type { ActivityReport } from "./activity-audit";

export type ActivityReportResult = { ok: true; report: ActivityReport } | { ok: false };

// Reads the audit snapshot with the service role. Callers MUST have checked that
// the viewer is an admin. A failure is returned as such, never as an empty
// report: zeros here would read as "nobody uses the app".
export async function getActivityReport(now: Date): Promise<ActivityReportResult> {
  try {
    const { data, error } = await createAdminSupabaseClient().rpc("admin_user_activity_report", {
      p_now: now.toISOString(),
    });
    if (error) throw error;
    const report = data as unknown as ActivityReport | null;
    if (!Array.isArray(report?.players) || !Array.isArray(report?.months)) {
      throw new Error("unexpected admin_user_activity_report shape");
    }
    return { ok: true, report };
  } catch (error) {
    console.error("[operations] activity report failed", error);
    return { ok: false };
  }
}
