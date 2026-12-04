// The API's branch value is the key (B1 answer: "Quezon City", "Makati", "NAIA Terminal 3").
// These longer names are UI labels only (SRS §1). Unknown values show as sent.
const LABELS: Record<string, string> = {
  "Quezon City": "PUPQC Campus Hub",
  Makati: "Makati Business District",
  "NAIA Terminal 3": "NAIA Terminal 3 Office",
};

export function branchLabel(apiName: string): string {
  return LABELS[apiName] ?? apiName;
}
