"use client";

import { useId, useState, type CSSProperties, type FormEvent } from "react";
import type { Branch } from "@/api";
import { BRANCHES_ERROR, type Loaded } from "@/components/site/data";
import { branchLabel } from "@/components/site/branch-labels";
import { LoadProblem } from "@/components/site/LoadProblem";

export const END_ERROR = "Return time must be after the pick-up time.";

// A real GET form: it works without JS, and the server decides everything.
export function SearchPanel({ branches }: { branches: Loaded<Branch[]> }) {
  const [error, setError] = useState("");
  const errId = useId();
  const list = branches.status === "ready" ? branches.data : [];
  const loading = branches.status === "loading";

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    const f = new FormData(e.currentTarget);
    const start = String(f.get("start") ?? "");
    const end = String(f.get("end") ?? "");
    if (start && end && !(new Date(end) > new Date(start))) {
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
            <option key={b.id} value={b.name}>
              {branchLabel(b.name)}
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
            <option key={b.id} value={b.name}>
              {branchLabel(b.name)}
            </option>
          ))}
        </select>
      </label>
      <div className="hm-row">
        <label>
          Pick-up date and time
          <input
            type="datetime-local"
            name="start"
            required
            onChange={() => setError("")}
          />
        </label>
        <label>
          Return date and time
          <input
            type="datetime-local"
            name="end"
            required
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errId : undefined}
            onChange={() => setError("")}
          />
        </label>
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
