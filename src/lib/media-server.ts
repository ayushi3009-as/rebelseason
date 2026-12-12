// Server-only media helpers: provider switch, signed uploads and deletes for the R2 bucket.
// Never import this from a client component: it reads the R2 secret key.

import { randomBytes } from "node:crypto";
import { after } from "next/server";
import { S3Client, PutObjectCommand, DeleteObjectsCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { prisma } from "@/lib/db";
import { keyFromUrl, encodeMediaKey, mediaBase } from "@/lib/media";

export type MediaProvider = "r2" | "cloudinary";

/**
 * Where new uploads go. "cloudinary" rolls uploads back to the old path. When MEDIA_PROVIDER is not
 * set at all the store keeps its old behaviour, so a deployment without the new variables is unchanged.
 */
export function mediaProvider(): MediaProvider {
  return process.env.MEDIA_PROVIDER === "r2" ? "r2" : "cloudinary";
}

/** Names of the R2 variables that are missing (empty list = configured). */
export function missingMediaEnv(): string[] {
  const values: Record<string, string | undefined> = {
    MEDIA_R2_ACCOUNT_ID: process.env.MEDIA_R2_ACCOUNT_ID,
    MEDIA_R2_ACCESS_KEY_ID: process.env.MEDIA_R2_ACCESS_KEY_ID,
    MEDIA_R2_SECRET_ACCESS_KEY: process.env.MEDIA_R2_SECRET_ACCESS_KEY,
    MEDIA_R2_BUCKET: process.env.MEDIA_R2_BUCKET,
    MEDIA_PUBLIC_URL: process.env.MEDIA_PUBLIC_URL,
  };
  return Object.keys(values).filter((name) => !values[name]);
}

let client: S3Client | null = null;
function s3(): S3Client {
  const missing = missingMediaEnv();
  if (missing.length) throw new Error(`R2 media storage is not configured: missing ${missing.join(", ")}`);
  client ??= new S3Client({
    region: "auto",
    endpoint: `https://${process.env.MEDIA_R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: process.env.MEDIA_R2_ACCESS_KEY_ID!,
      secretAccessKey: process.env.MEDIA_R2_SECRET_ACCESS_KEY!,
    },
    // R2 does not support the SDK's newer default checksum headers on browser uploads.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  return client;
}

export const UPLOAD_CACHE_CONTROL = "public, max-age=31536000, immutable";

export const IMAGE_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/gif": "gif",
};
export const VIDEO_TYPES: Record<string, string> = {
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
};

/** Fixed list of places files may go. Never free text. */
export const UPLOAD_FOLDERS = ["products", "categories", "banners", "storefront", "blog"] as const;
export type UploadFolderName = (typeof UPLOAD_FOLDERS)[number];

export function maxUploadBytes(kind: "image" | "video"): number {
  const mb = Number(kind === "image" ? process.env.MEDIA_MAX_IMAGE_MB : process.env.MEDIA_MAX_VIDEO_MB);
  return (Number.isFinite(mb) && mb > 0 ? mb : kind === "image" ? 15 : 500) * 1024 * 1024;
}

/** `${folder}/${slugified-name}-${8 random hex}.${ext}`. A fresh name every time, so nothing is ever overwritten. */
export function buildMediaKey(folder: UploadFolderName, fileName: string, ext: string): string {
  const base = fileName.replace(/\.[^./\\]*$/, "");
  const slug =
    base
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "file";
  return `${folder}/${slug}-${randomBytes(4).toString("hex")}.${ext}`;
}

/** The public address of a key in our bucket. */
export function publicUrlForKey(key: string): string {
  return `${mediaBase()}/${encodeMediaKey(key)}`;
}

/** A short-lived (10 minutes) signed PUT link. The browser must send exactly these two headers. */
export async function presignUpload({ key, contentType }: { key: string; contentType: string }): Promise<string> {
  const command = new PutObjectCommand({
    Bucket: process.env.MEDIA_R2_BUCKET!,
    Key: key,
    ContentType: contentType,
    CacheControl: UPLOAD_CACHE_CONTROL,
  });
  return getSignedUrl(s3(), command, {
    expiresIn: 600,
    signableHeaders: new Set(["content-type", "cache-control"]),
  });
}

/** Deletes one key or many (in batches of 1,000). Throws on failure: callers that must not fail use scheduleMediaDelete. */
export async function deleteMedia(keys: string | string[]): Promise<void> {
  const list = (Array.isArray(keys) ? keys : [keys]).filter(Boolean);
  for (let i = 0; i < list.length; i += 1000) {
    const batch = list.slice(i, i + 1000);
    const res = await s3().send(
      new DeleteObjectsCommand({
        Bucket: process.env.MEDIA_R2_BUCKET!,
        Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
      })
    );
    if (res.Errors?.length) {
      throw new Error(`Could not delete ${res.Errors.length} file(s): ${res.Errors[0]?.Message ?? "unknown error"}`);
    }
  }
}

/** Is this exact URL still used by a product, category, testimonial, past order or storefront setting? */
async function isStillUsed(url: string): Promise<boolean> {
  const [products, categories, orderItems, testimonials, settings] = await Promise.all([
    prisma.product.count({ where: { images: { has: url } } }),
    prisma.category.count({ where: { image: url } }),
    // Past orders keep a snapshot of the product picture; deleting it would blank old order pages and invoices.
    prisma.orderItem.count({ where: { image: url } }),
    prisma.testimonial.count({ where: { image: url } }),
    prisma.setting.count({ where: { value: { contains: url } } }),
  ]);
  return products + categories + orderItems + testimonials + settings > 0;
}

/**
 * Removes files from the bucket when admin has removed or replaced them. Only touches OUR files
 * (never Cloudinary), and only when nothing else still points at them. Never throws.
 */
export async function deleteUnusedMedia(urls: Array<string | null | undefined>): Promise<void> {
  try {
    if (mediaProvider() !== "r2" || missingMediaEnv().length) return;
    const unique = [...new Set(urls.filter((u): u is string => !!u && !!keyFromUrl(u)))];
    const keys: string[] = [];
    for (const url of unique) {
      if (await isStillUsed(url)) continue;
      const key = keyFromUrl(url);
      if (key) keys.push(key);
    }
    if (keys.length) {
      await deleteMedia(keys);
      console.info(`[media] deleted ${keys.length} unused file(s) from the bucket`);
    }
  } catch (error) {
    console.error("[media] cleanup failed (admin action was not affected):", error);
  }
}

/** Fire-and-forget version for admin routes: runs after the response is sent and can never block or fail it. */
export function scheduleMediaDelete(urls: Array<string | null | undefined>): void {
  if (!urls.some(Boolean)) return;
  try {
    after(() => deleteUnusedMedia(urls));
  } catch {
    // after() only works inside a request; elsewhere just run it in the background.
    void deleteUnusedMedia(urls);
  }
}
