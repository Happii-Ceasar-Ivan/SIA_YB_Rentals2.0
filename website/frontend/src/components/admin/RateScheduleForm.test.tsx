import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  api,
  ApiNetworkError,
  ApiProblem,
  type RateCard,
  type RatesScheduled,
} from "@/api";
import { RateScheduleForm } from "./RateScheduleForm";

vi.mock("@/config", () => ({ useMocks: true }));

const base = {
  model: "Vios",
  seats: 5,
  transmissions: ["AUTOMATIC" as const],
  daily_rate: 1500,
  overdue_hourly_rate: 150,
  overdue_ladder: [],
};
const rate = (branch: "QC" | "MKT" | "NAIA", daily: number) => ({
  branch,
  daily_rate: daily,
  overdue_hourly_rate: 150,
  effective_from: "2026-12-01",
});

const card: RateCard = {
  effective_from: "2026-12-01",
  currency: "PHP",
  classes: [
    {
      ...base,
      vehicle_class: "ECONOMY_SEDAN",
      rates: [rate("QC", 1500), rate("MKT", 1650), rate("NAIA", 1800)],
    },
    { ...base, vehicle_class: "FAMILY_SUV" },
  ],
  dropoff_fees: [],
};

const QC_DAILY = "QC.ECONOMY_SEDAN.daily_rate";
const body = {
  effective_from: "2026-12-20",
  rates: [
    {
      branch: "QC",
      vehicle_class: "ECONOMY_SEDAN",
      daily_rate: 1600,
      overdue_hourly_rate: 150,
    },
  ],
};

const okResponse: RatesScheduled = {
  effective_from: "2026-12-20",
  currency: "PHP",
  scheduled: [
    {
      branch: "QC",
      vehicle_class: "ECONOMY_SEDAN",
      daily_rate: 1600,
      overdue_hourly_rate: 150,
      previous: {
        effective_from: "2026-12-01",
        daily_rate: 1500,
        overdue_hourly_rate: 150,
      },
    },
  ],
  unchanged: [
    {
      branch: "MKT",
      vehicle_class: "ECONOMY_SEDAN",
      daily_rate: 1650,
      overdue_hourly_rate: 150,
      previous: null,
    },
  ],
};

function problem(status: number, extra: Record<string, unknown> = {}) {
  return new ApiProblem({
    type: "about:blank",
    title: `HTTP ${status}`,
    status,
    ...extra,
  });
}

type User = ReturnType<typeof userEvent.setup>;
const input = (container: HTMLElement, name: string) =>
  container.querySelector<HTMLInputElement>(`[name="${name}"]`)!;

async function setValue(
  user: User,
  container: HTMLElement,
  name: string,
  value: string,
) {
  const el = input(container, name);
  await user.clear(el);
  if (value) await user.type(el, value);
}

async function pickDay(user: User) {
  await user.click(
    screen.getByRole("button", { name: /^First day the new rates apply/ }),
  );
  await user.click(screen.getByRole("button", { name: /20 December 2026$/ }));
}

const review = () => screen.getByRole("button", { name: "Review new rates" });

async function renderForm() {
  const user = userEvent.setup();
  const view = render(<RateScheduleForm card={card} />);
  await waitFor(() => expect(review()).toBeEnabled());
  return { user, ...view };
}

/** Change QC Economy to 1600.00, pick 20 December, press Review. */
async function reviewOneChange(user: User, container: HTMLElement) {
  await setValue(user, container, QC_DAILY, "1600.00");
  await pickDay(user);
  await user.click(review());
}

