import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiProblem, type Me } from "@/api";
import { LicenceScreen } from "./LicenceScreen";

const h = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  status: "authenticated" as string,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.push, replace: h.replace }),
}));
vi.mock("@/api/session/useSession", () => ({
  useSession: () => ({ status: h.status }),
}));

const meWith = (licence: Me["licence"], role: Me["role"] = "customer"): Me => ({
  user_id: "u",
  email: "ana@example.test",
  role,
  branch: null,
  name: "Ana",
  mobile: null,
  address: null,
  mfa_enabled: false,
  licence,
});
const problem = (status: number, extra: Record<string, unknown> = {}) =>
  new ApiProblem({ type: "about:blank", title: "x", status, ...extra });

const photo = () =>
  new File([new Uint8Array(20)], "front.jpg", { type: "image/jpeg" });

beforeEach(() => {
  vi.clearAllMocks();
  h.status = "authenticated";
});
afterEach(() => vi.restoreAllMocks());

async function openForm(next?: string) {
  vi.spyOn(api, "me").mockResolvedValue(meWith(null));
  render(<LicenceScreen next={next} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Upload now" }));
  return user;
}

describe("LicenceScreen", () => {
  it("sends a guest to sign in and back here", () => {
    h.status = "anonymous";
    render(<LicenceScreen next="/book/review" />);
    expect(h.replace).toHaveBeenCalledWith(
      "/login?next=" +
        encodeURIComponent(
          "/book/licence?next=" + encodeURIComponent("/book/review"),
        ),
    );
  });

  it("waits while the sign-in is being checked", () => {
    h.status = "unknown";
    render(<LicenceScreen />);
    expect(screen.getByText("Checking your sign-in")).toBeInTheDocument();
    expect(h.replace).not.toHaveBeenCalled();
  });

  it("offers Upload now or Later, with the steps column on 'You'", async () => {
    vi.spyOn(api, "me").mockResolvedValue(meWith(null));
    render(<LicenceScreen />);
    expect(
      await screen.findByRole("button", { name: "Upload now" }),
    ).toBeVisible();
    expect(screen.getByText("You").closest("li")).toHaveAttribute(
      "aria-current",
      "step",
    );
    expect(screen.getByText(/remind you on the booking page/)).toBeVisible();
  });

  it("Later continues to next, default /book/review", async () => {
    vi.spyOn(api, "me").mockResolvedValue(meWith(null));
    const { unmount } = render(<LicenceScreen />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Later" }));
    expect(h.push).toHaveBeenCalledWith("/book/review");
    unmount();
    render(<LicenceScreen next="//evil.example" />);
    await user.click(await screen.findByRole("button", { name: "Later" }));
    expect(h.push).toHaveBeenLastCalledWith("/book/review");
  });

  it("uploads: presign, then POST /licences with the key, then shows Pending", async () => {
    const presign = vi.spyOn(api, "presignUpload").mockResolvedValue({
      url: "https://uploads.example.test/",
      fields: { key: "k1" },
      key: "k1",
      expires_in: 300,
    });
    const submit = vi
      .spyOn(api, "submitLicence")
      .mockResolvedValue({ id: "lic-1", status: "PENDING" });
    const user = await openForm("/book/review");
    await user.upload(screen.getByLabelText(/Photo of the licence/), photo());
    await user.type(screen.getByLabelText("Licence number"), "D01-23-000099");
    await user.type(screen.getByLabelText("Expiry date"), "2031-05-01");
    await user.click(screen.getByRole("button", { name: "Upload licence" }));
    expect(presign).toHaveBeenCalledWith({
      kind: "licence",
      content_type: "image/jpeg",
    });
    expect(submit).toHaveBeenCalledWith({
      number: "D01-23-000099",
      expiry: "2031-05-01",
      image_key: "k1",
    });
    expect(await screen.findByText("Pending")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(h.push).toHaveBeenCalledWith("/book/review");
  });

  it("checks the form before sending", async () => {
    const presign = vi.spyOn(api, "presignUpload");
    const user = await openForm();
    await user.click(screen.getByRole("button", { name: "Upload licence" }));
    expect(presign).not.toHaveBeenCalled();
    expect(
      screen.getByText("Choose a photo of the front of your licence."),
    ).toBeVisible();
    expect(
      screen.getByText("Enter the licence number as printed on the card."),
    ).toBeVisible();
  });

  it("maps a 422 on the expiry onto its field", async () => {
    vi.spyOn(api, "presignUpload").mockResolvedValue({
      url: "https://uploads.example.test/",
      fields: {},
      key: "k1",
      expires_in: 300,
    });
    vi.spyOn(api, "submitLicence").mockRejectedValue(
      problem(422, {
        errors: [{ field: "body.expiry", msg: "licence is expired" }],
      }),
    );
    const user = await openForm();
    await user.upload(screen.getByLabelText(/Photo of the licence/), photo());
    await user.type(screen.getByLabelText("Licence number"), "D01-23-000099");
    await user.type(screen.getByLabelText("Expiry date"), "2020-01-01");
    await user.click(screen.getByRole("button", { name: "Upload licence" }));
    expect(
      await screen.findByText(
        "Enter a licence expiry date that has not passed.",
      ),
    ).toBeVisible();
    expect(screen.getByLabelText("Expiry date")).toHaveFocus();
  });

  it("does not upload the photo twice when only the second call failed", async () => {
    const presign = vi.spyOn(api, "presignUpload").mockResolvedValue({
      url: "https://uploads.example.test/",
      fields: {},
      key: "k1",
      expires_in: 300,
    });
    const submit = vi
      .spyOn(api, "submitLicence")
      .mockRejectedValueOnce(problem(503))
      .mockResolvedValueOnce({ id: "lic-1", status: "PENDING" });
    const user = await openForm();
    await user.upload(screen.getByLabelText(/Photo of the licence/), photo());
    await user.type(screen.getByLabelText("Licence number"), "D01-23-000099");
    await user.type(screen.getByLabelText("Expiry date"), "2031-05-01");
    await user.click(screen.getByRole("button", { name: "Upload licence" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("on our side");
    await user.click(screen.getByRole("button", { name: "Upload licence" }));
    expect(await screen.findByText("Pending")).toBeVisible();
    expect(presign).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledTimes(2);
  });

  it("shows Pending and Verified licences without the form", async () => {
    vi.spyOn(api, "me").mockResolvedValue(
      meWith({
        id: "l",
        status: "VERIFIED",
        expiry: "2030-01-01",
        reason: null,
      }),
    );
    render(<LicenceScreen />);
    expect(await screen.findByText("Verified")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Upload now" })).toBeNull();
  });

  it("shows the reject reason and lets the person upload again", async () => {
    vi.spyOn(api, "me").mockResolvedValue(
      meWith({
        id: "l",
        status: "REJECTED",
        expiry: "2030-01-01",
        reason: "Photo is blurry",
      }),
    );
    render(<LicenceScreen />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Photo is blurry",
    );
    expect(screen.getByRole("button", { name: "Upload now" })).toBeVisible();
  });

  it("shows a problem with Try again when GET /me fails", async () => {
    const me = vi.spyOn(api, "me").mockRejectedValueOnce(problem(503));
    me.mockResolvedValueOnce(meWith(null));
    render(<LicenceScreen />);
    const user = userEvent.setup();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn't check your licence.",
    );
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("button", { name: "Upload now" }),
    ).toBeVisible();
  });

  it("keeps staff out of the upload", async () => {
    vi.spyOn(api, "me").mockResolvedValue(meWith(null, "branch_staff"));
    render(<LicenceScreen />);
    expect(await screen.findByText(/for customer accounts/)).toBeVisible();
  });
});
