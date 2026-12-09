"use client";

import {
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type Ref,
} from "react";
import {
  DAY_NAMES,
  MONTH_NAMES,
  TIME_SLOTS,
  addDays,
  addMonths,
  dateOf,
  dateTriggerLabel,
  dayLabel,
  isLocal,
  isYmd,
  join,
  manilaToday,
  monthKey,
  monthWeeks,
  parseYmd,
  timeLabel,
  timeOf,
  triggerLabel,
  weekday,
} from "./datetime";
import "./date-time-picker.css";

const noopSubscribe = () => () => {};

/** Keep a day inside [lo, hi]; an empty bound is open. */
const clamp = (day: string, lo: string, hi: string) =>
  lo && day < lo ? lo : hi && day > hi ? hi : day;

export interface DateTimePickerProps {
  id: string;
  /** Form field name; the value travels as "YYYY-MM-DDTHH:mm" (Manila time), or "YYYY-MM-DD" in date mode. */
  name: string;
  label: string;
  /** "datetime" (default): day and time. "date": a day only, no time list. */
  mode?: "datetime" | "date";
  /** "YYYY-MM-DDTHH:mm" ("YYYY-MM-DD" in date mode) or "". */
  value: string;
  onChange: (value: string) => void;
  /** Earliest allowed moment (a day in date mode); a function is read each time the popover opens. */
  getMin?: string | (() => string);
  /** Latest allowed moment (a day in date mode), same style as getMin. */
  getMax?: string | (() => string);
  /** Time given to a day picked while no time is chosen yet. */
  defaultTime?: string;
  invalid?: boolean;
  describedBy?: string;
  /** Field error shown under the picker. */
  error?: string;
  triggerRef?: Ref<HTMLButtonElement>;
}

