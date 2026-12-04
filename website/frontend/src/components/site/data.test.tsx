import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useBranches, useRateCard } from "./data";

describe("data hooks (mock API)", () => {
  it("useRateCard reaches ready with the three classes", async () => {
    const { result } = renderHook(() => useRateCard());
    expect(result.current.status).toBe("loading");
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.data?.classes).toHaveLength(3);
  });

  it("useBranches reaches ready", async () => {
    const { result } = renderHook(() => useBranches());
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.data?.length).toBeGreaterThan(0);
  });

  it("goes to error and retry loads again", async () => {
    const { api } = await import("@/api");
    const real = api.rates;
    const spy = vi
      .spyOn(api, "rates")
      .mockRejectedValueOnce(new Error("down"))
      .mockImplementation(real);
    const { result } = renderHook(() => useRateCard());
    await waitFor(() => expect(result.current.status).toBe("error"));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.status).toBe("ready"));
    spy.mockRestore();
  });
});
