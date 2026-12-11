"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { QRCodeSVG } from "qrcode.react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { api, ApiProblem, type MfaEnrollOut, type Role } from "@/api";
import { useSession } from "@/api/session/useSession";
import { ProblemNotice } from "@/components/booking/ProblemNotice";
import { Field } from "./Field";
import { isBookingNext, safeNext, withNext } from "./next-path";
import { commonNotice, type Notice } from "./problem-text";
import { Busy, YouFrame } from "./YouFrame";

const isStaffPath = (path: string) =>
  /^\/(?:staff|desk|fleet-ops|exec|admin)(?:[/?#]|$)/.test(path);

// Sign in (FR-AUTH-002). A wrong email or wrong password gets the same words, so the
// page never says which one was wrong. Staff MFA setup lives only in this component's
// memory: the QR is rendered locally from the server URI and never sent to another service.
export function LoginScreen({ next: rawNext }: { next?: string }) {
  const router = useRouter();
  const { status, user: sessionUser, signIn, completeMfaSetup } = useSession();
  const next = safeNext(rawNext);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [needCode, setNeedCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [badCredentials, setBadCredentials] = useState(false);
  const [codeError, setCodeError] = useState<string>();
  const [setupToken, setSetupToken] = useState<string | null>(null);
  const [enrollment, setEnrollment] = useState<MfaEnrollOut | null>(null);
  const [enrolling, setEnrolling] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [setupCode, setSetupCode] = useState("");
  const [setupCodeError, setSetupCodeError] = useState<string>();
  const [setupNotice, setSetupNotice] = useState<Notice | null>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const setupCodeRef = useRef<HTMLInputElement>(null);
  const left = useRef(false);

  const destinationFor = useCallback(
    (role: Role) => {
      if (role === "customer") {
        return next && !isStaffPath(next) ? next : "/search";
      }
      if (next && isStaffPath(next)) return next;
      return role === "branch_staff" ? "/desk" : "/staff";
    },
    [next],
  );
  const leave = useCallback(
    (role: Role) => {
      if (left.current) return;
      left.current = true;
      router.replace(destinationFor(role));
    },
    [destinationFor, router],
  );

  // Already signed in (for example Back to this page): keep customers and staff in
  // their own area even when the same login URL was used for both roles.
  useEffect(() => {
    if (status === "authenticated" && sessionUser) leave(sessionUser.role);
  }, [leave, sessionUser, status]);

  useEffect(() => {
    if (needCode) codeRef.current?.focus();
  }, [needCode]);

  const enroll = async (token: string) => {
    setEnrolling(true);
    setSetupNotice(null);
    try {
      const result = await api.enrollMfa(token);
      setEnrollment(result);
    } catch (err) {
      setSetupNotice(
        commonNotice(err) ?? {
          title: "We couldn't load authenticator setup.",
          detail: "Try again. If it keeps happening, ask your administrator.",
        },
      );
    } finally {
      setEnrolling(false);
    }
  };

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setNotice(null);
    setBadCredentials(false);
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
        setSetupToken(result.setupToken);
        setBusy(false);
        await enroll(result.setupToken);
        return;
      }
      leave(result.user.role);
    } catch (err) {
      setBusy(false);
      if (err instanceof ApiProblem && err.status === 401) {
        if (err.problem.mfa_required === true && !needCode) {
          setNeedCode(true);
          return;
        }
        setBadCredentials(true);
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

  async function onSetupSubmit(e: FormEvent) {
    e.preventDefault();
    if (confirming || !setupToken || !enrollment) return;
    const code = setupCode.trim();
    setSetupCode("");
    setSetupNotice(null);
    if (!/^\d{6}$/.test(code)) {
      setSetupCodeError("Enter the 6-digit code from your authenticator app.");
      setupCodeRef.current?.focus();
      return;
    }
    setSetupCodeError(undefined);
    setConfirming(true);
    try {
      const signedInUser = await completeMfaSetup(code, setupToken);
      setEnrollment(null);
      setSetupToken(null);
      setSetupCode("");
      leave(signedInUser.role);
    } catch (err) {
      setSetupCodeError(
        err instanceof ApiProblem && err.status === 401
          ? "That code isn't valid. Enter the current code from your authenticator app."
          : undefined,
      );
      if (!(err instanceof ApiProblem && err.status === 401)) {
        setSetupNotice(
          commonNotice(err) ?? {
            title: "We couldn't finish authenticator setup.",
            detail:
              "Try again with a current code from your authenticator app.",
          },
        );
      }
    } finally {
      setConfirming(false);
    }
  }

  if (setupToken) {
    return (
      <YouFrame booking={false} title="Set up staff sign-in">
        <form
          className="yu-form yu-mfa-setup"
          aria-label="Set up staff sign-in"
          onSubmit={onSetupSubmit}
          noValidate
        >
          {setupNotice && (
            <ProblemNotice title={setupNotice.title}>
              {setupNotice.detail && <p>{setupNotice.detail}</p>}
            </ProblemNotice>
          )}
          {enrolling ? (
            <p role="status">Loading authenticator setup</p>
          ) : enrollment ? (
            <>
              <p>
                Scan this code with your authenticator app, then enter the
                current 6-digit code.
              </p>
              <div className="yu-mfa-qr">
                <QRCodeSVG
                  value={enrollment.otpauth_uri}
                  title="Authenticator setup QR code"
                  size={224}
                  includeMargin
                />
              </div>
              <p className="yu-mfa-secret-label">Or enter this setup key</p>
              <code className="yu-mfa-secret">{enrollment.secret}</code>
              <Field
                label="6-digit code"
                name="setup-totp"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                hint="From your authenticator app."
                error={setupCodeError}
                inputRef={setupCodeRef}
                value={setupCode}
                onChange={(event) =>
                  setSetupCode(
                    event.target.value.replace(/\D/g, "").slice(0, 6),
                  )
                }
              />
              <button
                type="submit"
                className="yu-primary"
                disabled={confirming}
                aria-busy={confirming || undefined}
              >
                Confirm setup
                {confirming && <Busy />}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="yu-secondary"
              onClick={() => void enroll(setupToken)}
            >
              Try again
            </button>
          )}
        </form>
      </YouFrame>
    );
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
          <ProblemNotice id="login-notice" title={notice.title}>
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
          aria-invalid={badCredentials ? true : undefined}
          aria-describedby={badCredentials ? "login-notice" : undefined}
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
          aria-invalid={badCredentials ? true : undefined}
          aria-describedby={badCredentials ? "login-notice" : undefined}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {!needCode && (
          <p className="yu-alt">
            <Link href="/reset-password">Forgot your password?</Link>
          </p>
        )}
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
            onChange={(e) =>
              setTotp(e.target.value.replace(/\D/g, "").slice(0, 6))
            }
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
