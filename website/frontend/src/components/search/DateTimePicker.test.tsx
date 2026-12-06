import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { DateTimePicker } from "./DateTimePicker";

function Harness({
  initial = "",
  min = "2026-12-10T10:30",
  onChange,
}: {
  initial?: string;
  min?: string;
  onChange?: (v: string) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <form>
      <DateTimePicker
        id="p"
        name="start"
        label="Pick-up date and time"
        value={value}
        onChange={(v) => {
          setValue(v);
          onChange?.(v);
        }}
        getMin={() => min}
      />
      <button type="button">after</button>
    </form>
  );
}

const trigger = () =>
  screen.getByRole("button", { name: /^Pick-up date and time/ });

describe("DateTimePicker", () => {
  it("shows the choice in plain words and keeps a real form value", () => {
    render(<Harness initial="2026-12-12T09:00" />);
    expect(trigger()).toHaveTextContent(/^Sat 12 Dec(, |\s2026, )9:00 AM$/);
    expect(trigger()).toHaveAccessibleName(
      expect.stringContaining("Pick-up date and time"),
    );
    const hidden = document.querySelector<HTMLInputElement>(
      'input[name="start"]',
    );
    expect(hidden).toHaveValue("2026-12-12T09:00");
    expect(hidden?.type).toBe("hidden");
  });

  it("says what to do when empty", () => {
    render(<Harness />);
    expect(trigger()).toHaveTextContent("Choose date and time");
  });

  it("opens a grid with past days disabled and the earliest day enabled", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(trigger());
    expect(trigger()).toHaveAttribute("aria-expanded", "true");
    const grid = screen.getByRole("grid", { name: "December 2026" });
    expect(
      within(grid).getByRole("button", { name: "Wednesday 9 December 2026" }),
    ).toHaveAttribute("aria-disabled", "true");
    expect(
      within(grid).getByRole("button", { name: "Thursday 10 December 2026" }),
    ).not.toHaveAttribute("aria-disabled");
    expect(
      screen.getByRole("button", { name: "Previous month" }),
    ).toHaveAttribute("aria-disabled", "true");
  });

  it("a disabled day does nothing", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Harness onChange={onChange} />);
    await user.click(trigger());
    await user.click(
      screen.getByRole("button", { name: "Wednesday 9 December 2026" }),
    );
    expect(onChange).not.toHaveBeenCalled();
  });

  it("picking a day gives 9:00 AM; the earliest day starts at the earliest time", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Harness onChange={onChange} />);
    await user.click(trigger());
    await user.click(
      screen.getByRole("button", { name: "Saturday 12 December 2026" }),
    );
    expect(onChange).toHaveBeenLastCalledWith("2026-12-12T09:00");
    await user.click(
      screen.getByRole("button", { name: "Thursday 10 December 2026" }),
    );
    expect(onChange).toHaveBeenLastCalledWith("2026-12-10T10:30");
    const time = screen.getByLabelText("Time");
    expect(
      within(time).getByRole("option", { name: "10:00 AM" }),
    ).toBeDisabled();
    expect(
      within(time).getByRole("option", { name: "11:00 AM" }),
    ).toBeEnabled();
  });

  it("choosing a time keeps the day; Done closes and returns focus", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Harness initial="2026-12-12T09:00" onChange={onChange} />);
    await user.click(trigger());
    await user.selectOptions(screen.getByLabelText("Time"), "14:30");
    expect(onChange).toHaveBeenLastCalledWith("2026-12-12T14:30");
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger()).toHaveFocus();
    expect(trigger()).toHaveTextContent("2:30 PM");
  });

  it("Escape closes and returns focus to the trigger", async () => {
    const user = userEvent.setup();
    render(<Harness initial="2026-12-12T09:00" />);
    await user.click(trigger());
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger()).toHaveFocus();
  });

  it("a click outside closes it", async () => {
    const user = userEvent.setup();
    render(<Harness initial="2026-12-12T09:00" />);
    await user.click(trigger());
    await user.click(document.body);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("keyboard: arrows move by day and week, Home/End by week, PageUp/PageDown by month, Enter selects", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Harness initial="2026-12-16T09:00" onChange={onChange} />);
    await user.click(trigger());
    const day = (label: string) => screen.getByRole("button", { name: label });
    expect(day("Wednesday 16 December 2026")).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(day("Thursday 17 December 2026")).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(day("Thursday 24 December 2026")).toHaveFocus();
    await user.keyboard("{ArrowLeft}{ArrowUp}");
    expect(day("Wednesday 16 December 2026")).toHaveFocus();
    await user.keyboard("{Home}");
    expect(day("Sunday 13 December 2026")).toHaveFocus();
    await user.keyboard("{End}");
    expect(day("Saturday 19 December 2026")).toHaveFocus();
    await user.keyboard("{PageDown}");
    expect(
      screen.getByRole("grid", { name: "January 2027" }),
    ).toBeInTheDocument();
    expect(day("Tuesday 19 January 2027")).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenLastCalledWith("2027-01-19T09:00");
    await user.keyboard("{PageUp}");
    expect(
      screen.getByRole("grid", { name: "December 2026" }),
    ).toBeInTheDocument();
  });

  it("keyboard cannot walk into the past", async () => {
    const user = userEvent.setup();
    render(<Harness initial="2026-12-11T09:00" />);
    await user.click(trigger());
    await user.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}");
    expect(
      screen.getByRole("button", { name: "Thursday 10 December 2026" }),
    ).toHaveFocus();
    await user.keyboard("{PageUp}");
    expect(
      screen.getByRole("button", { name: "Thursday 10 December 2026" }),
    ).toHaveFocus();
  });

  it("marks the chosen day in the grid", async () => {
    const user = userEvent.setup();
    render(<Harness initial="2026-12-12T09:00" />);
    await user.click(trigger());
    const cell = screen
      .getByRole("button", { name: "Saturday 12 December 2026" })
      .closest("td");
    expect(cell).toHaveAttribute("aria-selected", "true");
  });
});
