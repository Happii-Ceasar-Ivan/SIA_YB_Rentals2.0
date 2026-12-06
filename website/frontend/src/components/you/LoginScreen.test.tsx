import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiNetworkError, ApiProblem } from "@/api";
import { LoginScreen } from "./LoginScreen";

const h = vi.hoisted(() => ({
  replace: vi.fn(),
  signIn: vi.fn(),
  status: "anonymous" as string,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: h.replace, push: vi.fn() }),
}));
vi.mock("@/api/session/useSession", () => ({
  useSession: () => ({ status: h.status, signIn: h.signIn }),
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
  vi.clearAllMocks();
  h.status = "anonymous";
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

  it("asks for the 6-digit code when the server does, then sends it", async () => {
    h.signIn
      .mockRejectedValueOnce(problem(401, { mfa_required: true }))
      .mockResolvedValueOnce({ kind: "signedIn", user: me });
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
    expect(h.replace).toHaveBeenCalledWith("/search");
  });

  it("says staff sign-in is not available when setup is required", async () => {
    h.signIn.mockResolvedValue({
      kind: "mfaSetupRequired",
      setupToken: "t",
      expiresIn: 300,
    });
    render(<LoginScreen />);
    const user = await fill();
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Staff sign-in is not available here.",
    );
    expect(h.replace).not.toHaveBeenCalled();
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
