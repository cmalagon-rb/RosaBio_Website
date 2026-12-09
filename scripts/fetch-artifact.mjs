// Downloads a public Claude artifact straight from its frame host, with no login.
//
//   node scripts/fetch-artifact.mjs --version-only <frameBase>
//   node scripts/fetch-artifact.mjs <frameBase> <outDir> [--known <.artifact-version.json>] [--allow-removals]
//
// <frameBase> is https://<frame-id>.frame.claudeusercontent.com (see scripts/sync-artifacts.mjs
// for the two this site uses). <frameBase>/_f/current/ redirects to /_f/<version>/, and every
// published file is served under that versioned path.
//
// The result in <outDir> is the same as the Artifact tool's export, which the importers
// (import-highlights.mjs, import-liquid-biopsy.mjs) take as input:
// - files other than HTML are saved byte for byte;
// - HTML files are served with one injected block, <!-- frame-runtime --> ... <!-- /frame-runtime -->
//   (the claude.ai page runtime); it is cut out, which leaves the published page.
//
// The host has no file listing (an unknown path answers 403), so the files are found by
// following references: index.html, the files of the last sync (--known), then every relative
// file name that appears in a downloaded HTML, JS, JSON or CSS file.
//
// What this cannot read: text edited in place on a page (the Liquid Biopsy Demo). Those edits
// live in the artifact's database and reach a page only through the claude.ai runtime.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";

const MAX_FILES = 500;
const MAX_BYTES = 300 * 1024 * 1024;
const MAX_TRIES = 4000; // paths asked for, found or not
const PARALLEL = 6;
const START = Buffer.from("<!-- frame-runtime -->");
const END = Buffer.from("<!-- /frame-runtime -->");
const FILE_EXT = "html|js|mjs|json|css|svg|png|jpe?g|gif|webp|ico|woff2?|ttf|csv|tsv|txt|wasm|map";
const TEXT = /\.(html|js|mjs|json|css|svg)$/i;

const args = process.argv.slice(2);
const fail = (msg) => {
  console.error(`fetch-artifact: ${msg}`);
  process.exit(1);
};
const usage = () => {
  console.error(
    "usage: node scripts/fetch-artifact.mjs --version-only <frameBase>\n" +
      "       node scripts/fetch-artifact.mjs <frameBase> <outDir> [--known <.artifact-version.json>] [--allow-removals]"
  );
  process.exit(2);
};
const versionOnly = args.includes("--version-only");
const allowRemovals = args.includes("--allow-removals");
const knownArg = args.includes("--known") ? args[args.indexOf("--known") + 1] : undefined;
const positional = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--known");
const base = (positional[0] ?? "").replace(/\/+$/, "");
const outDir = positional[1];
if (!/^https:\/\/[a-z0-9-]+\.frame\.claudeusercontent\.com$/.test(base)) usage();
if (!versionOnly && !outDir) usage();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One request, retried on a network error, a 429 or a 5xx. Returns the Response.
async function request(url, init) {
  let last;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await sleep(1500 * attempt);
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(120_000) });
      if (res.status !== 429 && res.status < 500) return res;
      last = `HTTP ${res.status}`;
    } catch (e) {
      last = e.message;
    }
  }
  fail(`${url} failed 4 times (${last})`);
}

async function currentVersion(frameBase) {
  const res = await request(`${frameBase}/_f/current/`, { redirect: "manual" });
  const m = /^\/_f\/([A-Za-z0-9][A-Za-z0-9._-]*)\/$/.exec(res.headers.get("location") ?? "");
  if (res.status < 300 || res.status >= 400 || !m) {
    fail(`${frameBase}/_f/current/ did not redirect to a version (HTTP ${res.status}); is the artifact still public?`);
  }
  return m[1];
}

const version = await currentVersion(base);
if (versionOnly) {
  console.log(version);
  process.exit(0);
}

if (existsSync(outDir) && readdirSync(outDir).length) fail(`${outDir} is not empty`);

