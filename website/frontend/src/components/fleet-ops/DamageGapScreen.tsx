import "@/components/desk/desk.css";
import "./fleet-ops.css";

export function DamageGapScreen() {
  return (
    <div className="desk-page fo-page">
      <div className="desk-page-heading">
        <h1>Damage reports</h1>
      </div>
      <section aria-labelledby="fo-damage-gap" className="desk-section">
        <h2 id="fo-damage-gap">Not available yet.</h2>
        <p>
          Branch staff record damage when a car comes back. A list of those
          reports for fleet admins needs an API that this version of the
          contract does not have yet. Until then, damage stays on each
          rental&apos;s return record.
        </p>
      </section>
    </div>
  );
}
