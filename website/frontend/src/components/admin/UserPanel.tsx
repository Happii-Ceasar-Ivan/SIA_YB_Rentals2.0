"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  api,
  type StaffRole,
  type StaffUser,
  type StaffUserPatchRequest,
} from "@/api";
import { STAFF_ROLES } from "@/api/types";
import { ConfirmDialog } from "@/components/staff/ConfirmDialog";
import { adminProblem, type AdminNotice } from "./admin-problem";
import {
  manilaTime,
  NoticeView,
  ResultNotice,
  SelectField,
} from "./AdminParts";
import { branchOptions, ASSIGNABLE_ROLES, roleOptions } from "./UserCreateForm";
import {
  accessPatch,
  confirmCopy,
  personName,
  resultText,
  roleLabel,
  type UserAction,
} from "./user-copy";
import "./admin.css";

type Pending = {
  action: Exclude<UserAction, "create" | "replay">;
  patch?: StaffUserPatchRequest;
};

/**
 * One selected staff account. Every button is always there: the server decides who
 * may be disabled, reset or promoted, and its answer is shown as it comes.
 */
export function UserPanel({
  user,
  onUpdated,
  onChanged,
  onClose,
}: {
  user: StaffUser;
  /** A change came back with the account's new state. */
  onUpdated: (user: StaffUser) => void;
  /** Something changed (or may have): the list should reload. */
  onChanged: () => void;
  onClose: () => void;
}) {
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [role, setRole] = useState<string>(user.role);
  const [branch, setBranch] = useState(user.branch ?? "");
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ text: string; n: number } | null>(
    null,
  );
  const [notice, setNotice] = useState<AdminNotice | null>(null);
  const [formError, setFormError] = useState<string | undefined>();
  const [nothing, setNothing] = useState(false);
  const person = { name: user.name, email: user.email };
  const name = personName(person);

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: false });
  }, []);

  function askAccess() {
    setNotice(null);
    setResult(null);
    setNothing(false);
    setFormError(undefined);
    const change = accessPatch(user, role as StaffRole, branch);
    if (change === null) return setNothing(true);
    if ("error" in change) return setFormError(change.error);
    setPending({ action: "access", patch: change.patch });
  }

  async function run() {
    if (!pending || busy) return;
    const { action, patch } = pending;
    setBusy(true);
    try {
      let response: Record<string, unknown>;
      if (action === "reset_password")
        response = await api.resetStaffPassword(user.id);
      else if (action === "reset_totp")
        response = await api.resetStaffTotp(user.id);
      else {
        const updated = await api.updateStaffUser(
          user.id,
          action === "disable"
            ? { disabled: true }
            : action === "enable"
              ? { disabled: false }
              : (patch ?? {}),
        );
        response = updated;
        onUpdated(updated);
        setRole(updated.role);
        setBranch(updated.branch ?? "");
      }
      setNotice(null);
      setResult((r) => ({
        text: resultText(action, person, response),
        n: (r?.n ?? 0) + 1,
      }));
      onChanged();
    } catch (error) {
      const next = adminProblem(error, "change");
      setResult(null);
      setNotice(next);
      // A server failure may still have saved the change: show the real state.
      if (next.title === "The server could not confirm this change.")
        onChanged();
    } finally {
      setPending(null);
      setBusy(false);
    }
  }

  const copy = pending
    ? confirmCopy(pending.action, person, {
        role: pending.patch?.role ?? (role as StaffRole),
        branch:
          pending.patch?.branch ?? (role === "branch_staff" ? branch : null),
      })
    : null;

  return (
    <>
      <section aria-labelledby={headingId} className="desk-section admin-panel">
        <div className="desk-section-heading">
          <h2 id={headingId} ref={headingRef} tabIndex={-1}>
            {name}
          </h2>
          <button className="desk-row-action" onClick={onClose} type="button">
            Close
          </button>
        </div>
        <dl className="desk-detail-list">
          <div>
            <dt>Email</dt>
            <dd translate="no">{user.email}</dd>
          </div>
          <div>
            <dt>Role</dt>
            <dd>{roleLabel(user.role)}</dd>
          </div>
          <div>
            <dt>Branch</dt>
            <dd>{user.branch ?? "None"}</dd>
          </div>
          <div>
            <dt>Status</dt>
            <dd>{user.disabled ? "Disabled" : "Active"}</dd>
          </div>
          <div>
            <dt>Authenticator</dt>
            <dd>{user.mfa_enabled ? "Set up" : "Not set up"}</dd>
          </div>
          <div>
            <dt>Created</dt>
            <dd>{manilaTime(user.created_at)}</dd>
          </div>
          <div>
            <dt>Last sign-in</dt>
            <dd>{manilaTime(user.last_login_at)}</dd>
          </div>
        </dl>

        {result && <ResultNotice key={result.n} text={result.text} />}
        {notice && <NoticeView notice={notice} />}

        <form
          aria-label={`Change access for ${name}`}
          className="admin-form"
          onSubmit={(event) => {
            event.preventDefault();
            askAccess();
          }}
        >
          <SelectField
            label="Role"
            onChange={(value) => {
              setRole(value);
              setNothing(false);
              setFormError(undefined);
            }}
            options={roleOptions(
              user.role === "owner_admin" ? STAFF_ROLES : ASSIGNABLE_ROLES,
            )}
            placeholder="Choose a role"
            value={role}
          />
          {role === "branch_staff" && (
            <SelectField
              error={formError}
              label="Branch"
              onChange={(value) => {
                setBranch(value);
                setNothing(false);
                setFormError(undefined);
              }}
              options={branchOptions}
              placeholder="Choose a branch"
              value={branch}
            />
          )}
          <div className="desk-actions">
            <button className="desk-button is-secondary" type="submit">
              Save access
            </button>
            {nothing && <span className="desk-muted">Nothing to change.</span>}
          </div>
        </form>

        <div className="admin-panel-actions">
          <button
            className="desk-button is-secondary"
            onClick={() =>
              setPending({ action: user.disabled ? "enable" : "disable" })
            }
            type="button"
          >
            {user.disabled ? "Enable account" : "Disable account"}
          </button>
          <button
            className="desk-button is-secondary"
            onClick={() => setPending({ action: "reset_password" })}
            type="button"
          >
            Reset password
          </button>
          <button
            className="desk-button is-secondary"
            onClick={() => setPending({ action: "reset_totp" })}
            type="button"
          >
            Reset authenticator
          </button>
        </div>
      </section>
      {pending && copy && (
        <ConfirmDialog
          body={copy.body}
          busy={busy}
          confirmLabel={copy.confirmLabel}
          onCancel={() => setPending(null)}
          onConfirm={() => void run()}
          title={copy.title}
        />
      )}
    </>
  );
}
