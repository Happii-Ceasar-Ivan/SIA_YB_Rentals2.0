import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  api,
  ApiNetworkError,
  ApiProblem,
  SessionExpiredError,
  session,
  type DataExport,
} from "@/api";
import { PrivacyActions } from "./PrivacyActions";
import { clearDeletionReceipt, readDeletionReceipt } from "./deletion-receipt";

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const SECRET = "Unit-Secret-7731!";
const problem = (
  status: number,
  extra: Record<string, unknown> = {},
  retry?: number,
) =>
  new ApiProblem(
    { type: "about:blank", title: "t", status, ...extra } as never,
    retry,
  );

const EXPORT = {
  format_version: 1,
  generated_at: "2026-12-07T10:15:00+00:00",
  truncated: {
    licences: false,
    consents: false,
    reservations: false,
    rentals: false,
    invoices: false,
    emails: false,
  },
} as unknown as DataExport;

const RESULT = {
  status: "ACCEPTED" as const,
  requested_at: "2026-12-11T02:15:00+00:00",
  deleted: ["account login"],
  anonymised: [],
  kept: [],
};

let consoleSpies: ReturnType<typeof vi.spyOn>[];
let create: ReturnType<typeof vi.fn>;
let revoke: ReturnType<typeof vi.fn>;
let anchors: HTMLAnchorElement[];

beforeEach(() => {
  consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  );
  create = vi.fn(() => "blob:test");
  revoke = vi.fn();
  Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
  anchors = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    anchors.push(this);
  });
  vi.spyOn(session, "onSessionExpired").mockImplementation(() => {});
  router.replace.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
  clearDeletionReceipt();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

async function fillAndSubmit(
  user: ReturnType<typeof userEvent.setup>,
  confirm = "DELETE",
  password = SECRET,
) {
  const c = await screen.findByLabelText("Type DELETE to confirm");
  if (confirm) await user.type(c, confirm);
  const p = screen.getByLabelText("Your password");
  if (password) await user.type(p, password);
  await user.click(screen.getByRole("button", { name: "Delete my account" }));
}
async function confirmDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    await screen.findByRole("button", { name: "Yes, delete my account" }),
  );
}

describe("export", () => {
  it("downloads a JSON file and revokes the blob URL", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "exportMyData").mockResolvedValue(EXPORT);
    render(<PrivacyActions />);
    await user.click(screen.getByRole("button", { name: "Download my data" }));
    expect(
      await screen.findByText(/yb-data-export-20261207\.json/),
    ).toBeInTheDocument();
    expect(create).toHaveBeenCalledOnce();
    const blob = (create.mock.calls[0] as unknown[])[0] as Blob;
    expect(blob.type).toBe("application/json");
    expect(anchors[0].download).toBe("yb-data-export-20261207.json");
    expect(revoke).toHaveBeenCalledWith("blob:test");
  });

  it("shows the truncated note", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "exportMyData").mockResolvedValue({
      ...EXPORT,
      truncated: { ...EXPORT.truncated, emails: true },
    });
    render(<PrivacyActions />);
    await user.click(screen.getByRole("button", { name: "Download my data" }));
    expect(await screen.findByText(/newest 1000 items: emails/)).toBeVisible();
  });

  it("429 shows the wait in hours", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "exportMyData").mockRejectedValue(problem(429, {}, 7200));
    render(<PrivacyActions />);
    await user.click(screen.getByRole("button", { name: "Download my data" }));
    expect(
      await screen.findByText(/Try again in about 2 hours\./),
    ).toBeInTheDocument();
  });

  it("503 says the attempt counts", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "exportMyData").mockRejectedValue(problem(503));
    render(<PrivacyActions />);
    await user.click(screen.getByRole("button", { name: "Download my data" }));
    expect(
      await screen.findByText(/still counts toward your 3 a day/),
    ).toBeInTheDocument();
  });
});

