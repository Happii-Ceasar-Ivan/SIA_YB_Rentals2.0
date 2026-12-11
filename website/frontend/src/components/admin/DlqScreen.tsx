"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, type DlqQueue, type DlqQueueList } from "@/api";
import { ConfirmDialog } from "@/components/staff/ConfirmDialog";
import { adminProblem, type AdminNotice } from "./admin-problem";
import { AdminAccessEnded, NoticeView, ResultNotice } from "./AdminParts";
import { confirmCopy, resultText } from "./user-copy";
import "@/components/desk/desk.css";
import "./admin.css";

const PAGE = 20;

interface QueueRow {
  queue?: string;
  depth?: number;
}
interface Message {
  message_id?: string;
  error?: string | null;
  original_routing_key?: string | null;
  retries?: number;
  body?: unknown;
}

type QueuesState =
  | { kind: "loading" }
  | { kind: "ready"; items: QueueRow[] }
  | { kind: "error"; notice: AdminNotice }
  | { kind: "denied" };
type MessagesState =
  | { kind: "loading" }
  | { kind: "ready"; items: Message[]; next: number | null }
  | { kind: "error"; notice: AdminNotice };

export function DlqScreen() {
  const [queues, setQueues] = useState<QueuesState>({ kind: "loading" });
  const [selected, setSelected] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessagesState>({ kind: "loading" });
  const [pending, setPending] = useState<{ queue: string; id: string } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ text: string; n: number } | null>(
    null,
  );
  const [notice, setNotice] = useState<AdminNotice | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const seq = useRef(0);

  const queuesSeq = useRef(0);

  const showQueues = useCallback((out: DlqQueueList) => {
    setQueues({ kind: "ready", items: out.items ?? [] });
  }, []);

  const showQueuesError = useCallback((error: unknown) => {
    const n = adminProblem(error, "load");
    setQueues(n.denied ? { kind: "denied" } : { kind: "error", notice: n });
  }, []);

  const loadQueues = useCallback(async () => {
    const mine = ++queuesSeq.current;
    try {
      const out = await api.dlqQueues();
      if (mine === queuesSeq.current) showQueues(out);
    } catch (error) {
      if (mine === queuesSeq.current) showQueuesError(error);
    }
  }, [showQueues, showQueuesError]);

  const loadMessages = useCallback(async (queue: string, offset: number) => {
    const mine = ++seq.current;
    if (offset === 0) setMessages({ kind: "loading" });
    try {
      const out = await api.dlqMessages(queue as DlqQueue, {
        limit: PAGE,
        offset,
      });
      if (mine !== seq.current) return;
      setMessages((current) => ({
        kind: "ready",
        items: [
          ...(offset > 0 && current.kind === "ready" ? current.items : []),
          ...(out.items ?? []),
        ],
        next: out.next_offset ?? null,
      }));
    } catch (error) {
      if (mine !== seq.current) return;
      const n = adminProblem(error, "load");
      if (n.denied) setQueues({ kind: "denied" });
      else setMessages({ kind: "error", notice: n });
    }
  }, []);

  useEffect(() => {
    const mine = ++queuesSeq.current;
    const counter = queuesSeq;
    api.dlqQueues().then(
      (out) => {
        if (mine === counter.current) showQueues(out);
      },
      (error: unknown) => {
        if (mine === counter.current) showQueuesError(error);
      },
    );
    return () => {
      counter.current++; // an answer that arrives after unmount is ignored
    };
  }, [showQueues, showQueuesError]);

  function open(queue: string) {
    setSelected(queue);
    setResult(null);
    setNotice(null);
    void loadMessages(queue, 0);
    requestAnimationFrame(() => headingRef.current?.focus());
  }

  async function replay() {
    if (!pending || busy) return;
    const { queue, id } = pending;
    setBusy(true);
    try {
      const out = await api.replayDeadLetter(queue as DlqQueue, id);
      setNotice(null);
      setResult((r) => ({
        text: resultText("replay", null, out),
        n: (r?.n ?? 0) + 1,
      }));
      void loadQueues();
      void loadMessages(queue, 0);
    } catch (error) {
      setResult(null);
      setNotice(adminProblem(error, "change"));
    } finally {
      setPending(null);
      setBusy(false);
    }
  }

  if (queues.kind === "denied")
    return (
      <section
        aria-labelledby="admin-dlq-title"
        className="desk-page admin-page"
      >
        <AdminAccessEnded />
      </section>
    );

  const copy = pending
    ? confirmCopy("replay", null, {
        messageId: pending.id,
        queue: pending.queue,
      })
    : null;

  return (
    <section aria-labelledby="admin-dlq-title" className="desk-page admin-page">
      <div className="desk-page-heading">
        <div>
          <h1 id="admin-dlq-title">Dead letters</h1>
          <p>
            Messages that failed three times. Looking at a queue is recorded in
            the audit log.
          </p>
        </div>
      </div>

      {result && <ResultNotice key={result.n} text={result.text} />}
      {notice && <NoticeView notice={notice} />}

      {queues.kind === "loading" ? (
        <div aria-busy="true" className="desk-skeleton" role="status">
          Loading dead-letter queues…
        </div>
      ) : queues.kind === "error" ? (
        <NoticeView notice={queues.notice}>
          <button
            className="desk-button is-secondary"
            onClick={() => void loadQueues()}
            type="button"
          >
            Try again
          </button>
        </NoticeView>
      ) : queues.items.length === 0 ? (
        <div className="desk-section">
          <p className="desk-empty">The server lists no dead-letter queues.</p>
        </div>
      ) : (
        <div
          aria-label="Dead-letter queues"
          className="desk-table-wrap"
          tabIndex={0}
        >
          <table className="desk-table desk-table--stack">
            <caption className="sr-only">Dead-letter queues</caption>
            <thead>
              <tr>
                <th scope="col">Queue</th>
                <th scope="col">Messages</th>
                <th scope="col">
                  <span className="sr-only">Action</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {queues.items.map((row, i) => (
                <tr key={row.queue ?? i}>
                  <th scope="row" translate="no" data-label="Queue">
                    {row.queue ?? "Not given"}
                  </th>
                  <td className="admin-amber" data-label="Messages">
                    {row.depth ?? "Not given"}
                  </td>
                  <td data-label="Action">
                    {row.queue && (
                      <button
                        aria-label={`View messages in ${row.queue}`}
                        className="desk-row-action"
                        onClick={() => open(row.queue as string)}
                        type="button"
                      >
                        View messages
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {selected && (
        <section
          aria-labelledby="admin-dlq-messages"
          className="desk-section admin-panel"
        >
          <h2 id="admin-dlq-messages" ref={headingRef} tabIndex={-1}>
            Messages in {selected}
          </h2>
          {messages.kind === "loading" ? (
            <div aria-busy="true" className="desk-skeleton" role="status">
              Loading messages…
            </div>
          ) : messages.kind === "error" ? (
            <NoticeView notice={messages.notice}>
              <button
                className="desk-button is-secondary"
                onClick={() => void loadMessages(selected, 0)}
                type="button"
              >
                Try again
              </button>
            </NoticeView>
          ) : messages.items.length === 0 ? (
            <p className="desk-empty">This queue is empty.</p>
          ) : (
            <div className="admin-messages">
              {messages.items.map((m, i) => (
                <article className="admin-message" key={m.message_id ?? i}>
                  <dl className="desk-detail-list">
                    <div>
                      <dt>Message id</dt>
                      <dd translate="no">{m.message_id ?? "Not given"}</dd>
                    </div>
                    <div>
                      <dt>From routing key</dt>
                      <dd translate="no">
                        {m.original_routing_key ?? "Not given"}
                      </dd>
                    </div>
                    <div>
                      <dt>Error</dt>
                      <dd>{m.error ?? "Not given"}</dd>
                    </div>
                    <div>
                      <dt>Retries</dt>
                      <dd className="admin-num">{m.retries ?? "Not given"}</dd>
                    </div>
                  </dl>
                  <pre className="admin-json">
                    {JSON.stringify(m.body, null, 2)}
                  </pre>
                  <div className="desk-actions">
                    <button
                      aria-describedby={
                        m.message_id ? undefined : `admin-dlq-noid-${i}`
                      }
                      aria-label={`Replay message ${m.message_id ?? ""}`.trim()}
                      className="desk-button is-secondary"
                      disabled={!m.message_id}
                      onClick={() =>
                        m.message_id &&
                        setPending({ queue: selected, id: m.message_id })
                      }
                      type="button"
                    >
                      Replay
                    </button>
                    {!m.message_id && (
                      <span className="desk-muted" id={`admin-dlq-noid-${i}`}>
                        No message id from the server
                      </span>
                    )}
                  </div>
                </article>
              ))}
              {messages.next !== null && (
                <button
                  className="desk-button is-secondary"
                  onClick={() => void loadMessages(selected, messages.next!)}
                  type="button"
                >
                  Show more
                </button>
              )}
            </div>
          )}
        </section>
      )}

      {pending && copy && (
        <ConfirmDialog
          body={copy.body}
          busy={busy}
          confirmLabel={copy.confirmLabel}
          onCancel={() => setPending(null)}
          onConfirm={() => void replay()}
          title={copy.title}
        />
      )}
    </section>
  );
}