// "panels\\card1.json" (a list written on Windows) -> "panels/card1.json"
const clean = (p) => posix.normalize(p.replaceAll("\\", "/")).replace(/^\.\//, "");
const known = new Set();
if (knownArg && existsSync(knownArg)) {
  for (const f of JSON.parse(readFileSync(knownArg, "utf8")).files ?? []) known.add(clean(f));
}

// A relative file name as written in a page -> a path inside the artifact, or null.
function resolveRef(ref, fromDir) {
  const name = ref.split(/[?#]/)[0];
  if (!name || name.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(name)) return null;
  const p = posix.normalize(posix.join(fromDir, name));
  return p.startsWith("..") || p.startsWith("/") || p.endsWith("/") ? null : p;
}

// Every relative file a text file names: [ref, isAttribute]. An attribute (src=, href=) is a
// reference for certain; a bare quoted name may be data, so it is only tried.
function refsIn(text) {
  const out = [];
  // (a name with ${...} or a + in it is built by script at view time, not a file name)
  for (const m of text.matchAll(/\b(?:src|href)\s*=\s*\\?["']([^"'\\\s<>${}()+,;]+)\\?["']/g)) out.push([m[1], true]);
  for (const m of text.matchAll(new RegExp(`["'\`]([A-Za-z0-9_.][A-Za-z0-9_.\\-/]*\\.(?:${FILE_EXT}))(?:[?#][^"'\`\\\\]*)?\\\\?["'\`]`, "g"))) {
    out.push([m[1], false]);
  }
  return out;
}

const state = new Map(); // path -> "queued" | "ok" | "missing"
const queue = [];
const wanted = new Map(); // path -> the file whose src/href names it (first seen)
let bytes = 0;
let saved = 0;

function enqueue(path, namedBy) {
  // a path stays inside outDir: plain segments only, never "..", never absolute
  if (!path || !/^[A-Za-z0-9_.%~ -]+(\/[A-Za-z0-9_.%~ -]+)*$/.test(path) || path.split("/").includes("..")) return;
  if (namedBy !== undefined && !wanted.has(path)) wanted.set(path, namedBy);
  if (state.has(path)) return;
  if (state.size >= MAX_TRIES) fail(`more than ${MAX_TRIES} candidate paths; the reference scan is running away`);
  state.set(path, "queued");
  queue.push(path);
}

async function download(path) {
  const res = await request(`${base}/_f/${version}/${path.split("/").map(encodeURIComponent).join("/")}`, { redirect: "error" });
  if (res.status === 403 || res.status === 404) {
    state.set(path, "missing");
    return;
  }
  if (res.status !== 200) fail(`${path}: unexpected HTTP ${res.status}`);
  let buf = Buffer.from(await res.arrayBuffer());
  if (/\.html?$/i.test(path)) {
    const a = buf.indexOf(START);
    if (a >= 0) {
      const b = buf.indexOf(END, a);
      if (b < 0) fail(`${path}: frame-runtime block has no end marker; the frame host changed its page wrapper`);
      buf = Buffer.concat([buf.subarray(0, a), buf.subarray(b + END.length)]);
    }
  }
  if (++saved > MAX_FILES) fail(`more than ${MAX_FILES} files; raise MAX_FILES if the artifact really is that large`);
  bytes += buf.length;
  if (bytes > MAX_BYTES) fail(`more than ${MAX_BYTES / 1024 / 1024} MB; raise MAX_BYTES if the artifact really is that large`);
  const dest = join(outDir, ...path.split("/"));
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, buf);
  state.set(path, "ok");

  if (!TEXT.test(path)) return;
  const text = buf.toString("utf8");
  const dir = posix.dirname(path);
  for (const [ref, isAttribute] of refsIn(text)) {
    // A page's own links are relative to the page. HTML carried inside a JSON or JS file is
    // shown by some other page, most often index.html, so those names are tried from the
    // artifact root too.
    const here = resolveRef(ref, dir);
    const fromRoot = /\.html?$/i.test(path) ? null : resolveRef(ref, ".");
    enqueue(here, isAttribute && !fromRoot ? path : undefined);
    enqueue(fromRoot);
  }
  // Two kinds of file are loaded by a name the page computes, so the name itself is nowhere
  // in the page. Both rules below follow how the p2single pages do it today.
  if (path === "index.html") {
    // card detail panels, by card number: fetch('panels/card' + n + '.json')
    for (const m of text.matchAll(/\bid="c(\d+)"/g)) enqueue(`panels/card${m[1]}.json`);
  }
  if (/\.html?$/i.test(path) && text.includes("replace(':', '__')")) {
    // study page models, by id: "cd8_ex_vs_act:hash" -> data/cd8_ex_vs_act__hash.js
    for (const m of text.matchAll(/["']([A-Za-z0-9_.-]{1,60}):([A-Za-z0-9_.-]{1,60})["']/g)) {
      enqueue(resolveRef(`data/${m[1]}__${m[2]}.js`, dir));
    }
  }
}

enqueue("index.html");
for (const p of known) enqueue(p);

const active = new Set();
while (queue.length || active.size) {
  while (queue.length && active.size < PARALLEL) {
    const p = queue.shift();
    const job = download(p).finally(() => active.delete(job));
    active.add(job);
  }
  await Promise.race(active);
}

if (state.get("index.html") !== "ok") fail(`${base} has no index.html at version ${version}`);

const got = [...state].filter(([, s]) => s === "ok").map(([p]) => p).sort();
const gone = [...known].filter((p) => state.get(p) === "missing").sort();
const added = known.size ? got.filter((p) => !known.has(p)) : [];
const broken = [...wanted].filter(([p]) => state.get(p) === "missing").sort();

console.log(`fetch-artifact: version ${version}, ${got.length} files, ${(bytes / 1024 / 1024).toFixed(1)} MB saved in ${outDir}`);
if (added.length) console.log(`fetch-artifact: ${added.length} new file(s): ${added.join(", ")}`);
if (gone.length) console.log(`fetch-artifact: ${gone.length} file(s) of the last sync are no longer published: ${gone.join(", ")}`);
for (const [p, by] of broken) console.log(`fetch-artifact: ${by} links to ${p}, which is not published`);

// A host that starts refusing requests part way looks the same as files being removed. Losing
// more than a fifth of the previous files at once is treated as that, not as an edit.
if (gone.length > Math.max(2, known.size / 5) && !allowRemovals) {
  fail(`${gone.length} of ${known.size} previously published files are missing. If the artifact really dropped them, run again with --allow-removals.`);
}
