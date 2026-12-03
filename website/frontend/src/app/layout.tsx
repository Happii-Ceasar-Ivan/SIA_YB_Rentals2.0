import type { Metadata } from "next";
import { Barlow_Condensed, Public_Sans } from "next/font/google";
import "./globals.css";

// Self-hosted at build time by next/font: no request to Google at run time.
const barlowCondensed = Barlow_Condensed({
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  variable: "--font-barlow-condensed",
});
const publicSans = Public_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-public-sans",
});
import { SwRegister } from "./sw-register";

export const metadata: Metadata = {
  title: "YB Rental",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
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
