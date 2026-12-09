"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  api,
  type BranchCode,
  type StaffRole,
  type StaffUser,
  type StaffUserCreated,
  type StaffUserPage,
  type StaffUsersQuery,
} from "@/api";
import { Field } from "@/components/you/Field";
import { adminProblem, type AdminNotice } from "./admin-problem";
import {
  AdminAccessEnded,
  manilaTime,
  NoticeView,
  Pager,
  rangeLabel,
  ResultNotice,
  SelectField,
} from "./AdminParts";
import { UserCreateForm, branchOptions } from "./UserCreateForm";
import { UserPanel } from "./UserPanel";
import { personName, resultText, roleLabel } from "./user-copy";
import { STAFF_ROLES } from "@/api/types";
import "@/components/desk/desk.css";
import "./admin.css";

const PAGE = 50;

interface Filters {
  q: string;
  role: string;
  branch: string;
  status: string; // "" any, "false" active, "true" disabled
}
const NO_FILTERS: Filters = { q: "", role: "", branch: "", status: "" };

type ListState =
  | { kind: "loading" }
  | { kind: "ready"; items: StaffUser[]; total: number }
  | { kind: "error"; notice: AdminNotice }
  | { kind: "denied" };

function toQuery(f: Filters, offset: number): StaffUsersQuery {
  const query: StaffUsersQuery = { limit: PAGE, offset };
  const q = f.q.trim();
  if (q) query.q = q;
  if (f.role) query.role = f.role as StaffRole;
  if (f.branch) query.branch = f.branch as BranchCode;
  if (f.status) query.disabled = f.status === "true";
  return query;
}

