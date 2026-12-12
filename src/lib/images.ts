// How images and videos are delivered. Everything that turns a stored media URL into something a
// page can show goes through here.
//
// - Our own R2 files (MEDIA_PUBLIC_URL) have no on-the-fly resizing at the bucket. Photos are
//   resized by Next's built-in image optimizer (/_next/image), which makes cached WebP copies at the
//   few widths below, so visitors never download multi-MB originals.
// - Old Cloudinary URLs that have not been migrated yet keep using Cloudinary transformations
//   (that path stays until the switch is confirmed).

import { isOurMedia, keyFromUrl } from "@/lib/media";

// Keep in sync with images.deviceSizes / images.imageSizes in next.config.ts: the optimizer only
// accepts widths from that list.
export type ImageWidth = 200 | 400 | 600 | 800 | 1200 | 1600;

const UPLOAD_SEGMENT = /\/(image|video)\/upload\//;

function hasTransformation(url: string): boolean {
  const after = url.split(UPLOAD_SEGMENT)[2] ?? "";
  const firstPart = after.split("/")[0] ?? "";
  // A version segment (v123...) or a folder means no transformation is present.
  return /(^|,)(w|h|c|f|q)_/.test(firstPart);
}

/** Formats the optimizer cannot (or should not) touch: vectors and animations are served as stored. */
function skipsOptimizer(url: string): boolean {
  const key = keyFromUrl(url) ?? "";
  return /\.(svg|gif)$/i.test(key);
}

const IMAGE_QUALITY = 75; // must be listed in images.qualities in next.config.ts

/**
 * A URL for a plain <img>, CSS background-image or srcset entry, at (at most) the given width.
 * Safe to call with anything: unknown URLs come back unchanged.
 */
export function cldImage(url: string | null | undefined, width: ImageWidth): string {
  if (!url) return "";
  if (isOurMedia(url)) {
    if (skipsOptimizer(url)) return url;
    // encodeURIComponent keeps the whole address in one parameter; ' is escaped for CSS url('...').
    const encoded = encodeURIComponent(url).replace(/'/g, "%27");
    return `/_next/image?url=${encoded}&w=${width}&q=${IMAGE_QUALITY}`;
  }
  if (!url.includes("res.cloudinary.com") || !url.includes("/image/upload/") || hasTransformation(url)) return url;
  return url.replace("/image/upload/", `/image/upload/f_auto,q_auto,c_limit,w_${width}/`);
}

/**
 * The value for the `src` of a next/image <Image> component, which runs its own optimizer: our files
 * go in as they are, old Cloudinary files keep their small transformed copy.
 */
export function imageSource(url: string | null | undefined, width: ImageWidth = 200): string {
  if (!url) return "";
  return isOurMedia(url) ? url : cldImage(url, width);
}

/** A full public address (for Open Graph tags, JSON-LD and e-mails) — never a relative /_next/image path. */
export function cldImageAbsolute(url: string | null | undefined, width: ImageWidth): string {
  if (!url) return "";
  return isOurMedia(url) ? url : cldImage(url, width);
}

/**
 * `srcset` so each device downloads the smallest width that still looks sharp. Undefined when the URL
 * has no resized versions (then the plain `src` is used).
 */
export function cldSrcSet(url: string | null | undefined, widths: ImageWidth[]): string | undefined {
  if (!url) return undefined;
  const sets = widths.map((w) => ({ w, src: cldImage(url, w) }));
  if (sets.every((s) => s.src === url)) return undefined;
  return sets.map((s) => `${s.src} ${s.w}w`).join(", ");
}

// Reels and testimonials are shown in tiles at most ~260px wide, and they always play muted, so for
// Cloudinary a small, audio-free rendition is all that is ever needed. Our own videos are served as
// stored (no video transformations at the bucket).
export function cldVideo(url: string): string {
  if (isOurMedia(url)) return url;
  if (!url.includes("res.cloudinary.com") || !url.includes("/video/upload/") || hasTransformation(url)) return url;
  return url.replace("/video/upload/", "/video/upload/q_auto:eco,vc_auto,ac_none,c_limit,w_540/");
}

/** A still frame to show before a video plays. Only Cloudinary can make one; for our videos it is "". */
export function cldVideoPoster(url: string): string {
  if (isOurMedia(url)) return "";
  const poster = url.replace(/\.(mp4|webm|ogg|mov)$/i, ".jpg");
  if (!poster.includes("res.cloudinary.com") || !poster.includes("/video/upload/") || hasTransformation(poster)) return poster;
  return poster.replace("/video/upload/", "/video/upload/so_0,f_auto,q_auto,c_limit,w_480/");
}

/** For our own videos: `#t=0.1` makes the browser show the first frame instead of a black box. */
export function videoFrameSrc(url: string): string {
  return isOurMedia(url) && !url.includes("#") ? `${url}#t=0.1` : url;
}

export function isVideoUrl(url: string): boolean {
  return /\.(mp4|webm|ogg|mov)$/i.test(url.split(/[?#]/)[0]) || url.includes("/video/upload/");
}