// A month grid and a time list in a popover (a bottom sheet on phones),
// replacing the browser's datetime-local. The server still decides
// availability; the picker only stops dates in the past or before pick-up.
export function DateTimePicker({
  id,
  name,
  label,
  mode = "datetime",
  value,
  onChange,
  getMin,
  getMax,
  defaultTime = "09:00",
  invalid,
  describedBy,
  error,
  triggerRef,
}: DateTimePickerProps) {
  const labelId = useId();
  const valueId = useId();
  const monthId = useId();
  const timeId = useId();
  const yearId = useId();
  const errorId = `${id}-error`;
  const rootRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const grab = useRef(false); // move focus into the grid after the next render
  useImperativeHandle(triggerRef, () => btnRef.current as HTMLButtonElement);

  const [open, setOpen] = useState(false);
  const [min, setMin] = useState("");
  const [max, setMax] = useState("");
  const dateOnly = mode === "date";
  const [focus, setFocus] = useState(""); // the roving day, also the month shown
  const hydrated = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );

  const minDate = dateOf(min);
  const maxDate = dateOf(max);
  const hasValue = dateOnly ? isYmd(value) : isLocal(value);
  const date = hasValue ? dateOf(value) : "";
  const today = hydrated ? manilaToday() : "";

  function openPopover() {
    const lowest = (typeof getMin === "function" ? getMin() : getMin) ?? "";
    const highest = (typeof getMax === "function" ? getMax() : getMax) ?? "";
    const start = date || dateOf(lowest) || manilaToday();
    setMin(lowest);
    setMax(highest);
    setFocus(clamp(start, dateOf(lowest), dateOf(highest)));
    grab.current = true;
    setOpen(true);
  }

  function close(returnFocus: boolean) {
    setOpen(false);
    if (returnFocus) btnRef.current?.focus();
  }

  // Click outside closes; so does tabbing out of the popover.
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  // Keep the popover on screen, and put focus on the day when asked to.
  useEffect(() => {
    if (!open) return;
    const pop = popRef.current;
    if (pop) {
      pop.classList.remove("dtp-flip");
      if (pop.getBoundingClientRect().right > window.innerWidth - 8) {
        pop.classList.add("dtp-flip");
      }
    }
    if (grab.current) {
      pop?.querySelector<HTMLButtonElement>(`[data-date="${focus}"]`)?.focus();
    }
  }, [open, focus]);

  function moveTo(target: string) {
    grab.current = true;
    setFocus(clamp(target, minDate, maxDate));
  }

  function onGridKey(e: KeyboardEvent) {
    const step: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
    };
    if (e.key in step) moveTo(addDays(focus, step[e.key]));
    else if (e.key === "Home") moveTo(addDays(focus, -weekday(focus)));
    else if (e.key === "End") moveTo(addDays(focus, 6 - weekday(focus)));
    else if (e.key === "PageUp") moveTo(addMonths(focus, -1));
    else if (e.key === "PageDown") moveTo(addMonths(focus, 1));
    else return;
    e.preventDefault();
  }

  function onPopoverKey(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    }
  }

  function changeMonth(by: number) {
    grab.current = false;
    setFocus(clamp(addMonths(focus, by), minDate, maxDate));
  }

  function changeYear(year: number) {
    grab.current = false;
    setFocus(clamp(addMonths(focus, (year - viewY) * 12), minDate, maxDate));
  }

  function pickDay(day: string) {
    if ((minDate && day < minDate) || (maxDate && day > maxDate)) return;
    if (dateOnly) {
      onChange(day);
      close(true);
      return;
    }
    let next = join(day, (hasValue && timeOf(value)) || defaultTime);
    if (next < min) next = min; // the earliest day only offers later times
    grab.current = true;
    setFocus(day);
    onChange(next);
  }

  function pickTime(time: string) {
    if (date) onChange(join(date, time));
  }

  const slots =
    hasValue && !TIME_SLOTS.includes(timeOf(value))
      ? [...TIME_SLOTS, timeOf(value)].sort()
      : TIME_SLOTS;
  const { y: viewY, m: viewM } = focus ? parseYmd(focus) : { y: 0, m: 0 };
  const atFirstMonth = !!minDate && monthKey(minDate) >= monthKey(focus);
  const atLastMonth = !!maxDate && monthKey(maxDate) <= monthKey(focus);
  // Year jump (date mode): the allowed range, or 100 years back and 30 ahead.
  const thisYear = parseYmd(manilaToday()).y;
  const firstYear = minDate ? parseYmd(minDate).y : thisYear - 100;
  const lastYear = maxDate ? parseYmd(maxDate).y : thisYear + 30;
  const years = Array.from(
    { length: Math.max(lastYear, viewY) - Math.min(firstYear, viewY) + 1 },
    (_, i) => Math.min(firstYear, viewY) + i,
  );
  const describedIds = [describedBy, error ? errorId : ""]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="dtp" ref={rootRef} data-invalid={invalid || undefined}>
      <label id={labelId} htmlFor={id} className="dtp-label">
        {label}
      </label>
      <button
        ref={btnRef}
        id={id}
        type="button"
        className="dtp-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-labelledby={`${labelId} ${valueId}`}
        aria-describedby={describedIds || undefined}
        data-invalid={invalid || undefined}
        onClick={() => (open ? close(false) : openPopover())}
      >
        <span id={valueId} className="dtp-value" data-empty={!hasValue}>
          {hasValue
            ? dateOnly
              ? dateTriggerLabel(value)
              : triggerLabel(value)
            : dateOnly
              ? "Choose date"
              : "Choose date and time"}
        </span>
        <svg
          className="dtp-icon"
          viewBox="0 0 20 20"
          width="20"
          height="20"
          aria-hidden="true"
          focusable="false"
        >
          <rect
            x="3"
            y="4.5"
            width="14"
            height="12.5"
            rx="1.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
          />
          <path
            d="M3 8.5h14M7 2.5v3M13 2.5v3"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
          />
        </svg>
      </button>
      {error && (
        <span id={errorId} className="dtp-error" role="alert">
          {error}
        </span>
      )}

      {/* Real field for a plain GET submit; without JS the native input stands in. */}
      {hydrated ? (
        <input type="hidden" name={name} value={value} />
      ) : (
        <noscript>
          <input
            type={dateOnly ? "date" : "datetime-local"}
            name={name}
            defaultValue={value}
            aria-label={label}
            required
          />
        </noscript>
      )}

      {open && (
        <>
          <div className="dtp-scrim" onClick={() => close(true)} />
          <div
            ref={popRef}
            className="dtp-pop"
            role="dialog"
            aria-label={`${label}: choose ${dateOnly ? "date" : "date and time"}`}
            onKeyDown={onPopoverKey}
            onBlur={(e) => {
              const to = e.relatedTarget as Node | null;
              if (to && !rootRef.current?.contains(to)) setOpen(false);
            }}
          >
            <div className="dtp-head">
              <button
                type="button"
                className="dtp-nav"
                aria-label="Previous month"
                aria-disabled={atFirstMonth || undefined}
                onClick={() => !atFirstMonth && changeMonth(-1)}
              >
                <svg
                  viewBox="0 0 20 20"
                  width="20"
                  height="20"
                  aria-hidden="true"
                >
                  <path
                    d="M12.5 4.5 7 10l5.5 5.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  />
                </svg>
              </button>
              <span id={monthId} className="dtp-month" aria-live="polite">
                {MONTH_NAMES[viewM]} {viewY}
              </span>
              <button
                type="button"
                className="dtp-nav"
                aria-label="Next month"
                aria-disabled={atLastMonth || undefined}
                onClick={() => !atLastMonth && changeMonth(1)}
              >
                <svg
                  viewBox="0 0 20 20"
                  width="20"
                  height="20"
                  aria-hidden="true"
                >
                  <path
                    d="M7.5 4.5 13 10l-5.5 5.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  />
                </svg>
              </button>
            </div>

            {dateOnly && (
              <div className="dtp-year">
                <label htmlFor={yearId}>Year</label>
                <select
                  id={yearId}
                  value={viewY}
                  onChange={(e) => changeYear(+e.target.value)}
                >
                  {years.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <table
              key={monthKey(focus)}
              className="dtp-grid"
              role="grid"
              aria-labelledby={monthId}
              onKeyDown={onGridKey}
            >
              <thead>
                <tr>
                  {DAY_NAMES.map((d) => (
                    <th key={d} scope="col" abbr={d}>
                      {d.slice(0, 2)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {monthWeeks(viewY, viewM).map((week, i) => (
                  <tr key={i}>
                    {week.map((day, j) =>
                      day ? (
                        <td
                          key={day}
                          role="gridcell"
                          aria-selected={day === date}
                        >
                          <button
                            type="button"
                            className="dtp-day"
                            data-date={day}
                            data-today={day === today || undefined}
                            aria-label={dayLabel(day)}
                            aria-disabled={
                              (!!minDate && day < minDate) ||
                              (!!maxDate && day > maxDate) ||
                              undefined
                            }
                            aria-current={day === today ? "date" : undefined}
                            tabIndex={day === focus ? 0 : -1}
                            onClick={() => pickDay(day)}
                          >
                            {parseYmd(day).d}
                          </button>
                        </td>
                      ) : (
                        <td
                          key={`pad-${j}`}
                          role="gridcell"
                          aria-hidden="true"
                        />
                      ),
                    )}
                  </tr>
                ))}
              </tbody>
            </table>

            {!dateOnly && (
              <div className="dtp-time">
                <label htmlFor={timeId}>Time</label>
                <select
                  id={timeId}
                  value={hasValue ? timeOf(value) : ""}
                  disabled={!hasValue}
                  onChange={(e) => pickTime(e.target.value)}
                >
                  {!hasValue && <option value="">Choose a day first</option>}
                  {slots.map((t) => (
                    <option
                      key={t}
                      value={t}
                      disabled={!!min && join(date, t) < min}
                    >
                      {timeLabel(t)}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="dtp-done"
                  onClick={() => close(true)}
                >
                  Done
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
