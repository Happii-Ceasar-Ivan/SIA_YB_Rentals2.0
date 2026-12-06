import {
  toSearchParams,
  type SearchQuery,
} from "@/components/search/search-query";

// The Car step lives in the URL: /cars/[id]?branch&class&start&end[&return_branch].
// Nothing here computes a price or decides availability.

/** A vehicle id from the path: a positive whole number, else null. */
export function parseVehicleId(raw: string): number | null {
  return /^[1-9]\d{0,9}$/.test(raw) ? Number(raw) : null;
}

export const carPath = (id: number, q: SearchQuery) =>
  `/cars/${id}?${toSearchParams(q).toString()}`;

/** The review screen (built later). `branch` is the search's branch, or the server's pick-up branch. */
export function reviewHref(id: number, q: SearchQuery, branch: string): string {
  const sp = new URLSearchParams();
  sp.set("vehicle", String(id));
  sp.set("start", q.start);
  sp.set("end", q.end);
  if (branch) sp.set("branch", branch);
  if (q.returnBranch) sp.set("return_branch", q.returnBranch);
  return `/book/review?${sp.toString()}`;
}

export const loginHref = (next: string) =>
  `/login?next=${encodeURIComponent(next)}`;
export const signupHref = (next: string) =>
  `/signup?next=${encodeURIComponent(next)}`;

/** "in 20 seconds" / "in 1 minute" from Retry-After; "in a minute" when the server gave none. */
export function retryWait(seconds: number | undefined): string {
  if (seconds === undefined || seconds <= 0) return "in a minute";
  if (seconds < 60)
    return `in ${seconds} ${seconds === 1 ? "second" : "seconds"}`;
  const m = Math.ceil(seconds / 60);
  return `in ${m} ${m === 1 ? "minute" : "minutes"}`;
}
