import { render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import RatesPage from "./page";

// jsdom has no matchMedia, which GSAP needs when it loads. Motion is covered
// by the Playwright spec; here the helper is a no-op.
vi.mock("@/components/motion/motion", () => ({
  MOTION_OK: "(prefers-reduced-motion: no-preference)",
  gsap: {},
  ScrollTrigger: {},
  useMotion: () => {},
}));

const SECTION_IDS = [
  "daily-rates",
  "licence",
  "payment",
  "cancellation",
  "late-returns",
  "drop-off",
];

describe("Rates page", () => {
  it("has the six sections", () => {
    const { container } = render(<RatesPage />);
    for (const id of SECTION_IDS) {
      expect(container.querySelector(`#${id}`)).not.toBeNull();
    }
  });

  it("links every section from the section nav", () => {
    render(<RatesPage />);
    const nav = screen.getByRole("navigation", {
      name: "Sections on this page",
    });
    for (const id of SECTION_IDS) {
      expect(
        nav.querySelector(`a[href="#${id}"]`),
        `nav link to #${id}`,
      ).not.toBeNull();
    }
  });

  it("shows the rate board with the server's daily rates", async () => {
    render(<RatesPage />);
    const board = screen.getByRole("list", {
      name: "Daily and late rates by class",
    });
    for (const rate of ["1,500", "2,500", "3,500"]) {
      expect(
        await within(board).findByRole("img", { name: rate }),
      ).toBeInTheDocument();
    }
  });

  it("shows the four booking steps", () => {
    const { container } = render(<RatesPage />);
    const steps = container.querySelectorAll(".steps > li");
    expect(steps).toHaveLength(4);
    expect(
      Array.from(steps).map((s) => s.querySelector("h3")?.textContent),
    ).toEqual(["Car", "You", "Reserve", "Pay"]);
  });

  it("shows the server's ladder for Family SUV and the null drop-off wording", async () => {
    render(<RatesPage />);
    const row = (
      await screen.findByText("Family SUV", {
        selector: ".ladder-label span",
      })
    ).closest("li")!;
    await waitFor(() =>
      expect(within(row).getByRole("img", { name: "300" })).toBeInTheDocument(),
    );
    expect(within(row).getByRole("img", { name: "1,800" })).toBeInTheDocument();
    expect(
      screen.getByText(
        "The fee for your trip is shown in your quote before you pay.",
      ),
    ).toBeInTheDocument();
    // The matrix amounts are null on the server, so each pair says "to be set".
    expect(screen.getAllByText(/: to be set$/)).toHaveLength(3);
    expect(screen.getAllByText(/Rates from/).length).toBeGreaterThan(0);
  });

  it("shows the daily rates table once loaded", async () => {
    render(<RatesPage />);
    expect(await screen.findByText("PHP 2,500")).toBeInTheDocument();
  });
});
