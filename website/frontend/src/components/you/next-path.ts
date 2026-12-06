// `?next=` must be a same-site path: one leading "/", no second "/" or "\" right after
// it, no control characters (browsers drop tabs and line breaks, so "/\t/host" would
// become "//host"). Anything else is ignored, so the sign-in pages are never an open
// redirect. Login and sign-up pages themselves are refused to avoid a loop.
export function safeNext(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2000)
    return null;
  if (raw[0] !== "/" || raw[1] === "/" || raw[1] === "\\") return null;
  if (/[\u0000-\u001f\u007f\\]/.test(raw)) return null;
  if (/^\/(login|signup)(?:[/?#]|$)/.test(raw)) return null;
  return raw;
}

export const nextOr = (raw: unknown, fallback: string): string =>
  safeNext(raw) ?? fallback;

/** The booking flow keeps the steps column on the sign-in pages. */
export const isBookingNext = (next: string | null): boolean =>
  next !== null && /^\/(book|cars)(?:[/?#]|$)/.test(next);

/** A Next.js search param may be a string, an array (repeated) or missing. */
export const firstParam = (
  v: string | string[] | undefined,
): string | undefined => (Array.isArray(v) ? v[0] : v);

export function withNext(path: string, next: string | null): string {
  return next ? `${path}?next=${encodeURIComponent(next)}` : path;
}
