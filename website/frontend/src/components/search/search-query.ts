import { CLASS_ORDER } from "@/components/home/classes";

// The search lives in the URL (refresh and Back keep it). Dates travel as the
// form's Manila local time "YYYY-MM-DDTHH:mm"; the API gets them as ISO 8601
// with +08:00 (A-23). Nothing here computes a price or decides availability.
export interface SearchQuery {
  branch: string;
  returnBranch: string;
  vehicleClass: string;
  start: string;
  end: string;
}

export const END_ERROR = "Return time must be after the pick-up time.";
export const START_REQUIRED = "Choose a pick-up date and time.";
export const END_REQUIRED = "Choose a return date and time.";

const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
type Params = { [key: string]: string | string[] | undefined };

const first = (v: string | string[] | undefined) =>
  (Array.isArray(v) ? v[0] : v) ?? "";

export function parseSearch(p: Params): SearchQuery {
  const cls = first(p.class);
  const start = first(p.start);
  const end = first(p.end);
  return {
    branch: first(p.branch),
    returnBranch: first(p.return_branch),
    vehicleClass: (CLASS_ORDER as string[]).includes(cls) ? cls : "",
    start: LOCAL.test(start) ? start : "",
    end: LOCAL.test(end) ? end : "",
  };
}

export const isComplete = (q: SearchQuery) =>
  q.start !== "" && q.end !== "" && q.end > q.start;

/** Field-level problems, keyed by field. Empty object when the query can be sent. */
export function validate(q: SearchQuery): { start?: string; end?: string } {
  const out: { start?: string; end?: string } = {};
  if (!q.start) out.start = START_REQUIRED;
  if (!q.end) out.end = END_REQUIRED;
  else if (q.start && !(q.end > q.start)) out.end = END_ERROR;
  return out;
}

/** "2027-01-15T09:00" -> "2027-01-15T09:00:00+08:00" (a format, not a conversion). */
export const toManilaIso = (local: string) => `${local}:00+08:00`;

export function toSearchParams(q: SearchQuery): URLSearchParams {
  const sp = new URLSearchParams();
  if (q.branch) sp.set("branch", q.branch);
  if (q.returnBranch) sp.set("return_branch", q.returnBranch);
  if (q.vehicleClass) sp.set("class", q.vehicleClass);
  if (q.start) sp.set("start", q.start);
  if (q.end) sp.set("end", q.end);
  return sp;
}

export const searchHref = (q: SearchQuery) =>
  `/search?${toSearchParams(q).toString()}`;

/** /cars/[id] is built by another package; this only carries the search over. */
export const carHref = (id: number, q: SearchQuery) =>
  `/cars/${id}?${toSearchParams(q).toString()}`;

const whenFmt = new Intl.DateTimeFormat("en-PH", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
  timeZone: "UTC",
});

// Display only. The value is Manila local time, read as-is and not shifted.
export function formatWhen(value: string): string {
  if (!LOCAL.test(value)) return value;
  const d = new Date(`${value}:00Z`);
  if (Number.isNaN(d.getTime())) return value;
  const part = Object.fromEntries(
    whenFmt.formatToParts(d).map((p) => [p.type, p.value]),
  );
  const month = part.month.replace(/\.$/, "").replace("Sept", "Sep");
  return `${part.day} ${month} ${part.year}, ${part.hour}:${part.minute} ${part.dayPeriod.toLowerCase()}`;
}
