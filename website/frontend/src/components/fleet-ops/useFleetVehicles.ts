"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Vehicle, type VehiclesQuery } from "@/api";
import type { Notice } from "@/components/you/problem-text";
import { fleetNotice } from "./fleet-problem";

export type FleetState =
  | { kind: "loading" }
  | { kind: "ready"; items: Vehicle[] }
  | { kind: "error"; notice: Notice };

/**
 * Loads GET /vehicles. There is no single-vehicle endpoint, so the detail screens
 * read their row from this list too.
 * - reload(): back to "loading", then fetch (the "Try again" button).
 * - refresh(): fetch again and keep the current rows on screen until the answer comes
 *   (also if it fails). Resolves true only when fresh rows arrived.
 * An answer that arrives after the query changed (or after unmount) is ignored.
 */
export function useFleetVehicles(query: VehiclesQuery = {}) {
  const { branch, vehicle_class, status } = query;
  const [state, setState] = useState<FleetState>({ kind: "loading" });
  const latest = useRef(0);

  const load = useCallback(
    async (keepOnError = false) => {
      const mine = ++latest.current;
      const q: VehiclesQuery = {
        ...(branch && { branch }),
        ...(vehicle_class && { vehicle_class }),
        ...(status && { status }),
      };
      try {
        const list = await api.vehicles(q);
        if (mine === latest.current)
          setState({ kind: "ready", items: list.items });
        return mine === latest.current;
      } catch (err) {
        if (mine === latest.current)
          setState((prev) =>
            keepOnError && prev.kind === "ready"
              ? prev
              : { kind: "error", notice: fleetNotice(err, "read") },
          );
        return false;
      }
    },
    [branch, vehicle_class, status],
  );

  useEffect(() => {
    void load();
    const counter = latest;
    return () => {
      counter.current++;
    };
  }, [load]);

  const reload = useCallback(() => {
    setState({ kind: "loading" });
    return load();
  }, [load]);

  const refresh = useCallback(() => load(true), [load]);

  return { state, reload, refresh };
}
