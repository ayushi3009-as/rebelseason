import type { Metadata } from "next";
import { preconnect } from "react-dom";
import { Playfair_Display, Inter } from "next/font/google";
import "./globals.css";
import { mediaBase } from "@/lib/media";

const playfair = Playfair_Display({
  variable: "--font-heading",
  subsets: ["latin"],
});

const inter = Inter({
  variable: "--font-body",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: {
    template: "%s | Rebel Season",
    default: "Rebel Season | Premium Fashion",
  },
  description: "Official digital storefront for Rebel Season.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Videos stream straight from the media bucket (photos come through /_next/image), so open that connection early.
  const media = mediaBase();
  if (media) preconnect(media);

  return (
    <html lang="en" className={`${playfair.variable} ${inter.variable} antialiased`}>
      <body className="min-h-screen flex flex-col bg-[#FDF0F4]">{children}</body>
    </html>
  );
}
