import type { Metadata, Viewport } from "next";

export const metadata: Metadata = {
  title: "DV Admin Panel",
  description: "Manage users, sessions and access for DV Entertainment Zone.",
  manifest: "/admin-manifest.webmanifest",
  applicationName: "DV Admin Panel",
  appleWebApp: {
    capable: true,
    title: "DV Admin",
    statusBarStyle: "black-translucent",
  },
  icons: {
    apple: "/icons/icon-192.png",
  },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  themeColor: "#050505",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
