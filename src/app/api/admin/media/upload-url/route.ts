import { NextResponse } from "next/server";
import { getAdminSession } from "@/lib/auth";
import {
  IMAGE_TYPES,
  UPLOAD_CACHE_CONTROL,
  UPLOAD_FOLDERS,
  VIDEO_TYPES,
  buildMediaKey,
  maxUploadBytes,
  mediaProvider,
  missingMediaEnv,
  presignUpload,
  publicUrlForKey,
  type UploadFolderName,
} from "@/lib/media-server";

export const dynamic = "force-dynamic";

// Admin-only. Gives the browser a short-lived signed link so the file goes straight from the browser
// to the R2 bucket: Vercel functions only accept ~4.5 MB bodies, so files never pass through here.
//
// POST { fileName, contentType, size, folder }
//   -> { provider: "r2", uploadUrl, key, publicUrl, headers }
//   -> { provider: "cloudinary" } when MEDIA_PROVIDER rolls uploads back (the browser then uses the old path)
export async function POST(request: Request) {
  const session = await getAdminSession();
  if (!session.isLoggedIn || session.role !== "ADMIN") {
    return NextResponse.json({ error: "Unauthorized: Admin access required" }, { status: 401 });
  }

  if (mediaProvider() !== "r2") return NextResponse.json({ provider: "cloudinary" });

  const missing = missingMediaEnv();
  if (missing.length) {
    console.error(`[media] R2 is selected but not configured: missing ${missing.join(", ")}`);
    return NextResponse.json({ error: "Media storage is not configured. Please contact support." }, { status: 500 });
  }

  const body = await request.json().catch(() => null);
  const fileName = typeof body?.fileName === "string" ? body.fileName : "";
  const contentType = typeof body?.contentType === "string" ? body.contentType.toLowerCase() : "";
  const size = typeof body?.size === "number" ? body.size : NaN;
  const folder = body?.folder as UploadFolderName;

  if (!fileName || !Number.isFinite(size) || size <= 0) {
    return NextResponse.json({ error: "Invalid upload request" }, { status: 400 });
  }
  if (!UPLOAD_FOLDERS.includes(folder)) {
    return NextResponse.json({ error: "Invalid upload folder" }, { status: 400 });
  }

  const imageExt = IMAGE_TYPES[contentType];
  const videoExt = VIDEO_TYPES[contentType];
  if (!imageExt && !videoExt) {
    return NextResponse.json(
      { error: "Unsupported file type. Use JPG, PNG, WebP, AVIF or GIF images, or MP4, WebM or MOV videos." },
      { status: 400 }
    );
  }
  // Videos are only for the storefront reels, testimonials and banners, as before.
  if (videoExt && folder !== "storefront" && folder !== "banners") {
    return NextResponse.json({ error: "Videos can only be uploaded to the storefront" }, { status: 400 });
  }

  const limit = maxUploadBytes(videoExt ? "video" : "image");
  if (size > limit) {
    return NextResponse.json(
      { error: `File is too large (max ${Math.round(limit / 1024 / 1024)} MB for ${videoExt ? "videos" : "images"})` },
      { status: 400 }
    );
  }

  try {
    const key = buildMediaKey(folder, fileName, (imageExt || videoExt) as string);
    const uploadUrl = await presignUpload({ key, contentType });
    return NextResponse.json({
      provider: "r2",
      uploadUrl,
      key,
      publicUrl: publicUrlForKey(key),
      // The browser must send exactly these headers with the PUT.
      headers: { "Content-Type": contentType, "Cache-Control": UPLOAD_CACHE_CONTROL },
    });
  } catch (error) {
    console.error("[media] could not sign upload:", error);
    return NextResponse.json({ error: "Could not authorise the upload" }, { status: 500 });
  }
}
