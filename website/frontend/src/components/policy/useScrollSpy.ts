"use client";

import { useEffect, useState } from "react";

// Which section is "current": the last one whose top has passed 35% of the
// viewport height. An IntersectionObserver wakes it up, so nothing runs on
// every scroll frame. The footer is watched too, so the callback also fires
// as the page reaches its end, where the last section becomes current.
export function useScrollSpy(ids: readonly string[]): string {
  const [active, setActive] = useState(ids[0] ?? "");
  const key = ids.join("|");

  useEffect(() => {
    const list = key.split("|");
    const els = list
      .map((id) => document.getElementById(id))
      .filter((el): el is HTMLElement => el !== null);
    if (els.length === 0 || !("IntersectionObserver" in window)) return;

    const pick = () => {
      const line = window.innerHeight * 0.35;
      let current = els[0].id;
      for (const el of els) {
        if (el.getBoundingClientRect().top <= line) current = el.id;
      }
      const atEnd =
        window.innerHeight + window.scrollY >=
        document.documentElement.scrollHeight - 4;
      if (atEnd) current = els[els.length - 1].id;
      setActive(current);
    };

    const io = new IntersectionObserver(pick, {
      threshold: [0, 0.1, 0.25, 0.5, 0.75, 1],
    });
    els.forEach((el) => io.observe(el));
    const footer = document.querySelector(".site-footer");
    if (footer) io.observe(footer);
    return () => io.disconnect();
  }, [key]);

  return active;
}