const consoleSpies = () =>
  (["log", "info", "warn", "error", "debug"] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  );

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-11T02:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("RateScheduleForm", () => {
  it("client errors focus the summary and send nothing", async () => {
    const put = vi.spyOn(api, "putRates");
    const { user, container } = await renderForm();
    await setValue(user, container, QC_DAILY, "0");
    await pickDay(user);
    await user.click(review());
    const summary = container.querySelector(".admin-error-summary")!;
    expect(summary).toHaveFocus();
    expect(summary).toHaveTextContent("Fix these before you go on:");
    expect(screen.getByText("Enter an amount above PHP 0.")).toBeVisible();
    expect(put).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(
      within(summary as HTMLElement).getByRole("button", {
        name: /Enter an amount above PHP 0\./,
      }),
    );
    expect(input(container, QC_DAILY)).toHaveFocus();
  });

  it("asks for a date when none is chosen", async () => {
    const put = vi.spyOn(api, "putRates");
    const { user, container } = await renderForm();
    await setValue(user, container, QC_DAILY, "1600.00");
    await user.click(review());
    expect(
      screen.getAllByText("Choose the first day the new rates apply.").length,
    ).toBeGreaterThan(0);
    expect(put).not.toHaveBeenCalled();
  });

  it("asks for a change when nothing differs", async () => {
    const put = vi.spyOn(api, "putRates");
    const { user } = await renderForm();
    await pickDay(user);
    await user.click(review());
    expect(
      screen.getByText("Change at least one rate before you schedule."),
    ).toBeVisible();
    expect(put).not.toHaveBeenCalled();
  });

  it("the confirm box lists exactly the sent rows and the no-edit sentence", async () => {
    const put = vi.spyOn(api, "putRates").mockResolvedValue(okResponse);
    const { user, container } = await renderForm();
    await reviewOneChange(user, container);
    const dialog = await screen.findByRole("dialog", {
      name: "Schedule these rates?",
    });
    expect(dialog).toHaveTextContent("From 20 December 2026:");
    expect(dialog).toHaveTextContent(
      "PUPQC Campus Hub, Economy Sedan: PHP 1,600.00 a day, PHP 150.00 an hour late (now PHP 1,500.00 / PHP 150.00)",
    );
    expect(dialog).toHaveTextContent("cannot be edited or cancelled");
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(1);
    expect(
      within(dialog).getByRole("button", { name: "Go back" }),
    ).toHaveFocus();
    expect(put).not.toHaveBeenCalled();
    await user.click(
      within(dialog).getByRole("button", { name: "Schedule rates" }),
    );
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(put).toHaveBeenCalledWith(body);
  });

  it("Go back sends nothing and returns focus to Review new rates", async () => {
    const put = vi.spyOn(api, "putRates");
    const { user, container } = await renderForm();
    await reviewOneChange(user, container);
    await user.click(await screen.findByRole("button", { name: "Go back" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(review()).toHaveFocus();
    expect(put).not.toHaveBeenCalled();
    expect(input(container, QC_DAILY)).toHaveValue("1600.00");
  });

  it("a 200 shows what was scheduled, the earlier rate and the unchanged rows", async () => {
    vi.spyOn(api, "putRates").mockResolvedValue(okResponse);
    const { user, container } = await renderForm();
    await reviewOneChange(user, container);
    await user.click(
      await screen.findByRole("button", { name: "Schedule rates" }),
    );
    const heading = await screen.findByRole("heading", {
      name: "Rates scheduled from 20 December 2026",
    });
    expect(heading).toHaveFocus();
    const result = screen.getByRole("status");
    expect(result).toHaveTextContent(
      "PUPQC Campus Hub, Economy Sedan: PHP 1,600.00 a day, PHP 150.00 an hour late (before: PHP 1,500.00 a day, PHP 150.00 an hour late, from 1 December 2026)",
    );
    const unchangedHeading = within(result).getByRole("heading", {
      name: "Already scheduled with the same values (nothing new saved)",
    });
    expect(unchangedHeading).toBeVisible();
    expect(result).toHaveTextContent(
      "Makati Business District, Economy Sedan: PHP 1,650.00 a day, PHP 150.00 an hour late",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(input(container, QC_DAILY)).toHaveValue("1500.00");
  });

  it("shows 'first rate for this row' when there was no earlier rate", async () => {
    vi.spyOn(api, "putRates").mockResolvedValue({
      effective_from: "2026-12-20",
      scheduled: [
        {
          branch: "QC",
          vehicle_class: "FAMILY_SUV",
          daily_rate: 2100,
          overdue_hourly_rate: 200.5,
          previous: null,
        },
      ],
      unchanged: [],
    });
    const { user, container } = await renderForm();
    await setValue(user, container, "QC.FAMILY_SUV.daily_rate", "2100");
    await setValue(
      user,
      container,
      "QC.FAMILY_SUV.overdue_hourly_rate",
      "200.5",
    );
    await pickDay(user);
    await user.click(review());
    await user.click(
      await screen.findByRole("button", { name: "Schedule rates" }),
    );
    const result = await screen.findByRole("status");
    expect(result).toHaveTextContent(
      "PUPQC Campus Hub, Family SUV: PHP 2,100.00 a day, PHP 200.50 an hour late (first rate for this row)",
    );
    expect(within(result).queryByRole("heading", { level: 3 })).toBeNull();
  });

  it("a 409 names the row and keeps the values", async () => {
    vi.spyOn(api, "putRates").mockRejectedValue(
      problem(409, {
        branch: "QC",
        vehicle_class: "ECONOMY_SEDAN",
        effective_from: "2026-12-20",
      }),
    );
    const { user, container } = await renderForm();
    await reviewOneChange(user, container);
    await user.click(
      await screen.findByRole("button", { name: "Schedule rates" }),
    );
    await screen.findByText("A different rate is already scheduled.");
    const summary = container.querySelector(".admin-error-summary")!;
    expect(summary).toHaveFocus();
    expect(summary).toHaveTextContent(
      "PUPQC Campus Hub, Economy Sedan already has another rate from 20 December 2026. Nothing was saved. Pick a later date for this row.",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(input(container, QC_DAILY)).toHaveValue("1600.00");
  });

  it("a 409 without the row members uses the generic line", async () => {
    vi.spyOn(api, "putRates").mockRejectedValue(problem(409));
    const { user, container } = await renderForm();
    await reviewOneChange(user, container);
    await user.click(
      await screen.findByRole("button", { name: "Schedule rates" }),
    );
    await screen.findByText("A different rate is already scheduled.");
    expect(container.querySelector(".admin-error-summary")).toHaveTextContent(
      "One of these rows already has another rate from 20 December 2026. Nothing was saved. Pick a later date.",
    );
  });

  it("a 422 on rates.0.daily_rate marks that row", async () => {
    vi.spyOn(api, "putRates").mockRejectedValue(
      problem(422, {
        errors: [
          { field: "rates.0.daily_rate", msg: "daily_rate is too high" },
        ],
      }),
    );
    const { user, container } = await renderForm();
    await reviewOneChange(user, container);
    await user.click(
      await screen.findByRole("button", { name: "Schedule rates" }),
    );
    await screen.findByText("The server did not accept these rates.");
    expect(input(container, QC_DAILY)).toHaveAttribute("aria-invalid", "true");
    const fieldError = container.querySelector(
      `#${CSS.escape(input(container, QC_DAILY).getAttribute("aria-describedby")!)}`,
    );
    expect(fieldError).toHaveTextContent("daily_rate is too high");
    expect(container.querySelector(".admin-error-summary")).toHaveFocus();
  });

  it("a 422 on effective_from marks the date", async () => {
    vi.spyOn(api, "putRates").mockRejectedValue(
      problem(422, {
        errors: [{ field: "effective_from", msg: "must be after today" }],
      }),
    );
    const { user, container } = await renderForm();
    await reviewOneChange(user, container);
    await user.click(
      await screen.findByRole("button", { name: "Schedule rates" }),
    );
    await screen.findByText("The server did not accept the date.");
    expect(
      screen.getAllByText("Choose a day after today.").length,
    ).toBeGreaterThan(0);
    expect(container.querySelector(".admin-error-summary")).toHaveFocus();
  });

  it.each([
    [
      problem(503),
      "Our system is busy.",
      "Nothing was saved. Try again in a few minutes.",
    ],
    [problem(403), "Only the owner can schedule rates.", "Nothing was saved."],
    [
      new ApiNetworkError(),
      "We could not confirm the change.",
      "Reload the page and review again.",
    ],
  ])("shows the copy for %s", async (error, title, detail) => {
    vi.spyOn(api, "putRates").mockRejectedValue(error);
    const { user, container } = await renderForm();
    await reviewOneChange(user, container);
    await user.click(
      await screen.findByRole("button", { name: "Schedule rates" }),
    );
    await screen.findByText(title);
    expect(container.querySelector(".admin-error-summary")).toHaveTextContent(
      detail,
    );
    expect(input(container, QC_DAILY)).toHaveValue("1600.00");
  });

  it("values never reach the console, storage or the URL", async () => {
    const spies = consoleSpies();
    vi.spyOn(api, "putRates").mockResolvedValue(okResponse);
    const { user, container } = await renderForm();
    await reviewOneChange(user, container);
    await user.click(
      await screen.findByRole("button", { name: "Schedule rates" }),
    );
    await screen.findByRole("status");
    const logged = spies.flatMap((s) => s.mock.calls.flat().map(String));
    expect(logged.join(" ")).not.toContain("1600");
    expect(JSON.stringify({ ...window.localStorage })).not.toContain("1600");
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain("1600");
    expect(window.location.href).not.toContain("1600");
    expect(container.querySelector('input[type="date"]')).toBeNull();
    expect(container.querySelector('input[type="number"]')).toBeNull();
  });
});
