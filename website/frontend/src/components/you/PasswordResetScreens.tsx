"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, ApiProblem, ApiNetworkError } from "@/api";
import { ProblemNotice } from "@/components/booking/ProblemNotice";
import { Busy, YouFrame } from "./YouFrame";
import { Field } from "./Field";
import "./you.css";

function failureMessage(error: unknown): string {
  if (error instanceof ApiNetworkError)
    return "Check your connection, then try again.";
  if (error instanceof ApiProblem && error.status === 429)
    return "Too many attempts. Try again in a minute.";
  if (error instanceof ApiProblem && error.status === 400)
    return "This reset link is invalid or has expired. Request a new one.";
  return "We couldn't complete that request. Try again in a moment.";
}

export function PasswordResetRequestScreen() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.requestPasswordReset({ email });
      setSent(true);
    } catch (reason) {
      setError(failureMessage(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <YouFrame booking={false} title="Reset your password">
      {sent ? (
        <div className="yu-panel" role="status">
          <p>If an account matches that email, a reset link is on its way.</p>
          <Link href="/login">Back to sign in</Link>
        </div>
      ) : (
        <form className="yu-form" onSubmit={submit}>
          {error && (
            <ProblemNotice title="We couldn't send the reset request.">
              <p>{error}</p>
            </ProblemNotice>
          )}
          <Field
            label="Email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <button className="yu-primary" type="submit" disabled={busy}>
            {busy ? "Sending…" : "Send reset link"}
            {busy && <Busy />}
          </button>
          <Link href="/login">Back to sign in</Link>
        </form>
      )}
    </YouFrame>
  );
}

export function PasswordResetEntryScreen() {
  const [entry, setEntry] = useState<"pending" | "request" | { token: string }>(
    "pending",
  );
  const handledFragment = useRef(false);
  useEffect(() => {
    if (handledFragment.current) return;
    handledFragment.current = true;
    const hash = window.location.hash.startsWith("#")
      ? window.location.hash.slice(1)
      : "";
    const token = new URLSearchParams(hash).get("token") ?? "";
    const next = token ? { token } : ("request" as const);
    if (token)
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${window.location.search}`,
      );
    window.setTimeout(() => setEntry(next), 0);
  }, []);
  if (entry === "pending")
    return (
      <YouFrame booking={false} title="Reset your password">
        <p role="status">Opening your reset link…</p>
      </YouFrame>
    );
  return entry === "request" ? (
    <PasswordResetRequestScreen />
  ) : (
    <PasswordResetConfirmScreen initialToken={entry.token} />
  );
}

export function PasswordResetConfirmScreen({
  initialToken,
}: { initialToken?: string } = {}) {
  const searchParams = useSearchParams();
  const [token, setToken] = useState(
    () => initialToken ?? searchParams?.get("token") ?? "",
  );
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (searchParams?.has("token")) {
      const url = new URL(window.location.href);
      url.searchParams.delete("token");
      window.history.replaceState(
        window.history.state,
        "",
        `${url.pathname}${url.search}${url.hash}`,
      );
    }
  }, [searchParams]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token) {
      setError("This reset link is missing or invalid. Request a new one.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.confirmPasswordReset({ token, new_password: password });
      setDone(true);
      setToken("");
      setPassword("");
    } catch (reason) {
      setError(failureMessage(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <YouFrame booking={false} title="Choose a new password">
      {done ? (
        <div className="yu-panel" role="status">
          <p>Your password has been changed. Sign in with your new password.</p>
          <Link href="/login">Sign in</Link>
        </div>
      ) : !token ? (
        <div className="yu-panel">
          <p>
            This reset link is missing or invalid. Request a new one to
            continue.
          </p>
          <Link href="/reset-password">Request another reset link</Link>
        </div>
      ) : (
        <form className="yu-form" onSubmit={submit}>
          {error && (
            <ProblemNotice title="We couldn't change your password.">
              <p>{error}</p>
            </ProblemNotice>
          )}
          <Field
            label="New password"
            type="password"
            autoComplete="new-password"
            minLength={12}
            hint="Use at least 12 characters."
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <button
            className="yu-primary"
            type="submit"
            disabled={busy || !token}
          >
            {busy ? "Saving…" : "Set new password"}
            {busy && <Busy />}
          </button>
        </form>
      )}
    </YouFrame>
  );
}
