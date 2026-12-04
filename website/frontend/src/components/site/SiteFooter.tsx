import Link from "next/link";
import { PHOTO_CREDITS } from "@/content/photo-credits";
import { NAV_LINKS } from "./nav-links";
import "./site.css";

export function SiteFooter() {
  return (
    <footer className="site-footer on-dark">
      <div className="site-footer-inner">
        <Link href="/" className="gantry-brand">
          <b>YB</b> Rental
        </Link>
        <nav aria-label="Footer">
          <ul>
            {[
              ...NAV_LINKS,
              { href: "/privacy", label: "Privacy" },
              { href: "/terms", label: "Terms" },
            ].map(({ href, label }) => (
              <li key={href}>
                <Link href={href}>{label}</Link>
              </li>
            ))}
          </ul>
        </nav>
        <p>
          Plates, rates and branch details on this site are sample data for a
          student project.
        </p>
        {PHOTO_CREDITS.length > 0 && (
          <section aria-labelledby="photo-credits">
            <h2 id="photo-credits">Photo credits</h2>
            <ul>
              {PHOTO_CREDITS.map((c) => (
                <li key={c.sourceUrl}>
                  {c.subject}: <a href={c.sourceUrl}>photo</a> by {c.author},{" "}
                  <a href={c.licenceUrl}>{c.licence}</a>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </footer>
  );
}
