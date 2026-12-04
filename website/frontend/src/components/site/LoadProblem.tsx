import "./site.css";

// Shown when a public data call fails. Never a made-up value.
export function LoadProblem({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <p className="load-problem" role="status">
      <span>{message}</span>
      <button type="button" onClick={onRetry}>
        Try again
      </button>
    </p>
  );
}
