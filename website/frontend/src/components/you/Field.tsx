import { useId, type InputHTMLAttributes, type Ref } from "react";
import "./you.css";

// A labelled input with its error under it (DESIGN.md "Inputs / Fields"). The error is
// tied to the input with aria-describedby and the border turns red via aria-invalid.
export function Field({
  label,
  error,
  hint,
  inputRef,
  ...input
}: {
  label: string;
  error?: string;
  hint?: string;
  inputRef?: Ref<HTMLInputElement>;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "id">) {
  const id = useId();
  const errId = `${id}-err`;
  const hintId = `${id}-hint`;
  const described = [
    hint && hintId,
    error && errId,
    input["aria-describedby"],
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div className="yu-field">
      <label htmlFor={id}>{label}</label>
      <input
        {...input}
        id={id}
        ref={inputRef}
        aria-invalid={error ? true : input["aria-invalid"]}
        aria-describedby={described || undefined}
      />
      {hint && (
        <span id={hintId} className="yu-hint">
          {hint}
        </span>
      )}
      {error && (
        <span id={errId} className="yu-field-error">
          {error}
        </span>
      )}
    </div>
  );
}
