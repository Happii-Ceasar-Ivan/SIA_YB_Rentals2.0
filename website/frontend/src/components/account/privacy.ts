import {
  ApiContractError,
  ApiNetworkError,
  ApiProblem,
  SessionExpiredError,
  clearReservationKey,
  session,
  type DataExport,
} from "@/api";
import { retryWait } from "@/components/booking/vehicle-query";

export interface Failure {
  title: string;
  detail: string;
  field?: "password" | "confirm";
  /** The server already deleted the account: treat as done. */
  outcome?: "done";
  reasons?: string[];
  signIn?: boolean;
}

/** yb-data-export-YYYYMMDD.json from the server's generated_at. */
export function exportFileName(generatedAt: string): string {
  return `yb-data-export-${generatedAt.slice(0, 10).replaceAll("-", "")}.json`;
}

export function exportWait(seconds: number | undefined): string {
  if (seconds !== undefined && seconds >= 3600) {
    const h = Math.ceil(seconds / 3600);
    return `in about ${h} ${h === 1 ? "hour" : "hours"}`;
  }
  return retryWait(seconds);
}

export const REASON_TEXT: Record<string, string> = {
  UPCOMING_RESERVATION:
    "An upcoming or active booking. Cancel it, or wait until the car is returned.",
  UNPAID_INVOICE_OR_REFUND:
    "An unpaid invoice or a refund still being processed. Pay the invoice, or wait for the refund.",
  OPEN_RENTAL:
    "A rental the branch has not closed yet. The branch desk will finish it.",
};
export const UNKNOWN_REASON = "Something on your account is still open.";

const isExpired = (e: unknown) =>
  e instanceof SessionExpiredError ||
  (e instanceof ApiProblem && e.status === 401);

function codeOf(e: ApiProblem): unknown {
  return (e.problem as unknown as Record<string, unknown>).code;
}

export function exportFailure(e: unknown): Failure {
  if (isExpired(e))
    return {
      title: "Your sign-in has expired.",
      detail: "Sign in again to download your data.",
      signIn: true,
    };
  if (e instanceof ApiProblem && e.status === 403)
    return { title: "Data download is for customer accounts.", detail: "" };
  if (e instanceof ApiProblem && e.status === 429)
    return {
      title: "You've reached today's download limit.",
      detail: `You can download your data 3 times a day. Try again ${exportWait(e.retryAfterSeconds)}.`,
    };
  if (e instanceof ApiProblem && e.status === 503)
    return {
      title: "Our system is busy, so no file was made.",
      detail:
        "Try again in a few minutes. This attempt still counts toward your 3 a day.",
    };
  if (e instanceof ApiNetworkError)
    return {
      title: "You're offline, or we can't reach the server.",
      detail: "Check your connection, then try again.",
    };
  return { title: "We couldn't make your file.", detail: "Try again later." };
}

export function deletionFailure(e: unknown): Failure {
  if (e instanceof ApiContractError)
    return { title: "", detail: "", outcome: "done" };
  if (isExpired(e))
    return {
      title: "Your sign-in has expired.",
      detail: "Sign in to check your account.",
      signIn: true,
    };
  if (e instanceof ApiProblem) {
    const code = codeOf(e);
    if (e.status === 403 && code === "PASSWORD_CONFIRM_FAILED")
      return {
        title: "Your password is not correct.",
        detail: "That password is not correct. Nothing was deleted.",
        field: "password",
      };
    if (e.status === 403)
      return {
        title: "Account deletion is for customer accounts.",
        detail: "",
      };
    if (e.status === 409) {
      if (code === "ALREADY_DELETED")
        return { title: "", detail: "", outcome: "done" };
      const raw = (e.problem as unknown as { reasons?: unknown }).reasons;
      return {
        title: "You can't delete your account yet.",
        detail: "Nothing was deleted. First finish:",
        reasons: Array.isArray(raw) ? raw.map(String) : [],
      };
    }
    if (e.status === 422)
      return {
        title: "Check the form.",
        detail:
          "Type DELETE in capital letters and enter your password. Nothing was deleted.",
      };
    if (e.status === 429)
      return {
        title: "Too many wrong passwords.",
        detail: `Nothing was deleted. Try again ${retryWait(e.retryAfterSeconds)}. Until then even the right password won't work.`,
      };
    if (e.status === 503)
      return {
        title: "Our system is busy.",
        detail: "Nothing was deleted. Try again in a few minutes.",
      };
  }
  if (e instanceof ApiNetworkError)
    return {
      title: "We couldn't reach the server.",
      detail:
        "We can't tell if your account was deleted. Reload this page: if you are signed out, it was.",
    };
  return {
    title: "Something went wrong.",
    detail:
      "We can't tell if your account was deleted. Reload this page to check.",
  };
}

/** Sections the server cut to the newest 1000 items. */
export function truncatedSections(data: DataExport): string[] {
  return Object.entries(data.truncated)
    .filter(([, cut]) => cut)
    .map(([name]) => name);
}

/** Download `data` as a JSON file. The object URL is always revoked. */
export function saveJsonFile(data: unknown, name: string): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  try {
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
  } finally {
    a.remove();
    URL.revokeObjectURL(url);
  }
}

/** The server already ended the session (202). Forget it here, with no network call. */
export function endLocalSession(): void {
  session.onSessionExpired();
  clearReservationKey();
}
