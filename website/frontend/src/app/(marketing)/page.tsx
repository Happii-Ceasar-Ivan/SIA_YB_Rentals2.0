import type { Metadata } from "next";
import { HomeHero } from "@/components/home/HomeHero";
import { RoadStrip } from "@/components/home/RoadStrip";
import "./home.css";

export const metadata: Metadata = {
  title: "Car rental in Quezon City, Makati and NAIA",
  description:
    "Rent a sedan, family SUV or van by the day at three Metro Manila branches. Daily rates and late-return charges are posted on the board, set by the server.",
};

export default function Home() {
  return (
    <>
      <HomeHero />
      <RoadStrip />
    </>
  );
}
