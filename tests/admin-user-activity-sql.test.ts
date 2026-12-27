import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const DIR = "supabase/migrations";
const file = readdirSync(DIR).find((f) => f.endsWith("_admin_user_activity_report.sql"));
const sql = readFileSync(`${DIR}/${file}`, "utf8").replace(/--.*$/gm, "");

describe("admin_user_activity_report migration", () => {
  it("runs as its owner with an empty search_path", () => {
    expect(sql).toMatch(/security definer\s+set search_path = ''/);
  });

  it("is executable by service_role only", () => {
    expect(sql).toMatch(
      /revoke all on function public\.admin_user_activity_report\(timestamptz\)\s+from public, anon, authenticated;/,
    );
    const grants = sql.match(/\bgrant\b[^;]*;/gi) ?? [];
    expect(grants).toEqual([
      "grant execute on function public.admin_user_activity_report(timestamptz) to service_role;",
    ]);
  });

  it("excludes admins", () => {
    expect(sql).toMatch(/from public\.profiles\s+where is_admin = false/);
  });

  it("never touches email, IP or user agent", () => {
    expect(sql).not.toMatch(/\b(email|ip|user_agent)\b/i);
  });
});
