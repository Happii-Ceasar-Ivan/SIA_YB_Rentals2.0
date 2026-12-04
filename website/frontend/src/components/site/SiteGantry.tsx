import Link from "next/link";
import { GantryNav } from "./GantryNav";
import "./site.css";

export function SiteGantry() {
  return (
    <header className="gantry on-dark">
      <Link href="/" className="gantry-brand">
        <b>YB</b> Rental
      </Link>
      <GantryNav />
      <noscript>
        <style>
          {
            "@media (max-width: 960px) { .gantry-menu { display: none !important; } .gantry-links { display: flex !important; flex-wrap: wrap; gap: 0 1rem; } }"
          }
        </style>
      </noscript>
    </header>
  );
}
