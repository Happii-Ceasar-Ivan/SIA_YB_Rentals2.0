import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiProblem } from "@/api";
import { DeskLicenceQueueScreen } from "./DeskLicenceQueueScreen";
import { DeskReleaseScreen } from "./DeskReleaseScreen";
import { DeskReturnScreen } from "./DeskReturnScreen";
import { DeskTodayScreen } from "./DeskTodayScreen";

const h = vi.hoisted(() => ({
  status: "authenticated",
  role: "branch_staff",
  branch: "QC",
}));

vi.mock("@/api/session/useSession", () => ({
  useSession: () => ({
    status: h.status,
    user: { role: h.role, branch: h.branch, name: "Desk staff" },
  }),
}));
vi.mock("@/config", () => ({ useMocks: true }));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const RENTAL_ID = "00000000-0000-4000-8000-0000000000c4";
const rental = {
  rental_id: RENTAL_ID,
  reservation_id: "reservation-1",
  status: "RELEASED" as const,
  vehicle_id: 9,
  plate: "YB-0009",
  vehicle_class: "FAMILY_SUV",
  pickup_branch: "QC",
  return_branch: "QC",
  start: "2026-12-08T09:00:00+08:00",
  end: "2026-12-08T10:00:00+08:00",
  invoice_id: "invoice-1",
  release_odometer_km: 12000,
  release_fuel: "FULL",
};
const file = (name: string) =>
  new File(["photo"], name, { type: "image/jpeg" });
const photoFields = [
  "Front photo",
  "Rear photo",
  "Left photo",
  "Right photo",
] as const;
const scrollIntoView = vi.fn();
const queueItem = {
  id: "licence-1",
  customer_name: "Customer Example",
  submitted_at: "2026-12-08T09:00:00+08:00",
  expiry: "2030-01-31",
  status: "PENDING" as const,
  branch: null,
  number_masked: "****6789",
};

beforeEach(() => {
  vi.restoreAllMocks();
  scrollIntoView.mockClear();
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: scrollIntoView,
  });
  h.status = "authenticated";
  h.role = "branch_staff";
  h.branch = "QC";
  vi.spyOn(api, "rental").mockResolvedValue(rental);
  vi.spyOn(api, "presignRentalPhoto").mockImplementation(async (_id, body) => ({
    url: "https://uploads.example.test/",
    fields: {},
    key: `rental/${body.content_type}/${Math.random()}`,
    expires_in: 300,
  }));
});

