import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { ConfirmDialog } from "./ConfirmDialog";

function props(extra: Partial<Parameters<typeof ConfirmDialog>[0]> = {}) {
  return {
    title: "Retire YB-0001?",
    body: <p>YB-0001 will be marked Retired.</p>,
    confirmLabel: "Retire vehicle",
    cancelLabel: "Keep vehicle",
    destructive: true,
    onConfirm: vi.fn(),
    onCancel: vi.fn(),
    ...extra,
  };
}

describe("ConfirmDialog", () => {
  it("names the dialog by its title and focuses the safe Cancel button", () => {
    render(<ConfirmDialog {...props()} />);
    const dialog = screen.getByRole("dialog", { name: "Retire YB-0001?" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAccessibleDescription(
      "YB-0001 will be marked Retired.",
    );
    expect(screen.getByRole("button", { name: "Keep vehicle" })).toHaveFocus();
  });

  it("keeps Tab and Shift+Tab inside the dialog", async () => {
    const user = userEvent.setup();
    render(<ConfirmDialog {...props()} />);
    const cancel = screen.getByRole("button", { name: "Keep vehicle" });
    const confirm = screen.getByRole("button", { name: "Retire vehicle" });
    await user.tab();
    expect(confirm).toHaveFocus();
    await user.tab();
    expect(cancel).toHaveFocus();
    await user.tab({ shift: true });
    expect(confirm).toHaveFocus();
  });

  it("calls onCancel on Escape and onConfirm on the confirm button", async () => {
    const user = userEvent.setup();
    const p = props();
    render(<ConfirmDialog {...p} />);
    await user.keyboard("{Escape}");
    expect(p.onCancel).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "Retire vehicle" }));
    expect(p.onConfirm).toHaveBeenCalledOnce();
  });

  it("ignores Escape and disables both buttons while busy", async () => {
    const user = userEvent.setup();
    const p = props({ busy: true, busyLabel: "Retiring…" });
    render(<ConfirmDialog {...p} />);
    await user.keyboard("{Escape}");
    expect(p.onCancel).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Retiring…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Keep vehicle" })).toBeDisabled();
  });

  it("does nothing when the backdrop is clicked", async () => {
    const user = userEvent.setup();
    const p = props();
    const { container } = render(<ConfirmDialog {...p} />);
    await user.click(container.querySelector(".sd-backdrop")!);
    expect(p.onCancel).not.toHaveBeenCalled();
  });

  it("shows a problem inside the dialog above the buttons", () => {
    render(
      <ConfirmDialog {...props({ problem: <p role="alert">Nope.</p> })} />,
    );
    expect(screen.getByRole("dialog")).toContainElement(
      screen.getByRole("alert"),
    );
  });

  it("returns focus to the opener when it closes", async () => {
    const user = userEvent.setup();
    function Host() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>Open it</button>
          {open && (
            <ConfirmDialog {...props({ onCancel: () => setOpen(false) })} />
          )}
        </>
      );
    }
    render(<Host />);
    const opener = screen.getByRole("button", { name: "Open it" });
    await user.click(opener);
    expect(screen.getByRole("button", { name: "Keep vehicle" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opener).toHaveFocus();
  });
});
