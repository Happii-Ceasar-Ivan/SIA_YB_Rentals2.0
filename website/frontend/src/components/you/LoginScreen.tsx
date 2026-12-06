"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiProblem } from "@/api";
import { useSession } from "@/api/session/useSession";
import { ProblemNotice } from "@/components/booking/ProblemNotice";
import { Field } from "./Field";
import { isBookingNext, nextOr, safeNext, withNext } from "./next-path";
import { commonNotice, type Notice } from "./problem-text";
import { Busy, YouFrame } from "./YouFrame";

// Sign in (FR-AUTH-002). A wrong email or wrong password gets the same words, so the
// page never says which one was wrong. If the server asks for a 6-digit code (a
// customer with an authenticator), the code field appears and the same form is sent again.
export function LoginScreen({ next: rawNext }: { next?: string }) {
  const router = useRouter();
  const { status, signIn } = useSession();
  const next = safeNext(rawNext);
  const goTo = nextOr(rawNext, "/search");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [needCode, setNeedCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [codeError, setCodeError] = useState<string>();
  const codeRef = useRef<HTMLInputElement>(null);
  const left = useRef(false);

  const leave = () => {
    if (left.current) return;
    left.current = true;
    router.replace(goTo);
  };

  // Already signed in (for example Back to this page): go on to the next page.
  useEffect(() => {
    if (status === "authenticated") leave();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  useEffect(() => {
    if (needCode) codeRef.current?.focus();
  }, [needCode]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setNotice(null);
    setCodeError(undefined);
    if (needCode && !/^\d{6}$/.test(totp.trim())) {
      setCodeError("Enter the 6-digit code from your authenticator app.");
      codeRef.current?.focus();
      return;
    }
    setBusy(true);
    try {
      const result = await signIn({
        email: email.trim(),
        password,
        ...(needCode ? { totp: totp.trim() } : {}),
      });
      if (result.kind === "mfaSetupRequired") {
        setNotice({
          title: "Staff sign-in is not available here.",
          detail: "Ask your administrator to help you set up sign-in.",
        });
        setBusy(false);
        return;
      }
      leave();
    } catch (err) {
      setBusy(false);
      if (err instanceof ApiProblem && err.status === 401) {
        if (err.problem.mfa_required === true && !needCode) {
          setNeedCode(true);
          return;
        }
        setNotice({
          title: needCode
            ? "That email, password or code is not right."
            : "Wrong email or password.",
          detail: "Check them and try again.",
        });
        return;
      }
      setNotice(
        commonNotice(err) ?? {
          title: "We couldn't sign you in.",
          detail: "Check your email and password, then try again.",
        },
      );
    }
  }

  return (
    <YouFrame booking={isBookingNext(next)} title="Sign in">
      <form
        className="yu-form"
        aria-label="Sign in"
        onSubmit={onSubmit}
        noValidate
      >
        {notice && (
          <ProblemNotice title={notice.title}>
            {notice.detail && <p>{notice.detail}</p>}
          </ProblemNotice>
        )}
        <Field
          label="Email"
          name="email"
          type="email"
          autoComplete="username"
          inputMode="email"
          maxLength={254}
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <Field
          label="Password"
          name="password"
          type="password"
          autoComplete="current-password"
          maxLength={128}
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {needCode && (
          <Field
            label="6-digit code"
            name="totp"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            hint="From your authenticator app."
            error={codeError}
            inputRef={codeRef}
            value={totp}
            onChange={(e) => setTotp(e.target.value)}
          />
        )}
        <button
          type="submit"
          className="yu-primary"
          aria-busy={busy || undefined}
        >
          Sign in
          {busy && <Busy />}
        </button>
        <p className="yu-alt">
          No account yet?{" "}
          <Link href={withNext("/signup", next)}>Create one</Link>
        </p>
      </form>
    </YouFrame>
  );
}
