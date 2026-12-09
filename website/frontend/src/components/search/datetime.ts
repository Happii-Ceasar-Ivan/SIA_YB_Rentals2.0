// Date and time helpers for the picker. Values are Manila local time as
// "YYYY-MM-DDTHH:mm" (the format search-query.ts already uses); nothing here
// shifts a time zone. Calendar maths runs on UTC dates so the browser's own
// zone never leaks in. Weeks start on Sunday (the Philippines convention).

export const DAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;
export const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const p2 = (n: number) => String(n).padStart(2, "0");
const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

export const ymd = (y: number, m: number, d: number) =>
  `${String(y).padStart(4, "0")}-${p2(m + 1)}-${p2(d)}`; // m is 0-based

export function parseYmd(s: string): { y: number; m: number; d: number } {
  const x = YMD.exec(s);
  if (!x) throw new Error(`Bad date: ${s}`);
  return { y: +x[1], m: +x[2] - 1, d: +x[3] };
}

const utc = (s: string) => {
  const { y, m, d } = parseYmd(s);
  return new Date(Date.UTC(y, m, d));
};
const fromUtc = (dt: Date) =>
  ymd(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate());

export function addDays(s: string, n: number): string {
  const dt = utc(s);
  dt.setUTCDate(dt.getUTCDate() + n);
  return fromUtc(dt);
}

/** Same day-of-month in another month, clamped to that month's length. */
export function addMonths(s: string, n: number): string {
  const { y, m, d } = parseYmd(s);
  const first = new Date(Date.UTC(y, m + n, 1));
  const last = daysInMonth(first.getUTCFullYear(), first.getUTCMonth());
  return ymd(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last));
}

export const daysInMonth = (y: number, m: number) =>
  new Date(Date.UTC(y, m + 1, 0)).getUTCDate();

/** 0 = Sunday. */
export const weekday = (s: string) => utc(s).getUTCDay();

export const monthKey = (s: string) => s.slice(0, 7);

/** Weeks of a month, Sunday first; null pads the days outside the month. */
export function monthWeeks(y: number, m: number): (string | null)[][] {
  const lead = new Date(Date.UTC(y, m, 1)).getUTCDay();
  const cells: (string | null)[] = Array(lead).fill(null);
  for (let d = 1; d <= daysInMonth(y, m); d++) cells.push(ymd(y, m, d));
  while (cells.length % 7) cells.push(null);
  const weeks: (string | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

export const dateOf = (v: string) => v.slice(0, 10);
export const timeOf = (v: string) => v.slice(11, 16);
export const join = (date: string, time: string) => `${date}T${time}`;

/** Manila "now" as "YYYY-MM-DDTHH:mm". The server clock is Asia/Manila (UTC+8). */
export function manilaNow(now: Date = new Date()): string {
  const shifted = new Date(now.getTime() + 8 * 3600_000);
  return `${fromUtc(shifted)}T${p2(shifted.getUTCHours())}:${p2(shifted.getUTCMinutes())}`;
}

export const manilaToday = (now?: Date) => dateOf(manilaNow(now));

export function addMinutes(v: string, n: number): string {
  const dt = new Date(`${v}:00Z`);
  dt.setUTCMinutes(dt.getUTCMinutes() + n);
  return `${fromUtc(dt)}T${p2(dt.getUTCHours())}:${p2(dt.getUTCMinutes())}`;
}

/** Next 30-minute slot at or after the given time. */
export function roundUp30(v: string): string {
  const mins = +v.slice(14, 16);
  return mins === 0 || mins === 30 ? v : addMinutes(v, 30 - (mins % 30));
}

/** Earliest pick-up: Manila now, rounded up to the next half hour. */
export const earliestPickup = (now?: Date) => roundUp30(manilaNow(now));

/** Every 30-minute time of a day: "00:00" .. "23:30". */
export const TIME_SLOTS: string[] = Array.from(
  { length: 48 },
  (_, i) => `${p2(Math.floor(i / 2))}:${i % 2 ? "30" : "00"}`,
);

/** "09:00" -> "9:00 AM" */
export function timeLabel(t: string): string {
  const h = +t.slice(0, 2);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${t.slice(3, 5)} ${h < 12 ? "AM" : "PM"}`;
}

/** "2026-12-12" -> "Saturday 12 December 2026" (the day button's spoken name). */
export function dayLabel(date: string): string {
  const { y, m, d } = parseYmd(date);
  return `${DAY_NAMES[weekday(date)]} ${d} ${MONTH_NAMES[m]} ${y}`;
}

/**
 * Plain words for the trigger: "Sat 12 Dec, 9:00 AM". The year shows only when
 * it is not the current Manila year.
 */
export function triggerLabel(value: string, now?: Date): string {
  const { y, m, d } = parseYmd(dateOf(value));
  const day = DAY_NAMES[weekday(dateOf(value))].slice(0, 3);
  const month = MONTH_NAMES[m].slice(0, 3);
  const year = y === parseYmd(manilaToday(now)).y ? "" : ` ${y}`;
  return `${day} ${d} ${month}${year}, ${timeLabel(timeOf(value))}`;
}

/** Pick-up moved to or past return: return becomes pick-up + 1 day, same time. */
export function followReturn(start: string, end: string): string {
  if (!start || !end || end > start) return end;
  return join(addDays(dateOf(start), 1), timeOf(start));
}

export const isLocal = (v: string) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v);

export const isYmd = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

/** "2031-05-01" -> "1 May 2031" (the trigger text of a date-only picker). */
export function dateTriggerLabel(date: string): string {
  const { y, m, d } = parseYmd(date);
  return `${d} ${MONTH_NAMES[m].slice(0, 3)} ${y}`;
}
