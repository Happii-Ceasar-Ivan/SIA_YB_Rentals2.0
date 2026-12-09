import { render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/api";
import {
  PasswordResetConfirmScreen,
  PasswordResetEntryScreen,
  PasswordResetRequestScreen,
} from "./PasswordResetScreens";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

afterEach(() => vi.restoreAllMocks());

describe("password reset screens", () => {
  it("uses the generic accepted response for a reset request", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "requestPasswordReset").mockResolvedValue({ accepted: true });
    render(<PasswordResetRequestScreen />);
    await user.type(screen.getByLabelText("Email"), "ana@example.test");
    await user.click(screen.getByRole("button", { name: "Send reset link" }));
    expect(
      await screen.findByText(/if an account matches that email/i),
    ).toBeInTheDocument();
    expect(api.requestPasswordReset).toHaveBeenCalledWith({
      email: "ana@example.test",
    });
  });

  it("opens the confirmation form from the backend hash link", async () => {
    const user = userEvent.setup();
    const token = "secret-fragment-token";
    window.history.replaceState({}, "", `/reset-password#token=${token}`);
    const confirm = vi
      .spyOn(api, "confirmPasswordReset")
      .mockResolvedValue(undefined);
    render(
      <StrictMode>
        <PasswordResetEntryScreen />
      </StrictMode>,
    );
    const password = await screen.findByLabelText("New password");
    expect(password).toHaveAttribute("minLength", "12");
    expect(screen.getByText(/at least 12 characters/i)).toBeInTheDocument();
    expect(window.location.hash).toBe("");
    await user.type(
      screen.getByLabelText("New password"),
      "replacement-password",
    );
    await user.click(screen.getByRole("button", { name: "Set new password" }));
    await screen.findByText(/password has been changed/i);
    expect(confirm).toHaveBeenCalledWith({
      token,
      new_password: "replacement-password",
    });
    expect(document.body.textContent).not.toContain(token);
  });

  it("keeps the request form when no fragment token is present", async () => {
    window.history.replaceState({}, "", "/reset-password");
    render(<PasswordResetEntryScreen />);
    expect(await screen.findByLabelText("Email")).toBeInTheDocument();
  });

  it("submits the query token without rendering it and removes it from the address bar", async () => {
    const user = userEvent.setup();
    const token = "secret-reset-token";
    window.history.replaceState(
      {},
      "",
      `/reset-password/confirm?token=${token}`,
    );
    const confirm = vi
      .spyOn(api, "confirmPasswordReset")
      .mockResolvedValue(undefined);
    render(<PasswordResetConfirmScreen />);
    await waitFor(() => expect(window.location.search).toBe(""));
    expect(document.body.textContent).not.toContain(token);
    await user.type(
      screen.getByLabelText("New password"),
      "replacement-password",
    );
    await user.click(screen.getByRole("button", { name: "Set new password" }));
    expect(
      await screen.findByText(/password has been changed/i),
    ).toBeInTheDocument();
    expect(confirm).toHaveBeenCalledWith({
      token,
      new_password: "replacement-password",
    });
    expect(document.body.textContent).not.toContain(token);
  });

  it("shows a recovery link when the reset token is missing", () => {
    window.history.replaceState({}, "", "/reset-password/confirm");
    render(<PasswordResetConfirmScreen />);
    expect(
      screen.getByText(/reset link is missing or invalid/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /request another reset link/i }),
    ).toHaveAttribute("href", "/reset-password");
    expect(screen.queryByLabelText("New password")).not.toBeInTheDocument();
  });
});
