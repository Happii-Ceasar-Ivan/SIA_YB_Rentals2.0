import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Car } from "./Car";

describe("Car", () => {
  it("is an image labelled with the class", () => {
    render(<Car vehicleClass="ECONOMY_SEDAN" />);
    expect(
      screen.getByRole("img", { name: "Economy Sedan" }),
    ).toBeInTheDocument();
  });

  it("uses the light tone class and the class symbol", () => {
    const { container } = render(
      <Car vehicleClass="PREMIUM_VAN" tone="light" />,
    );
    expect(container.querySelector("svg")).toHaveClass("on-light");
    expect(container.querySelector("use")).toHaveAttribute("href", "#car-van");
  });
});
