import type { DeletionResult } from "@/api";

// The server's list of what was deleted, kept in module memory only for the next page.
// Never in storage or the URL. A reload loses it on purpose.
let receipt: DeletionResult | "already" | null = null;

export function setDeletionReceipt(value: DeletionResult | "already"): void {
  receipt = value;
}
/** Does not clear: safe to call twice (React StrictMode). */
export function readDeletionReceipt(): DeletionResult | "already" | null {
  return receipt;
}
export function clearDeletionReceipt(): void {
  receipt = null;
}
