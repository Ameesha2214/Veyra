import type { MetadataRoute } from "next";
export default (): MetadataRoute.Manifest => ({
  name: "Veyra", short_name: "Veyra", start_url: "/", display: "standalone", background_color: "#effaf5", theme_color: "#00a170",
  icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }],
});
