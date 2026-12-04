import type { Metadata } from "next";
import Link from "next/link";
import { branchLabel } from "@/components/site/branch-labels";
import "../home.css";

export const metadata: Metadata = {
  title: "Search",
  robots: { index: false, follow: false },
};

type Params = { [key: string]: string | string[] | undefined };

const first = (v: string | string[] | undefined) =>
  (Array.isArray(v) ? v[0] : v) ?? "";

const whenFmt = new Intl.DateTimeFormat("en-PH", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
  timeZone: "UTC",
});

// Display only. The form value is Manila local time ("YYYY-MM-DDTHH:mm"), so
// it is read as-is and not shifted. If it does not parse, show it as sent.
function formatWhen(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return value;
  const d = new Date(`${value}:00Z`);
  if (Number.isNaN(d.getTime())) return value;
  const part = Object.fromEntries(
    whenFmt.formatToParts(d).map((p) => [p.type, p.value]),
  );
  const month = part.month.replace(/\.$/, "").replace("Sept", "Sep");
  return `${part.day} ${month} ${part.year}, ${part.hour}:${part.minute} ${part.dayPeriod.toLowerCase()}`;
}

// F2 builds the real search. For now this echoes what the home form sent.
export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<Params>;
}) {
  const p = await searchParams;
  const branch = first(p.branch);
  const returnBranch = first(p.return_branch);
  const start = first(p.start);
  const end = first(p.end);
  return (
    <div className="hm-page">
      <h1>Search</h1>
      <p>Live search opens in the next release. Your choices so far:</p>
      <dl className="hm-echo">
        <dt>Pick-up branch</dt>
        <dd>{branch ? branchLabel(branch) : "Not chosen"}</dd>
        <dt>Return branch</dt>
        <dd>{returnBranch ? branchLabel(returnBranch) : "Same branch"}</dd>
        <dt>Pick-up date and time</dt>
        <dd>{start ? formatWhen(start) : "Not chosen"}</dd>
        <dt>Return date and time</dt>
        <dd>{end ? formatWhen(end) : "Not chosen"}</dd>
      </dl>
      <Link href="/#search" className="hm-back">
        Back to the home search
      </Link>
    </div>
  );
}
