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
  dayLabel,
  isLocal,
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

export interface DateTimePickerProps {
  id: string;
  /** Form field name; the value travels as "YYYY-MM-DDTHH:mm" (Manila time). */
  name: string;
  label: string;
  /** "YYYY-MM-DDTHH:mm" or "". */
  value: string;
  onChange: (value: string) => void;
  /** Earliest allowed moment, read each time the popover opens. */
  getMin?: () => string;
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
  value,
  onChange,
  getMin,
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
  const errorId = `${id}-error`;
  const rootRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const grab = useRef(false); // move focus into the grid after the next render
  useImperativeHandle(triggerRef, () => btnRef.current as HTMLButtonElement);

  const [open, setOpen] = useState(false);
  const [min, setMin] = useState("");
  const [focus, setFocus] = useState(""); // the roving day, also the month shown
  const hydrated = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );

  const minDate = dateOf(min);
  const hasValue = isLocal(value);
  const date = hasValue ? dateOf(value) : "";
  const today = hydrated ? manilaToday() : "";

  function openPopover() {
    const lowest = getMin?.() ?? "";
    const start = date || dateOf(lowest) || manilaToday();
    setMin(lowest);
    setFocus(start < dateOf(lowest) ? dateOf(lowest) : start);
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
    setFocus(minDate && target < minDate ? minDate : target);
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
    const target = addMonths(focus, by);
    setFocus(minDate && target < minDate ? minDate : target);
  }

  function pickDay(day: string) {
    if (minDate && day < minDate) return;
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
          {hasValue ? triggerLabel(value) : "Choose date and time"}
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
            type="datetime-local"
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
            aria-label={`${label}: choose date and time`}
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
                onClick={() => changeMonth(1)}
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
                              (!!minDate && day < minDate) || undefined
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
          </div>
        </>
      )}
    </div>
  );
}
