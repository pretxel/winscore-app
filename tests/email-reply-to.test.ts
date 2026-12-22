import { describe, expect, it, vi } from "vitest";
import { resolveReplyTo } from "@/lib/email-reply-to";

const FROM = "Winscore <no-reply@winscore.me>";

// Resend rejects a whole batch over one malformed reply_to, so a bad
// EMAIL_REPLY_TO used to fail every transactional send.
describe("resolveReplyTo", () => {
  it("keeps a bare address", () => {
    expect(resolveReplyTo("hola@winscore.me", FROM)).toBe("hola@winscore.me");
  });

  it("keeps the Name <address> form", () => {
    expect(resolveReplyTo("Winscore <hola@winscore.me>", FROM)).toBe("Winscore <hola@winscore.me>");
  });

  it("trims surrounding whitespace and a trailing newline", () => {
    expect(resolveReplyTo("  hola@winscore.me\n", FROM)).toBe("hola@winscore.me");
  });

  it("falls back to the From address when unset or blank", () => {
    expect(resolveReplyTo(undefined, FROM)).toBe("no-reply@winscore.me");
    expect(resolveReplyTo("   ", FROM)).toBe("no-reply@winscore.me");
  });

  it("falls back to the From address, and warns, when the value is not an address", () => {
    const warn = vi.fn();
    for (const bad of ["Winscore hola@winscore.me", "hola", "hola@", "a@b.c, d@e.f"]) {
      expect(resolveReplyTo(bad, FROM, warn)).toBe("no-reply@winscore.me");
    }
    expect(warn).toHaveBeenCalledTimes(4);
    expect(String(warn.mock.calls[0][0])).toContain("EMAIL_REPLY_TO");
  });

  it("uses a bare From value as is", () => {
    expect(resolveReplyTo(undefined, " team@winscore.me ")).toBe("team@winscore.me");
  });

  it("ends at the built-in address when From is unusable too", () => {
    expect(resolveReplyTo("nope", "Winscore", () => {})).toBe("no-reply@winscore.me");
  });
});
