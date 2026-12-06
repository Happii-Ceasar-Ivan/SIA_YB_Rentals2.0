"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiProblem } from "@/api";
import { useSession } from "@/api/session/useSession";
import { ProblemNotice } from "@/components/booking/ProblemNotice";
import { Field } from "./Field";
import { isBookingNext, nextOr, safeNext, withNext } from "./next-path";
import { commonNotice, serverFieldErrors, type Notice } from "./problem-text";
import { Busy, YouFrame } from "./YouFrame";

// Mirrors the spec's SignupIn so people get an answer before the round trip. The
// server stays the authority: its 422 field errors are shown the same way.
const MOBILE = /^(\+639|09)\d{9}$/;
const FIELD_ORDER = ["name", "email", "mobile", "password", "consent"] as const;
type FieldName = (typeof FIELD_ORDER)[number];
type Errors = Partial<Record<FieldName, string>>;

const MESSAGES: Record<FieldName, string> = {
  name: "Enter your name.",
  email: "Enter an email address like ana@example.com.",
  mobile: "Enter a Philippine mobile number like 09171234567.",
  password: "Use at least 12 characters.",
  consent: "Tick the box to accept the privacy notice.",
};

const isField = (k: string): k is FieldName =>
  (FIELD_ORDER as readonly string[]).includes(k);

export function SignupScreen({ next: rawNext }: { next?: string }) {
  const router = useRouter();
  const { status, signUp } = useSession();
  const next = safeNext(rawNext);
  const goTo = nextOr(rawNext, "/search");
  const [values, setValues] = useState({
    name: "",
    email: "",
    mobile: "",
    password: "",
  });
  const [consent, setConsent] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [emailTaken, setEmailTaken] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const left = useRef(false);

  const leave = () => {
    if (left.current) return;
    left.current = true;
    router.replace(goTo);
  };
  useEffect(() => {
    if (status === "authenticated") leave();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  const set = (k: keyof typeof values) => (e: { target: { value: string } }) =>
    setValues((v) => ({ ...v, [k]: e.target.value }));

  function focusFirst(found: Errors) {
    const first = FIELD_ORDER.find((k) => found[k]);
    if (first)
      form.current?.querySelector<HTMLElement>(`[name="${first}"]`)?.focus();
  }

  function check(): Errors {
    const found: Errors = {};
    if (!values.name.trim()) found.name = MESSAGES.name;
    if (!/^\S+@\S+\.\S+$/.test(values.email.trim()))
      found.email = MESSAGES.email;
    if (!MOBILE.test(values.mobile.trim())) found.mobile = MESSAGES.mobile;
    if (values.password.length < 12) found.password = MESSAGES.password;
    if (!consent) found.consent = MESSAGES.consent;
    return found;
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setNotice(null);
    setEmailTaken(false);
    const found = check();
    setErrors(found);
    if (Object.keys(found).length) {
      focusFirst(found);
      return;
    }
    setBusy(true);
    try {
      await signUp({
        name: values.name.trim(),
        email: values.email.trim(),
        mobile: values.mobile.trim(),
        password: values.password,
        consent: true,
      });
      leave();
    } catch (err) {
      setBusy(false);
      if (err instanceof ApiProblem && err.status === 409) {
        setEmailTaken(true);
        setErrors({ email: "That email is already registered." });
        setNotice({
          title: "That email already has an account.",
          detail: "Sign in instead, or use a different email.",
        });
        focusFirst({ email: "x" });
        return;
      }
      if (err instanceof ApiProblem && err.status === 422) {
        const server = serverFieldErrors(err);
        const mapped: Errors = {};
        const rest: string[] = [];
        for (const [k, msg] of Object.entries(server)) {
          if (isField(k)) mapped[k] = MESSAGES[k];
          else if (msg) rest.push(msg);
        }
        setErrors(mapped);
        setNotice({
          title: "Some details need fixing.",
          detail: rest.length
            ? rest.join(" ")
            : "Check the fields marked below.",
        });
        focusFirst(mapped);
        return;
      }
      setNotice(
        commonNotice(err) ?? {
          title: "We couldn't create your account.",
          detail: "Try again in a moment.",
        },
      );
    }
  }

  return (
    <YouFrame booking={isBookingNext(next)} title="Create an account">
      <form
        ref={form}
        className="yu-form"
        aria-label="Create an account"
        onSubmit={onSubmit}
        noValidate
      >
        {notice && (
          <ProblemNotice title={notice.title}>
            {notice.detail && <p>{notice.detail}</p>}
            {emailTaken && (
              <Link className="yu-secondary" href={withNext("/login", next)}>
                Sign in instead
              </Link>
            )}
          </ProblemNotice>
        )}
        <Field
          label="Full name"
          name="name"
          autoComplete="name"
          maxLength={100}
          required
          error={errors.name}
          value={values.name}
          onChange={set("name")}
        />
        <Field
          label="Email"
          name="email"
          type="email"
          autoComplete="email"
          inputMode="email"
          maxLength={254}
          required
          error={errors.email}
          value={values.email}
          onChange={set("email")}
        />
        <Field
          label="Mobile number"
          name="mobile"
          type="tel"
          autoComplete="tel"
          inputMode="tel"
          hint="Like 09171234567."
          required
          error={errors.mobile}
          value={values.mobile}
          onChange={set("mobile")}
        />
        <Field
          label="Password"
          name="password"
          type="password"
          autoComplete="new-password"
          maxLength={128}
          hint="At least 12 characters."
          required
          error={errors.password}
          value={values.password}
          onChange={set("password")}
        />
        <fieldset className="yu-consent">
          <legend>Privacy notice</legend>
          <p>
            YB Rental collects your name, email, mobile number and, when you
            upload it, your driver&rsquo;s licence, to run your bookings. We
            keep them safe and use them for nothing else. The Data Privacy Act
            of 2012 (RA 10173) gives you the right to see, correct and erase
            your data. Read the <Link href="/privacy">privacy notice</Link> and
            the <Link href="/terms">rental terms</Link>.
          </p>
          <label className="yu-check">
            <input
              type="checkbox"
              name="consent"
              checked={consent}
              aria-invalid={errors.consent ? true : undefined}
              aria-describedby={errors.consent ? "consent-err" : undefined}
              onChange={(e) => setConsent(e.target.checked)}
            />
            <span>I have read the privacy notice and I agree.</span>
          </label>
          {errors.consent && (
            <span id="consent-err" className="yu-field-error">
              {errors.consent}
            </span>
          )}
        </fieldset>
        <button
          type="submit"
          className="yu-primary"
          aria-busy={busy || undefined}
        >
          Create account
          {busy && <Busy />}
        </button>
        <p className="yu-alt">
          Already have an account?{" "}
          <Link href={withNext("/login", next)}>Sign in</Link>
        </p>
      </form>
    </YouFrame>
  );
}
