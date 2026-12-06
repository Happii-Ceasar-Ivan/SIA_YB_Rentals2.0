import type { Metadata } from "next";
import { LicenceScreen } from "@/components/you/LicenceScreen";
import { firstParam } from "@/components/you/next-path";

export const metadata: Metadata = {
  title: "Your licence",
  robots: { index: false, follow: false },
};

export default async function LicencePage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  return <LicenceScreen next={firstParam((await searchParams).next)} />;
}
