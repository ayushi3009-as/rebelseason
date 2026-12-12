/**
 * Copies Cloudinary files that are in the database but NOT in scripts/media-map.csv (listed in
 * scripts/media-unmapped.csv by migrate-media-urls.js) into the R2 bucket, and adds them to the map.
 * Use it for photos uploaded to Cloudinary after the dashboard's "Copy from Cloudinary" was run.
 *
 *   node scripts/sync-unmapped-to-r2.js            show what would be copied
 *   node scripts/sync-unmapped-to-r2.js --apply    copy them
 *
 * Files go to the same path the dashboard uses (public_id + extension, at the bucket root). Nothing
 * existing is overwritten, and nothing is deleted anywhere.
 */
const fs = require("fs");
const path = require("path");
try {
  process.loadEnvFile(path.join(__dirname, "../.env"));
} catch {
  /* use variables already in the environment */
}
const { S3Client, PutObjectCommand, HeadObjectCommand } = require("@aws-sdk/client-s3");

const APPLY = process.argv.includes("--apply");
const MAP_FILE = path.join(__dirname, "media-map.csv");
const UNMAPPED_FILE = path.join(__dirname, "media-unmapped.csv");
const BASE = (process.env.MEDIA_PUBLIC_URL || "").replace(/\/+$/, "");
const TYPES = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", avif: "image/avif", gif: "image/gif", mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime" };

for (const name of ["MEDIA_R2_ACCOUNT_ID", "MEDIA_R2_ACCESS_KEY_ID", "MEDIA_R2_SECRET_ACCESS_KEY", "MEDIA_R2_BUCKET", "MEDIA_PUBLIC_URL"]) {
  if (!process.env[name]) {
    console.error(`Missing ${name} in .env`);
    process.exit(1);
  }
}
if (!fs.existsSync(UNMAPPED_FILE)) {
  console.error("Run scripts/migrate-media-urls.js first: it writes scripts/media-unmapped.csv");
  process.exit(1);
}

const s3 = new S3Client({
  region: "auto",
  endpoint: `https://${process.env.MEDIA_R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: process.env.MEDIA_R2_ACCESS_KEY_ID, secretAccessKey: process.env.MEDIA_R2_SECRET_ACCESS_KEY },
  requestChecksumCalculation: "WHEN_REQUIRED",
  responseChecksumValidation: "WHEN_REQUIRED",
});
const Bucket = process.env.MEDIA_R2_BUCKET;
const enc = (key) => key.split("/").map((s) => encodeURIComponent(s)).join("/");

function parse(url) {
  const m = url.match(/^https:\/\/res\.cloudinary\.com\/[^/]+\/(image|video|raw)\/upload\/(?:v\d+\/)?([^?#]+)/);
  if (!m) return null;
  const key = m[2].split("/").map((s) => decodeURIComponent(s)).join("/"); // path with extension
  const public_id = m[1] === "raw" ? key : key.replace(/\.[A-Za-z0-9]+$/, "");
  return { type: m[1], key, public_id };
}

async function exists(key) {
  try {
    const head = await s3.send(new HeadObjectCommand({ Bucket, Key: key }));
    return head.ContentLength;
  } catch (e) {
    if (e.$metadata?.httpStatusCode === 404 || e.name === "NotFound") return null;
    throw e;
  }
}

(async () => {
  const urls = [...new Set(fs.readFileSync(UNMAPPED_FILE, "utf8").trim().split(/\r?\n/).slice(1).map((l) => l.replace(/^"|"$/g, "").replace(/""/g, '"')).filter(Boolean))];
  console.log(`${urls.length} file(s) to bring over. Mode: ${APPLY ? "APPLY" : "preview"}`);
  const newRows = [];
  let copied = 0, present = 0, failed = 0, bytes = 0;
  for (const url of urls) {
    const p = parse(url);
    if (!p) {
      console.log("  cannot read address, skipped:", url);
      failed++;
      continue;
    }
    const ext = p.key.split(".").pop().toLowerCase();
    const newUrl = `${BASE}/${enc(p.key)}`;
    if (!APPLY) {
      console.log(`  would copy ${p.key}`);
      continue;
    }
    try {
      const have = await exists(p.key);
      let size = have;
      if (have === null) {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`download failed (HTTP ${res.status})`);
        const body = Buffer.from(await res.arrayBuffer());
        await s3.send(new PutObjectCommand({ Bucket, Key: p.key, Body: body, ContentType: TYPES[ext] || res.headers.get("content-type") || "application/octet-stream", CacheControl: "public, max-age=31536000, immutable" }));
        size = body.length;
        copied++;
        bytes += size;
      } else present++;
      // confirm it is really served from the public address
      const check = await fetch(newUrl, { method: "HEAD" });
      if (!check.ok || Number(check.headers.get("content-length")) !== size) throw new Error(`not reachable at ${newUrl} (HTTP ${check.status})`);
      newRows.push([p.type, p.public_id, p.key, size, url, newUrl]);
    } catch (e) {
      failed++;
      console.log(`  FAILED ${p.key}: ${e.message}`);
    }
  }
  if (APPLY && newRows.length) {
    const q = (v) => `"${String(v).replace(/"/g, '""')}"`;
    fs.appendFileSync(MAP_FILE, newRows.map((r) => r.map(q).join(",")).join("\n") + "\n");
  }
  if (APPLY) console.log(`Copied ${copied} (${(bytes / 1048576).toFixed(1)} MB), already there ${present}, failed ${failed}. Added ${newRows.length} row(s) to the map.`);
})().catch((e) => {
  console.error("Failed:", e.message || e);
  process.exit(1);
});
