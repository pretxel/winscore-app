// Resolves the Reply-To used by every transactional send. Resend rejects a
// whole batch over one malformed reply_to, so a mistyped EMAIL_REPLY_TO (a
// trailing newline from a paste, a name without angle brackets) used to fail
// every email. Kept dependency-free so lib/env.ts can call it at load.

const ADDRESS = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const NAMED = /^[^<>]*<\s*([^<>]+?)\s*>$/;
const BUILT_IN = "no-reply@winscore.me";

// The configured value when it is `addr` or `Name <addr>`, trimmed.
function validSender(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (ADDRESS.test(trimmed)) return trimmed;
  const named = trimmed.match(NAMED);
  return named && ADDRESS.test(named[1]) ? trimmed : null;
}

// The bare address of a `Name <addr>` or `addr` sender.
function senderAddress(value: string | undefined): string | null {
  const valid = validSender(value);
  if (!valid) return null;
  return valid.match(NAMED)?.[1] ?? valid;
}

// EMAIL_REPLY_TO when it is a usable address; otherwise the From address, so
// a bad value degrades to "replies go to the sender" instead of no email at
// all. A set-but-invalid value is reported once through `warn`.
export function resolveReplyTo(
  replyTo: string | undefined,
  emailFrom: string | undefined,
  warn: (message: string) => void = console.warn,
): string {
  const valid = validSender(replyTo);
  if (valid) return valid;
  const fallback = senderAddress(emailFrom) ?? BUILT_IN;
  if (replyTo?.trim()) {
    warn(
      `[env] EMAIL_REPLY_TO is not an email address (expected "addr" or "Name <addr>"); ` +
        `using ${fallback} instead.`,
    );
  }
  return fallback;
}
