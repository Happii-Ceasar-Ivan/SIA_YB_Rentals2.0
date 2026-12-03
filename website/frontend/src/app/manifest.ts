import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "YB Rental",
    short_name: "YB Rental",
    start_url: "/",
    display: "standalone",
    background_color: "#15181c",
    theme_color: "#15181c",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
