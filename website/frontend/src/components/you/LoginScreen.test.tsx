import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiNetworkError, ApiProblem } from "@/api";
import { LoginScreen } from "./LoginScreen";

const h = vi.hoisted(() => ({
  replace: vi.fn(),
  signIn: vi.fn(),
  completeMfaSetup: vi.fn(),
  status: "anonymous" as string,
  user: null as { role: string } | null,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: h.replace, push: vi.fn() }),
}));
vi.mock("@/api/session/useSession", () => ({
  useSession: () => ({
    status: h.status,
    user: h.user,
    signIn: h.signIn,
    completeMfaSetup: h.completeMfaSetup,
  }),
}));

const problem = (
  status: number,
  extra: Record<string, unknown> = {},
  retry?: number,
) =>
  new ApiProblem({ type: "about:blank", title: "x", status, ...extra }, retry);
const me = { user_id: "u", role: "customer" };

async function fill(email = "ana@example.test", password = "secret-pass") {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Email"), email);
  await user.type(screen.getByLabelText("Password"), password);
  return user;
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  h.status = "anonymous";
  h.user = null;
});

describe("LoginScreen", () => {
  it("signs in and goes to a same-site next", async () => {
    h.signIn.mockResolvedValue({ kind: "signedIn", user: me });
    render(<LoginScreen next="/book/review" />);
    const user = await fill();
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(h.signIn).toHaveBeenCalledWith({
      email: "ana@example.test",
      password: "secret-pass",
    });
    expect(h.replace).toHaveBeenCalledWith("/book/review");
  });

  it.each(["//evil.example", "https://evil.example", undefined, "/login"])(
    "falls back to /search for next=%s",
    async (next) => {
      h.signIn.mockResolvedValue({ kind: "signedIn", user: me });
      render(<LoginScreen next={next} />);
      const user = await fill();
      await user.click(screen.getByRole("button", { name: "Sign in" }));
      expect(h.replace).toHaveBeenCalledWith("/search");
    },
  );

  it("shows the booking steps only for booking paths", () => {
    const { unmount } = render(<LoginScreen next="/cars/3" />);
    expect(screen.getByRole("list", { name: "Booking steps" })).toBeVisible();
    expect(screen.getByText("You").closest("li")).toHaveAttribute(
      "aria-current",
      "step",
    );
    unmount();
    render(<LoginScreen next="/search" />);
    expect(screen.queryByRole("list", { name: "Booking steps" })).toBeNull();
  });

  it("says wrong email or password without naming which", async () => {
    h.signIn.mockRejectedValue(problem(401));
    render(<LoginScreen />);
    const user = await fill();
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Wrong email or password.");
    expect(h.replace).not.toHaveBeenCalled();
  });

  it("marks email and password invalid and points them at the alert", async () => {
    h.signIn.mockRejectedValue(problem(401));
    render(<LoginScreen />);
    const user = await fill();
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    const alert = await screen.findByRole("alert");
    for (const name of ["Email", "Password"]) {
      const input = screen.getByLabelText(name);
      expect(input).toHaveAttribute("aria-invalid", "true");
      expect(input).toHaveAttribute("aria-describedby", alert.id);
    }
  });

  it("asks for the 6-digit code when the server does, then sends it", async () => {
    h.signIn
      .mockRejectedValueOnce(problem(401, { mfa_required: true }))
      .mockResolvedValueOnce({
        kind: "signedIn",
        user: { ...me, role: "branch_staff" },
      });
    render(<LoginScreen />);
    const user = await fill();
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    const code = await screen.findByLabelText("6-digit code");
    expect(code).toHaveFocus();
    expect(screen.queryByRole("alert")).toBeNull();
    await user.type(code, "12");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(
      screen.getByText("Enter the 6-digit code from your authenticator app."),
    ).toBeVisible();
    await user.type(code, "3456");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(h.signIn).toHaveBeenLastCalledWith({
      email: "ana@example.test",
      password: "secret-pass",
      totp: "123456",
    });
    expect(h.replace).toHaveBeenCalledWith("/desk");
  });

  it("enrolls a first-time staff sign-in with an in-memory QR and code", async () => {
    vi.spyOn(api, "enrollMfa").mockResolvedValue({
      otpauth_uri: "otpauth://totp/YB%20Rentals:staff?secret=ABC123",
      secret: "ABC123",
    });
    const storageWrite = vi.spyOn(Storage.prototype, "setItem");
    const consoleMethods = [
      vi.spyOn(console, "log").mockImplementation(() => undefined),
      vi.spyOn(console, "warn").mockImplementation(() => undefined),
      vi.spyOn(console, "error").mockImplementation(() => undefined),
    ];
    h.signIn.mockResolvedValue({
      kind: "mfaSetupRequired",
      setupToken: "setup-only",
      expiresIn: 300,
    });
    h.completeMfaSetup.mockResolvedValue({ ...me, role: "branch_staff" });
    render(<LoginScreen />);
    const user = await fill();
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("ABC123")).toBeVisible();
    expect(api.enrollMfa).toHaveBeenCalledWith("setup-only");
    expect(
      screen.getByRole("img", { name: "Authenticator setup QR code" }),
    ).toBeVisible();
    const code = screen.getByLabelText("6-digit code");
    await user.type(code, "123456");
    await user.click(screen.getByRole("button", { name: "Confirm setup" }));
    expect(h.completeMfaSetup).toHaveBeenCalledWith("123456", "setup-only");
    expect(h.replace).toHaveBeenCalledWith("/desk");
    expect(screen.queryByText("ABC123")).toBeNull();
    expect(storageWrite).not.toHaveBeenCalled();
    const loggedText = JSON.stringify(
      consoleMethods.flatMap((method) => method.mock.calls.flat()),
    );
    expect(loggedText).not.toMatch(/ABC123|otpauth:|setup-only|123456/);
    expect(window.location.search).not.toMatch(
      /ABC123|otpauth:|setup-only|123456/,
    );
    expect(JSON.stringify(h.replace.mock.calls)).not.toMatch(
      /ABC123|otpauth:|setup-only|123456/,
    );
  });

  it("requires exactly six digits before confirming staff enrollment", async () => {
    vi.spyOn(api, "enrollMfa").mockResolvedValue({
      otpauth_uri: "otpauth://totp/YB%20Rentals:staff?secret=ABC123",
      secret: "ABC123",
    });
    h.signIn.mockResolvedValue({
      kind: "mfaSetupRequired",
      setupToken: "setup-only",
      expiresIn: 300,
    });
    render(<LoginScreen />);
    const user = await fill();
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    const code = await screen.findByLabelText("6-digit code");
    await user.type(code, "12345");
    await user.click(screen.getByRole("button", { name: "Confirm setup" }));
    expect(
      screen.getByText("Enter the 6-digit code from your authenticator app."),
    ).toBeVisible();
    expect(h.completeMfaSetup).not.toHaveBeenCalled();
  });

  it("sends an authenticated customer away from the staff shell", () => {
    h.status = "authenticated";
    h.user = { role: "customer" };
    render(<LoginScreen next="/staff" />);
    expect(h.replace).toHaveBeenCalledWith("/search");
  });

  it("allows an authenticated staff member to return to the staff shell", () => {
    h.status = "authenticated";
    h.user = { role: "branch_staff" };
    render(<LoginScreen next="/staff/bookings" />);
    expect(h.replace).toHaveBeenCalledWith("/staff/bookings");
  });

  it("tells a rate-limited person to try again in a minute", async () => {
    h.signIn.mockRejectedValue(problem(429, {}, 30));
    render(<LoginScreen />);
    const user = await fill();
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Try again in a minute.",
    );
  });

  it("uses the retry time when it is longer", async () => {
    h.signIn.mockRejectedValue(problem(429, {}, 900));
    render(<LoginScreen />);
    const user = await fill();
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Try again in about 15 minutes.",
    );
  });

  it("explains an offline failure", async () => {
    h.signIn.mockRejectedValue(new ApiNetworkError());
    render(<LoginScreen />);
    const user = await fill();
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/offline/);
  });

  it("is busy while signing in and ignores a second submit", async () => {
    let done!: (v: unknown) => void;
    h.signIn.mockReturnValue(new Promise((r) => (done = r)));
    render(<LoginScreen />);
    const user = await fill();
    const button = screen.getByRole("button", { name: "Sign in" });
    await user.click(button);
    expect(button).toHaveAttribute("aria-busy", "true");
    await user.click(button);
    expect(h.signIn).toHaveBeenCalledTimes(1);
    done({ kind: "signedIn", user: me });
  });

  it("moves on at once when already signed in", () => {
    h.status = "authenticated";
    h.user = { role: "customer" };
    render(<LoginScreen next="/book/licence" />);
    expect(h.replace).toHaveBeenCalledWith("/book/licence");
  });

  it("keeps next on the sign-up link", () => {
    render(<LoginScreen next="/book/review" />);
    expect(screen.getByRole("link", { name: "Create one" })).toHaveAttribute(
      "href",
      "/signup?next=%2Fbook%2Freview",
    );
  });
});

describe("LoginScreen role areas", () => {
  it.each([
    ["fleet_admin", "/fleet-ops/pms"],
    ["owner_admin", "/exec"],
    ["it_admin", "/admin/users"],
  ])("lets %s return to %s", (role, next) => {
    h.status = "authenticated";
    h.user = { role };
    render(<LoginScreen next={next} />);
    expect(h.replace).toHaveBeenCalledWith(next);
  });

  it.each(["/fleet-ops/pms", "/exec", "/admin/users"])(
    "keeps a customer out of %s",
    (next) => {
      h.status = "authenticated";
      h.user = { role: "customer" };
      render(<LoginScreen next={next} />);
      expect(h.replace).toHaveBeenCalledWith("/search");
    },
  );
});
