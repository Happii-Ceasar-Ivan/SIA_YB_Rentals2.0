"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import { api } from "@/api";
import { ProblemNotice } from "@/components/booking/ProblemNotice";
import { loginHref } from "@/components/booking/vehicle-query";
import { ConfirmDialog } from "@/components/staff/ConfirmDialog";
import { Field } from "@/components/you/Field";
import { setDeletionReceipt } from "./deletion-receipt";
import {
  REASON_TEXT,
  UNKNOWN_REASON,
  deletionFailure,
  endLocalSession,
  exportFailure,
  exportFileName,
  saveJsonFile,
  truncatedSections,
  type Failure,
} from "./privacy";
import "./account.css";

const noSubscribe = () => () => {};

type ExportState =
  | { kind: "idle" }
  | { kind: "working" }
  | { kind: "done"; fileName: string; truncated: string[] }
  | { kind: "failed"; failure: Failure };

type DeletePhase = "editing" | "confirming" | "sending";

function FailureNotice({ failure }: { failure: Failure }) {
  return (
    <ProblemNotice title={failure.title}>
      {failure.detail && <p>{failure.detail}</p>}
      {failure.reasons && (
        <>
          <ul className="ac-plain-list">
            {failure.reasons.map((r) => (
              <li key={r}>{REASON_TEXT[r] ?? UNKNOWN_REASON}</li>
            ))}
          </ul>
          <Link className="ac-secondary" href="/account/bookings">
            My bookings
          </Link>
        </>
      )}
      {failure.signIn && (
        <Link className="ac-primary" href={loginHref("/account")}>
          Sign in
        </Link>
      )}
    </ProblemNotice>
  );
}

export function PrivacyActions() {
  const router = useRouter();
  // false on the server and until hydration, so an early submit cannot build a GET URL
  const ready = useSyncExternalStore(
    noSubscribe,
    () => true,
    () => false,
  );

  // Export
  const [exp, setExp] = useState<ExportState>({ kind: "idle" });
  const exportButton = useRef<HTMLButtonElement>(null);
  async function download() {
    setExp({ kind: "working" });
    try {
      const data = await api.exportMyData();
      const fileName = exportFileName(data.generated_at);
      saveJsonFile(data, fileName);
      setExp({ kind: "done", fileName, truncated: truncatedSections(data) });
    } catch (error) {
      setExp({ kind: "failed", failure: exportFailure(error) });
    }
  }

  // Deletion
  const [phase, setPhase] = useState<DeletePhase>("editing");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [confirmError, setConfirmError] = useState<string>();
  const [passwordError, setPasswordError] = useState<string>();
  const confirmRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const noticeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!failure) return;
    if (failure.field === "password") passwordRef.current?.focus();
    else noticeRef.current?.focus();
  }, [failure]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const confirmOk = confirmRef.current?.value === "DELETE";
    const passwordOk = (passwordRef.current?.value ?? "") !== "";
    setFailure(null);
    setConfirmError(confirmOk ? undefined : "Type DELETE in capital letters.");
    setPasswordError(passwordOk ? undefined : "Enter your password.");
    if (!confirmOk) confirmRef.current?.focus();
    else if (!passwordOk) passwordRef.current?.focus();
    else setPhase("confirming");
  }

  async function send() {
    setPhase("sending");
    const password = passwordRef.current?.value ?? "";
    try {
      const result = await api.requestAccountDeletion({
        password,
        confirm: "DELETE",
      });
      finish(result);
    } catch (error) {
      const f = deletionFailure(error);
      if (f.outcome === "done") {
        finish("already");
      } else {
        setPhase("editing");
        setFailure(f);
        if (f.field === "password") setPasswordError(f.detail);
      }
    } finally {
      if (passwordRef.current) passwordRef.current.value = "";
      if (confirmRef.current) confirmRef.current.value = "";
    }
  }

  function finish(receipt: Parameters<typeof setDeletionReceipt>[0]) {
    setDeletionReceipt(receipt);
    router.replace("/account/deleted");
    endLocalSession();
  }

  return (
    <>
      <section className="ac-privacy" aria-labelledby="ac-export-heading">
        <h2 id="ac-export-heading">Your data</h2>
        <p>
          Download a copy of the personal data we hold about you, as one JSON
          file. You can do this 3 times a day.
        </p>
        <button
          id="ac-export-button"
          className="ac-secondary"
          type="button"
          ref={exportButton}
          disabled={exp.kind === "working"}
          aria-busy={exp.kind === "working"}
          onClick={() => void download()}
        >
          {exp.kind === "working" ? "Preparing your file…" : "Download my data"}
        </button>
        <div role="status">
          {exp.kind === "done" && (
            <>
              <p>Your file is downloaded: {exp.fileName}.</p>
              <p>It contains personal details. Keep it somewhere safe.</p>
              {exp.truncated.length > 0 && (
                <p>
                  Some long lists only show the newest 1000 items:{" "}
                  {exp.truncated.join(", ")}.
                </p>
              )}
            </>
          )}
        </div>
        {exp.kind === "failed" && <FailureNotice failure={exp.failure} />}
      </section>

      <section
        className="ac-privacy ac-danger"
        aria-labelledby="ac-delete-heading"
      >
        <h2 id="ac-delete-heading">Delete your account</h2>
        <p>
          This deletes your login, password, profile (name, mobile, address) and
          driver&rsquo;s licence right away, and signs you out everywhere. It
          cannot be undone. We keep invoices, consent records and a security log
          for a set time, as the law requires.
        </p>
        <p>You can&rsquo;t delete your account while you have:</p>
        <ul className="ac-plain-list">
          {Object.values(REASON_TEXT).map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
        <button
          type="button"
          className="ac-row-link"
          onClick={() => exportButton.current?.focus()}
        >
          Download your data first
        </button>
        <form
          method="post"
          noValidate
          onSubmit={submit}
          className="ac-danger-form"
        >
          <Field
            label="Type DELETE to confirm"
            type="text"
            name="confirm"
            autoComplete="off"
            spellCheck={false}
            autoCapitalize="characters"
            inputRef={confirmRef}
            error={confirmError}
          />
          <Field
            label="Your password"
            type="password"
            name="password"
            autoComplete="current-password"
            maxLength={256}
            inputRef={passwordRef}
            error={passwordError}
          />
          <button
            className="ac-destructive"
            type="submit"
            disabled={!ready || phase === "sending"}
          >
            Delete my account
          </button>
        </form>
        {failure && !failure.field && (
          <div ref={noticeRef} tabIndex={-1}>
            <FailureNotice failure={failure} />
          </div>
        )}
      </section>

      {phase !== "editing" && (
        <ConfirmDialog
          title="Delete your account now?"
          body="Your login, profile and driver's licence are deleted at once. You will be signed out. This cannot be undone."
          cancelLabel="Keep my account"
          confirmLabel="Yes, delete my account"
          busyLabel="Deleting…"
          destructive
          busy={phase === "sending"}
          onCancel={() => setPhase("editing")}
          onConfirm={() => void send()}
        />
      )}
    </>
  );
}