export function UsersScreen() {
  const [draft, setDraft] = useState<Filters>(NO_FILTERS);
  const [applied, setApplied] = useState<Filters>(NO_FILTERS);
  const [offset, setOffset] = useState(0);
  const [list, setList] = useState<ListState>({ kind: "loading" });
  const [createOpen, setCreateOpen] = useState(false);
  const [created, setCreated] = useState<{ text: string; n: number } | null>(
    null,
  );
  const [selected, setSelected] = useState<StaffUser | null>(null);
  const seq = useRef(0);

  const showPage = useCallback((page: StaffUserPage) => {
    setList({ kind: "ready", items: page.items, total: page.total });
    // keep the open panel in step with the server; if the row is gone, keep what we have
    setSelected((current) =>
      current
        ? (page.items.find((u) => u.id === current.id) ?? current)
        : current,
    );
  }, []);

  const showError = useCallback((error: unknown) => {
    const notice = adminProblem(error, "load");
    if (notice.denied) {
      setSelected(null);
      setList({ kind: "denied" });
    } else setList({ kind: "error", notice });
  }, []);

  /** Fetch a page. `quiet` keeps the rows on screen while it runs. Stale answers are dropped. */
  const load = useCallback(
    async (filters: Filters, at: number, quiet = false) => {
      const mine = ++seq.current;
      if (!quiet) setList({ kind: "loading" });
      try {
        const page = await api.listStaffUsers(toQuery(filters, at));
        if (mine === seq.current) showPage(page);
      } catch (error) {
        if (mine === seq.current) showError(error);
      }
    },
    [showPage, showError],
  );

  useEffect(() => {
    const mine = ++seq.current;
    const counter = seq;
    api.listStaffUsers(toQuery(NO_FILTERS, 0)).then(
      (page) => {
        if (mine === counter.current) showPage(page);
      },
      (error: unknown) => {
        if (mine === counter.current) showError(error);
      },
    );
    return () => {
      counter.current++; // an answer that arrives after unmount is ignored
    };
  }, [showPage, showError]);

  function apply(event: FormEvent) {
    event.preventDefault();
    setApplied(draft);
    setOffset(0);
    void load(draft, 0);
  }

  function page(next: number) {
    setOffset(next);
    void load(applied, next);
  }

  function onCreated(account: StaffUserCreated) {
    setCreated((r) => ({
      text: resultText("create", null, account),
      n: (r?.n ?? 0) + 1,
    }));
    setCreateOpen(false);
    setDraft(NO_FILTERS);
    setApplied(NO_FILTERS);
    setOffset(0);
    void load(NO_FILTERS, 0);
  }

  function closePanel() {
    const id = selected?.id;
    setSelected(null);
    if (id)
      requestAnimationFrame(() =>
        document.getElementById(`admin-manage-${id}`)?.focus(),
      );
  }

  if (list.kind === "denied")
    return (
      <section
        className="desk-page admin-page"
        aria-labelledby="admin-users-title"
      >
        <AdminAccessEnded />
      </section>
    );

  return (
    <section
      className="desk-page admin-page"
      aria-labelledby="admin-users-title"
    >
      <div className="desk-page-heading">
        <div>
          <h1 id="admin-users-title">Staff accounts</h1>
          <p>
            Create staff accounts, change roles and branches, and reset sign-in.
            Customers are not listed.
          </p>
        </div>
        <button
          aria-controls="admin-create-form"
          aria-expanded={createOpen}
          className="desk-button is-secondary"
          onClick={() => setCreateOpen((open) => !open)}
          type="button"
        >
          Add staff account
        </button>
      </div>

      {createOpen && <UserCreateForm onCreated={onCreated} />}
      {created && <ResultNotice key={created.n} text={created.text} />}

      <form
        aria-label="Filter staff accounts"
        className="admin-filters"
        onSubmit={apply}
        role="search"
      >
        <Field
          autoComplete="off"
          label="Name or email"
          maxLength={100}
          name="q"
          onChange={(e) => setDraft({ ...draft, q: e.target.value })}
          type="search"
          value={draft.q}
        />
        <SelectField
          label="Role"
          onChange={(role) => setDraft({ ...draft, role })}
          options={STAFF_ROLES.map((r) => ({ value: r, label: roleLabel(r) }))}
          placeholder="Any role"
          value={draft.role}
        />
        <SelectField
          label="Branch"
          onChange={(branch) => setDraft({ ...draft, branch })}
          options={branchOptions}
          placeholder="Any branch"
          value={draft.branch}
        />
        <SelectField
          label="Status"
          onChange={(status) => setDraft({ ...draft, status })}
          options={[
            { value: "false", label: "Active" },
            { value: "true", label: "Disabled" },
          ]}
          placeholder="Any status"
          value={draft.status}
        />
        <div className="desk-actions">
          <button className="desk-button is-secondary" type="submit">
            Apply filters
          </button>
        </div>
      </form>

      {selected && (
        <UserPanel
          key={selected.id}
          onChanged={() => void load(applied, offset, true)}
          onClose={closePanel}
          onUpdated={setSelected}
          user={selected}
        />
      )}

      {list.kind === "loading" ? (
        <div aria-busy="true" className="desk-skeleton" role="status">
          Loading staff accounts…
        </div>
      ) : list.kind === "error" ? (
        <NoticeView notice={list.notice}>
          <button
            className="desk-button is-secondary"
            onClick={() => void load(applied, offset)}
            type="button"
          >
            Try again
          </button>
        </NoticeView>
      ) : list.items.length === 0 ? (
        <div className="desk-section">
          <h2>No staff accounts match</h2>
          <p className="desk-empty">Change the filters and apply them again.</p>
        </div>
      ) : (
        <>
          <div
            aria-label="Staff accounts"
            className="desk-table-wrap"
            tabIndex={0}
          >
            <table className="desk-table">
              <caption className="sr-only">
                Staff accounts, showing{" "}
                {rangeLabel(offset, list.items.length, list.total)}
              </caption>
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Email</th>
                  <th scope="col">Role</th>
                  <th scope="col">Branch</th>
                  <th scope="col">Status</th>
                  <th scope="col">Authenticator</th>
                  <th scope="col">Last sign-in</th>
                  <th scope="col">
                    <span className="sr-only">Action</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.items.map((u) => (
                  <tr key={u.id}>
                    <th scope="row">{personName(u)}</th>
                    <td translate="no">{u.email}</td>
                    <td>{roleLabel(u.role)}</td>
                    <td>{u.branch ?? "None"}</td>
                    <td>
                      <span
                        className={`admin-state${u.disabled ? " is-off" : ""}`}
                      >
                        {u.disabled ? "Disabled" : "Active"}
                      </span>
                    </td>
                    <td>{u.mfa_enabled ? "Set up" : "Not set up"}</td>
                    <td>{manilaTime(u.last_login_at)}</td>
                    <td>
                      <button
                        aria-label={`Manage ${personName(u)}`}
                        className="desk-row-action"
                        id={`admin-manage-${u.id}`}
                        onClick={() => setSelected(u)}
                        type="button"
                      >
                        Manage
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager
            offset={offset}
            onPage={page}
            shown={list.items.length}
            step={PAGE}
            total={list.total}
          />
        </>
      )}
    </section>
  );
}
