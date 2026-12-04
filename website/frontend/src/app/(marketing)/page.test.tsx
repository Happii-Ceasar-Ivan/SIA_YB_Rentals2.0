import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import Home from "./page";

describe("Home page", () => {
  it("has one h1 naming the rental", () => {
    render(<Home />);
    expect(
      screen.getByRole("heading", { level: 1, name: /rent a car by the day/i }),
    ).toBeInTheDocument();
  });

  it("shows the loading label before rates arrive", () => {
    render(<Home />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading rates");
  });

  it("shows the three daily rates from the server once loaded", async () => {
    render(<Home />);
    for (const rate of ["1,500", "2,500", "3,500"]) {
      expect(
        await screen.findByRole("img", { name: rate }),
      ).toBeInTheDocument();
    }
    expect(
      screen.getByText(/Daily rates start at PHP 1,500/),
    ).toBeInTheDocument();
    expect(screen.getAllByText("PHP / day")).toHaveLength(3);
    expect(screen.getByRole("img", { name: "150" })).toBeInTheDocument();
  });

  it("has a real GET form to /search with a Find a car button", () => {
    render(<Home />);
    const form = screen.getByRole("form", { name: "Find a car" });
    expect(form).toHaveAttribute("action", "/search");
    expect(form).toHaveAttribute("method", "get");
    expect(
      screen.getByRole("button", { name: "Find a car" }),
    ).toBeInTheDocument();
  });

  it("fills the branch options from the API", async () => {
    render(<Home />);
    expect(
      await screen.findAllByRole("option", { name: "PUPQC Campus Hub" }),
    ).toHaveLength(2);
    expect(
      screen.getAllByRole("option", { name: "Makati Business District" }),
    ).toHaveLength(2);
    expect(screen.getByRole("option", { name: "Same branch" })).toHaveValue("");
  });

  it("blocks submit and explains when return is not after pick-up", async () => {
    render(<Home />);
    await screen.findAllByRole("option", { name: "PUPQC Campus Hub" });
    fireEvent.change(screen.getByLabelText("Pick-up branch"), {
      target: { value: "Makati" },
    });
    fireEvent.change(screen.getByLabelText("Pick-up date and time"), {
      target: { value: "2027-01-18T09:00" },
    });
    fireEvent.change(screen.getByLabelText("Return date and time"), {
      target: { value: "2027-01-15T09:00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Find a car" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Return time must be after the pick-up time.",
      ),
    );
  });
});
