import "./policy.css";

// Page heading block shared by the four policy pages. `updated` is an ISO date
// written by hand in the page (not a server value).
export function PolicyHead({
  title,
  lead,
  updated,
}: {
  title: string;
  lead: string;
  updated?: { iso: string; text: string };
}) {
  return (
    <header className="policy-head">
      <h1>{title}</h1>
      <p>{lead}</p>
      {updated && (
        <p className="updated-plate">
          Last updated <time dateTime={updated.iso}>{updated.text}</time>
        </p>
      )}
    </header>
  );
}
