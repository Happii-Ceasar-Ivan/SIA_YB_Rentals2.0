import type { VehicleClass } from "@/api";

// Fixed by DESIGN.md "Fleet cars": the three classes, in pylon order.
export const CLASS_ORDER: VehicleClass[] = [
  "ECONOMY_SEDAN",
  "FAMILY_SUV",
  "PREMIUM_VAN",
];

export const CLASS_NAME: Record<VehicleClass, string> = {
  ECONOMY_SEDAN: "Economy Sedan",
  FAMILY_SUV: "Family SUV",
  PREMIUM_VAN: "Premium Van",
};
