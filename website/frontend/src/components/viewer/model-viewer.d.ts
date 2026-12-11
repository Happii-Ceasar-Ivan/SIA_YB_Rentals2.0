import type { DetailedHTMLProps, HTMLAttributes } from "react";

// The <model-viewer> web component from @google/model-viewer, typed only as far as we use it.
export interface ModelViewerElement extends HTMLElement {
  cameraOrbit: string;
  fieldOfView: string;
  jumpCameraToGoal(): void;
}

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "model-viewer": DetailedHTMLProps<
        HTMLAttributes<ModelViewerElement>,
        ModelViewerElement
      > & {
        src?: string;
        alt?: string;
        "camera-controls"?: boolean | "";
        "camera-orbit"?: string;
        "min-camera-orbit"?: string;
        "max-camera-orbit"?: string;
        "touch-action"?: string;
        "interaction-prompt"?: string;
        "environment-image"?: string;
        exposure?: string;
        "skybox-image"?: string;
        "skybox-height"?: string;
        "shadow-intensity"?: string;
        "auto-rotate"?: boolean | "";
        "auto-rotate-delay"?: string;
      };
    }
  }
}
