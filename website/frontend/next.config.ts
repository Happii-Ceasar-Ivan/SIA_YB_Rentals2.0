import type { NextConfig } from "next";

// Mock-only routes are named page.mock.tsx (the TEST gateway page): they exist only when
// mocks are on, so a real build (NEXT_PUBLIC_USE_MOCKS=false) has no such route or chunk.
const useMocks = process.env.NEXT_PUBLIC_USE_MOCKS !== "false";

const nextConfig: NextConfig = {
  pageExtensions: useMocks
    ? ["mock.tsx", "tsx", "ts", "jsx", "js"]
    : ["tsx", "ts", "jsx", "js"],
  async rewrites() {
    const origin = process.env.API_ORIGIN ?? "http://localhost:8080";
    return [
      { source: "/api/v1/:path*", destination: `${origin}/api/v1/:path*` },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};

export default nextConfig;
