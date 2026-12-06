"use client";

import { useState, type FormEvent, type Ref } from "react";
import type { Branch } from "@/api";
import { CLASS_NAME, CLASS_ORDER } from "@/components/home/classes";
import { branchLabel } from "@/components/site/branch-labels";
import { BRANCHES_ERROR, type Loaded } from "@/components/site/data";
import { LoadProblem } from "@/components/site/LoadProblem";
import { DateTimePicker } from "./DateTimePicker";
import { addMinutes, earliestPickup, followReturn, timeOf } from "./datetime";
import { validate, type SearchQuery } from "./search-query";

// A real GET form (works without JS). With JS the screen takes over and puts
// the search in the URL. The server decides availability; nothing is checked
// here beyond "return is after pick-up".
export function SearchForm({
  initial,
  branches,
  busy,
  onSearch,
  startRef,
}: {
  initial: SearchQuery;
  branches: Loaded<Branch[]>;
  busy: boolean;
  onSearch: (q: SearchQuery) => void;
  startRef: Ref<HTMLButtonElement>;
}) {
  const [q, setQ] = useState(initial);
  const [errors, setErrors] = useState<{ start?: string; end?: string }>({});
  const set = (patch: Partial<SearchQuery>) => {
    setQ((cur) => ({ ...cur, ...patch }));
    setErrors({});
  };

  // Keep the chosen branch selectable even before (or without) the branch list.
  const codes =
    branches.status === "ready" ? branches.data.map((b): string => b.code) : [];
  const withCurrent = (current: string) =>
    current && !codes.includes(current) ? [...codes, current] : codes;

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const found = validate(q);
    setErrors(found);
    if (found.start || found.end) {
      const id = found.start ? "search-start" : "search-end";
      document.getElementById(id)?.focus();
      return;
    }
    onSearch(q);
  }

  return (
    <form
      className="bk-form"
      method="get"
      action="/search"
      aria-label="Search for a car"
      onSubmit={onSubmit}
      noValidate
    >
      <label>
        Pick-up branch
        <select
          name="branch"
          value={q.branch}
          onChange={(e) => set({ branch: e.target.value })}
        >
          <option value="">Any branch</option>
          {withCurrent(q.branch).map((c) => (
            <option key={c} value={c}>
              {branchLabel(c)}
            </option>
          ))}
        </select>
      </label>
      <label>
        Return branch
        <select
          name="return_branch"
          value={q.returnBranch}
          onChange={(e) => set({ returnBranch: e.target.value })}
        >
          <option value="">Same branch</option>
          {withCurrent(q.returnBranch).map((c) => (
            <option key={c} value={c}>
              {branchLabel(c)}
            </option>
          ))}
        </select>
      </label>
      <label>
        Vehicle class
        <select
          name="class"
          value={q.vehicleClass}
          onChange={(e) => set({ vehicleClass: e.target.value })}
        >
          <option value="">Any class</option>
          {CLASS_ORDER.map((c) => (
            <option key={c} value={c}>
              {CLASS_NAME[c]}
            </option>
          ))}
        </select>
      </label>
      <DateTimePicker
        id="search-start"
        name="start"
        label="Pick-up date and time"
        value={q.start}
        onChange={(start) => set({ start, end: followReturn(start, q.end) })}
        getMin={() => earliestPickup()}
        invalid={!!errors.start}
        error={errors.start}
        triggerRef={startRef}
      />
      <DateTimePicker
        id="search-end"
        name="end"
        label="Return date and time"
        value={q.end}
        onChange={(end) => set({ end })}
        getMin={() => (q.start ? addMinutes(q.start, 30) : earliestPickup())}
        defaultTime={q.start ? timeOf(q.start) : undefined}
        invalid={!!errors.end}
        error={errors.end}
      />
      <div className="bk-form-go">
        <button
          type="submit"
          className="bk-secondary"
          aria-busy={busy || undefined}
        >
          Find a car
          {busy && <span className="bk-spinner" aria-hidden="true" />}
        </button>
      </div>
      {branches.status === "error" && (
        <div className="bk-form-note">
          <LoadProblem message={BRANCHES_ERROR} onRetry={branches.retry} />
        </div>
      )}
    </form>
  );
}
