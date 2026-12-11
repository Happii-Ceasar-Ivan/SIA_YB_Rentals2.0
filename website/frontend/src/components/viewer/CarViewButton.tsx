"use client";

import { useRef, useState } from "react";
import type { ShowcaseCar } from "@/api";
import { CLASS_NAME } from "@/components/home/classes";
import { ViewerDialog } from "./ViewerDialog";

/** Car page: this car's own look, with its plate as a label. */
export function CarViewButton({ car }: { car: ShowcaseCar }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={button}
        type="button"
        className="vd-secondary"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        View in 3D
      </button>
      {open && (
        <ViewerDialog
          title={`${CLASS_NAME[car.vehicle_class]} ${car.plate} in 3D`}
          data={{ status: "ready", cars: [car] }}
          note="This 3D model shows the colour and condition of this car."
          opener={button}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
