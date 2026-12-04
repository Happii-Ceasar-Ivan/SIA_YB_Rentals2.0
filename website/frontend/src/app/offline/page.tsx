import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Offline",
  robots: { index: false },
};

// FR-WEB-006: the page the service worker shows when a page cannot load.
// Static and self-styled (the site's CSS may not be cached), no data, no script.
// Token fallbacks repeat DESIGN.md values so it still looks right with no CSS file.
const css = `
.offline{min-height:100vh;display:grid;place-items:center;padding:48px 16px;
  background:var(--asphalt,#15181c);color:var(--on-dark,#f4f4f1);
  font-family:var(--font-body,system-ui,sans-serif)}
.offline-card{max-width:34rem;border-top:4px solid var(--sodium-amber,#ffb000);
  background:var(--asphalt-panel,#22262b);border-radius:var(--r-panel,6px);padding:32px}
.offline-mark{font-family:var(--font-sign,"Arial Narrow",sans-serif);font-weight:700;
  text-transform:uppercase;letter-spacing:.04em;margin:0 0 16px}
.offline-mark b{background:var(--sodium-amber,#ffb000);color:var(--asphalt,#15181c);
  border-radius:var(--r-tag,3px);padding:0 6px;margin-right:6px}
.offline h1{font-family:var(--font-sign,"Arial Narrow",sans-serif);font-weight:700;
  font-size:var(--type-headline-size,2.4rem);line-height:1.05;margin:0 0 12px;
  text-transform:uppercase}
.offline p{color:var(--on-dark-muted,#b9bfc6);line-height:1.55;margin:0 0 24px}
.offline a{display:inline-flex;align-items:center;min-height:44px;padding:0 20px;
  border-radius:var(--r-control,4px);background:var(--signal-red,#d7261e);color:#fff;
  font-family:var(--font-sign,"Arial Narrow",sans-serif);font-weight:600;
  text-transform:uppercase;letter-spacing:.04em;text-decoration:none}
.offline a:focus-visible{outline:3px solid var(--sodium-amber,#ffb000);outline-offset:3px}
`;

export default function OfflinePage() {
  return (
    <main className="offline">
      <style>{css}</style>
      <div className="offline-card">
        <p className="offline-mark">
          <b>YB</b>Rental
        </p>
        <h1>You are offline</h1>
        <p>
          Rates, branches and bookings come live from YB Rental, so this page
          needs a connection. Check your signal or Wi-Fi, then try again.
        </p>
        {/* A full page load on purpose: client-side navigation would need the network too. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/">Try again</a>
      </div>
    </main>
  );
}
