import { describe, expect, it } from "vitest";
import { safeNext } from "@/lib/safe-next";

describe("safeNext", () => {
  it.each(["/es/admin", "/es/mx/matches?tab=live#top", "/"])("keeps %s", (next) => {
    expect(safeNext(next, "/fallback")).toBe(next);
  });

  it.each([
    undefined,
    null,
    "",
    ["/a", "/b"],
    "matches",
    "https://evil.example/x",
    "//evil.example/x",
    "/\\evil.example",
    "/\t/evil.example",
    "/.//evil.example",
    "/x/..//evil.example",
    "javascript:alert(1)",
    "//",
  ])("falls back for %j", (next) => {
    expect(safeNext(next, "/fallback")).toBe("/fallback");
  });
});
