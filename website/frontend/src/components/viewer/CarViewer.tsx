"use client";

// This file imports the model-viewer library, so it is only ever loaded through
// a dynamic import from ViewerDialog (when a visitor opens the 3D view).
import "@google/model-viewer";
import { useEffect, useRef, useState } from "react";
import type { VehicleClass } from "@/api";
import type { ModelViewerElement } from "./model-viewer";
import "./viewer.css";

/** Camera height inside the panorama (metres, from the Blender build): puts its floor at the car's wheels. */
const SKYBOX_HEIGHT = "1.5m";
export const START_ORBIT = "35deg 72deg auto";

/** One panorama per class (D-70..D-74): the skybox, and the light and reflections on the car. */
export const BACKGROUND: Record<VehicleClass, string> = {
  ECONOMY_SEDAN: "/models/backgrounds/bg-sedan.webp",
  FAMILY_SUV: "/models/backgrounds/bg-suv.webp",
  PREMIUM_VAN: "/models/backgrounds/bg-van.webp",
};

export interface CarViewerProps {
  vehicleClass: VehicleClass;
  lookCode: string;
  /** Alt text for the model. */
  label: string;
  /** Shown as a text label next to the model: the plate is not on the 3D model. */
  plate?: string;
}

function hasWebGl(): boolean {
  try {
    const canvas = document.createElement("canvas");
    return !!(canvas.getContext("webgl2") || canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

type Status = { code: string; value: "ready" | "error" };

export function CarViewer({
  vehicleClass,
  lookCode,
  label,
  plate,
}: CarViewerProps) {
  const el = useRef<ModelViewerElement>(null);
  const [webgl] = useState(hasWebGl);
  const [reduced] = useState(prefersReducedMotion);
  const [status, setStatus] = useState<Status | null>(null);
  const current = status?.code === lookCode ? status.value : "loading";

  // The panorama is checked before the viewer starts. If it will not load, the viewer
  // runs with its plain built-in light and background, and the visitor sees no error.
  const background = BACKGROUND[vehicleClass];
  const [panorama, setPanorama] = useState<{ url: string; ok: boolean }>();
  useEffect(() => {
    let live = true;
    const image = new Image();
    image.onload = () => live && setPanorama({ url: background, ok: true });
    image.onerror = () => live && setPanorama({ url: background, ok: false });
    image.src = background;
    return () => {
      live = false;
    };
  }, [background]);
  const panoramaReady = panorama?.url === background;
  const panoramaOk = panoramaReady && panorama.ok;

  useEffect(() => {
    const node = el.current;
    if (!node) return;
    const onLoad = () => setStatus({ code: lookCode, value: "ready" });
    const onError = () => setStatus({ code: lookCode, value: "error" });
    node.addEventListener("load", onLoad);
    node.addEventListener("error", onError);
    return () => {
      node.removeEventListener("load", onLoad);
      node.removeEventListener("error", onError);
    };
  }, [lookCode, webgl, panoramaReady]);

  if (!webgl) {
    return (
      <Fallback lookCode={lookCode}>
        Your browser or device can&apos;t show 3D (WebGL is off or missing).
      </Fallback>
    );
  }
  if (current === "error") {
    return (
      <Fallback lookCode={lookCode}>
        The 3D model did not load. Check your connection and try again.
      </Fallback>
    );
  }

  function reset() {
    const node = el.current;
    if (!node) return;
    node.cameraOrbit = START_ORBIT;
    node.fieldOfView = "auto";
    node.jumpCameraToGoal();
  }

  return (
    <div className="cv">
      <div className="cv-stage">
        {panoramaReady && (
          <model-viewer
            key={lookCode}
            ref={el}
            className="cv-model"
            src={`/models/cars/${lookCode}.glb`}
            alt={label}
            camera-controls=""
            camera-orbit={START_ORBIT}
            min-camera-orbit="auto 15deg auto"
            max-camera-orbit="auto 90deg auto"
            touch-action="pan-y"
            interaction-prompt="none"
            shadow-intensity="0.8"
            exposure="1.4"
            {...(panoramaOk
              ? {
                  "skybox-image": background,
                  "environment-image": background,
                  "skybox-height": SKYBOX_HEIGHT,
                }
              : { "environment-image": "neutral" })}
            {...(reduced
              ? {}
              : { "auto-rotate": "", "auto-rotate-delay": "4000" })}
          />
        )}
        {current === "loading" && (
          <p role="status" className="cv-status">
            Loading the 3D model…
          </p>
        )}
        {plate && (
          <p className="cv-plate">
            <span className="cv-plate-key">Plate</span> {plate}
          </p>
        )}
      </div>
      <div className="cv-bar">
        <p className="cv-hint">
          Drag or use the arrow keys to turn the car. Page Up and Page Down
          zoom.
        </p>
        <button type="button" className="cv-reset" onClick={reset}>
          Reset view
        </button>
      </div>
    </div>
  );
}

/** Plain message plus a still picture of the class, when there is one. */
function Fallback({
  lookCode,
  children,
}: {
  lookCode: string;
  children: string;
}) {
  const [poster, setPoster] = useState(true);
  const kind = lookCode.split("-")[0];
  return (
    <div className="cv cv-fallback">
      <p role="status" className="cv-problem">
        {children}
      </p>
      {poster && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          className="cv-poster"
          src={`/models/posters/${kind}.webp`}
          alt=""
          onError={() => setPoster(false)}
        />
      )}
    </div>
  );
}

export default CarViewer;
