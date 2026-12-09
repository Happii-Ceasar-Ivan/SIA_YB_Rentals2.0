import { ApiProblem } from "@/api";
import { commonNotice, type Notice } from "@/components/you/problem-text";

export { serverFieldErrors } from "@/components/you/problem-text";

const withStop = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/**
 * Plain words for a failed fleet request. Only the server's own title and detail are
 * shown, never the raw problem JSON. `action` picks the 403 wording.
 */
export function fleetNotice(err: unknown, action: "read" | "change"): Notice {
  const common = commonNotice(err);
  if (common) return common;
  if (err instanceof ApiProblem) {
    const { title, detail } = err.problem;
    switch (err.status) {
      case 401:
        return {
          title: "Your session ended.",
          detail: "Sign in again to continue.",
        };
      case 403:
        return {
          title:
            action === "read"
              ? "Your account cannot open the fleet list."
              : "Your account cannot change vehicles.",
          detail: "Ask an IT admin if this is wrong.",
        };
      case 404:
        return { title: "This vehicle is not in the fleet.", detail };
      case 409:
        return {
          title: title ? withStop(title) : "Nothing was changed.",
          detail: detail || "Nothing was changed.",
        };
      case 422:
        return {
          title: "Check the highlighted fields.",
          detail: detail || title,
        };
    }
  }
  return { title: "Something went wrong.", detail: "Try again in a moment." };
}
