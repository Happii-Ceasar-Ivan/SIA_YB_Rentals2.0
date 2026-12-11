import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeletionResult } from "@/api";
import { DeletedScreen } from "./DeletedScreen";
import { clearDeletionReceipt, setDeletionReceipt } from "./deletion-receipt";

const h = vi.hoisted(() => ({ session: { status: "authenticated" } }));
vi.mock("@/api/session/useSession", () => ({ useSession: () => h.session }));

const RECEIPT: DeletionResult = {
  status: "ACCEPTED",
  requested_at: "2026-12-11T02:15:00+00:00",
  deleted: ["account login", "profile"],
  anonymised: ["your id on invoices will be replaced"],
  kept: [{ item: "invoices", reason: "tax", until: "3 years" }],
};

beforeEach(() => {
  h.session = { status: "authenticated" };
});
afterEach(() => clearDeletionReceipt());

describe("DeletedScreen", () => {
  it("shows the server lists as given", () => {
    setDeletionReceipt(RECEIPT);
    render(<DeletedScreen />);
    expect(screen.getByText("account login")).toBeInTheDocument();
    expect(screen.getByText("profile")).toBeInTheDocument();
    expect(
      screen.getByText("your id on invoices will be replaced"),
    ).toBeInTheDocument();
    expect(screen.getByText("invoices: tax, kept 3 years")).toBeInTheDocument();
    expect(
      screen.getByText(/we received your request on/i),
    ).toBeInTheDocument();
  });

  it("shows fallback copy without a receipt", () => {
    render(<DeletedScreen />);
    expect(
      screen.getByText(/if you just deleted your account, it is done/i),
    ).toBeInTheDocument();
    expect(screen.queryByText("What we deleted")).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Privacy notice" }),
    ).toHaveAttribute("href", "/privacy");
  });

  it("shows fallback copy for an already-deleted receipt", () => {
    setDeletionReceipt("already");
    render(<DeletedScreen />);
    expect(
      screen.getByText(/it is done and you are signed out/i),
    ).toBeInTheDocument();
  });

  it("moves focus to the h1", () => {
    render(<DeletedScreen />);
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Your account is deleted",
      }),
    ).toHaveFocus();
  });

  it("renders while the session is anonymous", () => {
    h.session = { status: "anonymous" };
    render(<DeletedScreen />);
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Your account is deleted",
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/sign in/i, { selector: "a" })).toBeNull();
  });
});
