import type { NextConfig } from "next";

// Our own media bucket (Cloudflare R2). Its public address is read from MEDIA_PUBLIC_URL.
let mediaHost: string | null = null;
try {
  if (process.env.MEDIA_PUBLIC_URL) mediaHost = new URL(process.env.MEDIA_PUBLIC_URL).hostname;
} catch {
  console.warn("MEDIA_PUBLIC_URL is not a valid URL; media from the bucket will not be optimised.");
}

const nextConfig: NextConfig = {
  // The public (non-secret) media address, for client components. The keys are never exposed.
  env: {
    NEXT_PUBLIC_MEDIA_URL: process.env.MEDIA_PUBLIC_URL ?? "",
  },
  images: {
    remotePatterns: [
      // Old Cloudinary files, kept until the switch to R2 is confirmed.
      {
        protocol: "https",
        hostname: "res.cloudinary.com",
      },
      {
        protocol: "https",
        hostname: "images.unsplash.com",
      },
      ...(mediaHost ? [{ protocol: "https" as const, hostname: mediaHost }] : []),
    ],
    // The optimizer only makes the widths listed here: together they must cover ImageWidth in src/lib/images.ts.
    imageSizes: [200, 400],
    deviceSizes: [600, 800, 1200, 1600],
    qualities: [75],
    // Files in the bucket get a new name whenever they change, so a copy can be kept for a month.
    minimumCacheTTL: 60 * 60 * 24 * 30,
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(self \"https://checkout.razorpay.com\" \"https://api.razorpay.com\")" },
        ],
      },
    ];
  },
};

export default nextConfig;
