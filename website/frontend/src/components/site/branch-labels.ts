// The branch code is the key everywhere (D-24): QC, MKT, NAIA. The API's `name` is a plain
// display value; these longer names are UI labels only (SRS §1). Unknown values show as sent.
const LABELS: Record<string, string> = {
  QC: "PUPQC Campus Hub",
  MKT: "Makati Business District",
  NAIA: "NAIA Terminal 3 Office",
};

export function branchLabel(code: string): string {
  return LABELS[code] ?? code;
}
