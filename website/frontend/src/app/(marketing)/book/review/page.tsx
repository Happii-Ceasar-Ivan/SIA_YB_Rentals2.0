import type { Metadata } from "next";
import { ReviewScreen } from "@/components/booking/ReviewScreen";
import { parseVehicleId } from "@/components/booking/vehicle-query";
import { parseSearch } from "@/components/search/search-query";
import { firstParam } from "@/components/you/next-path";

export const metadata: Metadata = {
  title: "Review and reserve",
  robots: { index: false, follow: false },
};

type Params = { [key: string]: string | string[] | undefined };

// /book/review?vehicle&start&end&branch[&return_branch]: everything is in the URL,
// so a refresh keeps the step (the Idempotency-Key lives in sessionStorage).
export default async function ReviewPage({
  searchParams,
}: {
  searchParams: Promise<Params>;
}) {
  const sp = await searchParams;
  return (
    <ReviewScreen
      id={parseVehicleId(firstParam(sp.vehicle) ?? "")}
      query={parseSearch(sp)}
    />
  );
}
