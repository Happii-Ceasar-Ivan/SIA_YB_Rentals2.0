const peso = new Intl.NumberFormat("en-PH", { maximumFractionDigits: 0 });

// Formatting only: never add, multiply or derive a price. The caller adds "PHP".
export function formatPeso(n: number): string {
  return peso.format(n);
}
