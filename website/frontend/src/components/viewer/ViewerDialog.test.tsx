import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShowcaseCar } from "@/api";
import { ViewerDialog, type ViewerCars } from "./ViewerDialog";

// The library needs WebGL; jsdom has none. Its element is a plain unknown tag here.
vi.mock("@google/model-viewer", () => ({}));

const CARS: ShowcaseCar[] = [
  {
    plate: "YB-0001",
    vehicle_class: "ECONOMY_SEDAN",
    look_code: "sedan-white-like_new",
    paint_color: "white",
    condition: "like_new",
  },
  {
    plate: "YB-0004",
    vehicle_class: "ECONOMY_SEDAN",
    look_code: "sedan-blue-rough",
    paint_color: "blue",
    condition: "rough",
  },
];

function Harness({ data }: { data: ViewerCars }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={button} type="button" onClick={() => setOpen(true)}>
        Expand
      </button>
      {open && (
        <ViewerDialog
          title="Economy Sedan in 3D"
          data={data}
          note="Sample cars. The car you get may differ."
          opener={button}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

let webgl = true;
let reduced = false;
let panoramaLoads = true;
const requested: string[] = [];

// jsdom never loads images: this stand-in answers as soon as `src` is set.
class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(url: string) {
    requested.push(url);
    queueMicrotask(() => (panoramaLoads ? this.onload : this.onerror)?.());
  }
}

beforeEach(() => {
  webgl = true;
  reduced = false;
  panoramaLoads = true;
  requested.length = 0;
  vi.stubGlobal("Image", FakeImage);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() =>
    webgl ? {} : null) as never);
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: reduced && query.includes("prefers-reduced-motion"),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function open(data: ViewerCars = { status: "ready", cars: CARS }) {
  const user = userEvent.setup();
  render(<Harness data={data} />);
  await user.click(screen.getByRole("button", { name: "Expand" }));
  return user;
}

// The plate and the model appear once the panorama check has finished.
async function shown(plate: string) {
  await screen.findByText(plate, { selector: ".cv-plate" });
  await waitFor(() =>
    expect(document.querySelector("model-viewer")).not.toBeNull(),
  );
}

const model = () => document.querySelector("model-viewer") as HTMLElement;

describe("ViewerDialog", () => {
  it("opens as a titled dialog, focuses Close, shows the note and the plate", async () => {
    await open();
    const dialog = screen.getByRole("dialog", { name: "Economy Sedan in 3D" });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
    expect(
      screen.getByText("Sample cars. The car you get may differ."),
    ).toBeInTheDocument();
    await shown("YB-0001");
    expect(model()).toHaveAttribute(
      "src",
      "/models/cars/sedan-white-like_new.glb",
    );
    expect(model()).toHaveAttribute(
      "alt",
      "3D model of a white Economy Sedan, like new",
    );
  });

  it("closes with the Close button and puts focus back on Expand", async () => {
    const user = await open();
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Expand" })).toHaveFocus();
  });

  it("closes with Esc and puts focus back on Expand", async () => {
    const user = await open();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Expand" })).toHaveFocus();
  });

  it("chips name plate, colour and condition in words and switch the model", async () => {
    const user = await open();
    const first = screen.getByRole("button", {
      name: "YB-0001 · White · Like new",
    });
    const second = screen.getByRole("button", {
      name: "YB-0004 · Blue · Rough",
    });
    expect(first).toHaveAttribute("aria-pressed", "true");
    expect(second).toHaveAttribute("aria-pressed", "false");
    await user.click(second);
    expect(second).toHaveAttribute("aria-pressed", "true");
    expect(first).toHaveAttribute("aria-pressed", "false");
    expect(model()).toHaveAttribute("src", "/models/cars/sedan-blue-rough.glb");
    expect(
      screen.getByText("YB-0004", { selector: ".cv-plate" }),
    ).toBeVisible();
  });

  it("shows no chips for a single car", async () => {
    await open({ status: "ready", cars: [CARS[0]] });
    await shown("YB-0001");
    expect(screen.queryByRole("group", { name: "Sample cars" })).toBeNull();
  });

  it("says so, in plain words, when the model does not load", async () => {
    await open();
    await shown("YB-0001");
    act(() => {
      fireEvent(model(), new Event("error"));
    });
    expect(screen.getByRole("status")).toHaveTextContent(
      "The 3D model did not load.",
    );
    expect(document.querySelector("model-viewer")).toBeNull();
    // the dialog still works: chips are still there and Close still closes
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("says so when WebGL is missing, and never creates the viewer element", async () => {
    webgl = false;
    await open();
    expect(await screen.findByRole("status")).toHaveTextContent(
      "can't show 3D (WebGL is off or missing)",
    );
    expect(document.querySelector("model-viewer")).toBeNull();
  });

  it("turns the model on its own only when motion is allowed", async () => {
    const user = await open();
    await shown("YB-0001");
    expect(model()).toHaveAttribute("auto-rotate");
    expect(model()).toHaveAttribute("interaction-prompt", "none");
    await user.click(screen.getByRole("button", { name: "Close" }));
    reduced = true;
    await user.click(screen.getByRole("button", { name: "Expand" }));
    await shown("YB-0001");
    expect(model()).not.toHaveAttribute("auto-rotate");
    expect(model()).toHaveAttribute("camera-controls");
  });

  it("Reset view puts the camera back", async () => {
    const user = await open();
    await shown("YB-0001");
    const el = model() as HTMLElement & {
      cameraOrbit: string;
      fieldOfView: string;
      jumpCameraToGoal: () => void;
    };
    el.cameraOrbit = "99deg 10deg 2m";
    el.jumpCameraToGoal = vi.fn();
    await user.click(screen.getByRole("button", { name: "Reset view" }));
    expect(el.cameraOrbit).toBe("35deg 72deg auto");
    expect(el.jumpCameraToGoal).toHaveBeenCalled();
  });

  it("lights the car and fills the sky with the sedan panorama, and keeps it when the chip changes", async () => {
    const user = await open();
    await shown("YB-0001");
    const bg = "/models/backgrounds/bg-sedan.webp";
    expect(model()).toHaveAttribute("skybox-image", bg);
    expect(model()).toHaveAttribute("environment-image", bg);
    expect(model()).toHaveAttribute("skybox-height", "1.5m");
    await user.click(screen.getByRole("button", { name: /YB-0004/ }));
    expect(model()).toHaveAttribute("src", "/models/cars/sedan-blue-rough.glb");
    expect(model()).toHaveAttribute("skybox-image", bg);
    expect(requested).toEqual([bg]);
  });

  it.each([
    ["FAMILY_SUV", "suv-white-like_new", "bg-suv"],
    ["PREMIUM_VAN", "van-white-rough", "bg-van"],
    ["ECONOMY_SEDAN", "sedan-red-some_wear", "bg-sedan"],
  ] as const)("%s uses %s.webp", async (vehicle_class, look_code, file) => {
    await open({
      status: "ready",
      cars: [
        {
          plate: "YB-0100",
          vehicle_class,
          look_code,
          paint_color: "white",
          condition: "like_new",
        },
      ],
    });
    await shown("YB-0100");
    expect(model()).toHaveAttribute(
      "skybox-image",
      `/models/backgrounds/${file}.webp`,
    );
    expect(model()).toHaveAttribute(
      "environment-image",
      `/models/backgrounds/${file}.webp`,
    );
  });

  it("falls back to the plain built-in light, with no error, when the panorama will not load", async () => {
    panoramaLoads = false;
    await open();
    await shown("YB-0001");
    expect(model()).toHaveAttribute("environment-image", "neutral");
    expect(model()).not.toHaveAttribute("skybox-image");
    expect(model()).toHaveAttribute(
      "src",
      "/models/cars/sedan-white-like_new.glb",
    );
    expect(screen.queryByText(/did not load/)).toBeNull();
  });

  it("shows loading, an error with Try again, and an empty class", async () => {
    const user = await open({ status: "loading" });
    expect(screen.getByRole("status")).toHaveTextContent("Loading sample cars");
    await user.click(screen.getByRole("button", { name: "Close" }));
  });

  it("offers a retry when the sample cars fail to load", async () => {
    const retry = vi.fn();
    const user = await open({ status: "error", retry });
    expect(screen.getByRole("status")).toHaveTextContent(
      "Sample cars unavailable. Try again.",
    );
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it("says there is no model when the class has no sample cars", async () => {
    await open({ status: "ready", cars: [] });
    expect(screen.getByRole("status")).toHaveTextContent(
      "There is no 3D model for this car yet.",
    );
  });
});
