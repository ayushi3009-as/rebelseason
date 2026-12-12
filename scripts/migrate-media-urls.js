/**
 * Rewrites every stored Cloudinary address in the database to the matching address in our own R2
 * bucket, using scripts/media-map.csv (the "Old -> new URL list" from the backup dashboard).
 *
 *   node scripts/migrate-media-urls.js                  dry run (default): counts + 10 before/after samples
 *   node scripts/migrate-media-urls.js --apply          write the changes (saves every old value first)
 *   node scripts/migrate-media-urls.js --revert <file>  put the saved old values back
 *
 * - Never guesses: a URL that is not in the map is left unchanged and listed in scripts/media-unmapped.csv.
 * - Safe to run twice: once rewritten, an address no longer looks like a Cloudinary one, so nothing changes.
 * - Transformations in old URLs (w_400,c_fill, ...) are dropped on purpose: sizing is done where images
 *   are shown (see src/lib/images.ts), not in the stored address.
 * - Reads the database from .env (PRISMA_DATABASE_URL). Nothing is deleted anywhere.
 */
const fs = require("fs");
const path = require("path");
try {
  process.loadEnvFile(path.join(__dirname, "../.env"));
} catch {
  /* use variables already in the environment */
}
const { PrismaClient } = require("@prisma/client");

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const revertIdx = args.indexOf("--revert");
const REVERT_FILE = revertIdx >= 0 ? args[revertIdx + 1] : null;
const MAP_FILE = path.join(__dirname, "media-map.csv");
const UNMAPPED_FILE = path.join(__dirname, "media-unmapped.csv");

// ---------------------------------------------------------------- CSV (quoted, with "" escapes)
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const csvCell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;

function loadMap() {
  if (!fs.existsSync(MAP_FILE)) {
    console.error(`Missing ${MAP_FILE}. Download "Old -> new URL list (CSV)" from the dashboard and save it there.`);
    process.exit(1);
  }
  const [header, ...rows] = parseCsv(fs.readFileSync(MAP_FILE, "utf8"));
  const col = Object.fromEntries(header.map((h, i) => [h.trim(), i]));
  for (const need of ["resource_type", "public_id", "new_url"]) {
    if (!(need in col)) {
      console.error(`media-map.csv has no "${need}" column (found: ${header.join(", ")})`);
      process.exit(1);
    }
  }
  const byTyped = new Map(); // "image/rebel-season/products/abc" -> new_url
  const byId = new Map(); //    "rebel-season/products/abc"       -> new_url
  for (const r of rows) {
    const type = r[col.resource_type];
    const id = r[col.public_id];
    const url = r[col.new_url];
    if (!id || !url) continue;
    byTyped.set(`${type}/${id}`, url);
    if (!byId.has(id)) byId.set(id, url);
  }
  return { byTyped, byId, count: rows.length };
}

// ---------------------------------------------------------------- Cloudinary URL parsing
// https://res.cloudinary.com/<cloud>/<image|video|raw>/upload/[<transformations>/][v<digits>/]<public_id>[.<ext>]
const CLD_URL = /https:\/\/res\.cloudinary\.com\/([^/\s"'\\)]+)\/(image|video|raw)\/upload\/([^\s"'\\)?#]+)(?:\?[^\s"'\\)#]*)?(?:#[^\s"'\\)]*)?/g;
const TRANSFORM_SEGMENT = /^[a-z]{1,3}_[^/,]+(,[a-z]{1,3}_[^/,]+)*$/i;

function parseTail(tail) {
  const segs = tail.split("/");
  // drop transformation segments, then an optional version segment
  while (segs.length > 1 && TRANSFORM_SEGMENT.test(segs[0])) segs.shift();
  if (segs.length > 1 && /^v\d+$/.test(segs[0])) segs.shift();
  let decoded;
  try {
    decoded = segs.map((s) => decodeURIComponent(s)).join("/");
  } catch {
    decoded = segs.join("/");
  }
  return decoded;
}

function lookup(map, type, tail) {
  const withExt = parseTail(tail);
  const noExt = withExt.replace(/\.[A-Za-z0-9]+$/, "");
  for (const id of [noExt, withExt]) {
    const hit = map.byTyped.get(`${type}/${id}`) ?? map.byId.get(id);
    if (hit) return hit;
  }
  return null;
}

/** Replaces every Cloudinary address inside a string. Returns the new text and what could not be mapped. */
function rewriteText(text, map, unmapped) {
  if (typeof text !== "string" || !text.includes("res.cloudinary.com")) return text;
  return text.replace(CLD_URL, (full, _cloud, type, tail) => {
    const next = lookup(map, type, tail);
    if (next) return next;
    unmapped.add(full);
    return full;
  });
}

// ---------------------------------------------------------------- what to rewrite
// (model, id field, columns). Setting.value holds JSON text for reels, testimonials and banners.
const TARGETS = [
  { table: "categories", model: "category", id: "id", fields: [{ name: "image", array: false }] },
  { table: "products", model: "product", id: "id", fields: [{ name: "images", array: true }] },
  { table: "order_items", model: "orderItem", id: "id", fields: [{ name: "image", array: false }] },
  { table: "testimonials", model: "testimonial", id: "id", fields: [{ name: "image", array: false }] },
  { table: "settings", model: "setting", id: "key", fields: [{ name: "value", array: false }] },
];

async function collectChanges(prisma, map, unmapped) {
  const changes = []; // { target, rowId, field, before, after }
  const perColumn = {};
  for (const target of TARGETS) {
    const select = { [target.id]: true, ...Object.fromEntries(target.fields.map((f) => [f.name, true])) };
    const rows = await prisma[target.model].findMany({ select });
    for (const row of rows) {
      for (const field of target.fields) {
        const before = row[field.name];
        const after = field.array ? before.map((v) => rewriteText(v, map, unmapped)) : rewriteText(before, map, unmapped);
        const changed = field.array ? after.some((v, i) => v !== before[i]) : after !== before;
        if (!changed) continue;
        changes.push({ target, rowId: row[target.id], field, before, after });
        const k = `${target.table}.${field.name}`;
        perColumn[k] = (perColumn[k] || 0) + 1;
      }
    }
  }
  return { changes, perColumn };
}

// Looks at EVERY text-like column in the database, so an address stored somewhere unexpected is reported
// instead of being missed (blog / CMS text, JSON, SEO fields, ...).
async function scanAllColumns(prisma) {
  const cols = await prisma.$queryRawUnsafe(
    `select table_name, column_name, data_type from information_schema.columns
     where table_schema = 'public' and data_type in ('text','character varying','json','jsonb','ARRAY')`
  );
  const known = new Set(TARGETS.flatMap((t) => t.fields.map((f) => `${t.table}.${f.name}`)));
  const found = [];
  for (const c of cols) {
    const q = `select count(*)::int as n from "${c.table_name}" where "${c.column_name}"::text like '%res.cloudinary.com%'`;
    const [{ n }] = await prisma.$queryRawUnsafe(q);
    if (n > 0) found.push({ column: `${c.table_name}.${c.column_name}`, rows: n, known: known.has(`${c.table_name}.${c.column_name}`) });
  }
  return found;
}

async function apply(prisma, changes) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupFile = path.join(__dirname, `media-migration-${stamp}.jsonl`);
  // Old values go to disk BEFORE anything is written, so every change can be reverted.
  fs.writeFileSync(
    backupFile,
    changes.map((c) => JSON.stringify({ table: c.target.table, model: c.target.model, idField: c.target.id, id: c.rowId, field: c.field.name, old: c.before })).join("\n") + "\n"
  );
  console.log(`Old values saved to ${backupFile}`);
  for (let i = 0; i < changes.length; i += 500) {
    const batch = changes.slice(i, i + 500);
    await prisma.$transaction(
      batch.map((c) => prisma[c.target.model].update({ where: { [c.target.id]: c.rowId }, data: { [c.field.name]: c.after } }))
    );
    console.log(`  written ${Math.min(i + 500, changes.length)}/${changes.length}`);
  }
}

