"use client";

import { useEffect, useSyncExternalStore } from "react";
import { session as appSession } from "../index";
import type { Session } from "./session";

/** Builds the hook for a session (tests pass their own; screens use `useSession`). */
export function createUseSession(s: Session) {
  return function useSession() {
    const snap = useSyncExternalStore(
      s.subscribe,
      s.getSnapshot,
      s.getServerSnapshot,
    );
    // bootstrap() runs once per page load however often this mounts (StrictMode, many screens).
    useEffect(() => {
      void s.bootstrap();
    }, []);
    return {
      status: snap.status,
      user: snap.user,
      signIn: s.signIn,
      signUp: s.signUp,
      signOut: s.signOut,
      completeMfaSetup: s.completeMfaSetup,
    };
  };
}

/** `{status: "unknown" | "anonymous" | "authenticated", user, signIn, signUp, signOut, completeMfaSetup}` */
export const useSession = createUseSession(appSession);
