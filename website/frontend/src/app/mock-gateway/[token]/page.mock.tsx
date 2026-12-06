import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { useMocks } from "@/config";
import { MockGateway } from "@/components/booking/MockGateway";

export const metadata: Metadata = {
  title: "Test checkout",
  robots: { index: false, follow: false },
};

// TEST gateway page for mock builds (stands in for services/mock_gateway). The ".mock.tsx"
// page extension is only enabled when mocks are on (next.config.ts), so a real build
// (NEXT_PUBLIC_USE_MOCKS=false) has no such route at all; notFound() is a second guard.
export default async function MockGatewayPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  if (!useMocks) notFound();
  const { token } = await params;
  return <MockGateway token={token} />;
}
