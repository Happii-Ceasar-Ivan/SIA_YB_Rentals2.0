"use client";

import {
  lazy,
  Suspense,
  useEffect,
  useId,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { ShowcaseCar } from "@/api";
import { LoadProblem } from "@/components/site/LoadProblem";
import { chipText, modelAlt } from "./look-text";
import "./viewer.css";

// The library lives behind this import: it is fetched when the dialog opens, not with the page.
const CarViewer = lazy(() => import("./CarViewer"));

export type ViewerCars =
  | { status: "loading" }
  | { status: "error"; retry: () => void }
  | { status: "ready"; cars: ShowcaseCar[] };

/**
 * Modal 3D view. Render it only while it is open. It opens with `showModal()`, so the page
 * behind is inert and Tab stays inside. Close button and Esc close it; focus goes back to
 * the `opener` button. With more than one car, chips under the model switch the look.
 */
export function ViewerDialog({
  title,
  data,
  note,
  opener,
  onClose,
}: {
  title: string;
  data: ViewerCars;
  note: string;
  opener: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  const [picked, setPicked] = useState<string | null>(null);

  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (typeof node.showModal === "function" && !node.open) node.showModal();
    else node.setAttribute("open", "");
    closeButton.current?.focus();
    const lock = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onCancel = (event: Event) => {
      event.preventDefault();
      onCloseRef.current();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onCloseRef.current();
    };
    node.addEventListener("cancel", onCancel);
    node.addEventListener("keydown", onKeyDown);
    const back = opener.current;
    return () => {
      node.removeEventListener("cancel", onCancel);
      node.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = lock;
      if (typeof node.close === "function" && node.open) node.close();
      if (back?.isConnected) back.focus();
    };
  }, [opener]);

  const cars = data.status === "ready" ? data.cars : [];
  const car = cars.find((c) => c.plate === picked) ?? cars[0];

  let body;
  if (data.status === "loading") {
    body = (
      <p role="status" className="vw-plain">
        Loading sample cars…
      </p>
    );
  } else if (data.status === "error") {
    body = (
      <LoadProblem
        message="Sample cars unavailable. Try again."
        onRetry={data.retry}
      />
    );
  } else if (!car) {
    body = (
      <p role="status" className="vw-plain">
        There is no 3D model for this car yet.
      </p>
    );
  } else {
    body = (
      <>
        <Suspense
          fallback={
            <p role="status" className="vw-plain">
              Loading the 3D viewer…
            </p>
          }
        >
          <CarViewer
            vehicleClass={car.vehicle_class}
            lookCode={car.look_code}
            label={modelAlt(car)}
            plate={car.plate}
          />
        </Suspense>
        {cars.length > 1 && (
          <div role="group" aria-label="Sample cars" className="vw-chips">
            {cars.map((c) => (
              <button
                key={c.plate}
                type="button"
                className="vw-chip"
                aria-pressed={c.plate === car.plate}
                onClick={() => setPicked(c.plate)}
              >
                {chipText(c)}
              </button>
            ))}
          </div>
        )}
      </>
    );
  }

  return (
    <dialog ref={dialog} className="vw" role="dialog" aria-labelledby={titleId}>
      <div className="vw-head">
        <h2 id={titleId}>{title}</h2>
        <button
          ref={closeButton}
          type="button"
          className="vw-close"
          onClick={onClose}
        >
          Close
        </button>
      </div>
      {body}
      <p className="vw-note">{note}</p>
    </dialog>
  );
}
