import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BookingSteps } from "./BookingSteps";

describe("BookingSteps", () => {
  it("lists Car, You, Reserve, Pay in order", () => {
    render(<BookingSteps current={1} />);
    const items = within(
      screen.getByRole("list", { name: "Booking steps" }),
    ).getAllByRole("listitem");
    expect(
      items.map((li) => li.textContent?.replace(/\d|completed/g, "").trim()),
    ).toEqual(["Car", "You", "Reserve", "Pay"]);
  });

  it("marks the current step and shows done steps with hidden 'completed'", () => {
    render(<BookingSteps current={3} />);
    const items = screen.getAllByRole("listitem");
    expect(items[2]).toHaveAttribute("aria-current", "step");
    expect(items.filter((li) => li.hasAttribute("aria-current"))).toHaveLength(
      1,
    );
    expect(items[0]).toHaveTextContent("completed");
    expect(items[1]).toHaveTextContent("completed");
    expect(items[2]).not.toHaveTextContent("completed");
    // Later steps still show their number; done steps show a check, not a number.
    expect(items[3]).toHaveTextContent("4");
    expect(items[0]).not.toHaveTextContent("1");
  });

  it("first step: nothing is done yet", () => {
    render(<BookingSteps current={1} />);
    expect(screen.queryByText(/completed/)).not.toBeInTheDocument();
    expect(screen.getAllByRole("listitem")[0]).toHaveAttribute(
      "aria-current",
      "step",
    );
  });
});
