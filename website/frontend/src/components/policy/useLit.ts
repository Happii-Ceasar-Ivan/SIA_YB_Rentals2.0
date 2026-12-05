"use client";

import { useEffect, useState } from "react";

// True one frame after `ready`, so numerals that were already in the page
// as unlit glyphs animate to lit instead of appearing lit.
export function useLit(ready: boolean): boolean {
  const [lit, setLit] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setLit(ready));
    return () => cancelAnimationFrame(id);
  }, [ready]);
  return lit;
}
