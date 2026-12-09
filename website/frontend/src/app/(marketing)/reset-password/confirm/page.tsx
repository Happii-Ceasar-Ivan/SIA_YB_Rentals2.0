import type { Metadata } from "next";
import { Suspense } from "react";
import { PasswordResetConfirmScreen } from "@/components/you/PasswordResetScreens";

export const metadata: Metadata = {
  title: "Choose a new password",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};
export default function ConfirmResetPasswordPage() {
  return (
    <Suspense fallback={<p role="status">Opening your reset link…</p>}>
      <PasswordResetConfirmScreen />
    </Suspense>
  );
}
