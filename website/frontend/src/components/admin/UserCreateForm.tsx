"use client";

import { useState, type FormEvent } from "react";
import {
  api,
  type BranchCode,
  type StaffRole,
  type StaffUserCreateRequest,
  type StaffUserCreated,
} from "@/api";
import { BRANCH_CODES, STAFF_ROLES } from "@/api/types";
import { Field } from "@/components/you/Field";
import { branchLabel } from "@/components/site/branch-labels";
import { ConfirmDialog } from "@/components/staff/ConfirmDialog";
import { adminProblem, type AdminNotice } from "./admin-problem";
import { NoticeView, SelectField } from "./AdminParts";
import { confirmCopy, roleLabel } from "./user-copy";
import "./admin.css";

// Owner admin accounts are managed outside the API, so they are not offered here.
export const ASSIGNABLE_ROLES = STAFF_ROLES.filter((r) => r !== "owner_admin");
export const roleOptions = (roles: readonly StaffRole[]) =>
  roles.map((r) => ({ value: r, label: roleLabel(r) }));
export const branchOptions = BRANCH_CODES.map((code) => ({
  value: code,
  label: `${code}: ${branchLabel(code)}`,
}));

export function UserCreateForm({
  onCreated,
}: {
  onCreated: (created: StaffUserCreated) => void;
}) {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [branch, setBranch] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<AdminNotice | null>(null);
  const [pending, setPending] = useState<StaffUserCreateRequest | null>(null);
  const [busy, setBusy] = useState(false);

  function submit(event: FormEvent) {
    event.preventDefault();
    const next: Record<string, string> = {};
    const cleanEmail = email.trim();
    const cleanName = name.trim();
    if (!cleanEmail) next.email = "Enter an email address.";
    else if (!cleanEmail.includes("@"))
      next.email = "Enter a full email address.";
    if (!cleanName) next.name = "Enter a name.";
    if (!role) next.role = "Choose a role.";
    else if (role === "branch_staff" && !branch)
      next.branch = "Choose a branch for branch staff.";
    setErrors(next);
    setNotice(null);
    if (Object.keys(next).length > 0) return;
    setPending({
      email: cleanEmail,
      name: cleanName,
      role: role as StaffRole,
      ...(role === "branch_staff" ? { branch: branch as BranchCode } : {}),
    });
  }

  async function confirm() {
    if (!pending || busy) return;
    setBusy(true);
    try {
      const created = await api.createStaffUser(pending);
      setPending(null);
      onCreated(created);
    } catch (error) {
      const result = adminProblem(error, "change");
      setPending(null);
      setNotice(result);
      setErrors(result.fields ?? {});
    } finally {
      setBusy(false);
    }
  }

  const copy = pending
    ? confirmCopy("create", pending, {
        role: pending.role,
        branch: pending.branch,
      })
    : null;

  return (
    <>
      <form
        aria-label="Add staff account"
        className="desk-section admin-form"
        id="admin-create-form"
        noValidate
        onSubmit={submit}
      >
        <Field
          autoComplete="off"
          error={errors.email}
          label="Email"
          name="email"
          onChange={(e) => setEmail(e.target.value)}
          required
          type="email"
          value={email}
        />
        <Field
          autoComplete="off"
          error={errors.name}
          label="Name"
          maxLength={100}
          name="name"
          onChange={(e) => setName(e.target.value)}
          required
          value={name}
        />
        <SelectField
          error={errors.role}
          label="Role"
          name="role"
          onChange={(value) => {
            setRole(value);
            if (value !== "branch_staff") setBranch("");
          }}
          options={roleOptions(ASSIGNABLE_ROLES)}
          placeholder="Choose a role"
          required
          value={role}
        />
        {role === "branch_staff" && (
          <SelectField
            error={errors.branch}
            label="Branch"
            name="branch"
            onChange={setBranch}
            options={branchOptions}
            placeholder="Choose a branch"
            required
            value={branch}
          />
        )}
        {notice && (
          <NoticeView
            notice={notice}
            shownFields={["email", "name", "role", "branch"]}
          />
        )}
        <div className="desk-actions">
          <button className="desk-button is-primary" type="submit">
            Create account
          </button>
        </div>
      </form>
      {pending && copy && (
        <ConfirmDialog
          body={copy.body}
          busy={busy}
          confirmLabel={copy.confirmLabel}
          onCancel={() => setPending(null)}
          onConfirm={() => void confirm()}
          title={copy.title}
        />
      )}
    </>
  );
}
