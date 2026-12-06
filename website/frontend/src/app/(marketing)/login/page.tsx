import type { Metadata } from "next";
import { LoginScreen } from "@/components/you/LoginScreen";
import { firstParam } from "@/components/you/next-path";

export const metadata: Metadata = {
  title: "Sign in",
  robots: { index: false, follow: false },
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  return <LoginScreen next={firstParam((await searchParams).next)} />;
}
