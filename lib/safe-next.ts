// Any origin works here: it only anchors the parse, so a `next` that resolves
// to a different origin is recognisably external.
const BASE = "http://internal.invalid";

/**
 * Return `next` as a same-site path, or `fallback` when it could leave the site.
 *
 * `next` arrives in the URL, so a link on our own domain could otherwise forward
 * the visitor anywhere. Parsing with URL applies the same normalisation browsers
 * do ("/\evil.com", tabs, "/.//evil.com"), and the result is checked again
 * because normalising can itself produce a protocol-relative "//host" path.
 */
export function safeNext(next: string | string[] | null | undefined, fallback: string): string {
  if (typeof next !== "string" || !next.startsWith("/")) return fallback;
  let url: URL;
  try {
    url = new URL(next, BASE);
  } catch {
    return fallback;
  }
  if (url.origin !== BASE || url.pathname.startsWith("//")) return fallback;
  return `${url.pathname}${url.search}${url.hash}`;
}
