// Display formatting only. Nothing here adds, divides or derives a figure.

const pct = new Intl.NumberFormat("en-PH", { maximumFractionDigits: 1 });
const hours = new Intl.NumberFormat("en-PH", { maximumFractionDigits: 1 });
const count = new Intl.NumberFormat("en-PH");
const money = new Intl.NumberFormat("en-PH", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export const formatPct = (n: number) => `${pct.format(n)}%`;
export const formatHours = (n: number) => hours.format(n);
export const formatCount = (n: number) => count.format(n);
export const formatPhp = (n: number) => `PHP ${money.format(n)}`;
