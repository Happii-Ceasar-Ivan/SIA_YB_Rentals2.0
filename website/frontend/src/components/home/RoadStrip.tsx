import Link from "next/link";
import { Car } from "@/components/site/Car";
import { CLASS_NAME, CLASS_ORDER } from "./classes";

// The dealt moment: the cars drive in once as the strip scrolls into view
// (CSS only, see home.css). Static and fully visible otherwise.
export function RoadStrip() {
  return (
    <section className="hm-strip on-dark" aria-label="The fleet">
      <div className="hm-lane">
        {CLASS_ORDER.map((cls) => (
          <figure key={cls}>
            <Car vehicleClass={cls} />
            <figcaption>{CLASS_NAME[cls]}</figcaption>
          </figure>
        ))}
      </div>
      <div className="hm-tarmac" aria-hidden="true" />
      <p className="hm-strip-cta">
        <Link href="/fleet" className="hm-strip-link">
          See the fleet
        </Link>
      </p>
    </section>
  );
}
