"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { FaqGroup } from "./faq-data";
import "./policy.css";

// Lower case, one apostrophe, and the American spelling folded to ours.
function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/license/g, "licence");
}

// `texts` maps each item id to its plain question-and-answer text (built on
// the server, where the answers are still ordinary React elements).
export function FaqBrowser({
  groups,
  texts,
}: {
  groups: FaqGroup[];
  texts: Record<string, string>;
}) {
  const [query, setQuery] = useState("");
  const [cat, setCat] = useState("all");
  const root = useRef<HTMLDivElement>(null);
  const tools = useRef<HTMLDivElement>(null);
  const searchId = useId();

  const index = useMemo(
    () => new Map(Object.entries(texts).map(([id, text]) => [id, norm(text)])),
    [texts],
  );

  const terms = norm(query).split(/\s+/).filter(Boolean);
  const matches = (groupId: string, itemId: string) =>
    (cat === "all" || cat === groupId) &&
    terms.every((t) => index.get(itemId)?.includes(t));

  const total = groups.reduce((n, g) => n + g.items.length, 0);
  const shown = groups.reduce(
    (n, g) => n + g.items.filter((i) => matches(g.id, i.id)).length,
    0,
  );
  const filtering = terms.length > 0 || cat !== "all";

  // The filter row needs JS; until the page is live it stays invisible.
  useEffect(() => {
    tools.current?.setAttribute("data-ready", "");
  }, []);

  // /faq#<id> opens that answer and scrolls to it.
  useEffect(() => {
    const openHash = () => {
      const id = decodeURIComponent(window.location.hash.slice(1));
      if (!id) return;
      const el = document.getElementById(id);
      if (!el || !root.current?.contains(el)) return;
      if (el instanceof HTMLDetailsElement) {
        el.hidden = false;
        el.open = true;
        el.scrollIntoView?.({ block: "start" });
      }
    };
    openHash();
    window.addEventListener("hashchange", openHash);
    return () => window.removeEventListener("hashchange", openHash);
  }, []);

  const setAll = (open: boolean) => {
    root.current
      ?.querySelectorAll<HTMLDetailsElement>("details.faq-item:not([hidden])")
      .forEach((d) => {
        d.open = open;
      });
  };

  const clear = () => {
    setQuery("");
    setCat("all");
  };

  return (
    <div ref={root}>
      <div className="faq-tools bolted" ref={tools}>
        <div className="faq-search">
          <label htmlFor={searchId}>Search questions</label>
          <input
            id={searchId}
            type="search"
            value={query}
            autoComplete="off"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setQuery("");
            }}
          />
        </div>
        <div className="faq-filters">
          <ul className="faq-cats" aria-label="Filter by topic">
            {[{ id: "all", title: "All", n: total }]
              .concat(
                groups.map((g) => ({
                  id: g.id,
                  title: g.title,
                  n: g.items.length,
                })),
              )
              .map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    className="faq-cat"
                    aria-pressed={cat === c.id}
                    onClick={() => setCat(c.id)}
                  >
                    {c.title} <span>{c.n}</span>
                  </button>
                </li>
              ))}
          </ul>
          <div className="faq-all">
            <button type="button" onClick={() => setAll(true)}>
              Open all
            </button>
            <button type="button" onClick={() => setAll(false)}>
              Close all
            </button>
          </div>
        </div>
        <p className="faq-live" role="status">
          {filtering
            ? `Showing ${shown} of ${total} questions`
            : `${total} questions`}
        </p>
      </div>
      <noscript>
        <style>{".faq-tools{display:none}"}</style>
      </noscript>

      {shown === 0 && (
        <div className="faq-empty">
          <h2>No questions match</h2>
          <p>
            Try fewer or different words, or see the{" "}
            <Link href="/branches">branches page</Link>.
          </p>
          <button type="button" className="faq-clear" onClick={clear}>
            Clear search
          </button>
        </div>
      )}

      {groups.map((g, gi) => {
        const n = g.items.filter((i) => matches(g.id, i.id)).length;
        return (
          <section
            key={g.id}
            id={g.id}
            className="faq-block"
            aria-labelledby={`${g.id}-h`}
            hidden={n === 0}
          >
            <header className="faq-sign bolted">
              <span className="sign-no" aria-hidden="true">
                {String(gi + 1).padStart(2, "0")}
              </span>
              <h2 id={`${g.id}-h`}>{g.title}</h2>
              <p>
                {n} {n === 1 ? "question" : "questions"}
              </p>
            </header>
            <div className="faq-group">
              {g.items.map((item) => (
                <details
                  key={item.id}
                  id={item.id}
                  className="faq-item"
                  hidden={!matches(g.id, item.id)}
                >
                  <summary>{item.q}</summary>
                  <div className="faq-answer">
                    {item.a}
                    <a className="faq-anchor" href={`#${item.id}`}>
                      Link to this answer
                    </a>
                  </div>
                </details>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
