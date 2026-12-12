// The one place that knows where store media lives (Cloudflare R2 behind MEDIA_PUBLIC_URL, or the
// old Cloudinary URLs that have not been migrated yet). Safe to import from client and server code:
// no secrets and no server-only imports here. Server-only helpers (signing, deleting) are in
// media-server.ts.
//
// If a media Worker is added later, only this file and media-server.ts need to change.

/** Public base URL of the media bucket, without a trailing slash. "" when not configured. */
export function mediaBase(): string {
  // NEXT_PUBLIC_MEDIA_URL is filled from MEDIA_PUBLIC_URL by next.config.ts, so the browser gets
  // the (non-secret) public address without a second variable to maintain.
  const raw = process.env.NEXT_PUBLIC_MEDIA_URL || process.env.MEDIA_PUBLIC_URL || "";
  return raw.replace(/\/+$/, "");
}

/** Encode each path segment; "/" stays. Also encodes ' so the result is safe inside CSS url('...'). */
export function encodeMediaKey(key: string): string {
  return key
    .split("/")
    .map((segment) => encodeURIComponent(segment).replace(/'/g, "%27"))
    .join("/");
}

export function isCloudinaryUrl(url: string | null | undefined): boolean {
  return !!url && url.includes("res.cloudinary.com/");
}

/** True when the URL points into our own media bucket. */
export function isOurMedia(url: string | null | undefined): boolean {
  const base = mediaBase();
  return !!url && !!base && url.startsWith(base + "/");
}

/**
 * Turns a stored value into a public URL.
 * - a bare path ("products/red-shirt-a1b2c3d4.jpg") becomes MEDIA_PUBLIC_URL + the encoded path;
 * - a full URL (ours, or an old Cloudinary one that has not been migrated yet) is returned unchanged.
 */
export function mediaUrl(pathOrUrl: string | null | undefined): string {
  if (!pathOrUrl) return "";
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  const base = mediaBase();
  if (!base) return pathOrUrl;
  return `${base}/${encodeMediaKey(pathOrUrl.replace(/^\/+/, ""))}`;
}

/** The bucket key of one of our URLs (the reverse of mediaUrl), or null for anything else. */
export function keyFromUrl(url: string | null | undefined): string | null {
  if (!isOurMedia(url)) return null;
  const rest = (url as string).slice(mediaBase().length + 1).split(/[?#]/)[0];
  if (!rest) return null;
  try {
    return rest
      .split("/")
      .map((segment) => decodeURIComponent(segment))
      .join("/");
  } catch {
    return null;
  }
}
