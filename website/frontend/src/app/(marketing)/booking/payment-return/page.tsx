import type { Metadata } from "next";
import { PaymentReturn } from "@/components/booking/PaymentReturn";
import { parseReturnQuery } from "@/components/booking/payment-outcome";

export const metadata: Metadata = {
  title: "Payment",
  robots: { index: false, follow: false },
};

type Params = { [key: string]: string | string[] | undefined };

// The payment gateway redirects here (303) with ?invoice&reservation&status. The URL is
// the only input; the screen asks the server what actually happened.
export default async function PaymentReturnPage({
  searchParams,
}: {
  searchParams: Promise<Params>;
}) {
  return <PaymentReturn query={parseReturnQuery(await searchParams)} />;
}
