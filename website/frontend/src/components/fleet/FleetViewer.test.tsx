import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/api";
import { resetShowcaseCache } from "@/components/site/data";
import { FleetList } from "./FleetList";

vi.mock("@google/model-viewer", () => ({}));

beforeEach(() => {
  resetShowcaseCache();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    (() => ({})) as never,
  );
  vi.stubGlobal(
    "Image",
    class {
      onload: (() => void) | null = null;
      set src(_url: string) {
        queueMicrotask(() => this.onload?.());
      }
    },
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Fleet page: Expand", () => {
  it("asks for the showcase only on the first Expand, once for all classes", async () => {
    const spy = vi.spyOn(api, "showcase");
    const user = userEvent.setup();
    render(<FleetList />);
    await screen.findByRole("img", { name: "1,500" });
    expect(spy).not.toHaveBeenCalled();

    await user.click(
      screen.getByRole("button", { name: "Expand 3D view of Economy Sedan" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Economy Sedan in 3D",
    });
    await within(dialog).findByRole("button", {
      name: "YB-0001 · White · Like new",
    });
    // the mock has five sedans; the SUV and van cars are not offered here
    expect(
      within(dialog).getAllByRole("button", { name: /^YB-/ }),
    ).toHaveLength(5);
    await user.keyboard("{Escape}");

    await user.click(
      screen.getByRole("button", { name: "Expand 3D view of Family SUV" }),
    );
    const suv = await screen.findByRole("dialog", { name: "Family SUV in 3D" });
    // mock car 7 has no look, so only 6, 8 and 9 are offered
    await waitFor(() =>
      expect(within(suv).getAllByRole("button", { name: /^YB-/ })).toHaveLength(
        3,
      ),
    );
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("gives focus back to the Expand button after Esc", async () => {
    const user = userEvent.setup();
    render(<FleetList />);
    const expand = await screen.findByRole("button", {
      name: "Expand 3D view of Premium Van",
    });
    await user.click(expand);
    await screen.findByRole("dialog", { name: "Premium Van in 3D" });
    await user.keyboard("{Escape}");
    expect(expand).toHaveFocus();
  });

  it("offers Try again when the showcase fails, then loads it", async () => {
    vi.spyOn(api, "showcase").mockRejectedValueOnce(new Error("down"));
    const user = userEvent.setup();
    render(<FleetList />);
    await user.click(
      await screen.findByRole("button", {
        name: "Expand 3D view of Economy Sedan",
      }),
    );
    await screen.findByText("Sample cars unavailable. Try again.");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("button", { name: "YB-0001 · White · Like new" }),
    ).toBeInTheDocument();
  });
});
