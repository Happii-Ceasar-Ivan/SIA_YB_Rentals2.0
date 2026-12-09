"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { api, type AuditItem, type AuditPage } from "@/api";
import { AUDIT_SERVICES } from "@/api/types";
import { DateTimePicker } from "@/components/search/DateTimePicker";
import { Field } from "@/components/you/Field";
import { adminProblem, type AdminNotice } from "./admin-problem";
import { AUDIT_PAGE, toAuditQuery, type AuditForm } from "./audit-query";
import {
  AdminAccessEnded,
  manilaTime,
  NoticeView,
  Pager,
  rangeLabel,
  SelectField,
} from "./AdminParts";
import "@/components/desk/desk.css";
import "./admin.css";

const EMPTY: AuditForm = {
  service: "",
  actor: "",
  action: "",
  entity: "",
  from: "",
  to: "",
};

type ListState =
  | { kind: "loading" }
  | { kind: "ready"; items: AuditItem[]; total: number }
  | { kind: "error"; notice: AdminNotice }
  | { kind: "denied" };

const show = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));

export function AuditScreen() {
  const [draft, setDraft] = useState<AuditForm>(EMPTY);
  const [applied, setApplied] = useState<AuditForm>(EMPTY);
  const [offset, setOffset] = useState(0);
  const [list, setList] = useState<ListState>({ kind: "loading" });
  const seq = useRef(0);

  const showPage = useCallback((page: AuditPage) => {
    setList({ kind: "ready", items: page.items, total: page.total });
  }, []);

  const showError = useCallback((error: unknown) => {
    const notice = adminProblem(error, "load");
    setList(notice.denied ? { kind: "denied" } : { kind: "error", notice });
  }, []);

  /** Fetch a page. A stale answer (the filters changed meanwhile) is dropped. */
  const load = useCallback(
    async (form: AuditForm, at: number) => {
      const mine = ++seq.current;
      setList({ kind: "loading" });
      try {
        const page = await api.listAudit(toAuditQuery(form, at));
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
    api.listAudit(toAuditQuery(EMPTY, 0)).then(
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

  if (list.kind === "denied")
    return (
      <section
        aria-labelledby="admin-audit-title"
        className="desk-page admin-page"
      >
        <AdminAccessEnded />
      </section>
    );

  const fields = list.kind === "error" ? (list.notice.fields ?? {}) : {};
  const set = (patch: Partial<AuditForm>) => setDraft({ ...draft, ...patch });

  return (
    <section
      aria-labelledby="admin-audit-title"
      className="desk-page admin-page"
    >
      <div className="desk-page-heading">
        <div>
          <h1 id="admin-audit-title">Audit log</h1>
          <p>
            Staff and admin actions from every service, newest first. Opening
            this page is itself recorded.
          </p>
        </div>
      </div>

      <form
        aria-label="Filter audit entries"
        className="admin-filters"
        onSubmit={apply}
        role="search"
      >
        <SelectField
          error={fields.service}
          label="Service"
          onChange={(service) =>
            set({ service: service as AuditForm["service"] })
          }
          options={AUDIT_SERVICES.map((s) => ({ value: s, label: s }))}
          placeholder="Any service"
          value={draft.service}
        />
        <Field
          autoComplete="off"
          error={fields.actor}
          label="Actor id"
          maxLength={64}
          name="actor"
          onChange={(e) => set({ actor: e.target.value })}
          value={draft.actor}
        />
        <Field
          autoComplete="off"
          error={fields.action}
          hint="Lower case, for example user. or dlq."
          label="Action starts with"
          maxLength={64}
          name="action"
          onChange={(e) => set({ action: e.target.value })}
          value={draft.action}
        />
        <Field
          autoComplete="off"
          error={fields.entity}
          hint="For example user or vehicle"
          label="Entity"
          maxLength={32}
          name="entity"
          onChange={(e) => set({ entity: e.target.value })}
          value={draft.entity}
        />
        <DateTimePicker
          error={fields.from}
          id="audit-from"
          invalid={Boolean(fields.from)}
          label="From"
          mode="date"
          name="from"
          onChange={(from) => set({ from })}
          value={draft.from}
        />
        <DateTimePicker
          error={fields.to}
          id="audit-to"
          invalid={Boolean(fields.to)}
          label="To"
          mode="date"
          name="to"
          onChange={(to) => set({ to })}
          value={draft.to}
        />
        <div className="desk-actions">
          <button
            className="desk-button is-secondary"
            onClick={() => set({ from: "", to: "" })}
            type="button"
          >
            Clear dates
          </button>
          <button className="desk-button is-primary" type="submit">
            Apply filters
          </button>
        </div>
      </form>

      {list.kind === "loading" ? (
        <div aria-busy="true" className="desk-skeleton" role="status">
          Loading audit entries…
        </div>
      ) : list.kind === "error" ? (
        <NoticeView
          notice={list.notice}
          shownFields={["service", "actor", "action", "entity", "from", "to"]}
        >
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
          <h2>Nothing to show</h2>
          <p className="desk-empty">No audit entries match these filters.</p>
        </div>
      ) : (
        <>
          <div
            aria-label="Audit entries"
            className="desk-table-wrap"
            tabIndex={0}
          >
            <table className="desk-table">
              <caption className="sr-only">
                Audit entries, showing{" "}
                {rangeLabel(offset, list.items.length, list.total)}
              </caption>
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Service</th>
                  <th scope="col">Actor</th>
                  <th scope="col">Action</th>
                  <th scope="col">Entity</th>
                  <th scope="col">Detail</th>
                </tr>
              </thead>
              <tbody>
                {list.items.map((item) => (
                  <tr key={`${item.service}-${item.id}`}>
                    <td>
                      <time dateTime={item.at}>{manilaTime(item.at)}</time>
                    </td>
                    <td>{item.service}</td>
                    <td>
                      <span translate="no">{item.actor_id ?? "Not given"}</span>
                      <span className="desk-cell-secondary">
                        {item.actor_role ?? "Not given"}
                      </span>
                    </td>
                    <td translate="no">{item.action}</td>
                    <td>
                      {item.entity}
                      <span className="desk-cell-secondary" translate="no">
                        {item.entity_id ?? "none"}
                      </span>
                    </td>
                    <td>
                      <dl className="admin-json">
                        {Object.entries(item.detail).map(([key, value]) => (
                          <div key={key}>
                            <dt>{key}</dt>
                            <dd>{show(value)}</dd>
                          </div>
                        ))}
                      </dl>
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
            step={AUDIT_PAGE}
            total={list.total}
          />
        </>
      )}
    </section>
  );
}
