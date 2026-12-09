import { expect, type Page } from "@playwright/test";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const DAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

/** "2027-01-15" -> "Friday 15 January 2027" (the day button's name). */
export function dayName(date: string) {
  const [y, m, d] = date.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${DAYS[dow]} ${d} ${MONTHS[m - 1]} ${y}`;
}

export const pickerButton = (page: Page, label: string) =>
  page.getByRole("button", { name: new RegExp(`^${label}`) });

/** Open the picker named `label`, click a day and a time, press Done. */
export async function pickDateTime(
  page: Page,
  label: string,
  value: string, // "YYYY-MM-DDTHH:mm"
) {
  const [date, time] = value.split("T");
  const [y, m] = date.split("-").map(Number);
  const dialog = page.getByRole("dialog");
  // The first click can land before hydration; retry until the popover opens.
  await expect(async () => {
    if (!(await dialog.isVisible())) await pickerButton(page, label).click();
    await expect(dialog).toBeVisible({ timeout: 500 });
  }).toPass();
  const heading = dialog.getByText(`${MONTHS[m - 1]} ${y}`, { exact: true });
  for (let i = 0; i < 60 && !(await heading.isVisible()); i++) {
    await dialog.getByRole("button", { name: "Next month" }).click();
  }
  await dialog.getByRole("button", { name: dayName(date) }).click();
  await dialog.getByLabel("Time").selectOption(time);
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toBeHidden();
}

/** Open the date-only picker named `label`, jump to the year, click the day (it closes itself). */
export async function pickDate(
  page: Page,
  label: string,
  date: string, // "YYYY-MM-DD"
) {
  const [y, m] = date.split("-").map(Number);
  const dialog = page.getByRole("dialog");
  await expect(async () => {
    if (!(await dialog.isVisible())) await pickerButton(page, label).click();
    await expect(dialog).toBeVisible({ timeout: 500 });
  }).toPass();
  await dialog.getByLabel("Year").selectOption(String(y));
  const heading = dialog.getByText(`${MONTHS[m - 1]} ${y}`, { exact: true });
  for (let i = 0; i < 12 && !(await heading.isVisible()); i++) {
    // The year jump keeps the month on screen, so walk to the wanted month.
    const shown = (await dialog.locator(".dtp-month").textContent()) ?? "";
    const back = MONTHS.indexOf(shown.split(" ")[0]) > m - 1;
    await dialog
      .getByRole("button", { name: back ? "Previous month" : "Next month" })
      .click();
  }
  await dialog.getByRole("button", { name: dayName(date) }).click();
  await expect(dialog).toBeHidden();
}