async function revert(prisma, file) {
  const lines = fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  for (let i = 0; i < lines.length; i += 500) {
    const batch = lines.slice(i, i + 500);
    await prisma.$transaction(batch.map((l) => prisma[l.model].update({ where: { [l.idField]: l.id }, data: { [l.field]: l.old } })));
  }
  console.log(`Reverted ${lines.length} value(s) from ${file}`);
}

(async () => {
  const prisma = new PrismaClient();
  try {
    if (REVERT_FILE) return await revert(prisma, REVERT_FILE);

    const map = loadMap();
    console.log(`Map: ${map.count} files (${map.byId.size} public ids). Mode: ${APPLY ? "APPLY" : "dry run"}`);

    const unmapped = new Set();
    const { changes, perColumn } = await collectChanges(prisma, map, unmapped);
    console.log("\nValues to change, per column:");
    if (!changes.length) console.log("  (none)");
    for (const [k, n] of Object.entries(perColumn)) console.log(`  ${k}: ${n}`);

    const addresses = changes.reduce((sum, c) => sum + (c.field.array ? c.before.filter((v, i) => v !== c.after[i]).length : 1), 0);
    console.log(`Total: ${changes.length} value(s) in ${new Set(changes.map((c) => c.target.table + c.rowId)).size} row(s), ${addresses} address(es)`);

    const samples = changes.slice(0, 10);
    if (samples.length) console.log("\nSamples (before -> after):");
    for (const c of samples) {
      const b = c.field.array ? c.before.find((v, i) => v !== c.after[i]) : c.before;
      const a = c.field.array ? c.after.find((v, i) => v !== c.before[i]) : c.after;
      console.log(`  ${c.target.table}.${c.field.name} [${c.rowId}]\n    ${String(b).slice(0, 110)}\n -> ${String(a).slice(0, 110)}`);
    }

    fs.writeFileSync(UNMAPPED_FILE, "url\n" + [...unmapped].map(csvCell).join("\n") + (unmapped.size ? "\n" : ""));
    console.log(`\nUnmapped addresses (left unchanged): ${unmapped.size}${unmapped.size ? `  -> ${UNMAPPED_FILE}` : ""}`);
    [...unmapped].slice(0, 5).forEach((u) => console.log("  " + u));

    console.log("\nScanning every text column for Cloudinary addresses...");
    const found = await scanAllColumns(prisma);
    for (const f of found) console.log(`  ${f.column}: ${f.rows} row(s)${f.known ? "" : "   <-- NOT COVERED by this script, check it"}`);
    if (!found.length) console.log("  none: no Cloudinary address anywhere in the database");
    const unexpected = found.filter((f) => !f.known);

    if (!APPLY) {
      console.log("\nDry run only: nothing was written. Run again with --apply to write.");
      return;
    }
    if (unmapped.size) {
      console.error("\nRefusing to apply while some addresses have no match. Update the map (run 'Copy from Cloudinary' again) or review the list.");
      process.exit(1);
    }
    if (unexpected.length) console.warn("\nNote: some columns outside this script's list also hold Cloudinary addresses (see above); they are left as they are.");
    if (!changes.length) return console.log("\nNothing to change.");
    await apply(prisma, changes);
    console.log("\nDone. Re-run without --apply to confirm: it should now report no values to change.");
  } finally {
    await prisma.$disconnect();
  }
})().catch((err) => {
  console.error("Failed:", err.message || err);
  process.exit(1);
});
