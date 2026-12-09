import type { StaffRole, StaffUserPatchRequest } from "@/api";

export type UserAction =
  | "create"
  | "access"
  | "disable"
  | "enable"
  | "reset_password"
  | "reset_totp"
  | "replay";

export interface Person {
  name: string | null;
  email: string;
}

export interface CopyDetails {
  role?: StaffRole;
  branch?: string | null;
  messageId?: string;
  queue?: string;
}

const ROLE_LABEL: Record<StaffRole, string> = {
  branch_staff: "Branch staff",
  fleet_admin: "Fleet admin",
  owner_admin: "Owner admin",
  it_admin: "IT admin",
};

export const roleLabel = (role: string | undefined): string =>
  role ? (ROLE_LABEL[role as StaffRole] ?? role) : "not given";

export const personName = (p: Person): string => p.name ?? p.email;

function newAccess(details: CopyDetails): string {
  const role = roleLabel(details.role);
  return details.branch ? `${role}, branch ${details.branch}` : role;
}

/** What the confirm box says: a question, the consequence in plain words, the verb. */
export function confirmCopy(
  action: UserAction,
  person: Person | null,
  details: CopyDetails = {},
): { title: string; body: string; confirmLabel: string } {
  const p = person ? personName(person) : "";
  switch (action) {
    case "create":
      return {
        title: `Create an account for ${p}?`,
        body: `${p} (${person?.email ?? ""}) becomes ${newAccess(details)}. The server emails them a setup link that works once, for 24 hours.`,
        confirmLabel: "Create account",
      };
    case "access":
      return {
        title: `Change access for ${p}?`,
        body: `${p} becomes ${newAccess(details)}. This signs ${p} out on every device straight away.`,
        confirmLabel: "Change access",
      };
    case "disable":
      return {
        title: `Disable ${p}?`,
        body: `${p} can no longer sign in and is signed out on every device straight away. You can enable the account again later.`,
        confirmLabel: "Disable account",
      };
    case "enable":
      return {
        title: `Enable ${p}?`,
        body: `${p} can sign in again with their existing password and authenticator.`,
        confirmLabel: "Enable account",
      };
    case "reset_password":
      return {
        title: `Reset the password of ${p}?`,
        body: "Their current password stops working and they are signed out on every device. The server emails them a link to choose a new one.",
        confirmLabel: "Reset password",
      };
    case "reset_totp":
      return {
        title: `Reset the authenticator of ${p}?`,
        body: "Their authenticator stops working and their password is replaced too. They are signed out on every device and get one email link to set both up again.",
        confirmLabel: "Reset authenticator",
      };
    case "replay":
      return {
        title: "Replay this message?",
        body: `Message ${details.messageId ?? "not given"} goes from ${details.queue ?? "not given"} back to the queue it came from and is processed again. Services skip a message they already handled.`,
        confirmLabel: "Replay message",
      };
  }
}

/** The answer shown after an action, always from the server's response. */
export function resultText(
  action: UserAction,
  person: Person | null,
  response: Record<string, unknown>,
): string {
  const p = person ? personName(person) : "";
  switch (action) {
    case "create":
      return `Account created for ${typeof response.name === "string" ? response.name : "not given"}. ${
        response.setup_link_sent === true
          ? "A setup link was sent to their email."
          : "The server says no setup link was sent."
      }`;
    case "access":
    case "disable":
    case "enable": {
      const branch =
        typeof response.branch === "string" ? response.branch : "no branch";
      const state =
        response.disabled === true
          ? "disabled"
          : response.disabled === false
            ? "active"
            : "not given";
      return `Saved. ${p}: ${roleLabel(typeof response.role === "string" ? response.role : undefined)}, ${branch}, ${state}.`;
    }
    case "reset_password":
    case "reset_totp":
      return response.setup_link_sent === true
        ? `Done. A setup link was sent to ${p}'s email.`
        : "The server accepted the reset but says no setup link was sent.";
    case "replay":
      return response.replayed === true
        ? `Replayed. Message ${String(response.message_id ?? "not given")} went back to ${String(response.queue ?? "not given")}.`
        : "The server did not confirm the replay.";
  }
}

/**
 * What to send for the change-access form. The server decides everything else;
 * this only builds the smallest patch, or says there is nothing to send.
 */
export function accessPatch(
  before: { role: StaffRole; branch: string | null },
  role: StaffRole,
  branch: string,
): { patch: StaffUserPatchRequest } | { error: string } | null {
  if (role !== before.role) {
    if (role === "branch_staff") {
      if (!branch) return { error: "Choose a branch for branch staff." };
      return {
        patch: {
          role,
          branch: branch as NonNullable<StaffUserPatchRequest["branch"]>,
        },
      };
    }
    return { patch: { role } };
  }
  if (role === "branch_staff" && branch && branch !== before.branch)
    return {
      patch: { branch: branch as NonNullable<StaffUserPatchRequest["branch"]> },
    };
  return null;
}
