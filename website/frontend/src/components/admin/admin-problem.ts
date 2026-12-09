import {
  ApiContractError,
  ApiNetworkError,
  ApiProblem,
  SessionExpiredError,
} from "@/api";
import { commonNotice, serverFieldErrors } from "@/components/you/problem-text";

export interface AdminNotice {
  title: string;
  detail?: string;
  fields?: Record<string, string>;
  /** A read was refused (403): the screen shows the lockout panel instead. */
  denied?: boolean;
}

const words = (err: ApiProblem) => err.problem.detail || err.problem.title;

/** The server's answer in plain words. The screen never decides, it only shows. */
export function adminProblem(
  err: unknown,
  kind: "load" | "change",
): AdminNotice {
  if (err instanceof SessionExpiredError)
    return {
      title: "Your session has ended.",
      detail: "Sign in again to continue.",
    };
  if (err instanceof ApiNetworkError) return commonNotice(err)!;
  if (err instanceof ApiContractError)
    return {
      title: "The server's answer was not in the expected shape.",
      detail: "Tell the IT team. Nothing was changed on this screen.",
    };
  if (err instanceof ApiProblem) {
    const { status } = err;
    if (status === 429) return commonNotice(err)!;
    if (status === 403)
      return kind === "load"
        ? { title: "Access ended.", denied: true }
        : {
            title: "The server refused this change.",
            detail:
              err.problem.detail ||
              "Your account is not allowed to make this change.",
          };
    if (status === 404) return { title: "Not found.", detail: words(err) };
    if (status === 409)
      return { title: "The server refused this change.", detail: words(err) };
    if (status === 422) {
      const fields = serverFieldErrors(err);
      return Object.keys(fields).length > 0
        ? { title: "Check the highlighted fields.", fields }
        : { title: "Check the highlighted fields.", detail: words(err) };
    }
    if (status >= 500)
      return kind === "change"
        ? {
            title: "The server could not confirm this change.",
            detail: `${words(err)}. Repeat the same action to finish it.`,
          }
        : {
            title: "The server could not load this.",
            detail: err.problem.detail || "Try again in a moment.",
          };
  }
  return { title: "Something went wrong.", detail: "Try again in a moment." };
}
