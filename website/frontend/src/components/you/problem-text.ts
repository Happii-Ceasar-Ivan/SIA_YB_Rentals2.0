import { ApiNetworkError, ApiProblem } from "@/api";

export interface Notice {
  title: string;
  detail?: string;
}

/** "Try again in a minute" (Retry-After in whole seconds; may be absent). */
export function waitText(seconds?: number): string {
  const minutes = seconds && seconds > 60 ? Math.ceil(seconds / 60) : 1;
  return minutes <= 1
    ? "Try again in a minute."
    : `Try again in about ${minutes} minutes.`;
}

/** Plain words for failures every form shares. Returns null for anything else. */
export function commonNotice(err: unknown): Notice | null {
  if (err instanceof ApiNetworkError) {
    return {
      title: "You're offline, or we can't reach the server.",
      detail: "Check your connection, then try again.",
    };
  }
  if (err instanceof ApiProblem) {
    if (err.status === 429) {
      return {
        title: "Too many attempts.",
        detail: waitText(err.retryAfterSeconds),
      };
    }
    if (err.status >= 500) {
      return {
        title: "Something went wrong on our side.",
        detail: "Try again in a moment.",
      };
    }
  }
  return null;
}

/** The server's `errors[{field,msg}]` keyed by the last part of the field name. */
export function serverFieldErrors(err: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!(err instanceof ApiProblem) || err.status !== 422) return out;
  for (const e of err.problem.errors ?? []) {
    if (!e.field) continue;
    const key = e.field.split(".").pop() ?? e.field;
    if (!(key in out)) out[key] = e.msg ?? "";
  }
  return out;
}
