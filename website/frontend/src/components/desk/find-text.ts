import { ApiNetworkError, ApiProblem, type RentalSummary } from "@/api";
import { commonNotice, waitText } from "@/components/you/problem-text";

// Fixed words only. The search text is personal data: it never goes into a message.
export const TERM_HINT =
  "Enter 3 to 64 letters, digits, spaces, hyphens, dots or apostrophes.";
export const NO_RENTAL_MESSAGE =
  "No rental is waiting for release or return on this booking.";

const TERM_PATTERN = /^[\p{L}\p{N} .'-]+$/u;

export function checkTerm(
  raw: string,
): { ok: true; term: string } | { ok: false; message: string } {
  const term = raw.trim();
  if (term.length < 3 || term.length > 64 || !TERM_PATTERN.test(term))
    return { ok: false, message: TERM_HINT };
  return { ok: true, term };
}

export function searchProblemText(err: unknown): {
  title: string;
  detail: string;
} {
  if (err instanceof ApiNetworkError) {
    const notice = commonNotice(err);
    return {
      title: notice?.title ?? "You're offline, or we can't reach the server.",
      detail: notice?.detail ?? "Check your connection, then try again.",
    };
  }
  if (err instanceof ApiProblem) {
    if (err.status === 403 || err.status === 404)
      return {
        title: "You can only search bookings at your own branch.",
        detail: "Ask your manager to check your staff account's branch.",
      };
    if (err.status === 429)
      return {
        title: "Too many searches.",
        detail: waitText(err.retryAfterSeconds),
      };
    if (err.status === 422)
      return {
        title: "The search text was not accepted.",
        detail:
          "Use 3 to 64 letters, digits, spaces, hyphens, dots or apostrophes.",
      };
  }
  return {
    title: "Booking search is unavailable right now.",
    detail: "Try again in a moment. A reference or plate may still work later.",
  };
}

export function hopTarget(
  rental: RentalSummary | undefined,
): { href: string } | { message: string } {
  if (rental?.rental_id) {
    const id = encodeURIComponent(rental.rental_id);
    if (rental.status === "READY") return { href: `/desk/release/${id}` };
    if (rental.status === "RELEASED" || rental.status === "OVERDUE")
      return { href: `/desk/return/${id}` };
  }
  return { message: NO_RENTAL_MESSAGE };
}
