import type { VehicleClass } from "@/api";
import { CLASS_NAME } from "@/components/home/classes";
import "./site.css";

const SYMBOL: Record<VehicleClass, string> = {
  ECONOMY_SEDAN: "#car-sedan",
  FAMILY_SUV: "#car-suv",
  PREMIUM_VAN: "#car-van",
};

// Needs <CarSprite/> on the page. "dark" for asphalt surfaces, "light" for
// light surfaces (white body, Ink outline).
export function Car({
  vehicleClass,
  tone = "dark",
  className,
}: {
  vehicleClass: VehicleClass;
  tone?: "dark" | "light";
  className?: string;
}) {
  const classes = ["car", tone === "light" ? "on-light" : "", className ?? ""]
    .filter(Boolean)
    .join(" ");
  return (
    <svg
      className={classes}
      viewBox="0 0 122 46"
      role="img"
      aria-label={CLASS_NAME[vehicleClass]}
    >
      <use href={SYMBOL[vehicleClass]} />
    </svg>
  );
}
