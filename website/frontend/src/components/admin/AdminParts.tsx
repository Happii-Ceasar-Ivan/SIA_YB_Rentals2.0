"use client";

import Link from "next/link";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { ProblemNotice } from "@/components/booking/ProblemNotice";
import type { AdminNotice } from "./admin-problem";
import "./admin.css";

/** Shown instead of a screen when a read answers 403: the role changed or access ended. */
export function AdminAccessEnded() {
  return (
    <ProblemNotice title="This account can no longer use the IT admin tools.">
      <p>
        Your role may have changed. Go to staff home, or sign out and sign in
        again.
      </p>
      <p>
        <Link className="desk-row-action" href="/staff">
          Go to staff home
        </Link>
      </p>
    </ProblemNotice>
  );
}

/** The server's refusal or failure in plain words, plus any field errors no input shows. */
export function NoticeView({
  notice,
  shownFields = [],
  children,
}: {
  notice: AdminNotice;
  /** Field keys already shown next to an input. */
  shownFields?: string[];
  children?: ReactNode;
}) {
  const loose = Object.entries(notice.fields ?? {}).filter(
    ([key]) => !shownFields.includes(key),
  );
  return (
    <ProblemNotice title={notice.title}>
      {notice.detail && <p>{notice.detail}</p>}
      {loose.length > 0 && (
        <ul>
          {loose.map(([key, msg]) => (
            <li key={key}>
              {key}: {msg}
            </li>
          ))}
        </ul>
      )}
      {children}
    </ProblemNotice>
  );
}

/** The server's answer after an action. It takes focus when it appears. */
export function ResultNotice({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <div className="admin-result" ref={ref} role="status" tabIndex={-1}>
      {text}
    </div>
  );
}

/** A labelled select with its error under it, for the dark staff surface. */
export function SelectField({
  label,
  value,
  onChange,
  options,
  placeholder,
  error,
  required,
  name,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly { value: string; label: string }[];
  /** Label of the empty option. */
  placeholder: string;
  error?: string;
  required?: boolean;
  name?: string;
}) {
  const id = useId();
  const errId = `${id}-err`;
  return (
    <div className="desk-field">
      <label htmlFor={id}>{label}</label>
      <select
        aria-describedby={error ? errId : undefined}
        aria-invalid={error ? true : undefined}
        id={id}
        name={name}
        onChange={(event) => onChange(event.target.value)}
        required={required}
        value={value}
      >
        <option value="">{placeholder}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {error && (
        <span className="admin-field-error" id={errId}>
          {error}
        </span>
      )}
    </div>
  );
}

/** "Showing 1–50 of 120" plus Previous and Next. The total is the server's. */
export function Pager({
  offset,
  shown,
  total,
  step,
  busy,
  onPage,
}: {
  offset: number;
  shown: number;
  total: number;
  /** The page size asked of the server. */
  step: number;
  busy?: boolean;
  onPage: (offset: number) => void;
}) {
  return (
    <div className="admin-pager">
      <button
        className="desk-button is-secondary"
        disabled={busy || offset === 0}
        onClick={() => onPage(Math.max(0, offset - step))}
        type="button"
      >
        Previous
      </button>
      <p>
        {shown > 0
          ? `Showing ${offset + 1}–${offset + shown} of ${total}`
          : `Showing none of ${total}`}
      </p>
      <button
        className="desk-button is-secondary"
        disabled={busy || offset + shown >= total}
        onClick={() => onPage(offset + step)}
        type="button"
      >
        Next
      </button>
    </div>
  );
}

export function rangeLabel(offset: number, shown: number, total: number) {
  return shown > 0
    ? `${offset + 1}–${offset + shown} of ${total}`
    : `none of ${total}`;
}

const MANILA = new Intl.DateTimeFormat("en-PH", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Manila",
});

/** Display only. Shows "Never" for a missing time and the raw text for a bad one. */
export function manilaTime(value: string | null | undefined, empty = "Never") {
  if (!value) return empty;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : MANILA.format(d);
}