describe("branch desk screens", () => {
  it("shows server maintenance status only for vehicles from the staff branch", async () => {
    vi.spyOn(api, "branchToday").mockResolvedValue({
      branch: "QC",
      date: "2026-12-08",
      timezone: "Asia/Manila",
      pickups: [{ ...rental, status: "READY", start: rental.start }],
      returns: [
        {
          ...rental,
          rental_id: "return-other-branch",
          pickup_branch: "MKT",
          return_branch: "QC",
        },
      ],
      overdue: [],
      counts: { pickups: 1, returns: 1, overdue: 0 },
    });
    vi.spyOn(api, "maintenance").mockResolvedValue({
      vehicle_id: 9,
      odometer_km: 27999,
      odometer_at_last_pms: 0,
      since_pms_km: 27999,
      pms_status: "OK",
      next_pms_due_at_km: 30000,
      records: [],
    });

    render(<DeskTodayScreen />);
    expect(
      await screen.findByRole("heading", { name: "Today at QC" }),
    ).toBeVisible();
    expect(screen.getByText("OK")).toBeVisible();
    expect(api.branchToday).toHaveBeenCalledWith("QC");
    expect(api.maintenance).toHaveBeenCalledTimes(1);
    expect(api.maintenance).toHaveBeenCalledWith(9);
    expect(
      screen.getByLabelText(
        "Maintenance status is hidden outside this vehicle’s branch",
      ),
    ).toBeVisible();
  });

  it("submits a late return and shows the exact server penalty and invoice", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "returnRental").mockResolvedValue({
      rental_id: RENTAL_ID,
      status: "RETURNED",
      returned_at: "2026-12-08T13:05:00+08:00",
      return_branch: "QC",
      odometer_km: 12040,
      fuel: "HALF",
      hours_late: 3,
      dropoff_pending: false,
      damage_report_id: null,
      return_invoice: {
        invoice_id: "return-invoice-1",
        amount: 900,
        status: "PENDING",
        lines: [
          {
            id: 1,
            code: "PENALTY",
            quantity: 3,
            unit_amount: 300,
            amount: 900,
            hours_late: 3,
          },
        ],
      },
    });

    render(<DeskReturnScreen rentalId={RENTAL_ID} />);
    await screen.findByRole("heading", { name: "Record a return" });
    await user.clear(screen.getByLabelText("Odometer (km)"));
    await user.type(screen.getByLabelText("Odometer (km)"), "12040");
    for (const label of photoFields)
      await user.upload(screen.getByLabelText(label), file(`${label}.jpg`));
    await user.click(screen.getByRole("button", { name: "Record return" }));

    expect(
      await screen.findByRole("heading", { name: "Return recorded" }),
    ).toBeVisible();
    expect(screen.getByText("3", { selector: "dd" })).toBeVisible();
    expect(screen.getAllByText("PHP 900")).toHaveLength(2);
    expect(screen.getByText(/Status: PENDING/)).toBeVisible();
    const [id, body, key] = vi.mocked(api.returnRental).mock.calls[0];
    expect(id).toBe(RENTAL_ID);
    expect(body.return_branch).toBe("QC");
    expect(body.photos).toHaveLength(4);
    expect(key).toBeTruthy();
  });

  it("loads the session branch licence queue, opens details, and verifies", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "licences")
      .mockResolvedValueOnce({
        items: [queueItem],
        total: 1,
        limit: 50,
        offset: 0,
      })
      .mockResolvedValueOnce({ items: [], total: 0, limit: 50, offset: 0 });
    vi.spyOn(api, "getLicence").mockResolvedValue({
      id: queueItem.id,
      user_id: "user-1",
      status: "PENDING",
      expiry: queueItem.expiry,
      reason: null,
      created_at: queueItem.submitted_at,
      verified_at: null,
      number_last4: "6789",
      number: "LICENCE-NUMBER-6789",
      image_url: "https://uploads.example.test/temporary-image",
    });
    vi.spyOn(api, "verifyLicence").mockResolvedValue({
      id: queueItem.id,
      status: "VERIFIED",
    });

    render(<DeskLicenceQueueScreen />);
    expect(await screen.findByText("****6789")).toBeVisible();
    expect(screen.queryByText("LICENCE-NUMBER-6789")).toBeNull();
    expect(api.licences).toHaveBeenCalledWith({
      status: "PENDING",
      branch: "QC",
      limit: 50,
      offset: 0,
    });
    await user.click(screen.getByRole("button", { name: "Review licence" }));
    expect(await screen.findByText("LICENCE-NUMBER-6789")).toBeVisible();
    expect(
      screen.getByRole("heading", { name: "Licence details" }),
    ).toHaveFocus();
    expect(scrollIntoView).toHaveBeenCalled();
    expect(
      screen.getByRole("link", { name: /Open licence photo/ }),
    ).toHaveAttribute("href", "https://uploads.example.test/temporary-image");
    await user.click(screen.getByRole("button", { name: "Verify licence" }));
    await waitFor(() =>
      expect(api.verifyLicence).toHaveBeenCalledWith(queueItem.id, {
        decision: "VERIFIED",
      }),
    );
    expect(
      await screen.findByRole("heading", { name: "No pending licences" }),
    ).toBeVisible();
  });

  it("requires a rejection reason before calling the server", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "licences").mockResolvedValue({
      items: [queueItem],
      total: 1,
      limit: 50,
      offset: 0,
    });
    vi.spyOn(api, "getLicence").mockResolvedValue({
      id: queueItem.id,
      user_id: "user-1",
      status: "PENDING",
      expiry: queueItem.expiry,
      reason: null,
      created_at: queueItem.submitted_at,
      verified_at: null,
      number_last4: "6789",
    });
    const verify = vi
      .spyOn(api, "verifyLicence")
      .mockResolvedValue({ id: queueItem.id, status: "REJECTED" });

    render(<DeskLicenceQueueScreen />);
    await screen.findByText("****6789");
    await user.click(screen.getByRole("button", { name: "Review licence" }));
    await user.click(
      await screen.findByRole("button", { name: "Reject licence" }),
    );
    await user.click(screen.getByRole("button", { name: "Confirm rejection" }));
    expect(
      await screen.findByText(/reason of at least 3 characters/i),
    ).toBeVisible();
    expect(verify).not.toHaveBeenCalled();
    await user.type(
      screen.getByLabelText("Reason for rejection"),
      "Photo is unreadable",
    );
    await user.click(screen.getByRole("button", { name: "Confirm rejection" }));
    await waitFor(() =>
      expect(verify).toHaveBeenCalledWith(queueItem.id, {
        decision: "REJECTED",
        reason: "Photo is unreadable",
      }),
    );
  });

  it("submits completed release details and displays the server 422 checklist", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "vehicles").mockResolvedValue({
      items: [
        {
          id: 9,
          plate: "YB-0009",
          vehicle_class: "FAMILY_SUV",
          branch: "QC",
          odometer_km: 12000,
          status: "RESERVED",
        },
      ],
    });
    vi.spyOn(api, "invoice").mockResolvedValue({
      invoice_id: "invoice-1",
      reservation_id: "reservation-1",
      amount: 3000,
      status: "PENDING",
      paid_at: null,
      payments: [],
      currency: "PHP",
      voided_at: null,
      void_reason: null,
      lines: [],
      refunds: [],
      kind: "RESERVATION",
    });
    vi.spyOn(api, "releaseRental").mockRejectedValue(
      new ApiProblem({
        type: "about:blank",
        title: "Release requirements not met",
        status: 422,
        errors: [
          { code: "LICENCE_NOT_VERIFIED" },
          { code: "INVOICE_NOT_PAID", invoice_status: "PENDING" },
        ],
      }),
    );

    render(<DeskReleaseScreen rentalId={RENTAL_ID} />);
    await screen.findByRole("heading", { name: "Release vehicle" });
    for (const label of photoFields)
      await user.upload(screen.getByLabelText(label), file(`${label}.jpg`));
    expect(
      screen.getByRole("button", { name: "Release vehicle" }),
    ).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Release vehicle" }));
    expect(await screen.findByText(/licence must be verified/i)).toBeVisible();
    expect(screen.getByText(/invoice must be paid/i)).toBeVisible();
    expect(api.releaseRental).toHaveBeenCalledOnce();
  });
});
