import { useMocks } from "@/config";
import { createApiClient } from "./client";
import { httpTransport, type Transport } from "./transport";

// The mock is loaded with a dynamic import so it is not in the bundle when mocks are off.
let mockImpl: Transport | undefined;
const mockTransport: Transport = async (req) => {
  if (!mockImpl) {
    const { createMockTransport } = await import("./mock");
    mockImpl = createMockTransport({
      latencyMs: process.env.NODE_ENV === "development" ? [150, 400] : 0,
    });
  }
  return mockImpl(req);
};

// F3 (Opus): pass getAccessToken from the session module here.
export const api = createApiClient({
  transport: useMocks ? mockTransport : httpTransport,
});

export * from "./client";
export type * from "./types";
