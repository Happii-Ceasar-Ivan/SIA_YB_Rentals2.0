"use client";

import type { CSSProperties } from "react";
import "./site.css";

// A server-formatted number set one glyph per span. Unlit Amber until `lit`,
// then Sodium Amber left to right. Amber belongs on asphalt only.
// Pass text that is already formatted; this never computes anything.
export function LitNumeral({
  text,
  lit,
  size = "display",
}: {
  text: string;
  lit: boolean;
  size?: "display" | "board";
}) {
  // A placeholder (no digits) is decoration: callers announce "Loading rates".
  const placeholder = !lit && !/\d/.test(text);
  return (
    <span
      className={`lit-numeral lit-numeral-${size}${lit ? " is-lit" : ""}`}
      {...(placeholder
        ? { "aria-hidden": true }
        : { "aria-label": text, role: "img" })}
    >
      {Array.from(text).map((glyph, i) => (
        <span
          key={i}
          className="lit-glyph"
          aria-hidden="true"
          style={{ "--i": i } as CSSProperties}
        >
          {glyph}
        </span>
      ))}
    </span>
  );
}
