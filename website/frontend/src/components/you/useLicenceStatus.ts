"use client";

import { useCallback, useEffect, useState } from "react";
import { api, type Me } from "@/api";
import { useSession } from "@/api/session/useSession";

export type LicenceState =
  | { status: "loading" }
  | { status: "anonymous" }
  | { status: "error"; retry: () => void }
  | { status: "ready"; role: Me["role"]; licence: Me["licence"] };

// Reads the signed-in person's licence from GET /me (fresh, not the copy taken at
// sign-in). Only the licence status, expiry and reject reason are used; nothing is stored.
export function useLicenceStatus(): LicenceState {
  const { status } = useSession();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<
    | { attempt: number; ok: true; me: Me }
    | { attempt: number; ok: false }
    | null
  >(null);

  useEffect(() => {
    if (status !== "authenticated") return;
    let live = true;
    api.me().then(
      (me) => live && setResult({ attempt, ok: true, me }),
      () => live && setResult({ attempt, ok: false }),
    );
    return () => {
      live = false;
    };
  }, [status, attempt]);

  const retry = useCallback(() => {
    setResult(null);
    setAttempt((n) => n + 1);
  }, []);

  if (status === "unknown") return { status: "loading" };
  if (status === "anonymous") return { status: "anonymous" };
  if (!result || result.attempt !== attempt) return { status: "loading" };
  if (!result.ok) return { status: "error", retry };
  return { status: "ready", role: result.me.role, licence: result.me.licence };
}
