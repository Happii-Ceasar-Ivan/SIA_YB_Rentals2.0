import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiProblem } from "@/api";
import { SignupScreen } from "./SignupScreen";

const h = vi.hoisted(() => ({
  replace: vi.fn(),
  signUp: vi.fn(),
  status: "anonymous" as string,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: h.replace, push: vi.fn() }),
}));
vi.mock("@/api/session/useSession", () => ({
  useSession: () => ({ status: h.status, signUp: h.signUp }),
}));

const problem = (
  status: number,
  extra: Record<string, unknown> = {},
  retry?: number,
) =>
  new ApiProblem({ type: "about:blank", title: "x", status, ...extra }, retry);

async function fillAll(consent = true) {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Full name"), "Ana Reyes");
  await user.type(screen.getByLabelText("Email"), "ana@example.test");
  await user.type(screen.getByLabelText("Mobile number"), "09171234567");
  await user.type(screen.getByLabelText("Password"), "twelve-chars-ok");
  if (consent) await user.click(screen.getByRole("checkbox"));
  return user;
}
const submit = () => screen.getByRole("button", { name: "Create account" });

beforeEach(() => {
  vi.clearAllMocks();
  h.status = "anonymous";
});

describe("SignupScreen", () => {
  it("shows the RA 10173 notice and a consent checkbox", () => {
    render(<SignupScreen />);
    expect(screen.getByText(/RA 10173/)).toBeVisible();
    expect(
      screen.getByRole("link", { name: "privacy notice" }),
    ).toHaveAttribute("href", "/privacy");
    expect(screen.getByRole("checkbox")).not.toBeChecked();
  });

  it("sends the account with consent and goes to next", async () => {
    h.signUp.mockResolvedValue({ kind: "signedIn", user: {} });
    render(<SignupScreen next="/book/licence" />);
    const user = await fillAll();
    await user.click(submit());
    expect(h.signUp).toHaveBeenCalledWith({
      name: "Ana Reyes",
      email: "ana@example.test",
      mobile: "09171234567",
      password: "twelve-chars-ok",
      consent: true,
    });
    expect(h.replace).toHaveBeenCalledWith("/book/licence");
  });

  it("defaults to /search and refuses an open redirect", async () => {
    h.signUp.mockResolvedValue({ kind: "signedIn", user: {} });
    render(<SignupScreen next="//evil.example" />);
    const user = await fillAll();
    await user.click(submit());
    expect(h.replace).toHaveBeenCalledWith("/search");
  });

  it("does not send without consent and names the box", async () => {
    render(<SignupScreen />);
    const user = await fillAll(false);
    await user.click(submit());
    expect(h.signUp).not.toHaveBeenCalled();
    expect(
      screen.getByText("Tick the box to accept the privacy notice."),
    ).toBeVisible();
    expect(screen.getByRole("checkbox")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
  });

  it("checks required fields before sending and focuses the first", async () => {
    render(<SignupScreen />);
    const user = userEvent.setup();
    await user.click(submit());
    expect(h.signUp).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Full name")).toHaveFocus();
    expect(screen.getByLabelText("Full name")).toHaveAccessibleDescription(
      "Enter your name.",
    );
    expect(screen.getByText("Use at least 12 characters.")).toBeVisible();
  });

  it("maps 422 errors onto the fields", async () => {
    h.signUp.mockRejectedValue(
      problem(422, {
        errors: [{ field: "body.mobile", msg: "String should match pattern" }],
      }),
    );
    render(<SignupScreen />);
    const user = await fillAll();
    await user.click(submit());
    const mobile = screen.getByLabelText("Mobile number");
    expect(mobile).toHaveAttribute("aria-invalid", "true");
    expect(mobile).toHaveFocus();
    expect(
      screen.getByText("Enter a Philippine mobile number like 09171234567.", {
        selector: ".yu-field-error",
      }),
    ).toBeVisible();
  });

  it("says in plain words that the email is taken, with a sign-in link", async () => {
    h.signUp.mockRejectedValue(problem(409));
    render(<SignupScreen next="/book/review" />);
    const user = await fillAll();
    await user.click(submit());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That email already has an account.",
    );
    expect(
      screen.getByRole("link", { name: "Sign in instead" }),
    ).toHaveAttribute("href", "/login?next=%2Fbook%2Freview");
    expect(h.replace).not.toHaveBeenCalled();
  });

  it("says try again in a minute on 429", async () => {
    h.signUp.mockRejectedValue(problem(429, {}, 20));
    render(<SignupScreen />);
    const user = await fillAll();
    await user.click(submit());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Try again in a minute.",
    );
  });

  it("is busy while sending and ignores a second submit", async () => {
    let done!: (v: unknown) => void;
    h.signUp.mockReturnValue(new Promise((r) => (done = r)));
    render(<SignupScreen />);
    const user = await fillAll();
    await user.click(submit());
    expect(submit()).toHaveAttribute("aria-busy", "true");
    await user.click(submit());
    expect(h.signUp).toHaveBeenCalledTimes(1);
    done({ kind: "signedIn", user: {} });
  });
});
