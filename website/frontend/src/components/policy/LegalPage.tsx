import type { ReactNode } from "react";
import { PolicyHead } from "./PolicyHead";
import { SectionNav } from "./SectionNav";
import { SignPanel } from "./SignPanel";
import "./policy.css";

export type LegalSection = { id: string; title: string; body: ReactNode };

// Shared layout of the privacy notice and the rental terms: heading with a
// "last updated" plate, an "At a glance" panel, then a sticky table of
// contents beside numbered sign panels.
export function LegalPage({
  title,
  lead,
  updated,
  glance,
  sections,
}: {
  title: string;
  lead: string;
  updated: { iso: string; text: string };
  glance: ReactNode[];
  sections: LegalSection[];
}) {
  return (
    <div className="policy-page legal-page policy-wrap policy-end">
      <PolicyHead title={title} lead={lead} updated={updated} />

      <section className="glance on-dark" aria-labelledby="glance-h">
        <h2 id="glance-h">At a glance</h2>
        <ol>
          {glance.map((line, i) => (
            <li key={i}>
              <span className="glance-no" aria-hidden="true">
                {String(i + 1).padStart(2, "0")}
              </span>
              <span>{line}</span>
            </li>
          ))}
        </ol>
      </section>

      <div className="policy-layout">
        <SectionNav
          variant="toc"
          items={sections.map((s) => ({ id: s.id, label: s.title }))}
        />
        <div className="policy-main">
          {sections.map((s, i) => (
            <SignPanel
              key={s.id}
              id={s.id}
              no={String(i + 1).padStart(2, "0")}
              title={s.title}
            >
              {s.body}
            </SignPanel>
          ))}
        </div>
      </div>
    </div>
  );
}
