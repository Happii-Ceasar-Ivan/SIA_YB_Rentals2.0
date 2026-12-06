"use client";

import { useId, useState, type CSSProperties, type FormEvent } from "react";
import type { Branch } from "@/api";
import { BRANCHES_ERROR, type Loaded } from "@/components/site/data";
import { branchLabel } from "@/components/site/branch-labels";
import { LoadProblem } from "@/components/site/LoadProblem";
import { DateTimePicker } from "@/components/search/DateTimePicker";
import {
  addMinutes,
  earliestPickup,
  followReturn,
  timeOf,
} from "@/components/search/datetime";

export const END_ERROR = "Return time must be after the pick-up time.";
const DATES_REQUIRED = "Choose your pick-up and return dates and times.";

// A real GET form: it works without JS, and the server decides everything.
export function SearchPanel({ branches }: { branches: Loaded<Branch[]> }) {
  const [error, setError] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const errId = useId();
  const list = branches.status === "ready" ? branches.data : [];
  const loading = branches.status === "loading";

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    if (!start || !end) {
      e.preventDefault();
      setError(DATES_REQUIRED);
    } else if (!(end > start)) {
      e.preventDefault();
      setError(END_ERROR);
    }
  }

  return (
    <form
      id="search"
      className="hm-panel hm-search hm-enter"
      style={{ "--n": 5 } as CSSProperties}
      method="get"
      action="/search"
      aria-label="Find a car"
      onSubmit={onSubmit}
    >
      <label>
        Pick-up branch
        <select name="branch" required disabled={branches.status !== "ready"}>
          <option value="">
            {loading
              ? "Loading branches…"
              : branches.status === "error"
                ? "Branches unavailable"
                : "Choose a branch"}
          </option>
          {list.map((b) => (
            <option key={b.code} value={b.code}>
              {branchLabel(b.code)}
            </option>
          ))}
        </select>
      </label>
      {branches.status === "error" && (
        <LoadProblem message={BRANCHES_ERROR} onRetry={branches.retry} />
      )}
      <label>
        Return branch
        <select name="return_branch" disabled={branches.status !== "ready"}>
          <option value="">Same branch</option>
          {list.map((b) => (
            <option key={b.code} value={b.code}>
              {branchLabel(b.code)}
            </option>
          ))}
        </select>
      </label>
      <div className="hm-row">
        <DateTimePicker
          id="home-start"
          name="start"
          label="Pick-up date and time"
          value={start}
          onChange={(v) => {
            setStart(v);
            setEnd((cur) => followReturn(v, cur));
            setError("");
          }}
          getMin={() => earliestPickup()}
        />
        <DateTimePicker
          id="home-end"
          name="end"
          label="Return date and time"
          value={end}
          onChange={(v) => {
            setEnd(v);
            setError("");
          }}
          getMin={() => (start ? addMinutes(start, 30) : earliestPickup())}
          defaultTime={start ? timeOf(start) : undefined}
          invalid={!!error}
          describedBy={error ? errId : undefined}
        />
      </div>
      {error && (
        <p id={errId} role="alert" className="hm-field-error">
          {error}
        </p>
      )}
      <button type="submit" className="hm-go">
        Find a car
      </button>
    </form>
  );
}
