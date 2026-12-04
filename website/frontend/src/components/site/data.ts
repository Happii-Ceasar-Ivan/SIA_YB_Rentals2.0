"use client";

import { useCallback, useEffect, useState } from "react";
import { api, type Branch, type RateCard } from "@/api";

export type Loaded<T> =
  | { status: "loading"; data?: undefined; retry: () => void }
  | { status: "ready"; data: T; retry: () => void }
  | { status: "error"; data?: undefined; retry: () => void };

export const RATES_ERROR = "Rates unavailable. Try again.";
export const BRANCHES_ERROR = "Branch details unavailable. Try again.";

type State<T> =
  { status: "loading" } | { status: "ready"; data: T } | { status: "error" };

function useLoad<T>(load: () => Promise<T>): Loaded<T> {
  const [state, setState] = useState<State<T>>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    load().then(
      (data) => live && setState({ status: "ready", data }),
      () => live && setState({ status: "error" }),
    );
    return () => {
      live = false;
    };
  }, [load, attempt]);

  const retry = useCallback(() => {
    setState({ status: "loading" });
    setAttempt((n) => n + 1);
  }, []);

  return { ...state, retry } as Loaded<T>;
}

const loadRates = () => api.rates();
const loadBranches = () => api.branches();

export const useRateCard = (): Loaded<RateCard> => useLoad(loadRates);
export const useBranches = (): Loaded<Branch[]> => useLoad(loadBranches);