describe("deletion", () => {
  it("sends exactly {password, confirm} after the confirm dialog", async () => {
    const user = userEvent.setup();
    const spy = vi
      .spyOn(api, "requestAccountDeletion")
      .mockResolvedValue(RESULT);
    render(<PrivacyActions />);
    await fillAndSubmit(user);
    expect(spy).not.toHaveBeenCalled();
    await confirmDialog(user);
    await waitFor(() => expect(spy).toHaveBeenCalledOnce());
    expect(spy).toHaveBeenCalledWith({ password: SECRET, confirm: "DELETE" });
  });

  it("refuses lowercase delete and empty password without a request", async () => {
    const user = userEvent.setup();
    const spy = vi.spyOn(api, "requestAccountDeletion");
    render(<PrivacyActions />);
    await fillAndSubmit(user, "delete", SECRET);
    expect(
      await screen.findByText("Type DELETE in capital letters."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    const c = screen.getByLabelText("Type DELETE to confirm");
    await user.clear(c);
    await user.type(c, "DELETE");
    await user.clear(screen.getByLabelText("Your password"));
    await user.click(screen.getByRole("button", { name: "Delete my account" }));
    expect(await screen.findByText("Enter your password.")).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
  });

  it("wrong password: field cleared, error under field, focus on password", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "requestAccountDeletion").mockRejectedValue(
      problem(403, { code: "PASSWORD_CONFIRM_FAILED" }),
    );
    render(<PrivacyActions />);
    await fillAndSubmit(user);
    await confirmDialog(user);
    expect(
      await screen.findByText(
        "That password is not correct. Nothing was deleted.",
      ),
    ).toBeInTheDocument();
    const p = screen.getByLabelText("Your password");
    expect(p).toHaveValue("");
    expect(p).toHaveFocus();
    expect(session.onSessionExpired).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it.each([
    ["409", problem(409, { reasons: ["OPEN_RENTAL"] })],
    ["422", problem(422)],
    ["429", problem(429, {}, 60)],
    ["503", problem(503)],
    ["network", new ApiNetworkError()],
    ["401", new SessionExpiredError()],
  ])("every failure clears the password field (%s)", async (_n, err) => {
    const user = userEvent.setup();
    vi.spyOn(api, "requestAccountDeletion").mockRejectedValue(err);
    render(<PrivacyActions />);
    await fillAndSubmit(user);
    await confirmDialog(user);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByLabelText("Your password")).toHaveValue("");
    expect(screen.getByLabelText("Type DELETE to confirm")).toHaveValue("");
  });

  it("409 lists each reason in plain words", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "requestAccountDeletion").mockRejectedValue(
      problem(409, { reasons: ["UPCOMING_RESERVATION", "OPEN_RENTAL", "NEW"] }),
    );
    render(<PrivacyActions />);
    await fillAndSubmit(user);
    await confirmDialog(user);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "An upcoming or active booking. Cancel it, or wait until the car is returned.",
    );
    expect(alert).toHaveTextContent(
      "A rental the branch has not closed yet. The branch desk will finish it.",
    );
    expect(alert).toHaveTextContent("Something on your account is still open.");
    expect(
      screen.getAllByRole("link", { name: "My bookings" })[0],
    ).toHaveAttribute("href", "/account/bookings");
  });

  it("202 stashes the receipt, goes to /account/deleted and ends the session", async () => {
    const user = userEvent.setup();
    const del = vi
      .spyOn(api, "requestAccountDeletion")
      .mockResolvedValue(RESULT);
    const others = [
      vi.spyOn(api, "me"),
      vi.spyOn(api, "logout"),
      vi.spyOn(api, "refresh"),
    ];
    render(<PrivacyActions />);
    await fillAndSubmit(user);
    await confirmDialog(user);
    await waitFor(() => expect(router.replace).toHaveBeenCalledOnce());
    expect(router.replace).toHaveBeenCalledWith("/account/deleted");
    expect(readDeletionReceipt()).toEqual(RESULT);
    expect(session.onSessionExpired).toHaveBeenCalledOnce();
    expect(router.replace.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(session.onSessionExpired).mock.invocationCallOrder[0],
    );
    expect(del).toHaveBeenCalledOnce();
    others.forEach((s) => expect(s).not.toHaveBeenCalled());
  });

  it("409 ALREADY_DELETED is treated as done", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "requestAccountDeletion").mockRejectedValue(
      problem(409, { code: "ALREADY_DELETED" }),
    );
    render(<PrivacyActions />);
    await fillAndSubmit(user);
    await confirmDialog(user);
    await waitFor(() => expect(router.replace).toHaveBeenCalled());
    expect(readDeletionReceipt()).toBe("already");
    expect(session.onSessionExpired).toHaveBeenCalledOnce();
  });

  it("password never reaches console, storage or URL", async () => {
    const user = userEvent.setup();
    const spy = vi
      .spyOn(api, "requestAccountDeletion")
      .mockRejectedValueOnce(problem(403, { code: "PASSWORD_CONFIRM_FAILED" }))
      .mockResolvedValueOnce(RESULT);
    render(<PrivacyActions />);
    await fillAndSubmit(user);
    await confirmDialog(user);
    await screen.findByText(/That password is not correct/);
    await user.type(screen.getByLabelText("Type DELETE to confirm"), "DELETE");
    await user.type(screen.getByLabelText("Your password"), SECRET);
    await user.click(screen.getByRole("button", { name: "Delete my account" }));
    await confirmDialog(user);
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    const logged = consoleSpies
      .flatMap((s) => s.mock.calls)
      .map((c) => JSON.stringify(c))
      .join("\n");
    expect(logged).not.toContain(SECRET);
    expect(JSON.stringify({ ...window.localStorage })).not.toContain(SECRET);
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain(SECRET);
    expect(window.location.href).not.toContain(SECRET);
  });

  it("dialog focus starts on Keep my account and Escape returns focus to Delete my account", async () => {
    const user = userEvent.setup();
    render(<PrivacyActions />);
    await fillAndSubmit(user);
    expect(
      await screen.findByRole("button", { name: "Keep my account" }),
    ).toHaveFocus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen.getByRole("button", { name: "Delete my account" }),
    ).toHaveFocus();
    expect(screen.getByLabelText("Your password")).toHaveValue(SECRET);
  });

  it("form is method=post and the submit button waits for hydration", async () => {
    render(<PrivacyActions />);
    const button = screen.getByRole("button", { name: "Delete my account" });
    expect(button.closest("form")).toHaveAttribute("method", "post");
    await waitFor(() => expect(button).toBeEnabled());
  });
});
