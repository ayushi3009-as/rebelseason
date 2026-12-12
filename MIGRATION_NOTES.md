# Media migration: Cloudinary → our own R2 bucket

The store's photos and videos now live in its own Cloudflare R2 bucket
(`MEDIA_PUBLIC_URL`, currently `https://rblszn-media.allorasolutions.in`). The Cloudinary path still
works behind a flag until the switch is confirmed. **Nothing on Cloudinary has been deleted or
disabled**; keep it for at least a month as a fallback.

## What changed

- **One place for media addresses:** `src/lib/media.ts` (`mediaUrl`, `isOurMedia`, `keyFromUrl`) and
  `src/lib/images.ts` (how photos and videos are delivered). Only these files, plus
  `src/lib/media-server.ts`, would change if a media Worker is added later.
- **New uploads go straight from the browser to R2.** Admin asks `POST /api/admin/media/upload-url`
  (admin only) for a short-lived (10 min) signed link, then sends the file with `PUT`. Files never pass
  through a Vercel function (which only accepts ~4.5 MB). The browser helper is
  `src/lib/media-upload.ts` (`uploadMedia`), used by product, category and storefront (reels,
  testimonials, banners) screens, with progress and one automatic retry.
  - Allowed: JPG, PNG, WebP, AVIF, GIF images (max 15 MB); MP4, WebM, MOV videos (max 500 MB, storefront
    only). Limits can be changed with `MEDIA_MAX_IMAGE_MB` / `MEDIA_MAX_VIDEO_MB`.
  - **SVG is not accepted** (it can carry scripts and is served from the media domain).
  - File names are `folder/slug-<8 random hex>.ext`, so an edited picture never shows a stale cached copy
    and nothing is ever overwritten. Folders: `products`, `categories`, `banners`, `storefront`, `blog`.
  - The signed link fixes the `Content-Type` and `Cache-Control` headers; an upload that changes them is
    refused by the bucket.
- **Deletes.** When admin removes or replaces a picture (product edit/delete, category edit/delete, reels,
  testimonials, hero banners), the file is removed from the bucket after the change is saved, in the
  background (`after()`), and a failure only goes to the log. Cloudinary files are never deleted.
  **A file is kept if anything still points at it**, including past orders (order items store the picture
  as it was when bought), so old order pages, invoices and e-mails never lose their pictures.
- **Resizing.** The bucket cannot resize, so photos are resized by Next's image optimizer
  (`/_next/image`) at fixed widths (200, 400, 600, 800, 1200, 1600) and cached for 30 days. Example: a
  3.4 MB PNG is delivered as 21 KB at 400 px. The widths are listed in `next.config.ts` and must stay in
  step with `ImageWidth` in `src/lib/images.ts`. Old Cloudinary addresses keep using Cloudinary transformations.
- **Config:** the bucket's host is added to `images.remotePatterns`; `MEDIA_PUBLIC_URL` is passed to the
  browser as `NEXT_PUBLIC_MEDIA_URL` (it is not secret). The R2 keys are server-only and are not in the
  browser or the build output. `<link rel="preconnect">` to the media host is added for videos. The store
  sends no Content-Security-Policy, so no `img-src` / `media-src` change was needed; if one is added
  later, allow the media host there and `https://*.r2.cloudflarestorage.com` for uploads (`connect-src`).
- **Env:** `.env.example` (new) lists every variable. All six `MEDIA_*` variables are required on Vercel.
  `MEDIA_PROVIDER` defaults to `cloudinary` when it is not set, so a deployment without the new
  variables behaves exactly as before.

## Cloudinary effects that were dropped

Nothing in the code used overlays or effects (`e_*`, `r_*`, `l_*`). The transformations that were used
are replaced as follows:

| Was (Cloudinary) | Now |
|---|---|
| `f_auto,q_auto,c_limit,w_N` on photos | Next image optimizer: WebP at width N, quality 75 |
| `q_auto:eco,vc_auto,ac_none,c_limit,w_540` on reel / testimonial videos | The original video, served as stored (muted in the page) |
| Video poster frame (`so_0` JPG) | **None.** Our videos load only their metadata (`preload="metadata"`) with `#t=0.1`, so the browser shows the first frame. Some iOS versions may show a plain box until the video is tapped. |
| Open Graph / JSON-LD product images at 1200 px | The original file's full address (social networks need an absolute URL) |

## Applying the migration (order matters)

1. In Vercel → Environment Variables, add the six `MEDIA_*` variables (Production and Preview; mark the
   two keys Sensitive), then **deploy this code**.
2. Dry run, then apply the URL rewrite (database address from `.env`):
   ```
   node scripts/migrate-media-urls.js            # dry run: counts, 10 before/after samples
   node scripts/migrate-media-urls.js --apply    # writes; saves old values first
   ```
   **Deploy first, rewrite second.** The older deployed code cannot display addresses from the new host
   (the admin product list would error and the storefront would serve full-size originals).
3. Check the home page, a category, a product page (every gallery image), the cart, and admin product
   edit; then upload one photo and one video in admin.

`scripts/migrate-media-urls.js` reads `scripts/media-map.csv` (the dashboard's "Old → new URL list").
It never guesses: addresses not in the map are written to `scripts/media-unmapped.csv` and left alone,
and `--apply` refuses to run while any exist. It rewrites `products.images`, `categories.image`,
`order_items.image`, `testimonials.image` and `settings.value` (reels, testimonials, hero banners), and
also scans **every** text column of the database and reports any other place that holds a Cloudinary
address. It is safe to run twice: the second run reports nothing to change.

Before the first dry run, 36 product photos (uploaded to the old Cloudinary account earlier the same day,
while the live site still sent uploads there) were not in the CSV. `scripts/sync-unmapped-to-r2.js
--apply` copied exactly those files into the bucket at the same paths and added them to the map.

## Rolling back

- **New uploads:** set `MEDIA_PROVIDER=cloudinary` (and redeploy). Uploads use the old Cloudinary
  path again; nothing else changes. Files already in the bucket keep working.
- **Database addresses:** `--apply` first saves every changed value to
  `scripts/media-migration-<timestamp>.jsonl`. To put the old values back:
  ```
  node scripts/migrate-media-urls.js --revert scripts/media-migration-<timestamp>.jsonl
  ```
  Keep that file until the Cloudinary account is retired.

## After a new "Copy from Cloudinary" (or new Cloudinary uploads)

If photos are added to Cloudinary after the map was made (for example uploads made before the Vercel
variables were switched), bring them over and rewrite again:

1. Download the new "Old → new URL list (CSV)" from the dashboard and replace `scripts/media-map.csv`
   (or run `node scripts/sync-unmapped-to-r2.js --apply` to copy just the missing files into the bucket
   and the map).
2. `node scripts/migrate-media-urls.js` (dry run: should show 0 unmapped), then `--apply`.

Do not commit `scripts/media-map.csv` or the `.jsonl` snapshots if the repository is public; they are
already listed in `.gitignore`.

## Plan limits to check

- **Vercel Image Optimization:** about **629 distinct photos** are shown on the storefront and in past
  orders, each at up to ~3 widths, so roughly 1,500–2,000 optimized copies in total (each is created once
  and cached for 30 days). Check this against the project's plan limits for image optimization.
- **R2:** about 1.2 GB stored; uploads and daily reads are far inside the free allowance. R2 has no
  download fees.
