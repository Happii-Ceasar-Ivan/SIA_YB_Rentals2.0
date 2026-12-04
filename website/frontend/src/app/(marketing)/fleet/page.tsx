import type { Metadata } from "next";
import { FleetList } from "@/components/fleet/FleetList";
import "@/components/fleet/fleet.css";

export const metadata: Metadata = {
  title: "Fleet",
  description:
    "Three car classes for rent in Metro Manila: Economy Sedan, Family SUV and Premium Van, with the daily rate and the late-return rate posted for each.",
};

export default function FleetPage() {
  return (
    <>
      <header className="page-head">
        <h1>Our fleet: three classes</h1>
        <p>
          Pick the size that fits your trip. Every class has one daily rate, and
          a late return is charged by the started hour.
        </p>
      </header>
      <FleetList />
    </>
  );
}
