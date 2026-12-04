// Builds the hosted site as static files for GitHub Pages: public/, plus the data, the verdict API
// and the update status, which the local server computes on request. Offensive coin names are
// blanked here, as the local server does.
//   node scripts/build-site.mjs [--data data/launches.json] [--out _site] [--prev <older launches.json>]
// --prev: fail if the data has fewer launches than that file (a guard against publishing, or
// saving, a data file that lost launches).
// UPDATE_EVERY_MIN (default 30): how often the scheduled job rebuilds the site, for the top bar.
import { readFile, writeFile, mkdir, cp, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { cleanLaunches } from "../src/names.mjs";
import { verdictApi } from "../public/verdict.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : dflt; };
const DATA = resolve(root, arg("data", "data/launches.json"));
const OUT = resolve(root, arg("out", "_site"));
const PREV = arg("prev", null);
const EVERY_S = Number(process.env.UPDATE_EVERY_MIN || 30) * 60;

const data = cleanLaunches(JSON.parse(await readFile(DATA, "utf8")));
if (PREV) {
  let before = 0;
  try { before = JSON.parse(await readFile(resolve(root, PREV), "utf8")).launches.length; } catch { /* no earlier data */ }
  if (data.launches.length < before) throw new Error(`the data has ${data.launches.length} launches, fewer than the ${before} before: not publishing it`);
}
const criteria = JSON.parse(await readFile(join(root, "public", "criteria.json"), "utf8"));

await rm(OUT, { recursive: true, force: true });
await cp(join(root, "public"), OUT, { recursive: true });
const put = async (rel, body) => {
  await mkdir(dirname(join(OUT, rel)), { recursive: true });
  await writeFile(join(OUT, rel), body);
};

// One launch per line, so the data's history (the data branch) has readable diffs.
const { launches, ...rest } = data;
await put("data/launches.json", `${JSON.stringify(rest).slice(0, -1)},"launches":[\n${launches.map((l) => JSON.stringify(l)).join(",\n")}\n]}\n`);
const verdict = verdictApi(data, criteria);
await put("api/verdict.json", JSON.stringify(verdict, null, 2));
await put("api/status.json", JSON.stringify({ updatedAt: data.updatedAt ?? null, everyS: EVERY_S }));
// Tells the pages they're on the static site: the coin check has no server here.
await put("site.json", JSON.stringify({ hosted: true, check: false }));
await put("404.html", `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Not found · Block0 Watch</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<script src="/app.js"></script>
<link rel="stylesheet" href="/app.css">
</head>
<body>
<main style="max-width:640px;margin:15vh auto;padding:0 20px">
  <h1>Page not found</h1>
  <p><a href="/">Go to the Block0 scoreboard</a></p>
</main>
</body>
</html>
`);
console.log(`built ${OUT}: ${launches.length} launches, verdict "${verdict.title}"`);
