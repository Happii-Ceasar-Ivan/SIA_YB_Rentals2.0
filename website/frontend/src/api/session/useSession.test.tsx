import { StrictMode, type ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { createApiClient } from "../client";
import { MOCK_PASSWORD, createMockTransport, resetMockState } from "../mock";
import type { Transport, TransportRequest } from "../transport";
import { createSession } from "./session";
import { createUseSession } from "./useSession";

function setup() {
  const seen: TransportRequest[] = [];
  const mock = createMockTransport();
  const transport: Transport = async (req) => {
    seen.push(req);
    return mock(req);
  };
  const session = createSession(() => api);
  const api = createApiClient({
    transport,
    getAccessToken: session.getAccessToken,
    refreshAccessToken: session.refreshAccessToken,
    onSessionExpired: session.onSessionExpired,
  });
  return { session, seen, useSession: createUseSession(session) };
}

const strict = ({ children }: { children: ReactNode }) => (
  <StrictMode>{children}</StrictMode>
);

beforeEach(() => resetMockState());

describe("useSession", () => {
  it("goes unknown -> anonymous on a fresh visit, then authenticated after signIn", async () => {
    const { useSession } = setup();
    const { result } = renderHook(() => useSession(), { wrapper: strict });
    await waitFor(() => expect(result.current.status).toBe("anonymous"));
    await act(async () => {
      await result.current.signIn({
        email: "ana.reyes@example.test",
        password: MOCK_PASSWORD,
      });
    });
    expect(result.current.status).toBe("authenticated");
    expect(result.current.user?.email).toBe("ana.reyes@example.test");
    await act(() => result.current.signOut());
    expect(result.current).toMatchObject({ status: "anonymous", user: null });
  });

  it("bootstraps with a single refresh under StrictMode and several screens", async () => {
    await setup().session.signIn({
      email: "ana.reyes@example.test",
      password: MOCK_PASSWORD,
    });
    const { useSession, seen } = setup(); // the reload
    const a = renderHook(() => useSession(), { wrapper: strict });
    renderHook(() => useSession(), { wrapper: strict });
    await waitFor(() => expect(a.result.current.status).toBe("authenticated"));
    expect(seen.filter((r) => r.path === "/auth/refresh")).toHaveLength(1);
  });
});
