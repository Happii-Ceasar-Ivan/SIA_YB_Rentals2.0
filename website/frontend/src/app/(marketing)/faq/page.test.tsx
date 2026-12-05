import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import FaqPage from "./page";

afterEach(() => {
  window.location.hash = "";
});

describe("FAQ page", () => {
  it("has 8 to 12 questions as details/summary", () => {
    const { container } = render(<FaqPage />);
    const n = container.querySelectorAll("details > summary").length;
    expect(n).toBeGreaterThanOrEqual(8);
    expect(n).toBeLessThanOrEqual(12);
  });

  it("links money answers to the rates page", () => {
    render(<FaqPage />);
    expect(
      screen.getByRole("link", { name: "late return ladder" }),
    ).toHaveAttribute("href", "/rates#late-returns");
  });

  it("filters questions as you type and updates the count", async () => {
    const user = userEvent.setup();
    render(<FaqPage />);
    expect(screen.getByRole("status")).toHaveTextContent("12 questions");
    await user.type(
      screen.getByRole("searchbox", { name: "Search questions" }),
      "licence",
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Showing 2 of 12 questions",
    );
    expect(
      screen.getByText("What do I need to rent a car?"),
    ).toBeInTheDocument();
    expect(screen.queryByText("How do I pay?")).not.toBeVisible();
  });

  it("shows an empty state with a link to the branches", async () => {
    const user = userEvent.setup();
    render(<FaqPage />);
    await user.type(
      screen.getByRole("searchbox", { name: "Search questions" }),
      "zzzz",
    );
    expect(screen.getByText("No questions match")).toBeInTheDocument();
    expect(
      screen.getAllByRole("link", { name: /branches/i })[0],
    ).toHaveAttribute("href", "/branches");
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.queryByText("No questions match")).toBeNull();
  });

  it("filters by topic", async () => {
    const user = userEvent.setup();
    render(<FaqPage />);
    await user.click(screen.getByRole("button", { name: /^Payment/ }));
    expect(screen.getByRole("status")).toHaveTextContent(
      "Showing 3 of 12 questions",
    );
  });

  it("opens all and closes all", async () => {
    const user = userEvent.setup();
    const { container } = render(<FaqPage />);
    await user.click(screen.getByRole("button", { name: "Open all" }));
    expect(container.querySelectorAll("details[open]")).toHaveLength(12);
    await user.click(screen.getByRole("button", { name: "Close all" }));
    expect(container.querySelectorAll("details[open]")).toHaveLength(0);
  });

  it("opens the item named in the URL hash", () => {
    window.location.hash = "#how-do-i-pay";
    const { container } = render(<FaqPage />);
    expect(container.querySelector("#how-do-i-pay")).toHaveAttribute("open");
    expect(container.querySelectorAll("details[open]")).toHaveLength(1);
  });

  it("points to the branches in the closing panel", () => {
    render(<FaqPage />);
    expect(
      screen.getByRole("heading", { name: "Still have a question?" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "See the branches" }),
    ).toHaveAttribute("href", "/branches");
  });
});
