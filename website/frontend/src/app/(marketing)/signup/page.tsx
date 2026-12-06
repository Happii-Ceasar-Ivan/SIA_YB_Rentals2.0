import type { Metadata } from "next";
import { SignupScreen } from "@/components/you/SignupScreen";
import { firstParam } from "@/components/you/next-path";

export const metadata: Metadata = {
  title: "Create an account",
  robots: { index: false, follow: false },
};

export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  return <SignupScreen next={firstParam((await searchParams).next)} />;
}
