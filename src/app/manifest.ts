import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "NEDVIXCRM",
    short_name: "NEDVIXCRM",
    description: "Smart CRM & Business Automation Platform",
    start_url: "/",
    display: "standalone",
    background_color: "#FFFFFF",
    theme_color: "#F59E0B",
    icons: [
      {
        src: "/nedvix.jpeg",
        sizes: "any",
        type: "image/jpeg",
      },
    ],
  };
}
