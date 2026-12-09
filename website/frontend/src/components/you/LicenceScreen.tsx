"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, ApiProblem, SessionExpiredError, type Me } from "@/api";
import { ProblemNotice } from "@/components/booking/ProblemNotice";
import { DateTimePicker } from "@/components/search/DateTimePicker";
import { Field } from "./Field";
import {
  checkLicenceFile,
  LICENCE_MAX_BYTES,
  LICENCE_TYPES,
  UploadError,
  uploadLicenceImage,
} from "./licence-upload";
import { nextOr, safeNext, withNext } from "./next-path";
import { commonNotice, serverFieldErrors, type Notice } from "./problem-text";
import { useLicenceStatus } from "./useLicenceStatus";
import { Busy, YouFrame } from "./YouFrame";

type Licence = NonNullable<Me["licence"]>;
type Errors = { file?: string; number?: string; expiry?: string };

const FIELD_TEXT = {
  number: "Enter the licence number as printed on the card.",
  expiry: "Enter a licence expiry date that has not passed.",
  image_key: "We could not use that photo. Choose another one.",
} as const;

// Step "You", part 2: the driver's licence (D-22, FR-AUTH-004). Upload now or later.
// Nothing about the licence (number, expiry, file) is logged, stored in the browser or
// put in a URL; it goes to the server and is dropped from memory with the page.
export function LicenceScreen({ next: rawNext }: { next?: string }) {
  const router = useRouter();
  const state = useLicenceStatus();
  const goTo = nextOr(rawNext, "/book/review");
  const [form, setForm] = useState(false);
  const [number, setNumber] = useState("");
  const [expiry, setExpiry] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<Pick<Licence, "status"> | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const formEl = useRef<HTMLFormElement>(null);
  const expiryRef = useRef<HTMLButtonElement>(null);
  // A photo that already reached storage is not sent twice if only POST /licences failed.
  const stored = useRef<{ file: File; key: string } | null>(null);

  // Needs a signed-in customer; come back here after signing in.
  const anonymous = state.status === "anonymous";
  useEffect(() => {
    if (!anonymous) return;
    const back = withNext("/book/licence", safeNext(rawNext));
    router.replace(withNext("/login", back));
  }, [anonymous, rawNext, router]);

  const frame = (children: React.ReactNode) => (
    <YouFrame booking title="Your driver’s licence">
      {children}
    </YouFrame>
  );

  if (state.status === "loading" || anonymous) {
    return frame(
      <div aria-busy="true">
        <p role="status" className="bs-hidden">
          Checking your sign-in
        </p>
        <div className="yu-skeleton" />
      </div>,
    );
  }
  if (state.status === "error") {
    return frame(
      <ProblemNotice title="We couldn't check your licence.">
        <p>Try again in a moment.</p>
        <button type="button" className="yu-secondary" onClick={state.retry}>
          Try again
        </button>
      </ProblemNotice>,
    );
  }
  if (state.role !== "customer") {
    return frame(
      <p className="yu-plain">
        Licence upload is for customer accounts. Staff licences are checked at
        the desk.
      </p>,
    );
  }

  const known = state.licence;
  const status = sent?.status ?? known?.status;
  const done = status === "PENDING" || status === "VERIFIED";
  const rejected = status === "REJECTED";

  const later = () => router.push(goTo);

  function check(): Errors {
    const found: Errors = {};
    if (!file) found.file = "Choose a photo of the front of your licence.";
    else {
      const bad = checkLicenceFile(file);
      if (bad) found.file = bad;
    }
    if (!number.trim()) found.number = FIELD_TEXT.number;
    if (!expiry) found.expiry = FIELD_TEXT.expiry;
    return found;
  }

  function focusFirst(found: Errors) {
    const first = (["file", "number", "expiry"] as const).find((k) => found[k]);
    if (first === "file") fileRef.current?.focus();
    else if (first === "expiry") expiryRef.current?.focus();
    else if (first)
      formEl.current?.querySelector<HTMLElement>(`[name="${first}"]`)?.focus();
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setNotice(null);
    const found = check();
    setErrors(found);
    if (Object.keys(found).length || !file) {
      focusFirst(found);
      return;
    }
    setBusy(true);
    try {
      let key = stored.current?.file === file ? stored.current.key : undefined;
      if (!key) {
        key = await uploadLicenceImage(file);
        stored.current = { file, key };
      }
      const created = await api.submitLicence({
        number: number.trim(),
        expiry,
        image_key: key,
      });
      stored.current = null;
      setFile(null);
      setNumber("");
      setSent({ status: created.status });
    } catch (err) {
      setBusy(false);
      if (err instanceof SessionExpiredError) return; // the sign-in redirect takes over
      if (err instanceof UploadError) {
        setNotice({
          title: "We couldn't upload the photo.",
          detail: "Check your connection and try again.",
        });
        return;
      }
      if (err instanceof ApiProblem && err.status === 422) {
        const server = serverFieldErrors(err);
        const mapped: Errors = {};
        if (server.number) mapped.number = FIELD_TEXT.number;
        if (server.expiry) mapped.expiry = FIELD_TEXT.expiry;
        if (server.image_key || server.kind || server.content_type) {
          mapped.file = FIELD_TEXT.image_key;
          stored.current = null;
        }
        setErrors(mapped);
        setNotice({
          title: "We couldn't accept the licence.",
          detail: Object.keys(mapped).length
            ? "Check the fields marked below."
            : "Check the details and try again.",
        });
        focusFirst(mapped);
        return;
      }
      setNotice(
        commonNotice(err) ?? {
          title: "We couldn't save your licence.",
          detail: "Try again in a moment.",
        },
      );
    }
  }

  if (done) {
    return frame(
      <section className="yu-panel" aria-live="polite">
        <p className="yu-status">
          <span
            className={`yu-dot is-${status === "VERIFIED" ? "ok" : "wait"}`}
          />
          {status === "VERIFIED" ? "Verified" : "Pending"}
        </p>
        <p>
          {status === "VERIFIED"
            ? "Your licence is verified. You're ready for pickup."
            : "We have your licence. A desk agent checks it before pickup, and we'll email you when it's done."}
        </p>
        <button type="button" className="yu-primary" onClick={later}>
          Continue
        </button>
      </section>,
    );
  }

  return frame(
    <>
      {rejected && (
        <ProblemNotice title="Your licence was not accepted.">
          <p>{known?.reason ?? "Upload a clearer photo of it."}</p>
        </ProblemNotice>
      )}
      {!form ? (
        <section className="yu-panel">
          <p>
            Upload a photo of your licence now, or do it later. You can book
            without it, but we need a verified licence before we hand over the
            car.
          </p>
          <div className="yu-actions">
            <button
              type="button"
              className="yu-primary"
              onClick={() => setForm(true)}
            >
              Upload now
            </button>
            <button type="button" className="yu-secondary" onClick={later}>
              Later
            </button>
          </div>
          <p className="yu-hint">
            If you choose Later, we&rsquo;ll remind you on the booking page
            until it is uploaded.
          </p>
        </section>
      ) : (
        <form
          ref={formEl}
          className="yu-form"
          aria-label="Upload your licence"
          onSubmit={onSubmit}
          noValidate
        >
          {notice && (
            <ProblemNotice title={notice.title}>
              {notice.detail && <p>{notice.detail}</p>}
            </ProblemNotice>
          )}
          <Field
            label="Photo of the licence (front)"
            name="file"
            type="file"
            accept={LICENCE_TYPES.join(",")}
            hint={`JPEG, PNG or WebP, up to ${LICENCE_MAX_BYTES / (1024 * 1024)} MB.`}
            error={errors.file}
            inputRef={fileRef}
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setErrors((cur) => ({ ...cur, file: undefined }));
            }}
          />
          <Field
            label="Licence number"
            name="number"
            autoComplete="off"
            spellCheck={false}
            required
            error={errors.number}
            value={number}
            onChange={(e) => setNumber(e.target.value)}
          />
          <div className="yu-field">
            <DateTimePicker
              id="licence-expiry"
              name="expiry"
              mode="date"
              label="Expiry date"
              triggerRef={expiryRef}
              invalid={!!errors.expiry}
              error={errors.expiry}
              value={expiry}
              onChange={setExpiry}
            />
          </div>
          <div className="yu-actions">
            <button
              type="submit"
              className="yu-primary"
              aria-busy={busy || undefined}
            >
              Upload licence
              {busy && <Busy />}
            </button>
            <button type="button" className="yu-secondary" onClick={later}>
              Later
            </button>
          </div>
        </form>
      )}
    </>,
  );
}
