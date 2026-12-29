import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "@fontsource-variable/anek-latin";
import "./globals.css";

export const metadata: Metadata = { title: "Veyra", description: "Make your salary last all month. Veyra shows what is left and warns you before a budget runs out.", icons: { icon: "/icon.svg" }, robots: { index: false } };
export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#00a170" };
export default function Root({ children }: { children: ReactNode }) {
  return <html lang="en-IN"><body>{children}</body></html>;
}
