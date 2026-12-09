import { screen, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { MONTH_NAMES, dayLabel, parseYmd } from "@/components/search/datetime";

/** Pick "YYYY-MM-DDTHH:mm" in the date-time picker whose label starts with `label`. */
export async function pickDateTime(
  user: UserEvent,
  label: string,
  value: string,
) {
  await user.click(
    screen.getByRole("button", { name: new RegExp(`^${label}`) }),
  );
  const dialog = screen.getByRole("dialog");
  const [date, time] = value.split("T");
  const { y, m } = parseYmd(date);
  const heading = `${MONTH_NAMES[m]} ${y}`;
  for (let i = 0; i < 60 && !within(dialog).queryByText(heading); i++) {
    await user.click(
      within(dialog).getByRole("button", { name: "Next month" }),
    );
  }
  await user.click(
    within(dialog).getByRole("button", { name: dayLabel(date) }),
  );
  await user.selectOptions(within(dialog).getByLabelText("Time"), time);
  await user.click(within(dialog).getByRole("button", { name: "Done" }));
}

/** Pick "YYYY-MM-DD" in the date-only picker whose label starts with `label` (it closes itself). */
export async function pickDate(user: UserEvent, label: string, date: string) {
  await user.click(
    screen.getByRole("button", { name: new RegExp(`^${label}`) }),
  );
  const dialog = screen.getByRole("dialog");
  const { y, m } = parseYmd(date);
  await user.selectOptions(within(dialog).getByLabelText("Year"), String(y));
  const heading = `${MONTH_NAMES[m]} ${y}`;
  for (let i = 0; i < 12 && !within(dialog).queryByText(heading); i++) {
    // The year jump keeps the month on screen, so walk to the wanted month.
    const shown = within(dialog).getByText(/^[A-Z][a-z]+ \d{4}$/).textContent!;
    const [name] = shown.split(" ");
    const back = MONTH_NAMES.indexOf(name as (typeof MONTH_NAMES)[number]) > m;
    await user.click(
      within(dialog).getByRole("button", {
        name: back ? "Previous month" : "Next month",
      }),
    );
  }
  await user.click(
    within(dialog).getByRole("button", { name: dayLabel(date) }),
  );
}
