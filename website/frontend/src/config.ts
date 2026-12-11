import { mocksOn } from "./mock-flag";

export const useMocks = mocksOn(
  process.env.NEXT_PUBLIC_USE_MOCKS,
  process.env.NODE_ENV,
);
