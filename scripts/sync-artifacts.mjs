// Keeps the two demos in step with their public Claude artifacts, with no login.
//
//   node scripts/sync-artifacts.mjs --check          report only, change nothing
//   node scripts/sync-artifacts.mjs                  import every demo whose artifact changed
//   node scripts/sync-artifacts.mjs --force <key>    import one demo even if unchanged
//                                                    (key: highlights, liquid-biopsy or all)
//
// For each demo: ask the artifact's frame host which version is published now
// (scripts/fetch-artifact.mjs), compare it with public/<dir>/.artifact-version.json, and when
// they differ download the files and hand them to the demo's importer, the same one the
// Claude routine and the /sync-* skills use. Run `npm run build` afterwards.
//
// .github/workflows/sync-demos.yml runs this every 15 minutes and commits the result.
//
// SKIP_VERSIONS (comma separated artifact versions) are left alone; the workflow fills it with
// versions that already failed, so one bad export is reported once and not retried every run.

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// frame: the host that serves the artifact's files. It is fixed for an artifact; the
// claude-artifacts get_artifact tool names it for a public artifact
// ("fetch https://<id>.frame.claudeusercontent.com/_f/current/"). If a demo moves to a
// different artifact, change it here and artifactUrl in src/data/siteContent.ts together.
const DEMOS = [
  {
    key: "highlights",
    name: "Single Cell Demo",
    artifactUrl: "https://claude.ai/artifact/CcKXrB5KSXn2khh9pR5Y4X",
    frame: "https://5e02fa55-ef7b-4d76-a2bc-e9db9676baa8.frame.claudeusercontent.com",
    dir: "public/highlights",
    importer: "scripts/import-highlights.mjs",
  },
  {
    key: "liquid-biopsy",
    name: "Liquid Biopsy Demo",
    artifactUrl: "https://claude.ai/artifact/GdVZhFeKtZ9uyrx1xFWiE6",
    frame: "https://7e917568-0ff3-4ab4-a4ce-a97bf8650303.frame.claudeusercontent.com",
    dir: "public/liquid-biopsy",
    // no --edits: the importer keeps the in-page edits recorded by the last routine run
    importer: "scripts/import-liquid-biopsy.mjs",
  },
];

const args = process.argv.slice(2);
const check = args.includes("--check");
const force = args.includes("--force") ? args[args.indexOf("--force") + 1] : "";
if (force && force !== "all" && !DEMOS.some((d) => d.key === force)) {
  console.error(`sync-artifacts: --force takes one of: all, ${DEMOS.map((d) => d.key).join(", ")}`);
  process.exit(2);
}
const skip = new Set((process.env.SKIP_VERSIONS ?? "").split(",").map((s) => s.trim()).filter(Boolean));

function run(script, scriptArgs, capture = false) {
  const res = spawnSync(process.execPath, [script, ...scriptArgs], {
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
  });
  if (res.status !== 0) {
    console.error(`sync-artifacts: ${script} failed (exit ${res.status})`);
    process.exit(1);
  }
  return capture ? res.stdout.trim() : "";
}

const recordedVersion = (demo) => {
  try {
    return JSON.parse(readFileSync(join(demo.dir, ".artifact-version.json"), "utf8")).version ?? "none";
  } catch {
    return "none";
  }
};

const changed = [];
for (const demo of DEMOS) {
  const live = run("scripts/fetch-artifact.mjs", ["--version-only", demo.frame], true);
  const have = recordedVersion(demo);
  const forced = force === "all" || force === demo.key;
  if (skip.has(live) && !forced) {
    console.log(`sync-artifacts: ${demo.name}: artifact version ${live} failed before and is skipped (close its issue to retry)`);
  } else if (live === have && !forced) {
    console.log(`sync-artifacts: ${demo.name}: already at artifact version ${live}`);
  } else {
    console.log(`sync-artifacts: ${demo.name}: ${have} -> ${live}${live === have ? " (forced)" : ""}`);
    changed.push({ ...demo, live });
  }
}

// For the workflow: which demos changed, their versions, and the commit message.
const output = (name, value) => {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
};
output("changed", changed.map((d) => d.key).join(","));
output("versions", changed.map((d) => d.live).join(","));
output(
  "message",
  changed.length === 1
    ? `content: sync ${changed[0].name} from artifact ${changed[0].live}`
    : `content: sync ${changed.map((d) => `${d.name} from artifact ${d.live}`).join(", ")}`
);

if (check || !changed.length) process.exit(0);

for (const demo of changed) {
  const tmp = mkdtempSync(join(tmpdir(), `artifact-${demo.key}-`));
  try {
    const known = join(demo.dir, ".artifact-version.json");
    run("scripts/fetch-artifact.mjs", [demo.frame, tmp, ...(existsSync(known) ? ["--known", known] : [])]);
    run(demo.importer, [tmp, "--version", demo.live, "--url", demo.artifactUrl]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
console.log("sync-artifacts: done. Now run: npm run build");
