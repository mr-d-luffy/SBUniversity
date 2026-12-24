import type { Metadata, Viewport } from "next";
import { ClerkProvider } from "@clerk/nextjs";
import { headers } from "next/headers";
import { getSiteUrl } from "@/lib/site-url";
import "./globals.css";

export const dynamic = "force-dynamic";

const siteUrl = getSiteUrl();
const metadataBaseUrl = siteUrl ?? "http://localhost:3000";
const siteName = "SiliconBrains University";
const siteDescription = "Manage courses, timed online exams, assignment workflows and student progress in one learning platform for students, teachers and academic teams.";

export const metadata: Metadata = {
  metadataBase: new URL(metadataBaseUrl),
  title: { default: "Online Learning Platform & Exams | SiliconBrains University", template: "%s | SiliconBrains University" },
  description: siteDescription,
  applicationName: siteName,
  keywords: ["SiliconBrains University", "online learning platform", "online exam management", "student progress tracking", "course management system", "academic learning portal"],
  openGraph: {
    type: "website",
    locale: "en_US",
    siteName,
    title: "Online Learning Platform & Exams | SiliconBrains University",
    description: siteDescription,
    images: [{ url: "/opengraph-image", width: 1200, height: 630, alt: "SiliconBrains University online learning and exams" }],
    ...(siteUrl ? { url: siteUrl } : {}),
  },
  twitter: {
    card: "summary_large_image",
    title: "Online Learning Platform & Exams | SiliconBrains University",
    description: siteDescription,
    images: ["/opengraph-image"],
  },
  robots: { index: true, follow: true, googleBot: { index: true, follow: true, "max-image-preview": "large", "max-snippet": -1, "max-video-preview": -1 } },
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#FDF6EE" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const body = (
    <html lang="en">
      <head>
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({
          "@context": "https://schema.org",
          "@type": "WebSite",
          name: "SiliconBrains University",
          alternateName: "SiliconBrains",
          ...(siteUrl ? { url: siteUrl } : {}),
          description: siteDescription,
          inLanguage: "en",
        }) }} />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        {/* eslint-disable-next-line @next/next/no-page-custom-font -- The App Router root layout loads this stylesheet on every route. */}
        <link
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Poppins:wght@600;700&family=JetBrains+Mono:wght@400;500&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>{children}</body>
    </html>
  );
  return process.env.NEXT_PUBLIC_DEMO_MODE === "true"
    ? body
    : <ClerkProvider dynamic nonce={nonce}>{body}</ClerkProvider>;
}
