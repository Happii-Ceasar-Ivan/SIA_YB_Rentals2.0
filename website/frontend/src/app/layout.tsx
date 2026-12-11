import type { Metadata } from "next";
import localFont from "next/font/local";
import { connection } from "next/server";
import "./globals.css";
import { SwRegister } from "./sw-register";

// Self-hosted woff2 files in src/fonts (SIL OFL, see OFL.txt): no request to
// Google at build or run time.
const barlowCondensed = localFont({
  src: [
    {
      path: "../fonts/barlow-condensed-latin-500-normal.woff2",
      weight: "500",
      style: "normal",
    },
    {
      path: "../fonts/barlow-condensed-latin-600-normal.woff2",
      weight: "600",
      style: "normal",
    },
    {
      path: "../fonts/barlow-condensed-latin-700-normal.woff2",
      weight: "700",
      style: "normal",
    },
  ],
  display: "swap",
  variable: "--font-barlow-condensed",
});
const publicSans = localFont({
  src: [
    {
      path: "../fonts/public-sans-latin-400-normal.woff2",
      weight: "400",
      style: "normal",
    },
    {
      path: "../fonts/public-sans-latin-500-normal.woff2",
      weight: "500",
      style: "normal",
    },
    {
      path: "../fonts/public-sans-latin-600-normal.woff2",
      weight: "600",
      style: "normal",
    },
  ],
  display: "swap",
  variable: "--font-public-sans",
});

export const metadata: Metadata = {
  title: { default: "YB Rental", template: "%s · YB Rental" },
  description:
    "Cars by the day at three Metro Manila branches, with rates posted like a roadside price pylon.",
  // Placeholder PWA icon (F0); stops the browser asking for /favicon.ico.
  icons: { icon: "/icons/icon-192.png" },
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  await connection(); // render per request so the CSP nonce is fresh
  return (
    <html
      lang="en"
      className={`${barlowCondensed.variable} ${publicSans.variable}`}
    >
      <body>
        {children}
        <SwRegister />
      </body>
    </html>
  );
}
