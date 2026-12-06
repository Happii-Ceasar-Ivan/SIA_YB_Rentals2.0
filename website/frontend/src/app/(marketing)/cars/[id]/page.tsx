import type { Metadata } from "next";
import { VehicleScreen } from "@/components/booking/VehicleScreen";
import { parseVehicleId } from "@/components/booking/vehicle-query";
import { parseSearch } from "@/components/search/search-query";

export const metadata: Metadata = {
  title: "Your car",
  robots: { index: false, follow: false },
};

type Params = { [key: string]: string | string[] | undefined };

export default async function CarPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Params>;
}) {
  const { id } = await params;
  return (
    <VehicleScreen
      id={parseVehicleId(id)}
      query={parseSearch(await searchParams)}
    />
  );
}
