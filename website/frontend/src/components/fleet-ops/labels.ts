import type { PmsStatus, VehicleStatus } from "@/api";

export { CLASS_NAME } from "@/components/home/classes";
export { branchLabel } from "@/components/site/branch-labels";

export const STATUS_LABEL: Record<VehicleStatus, string> = {
  AVAILABLE: "Available",
  RESERVED: "Reserved",
  RENTED: "Rented",
  MAINTENANCE: "In maintenance",
  OVERDUE: "Overdue",
  RETIRED: "Retired",
};

export const PMS_LABEL: Record<PmsStatus, string> = {
  OK: "OK",
  WARNING: "Warning",
  DUE: "Due",
};

/** "28,000 km", or "Not reported" when the server sent no value. Formatting only. */
export function formatKm(value?: number): string {
  return value === undefined
    ? "Not reported"
    : `${value.toLocaleString("en-PH")} km`;
}

/** A vehicle id from the address bar: digits only, no leading zero. Otherwise null. */
export function parseVehicleId(raw: string): number | null {
  return /^[1-9]\d{0,9}$/.test(raw) ? Number(raw) : null;
}
