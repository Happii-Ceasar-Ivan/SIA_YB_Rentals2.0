"use client";

import type { RefObject } from "react";
import type { VehicleClass } from "@/api";
import { CLASS_NAME } from "@/components/home/classes";
import { useShowcase } from "@/components/site/data";
import { ViewerDialog, type ViewerCars } from "./ViewerDialog";

/** Fleet page: the sample cars of one class. Mounted only while open, so the one showcase request waits for the first Expand. */
export function ClassViewer({
  vehicleClass,
  opener,
  onClose,
}: {
  vehicleClass: VehicleClass;
  opener: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const showcase = useShowcase();
  const data: ViewerCars =
    showcase.status === "ready"
      ? {
          status: "ready",
          cars: showcase.data.cars.filter(
            (c) => c.vehicle_class === vehicleClass,
          ),
        }
      : showcase.status === "error"
        ? { status: "error", retry: showcase.retry }
        : { status: "loading" };
  return (
    <ViewerDialog
      title={`${CLASS_NAME[vehicleClass]} in 3D`}
      data={data}
      note="Sample cars. The car you get may differ."
      opener={opener}
      onClose={onClose}
    />
  );
}
