// Block0 Watch server: the dashboard (public/), its data file, and the coin-check API.
//   node src/server.mjs   (PORT defaults to 4177)
//   GET /api/check?mint=<address>  → server-sent events: "step" {text}, then "result" or "fail" {message}
//   GET /api/verdict.json          → the Block0 scoreboard's verdict as JSON (public/verdict.mjs)
//   GET /api/status.json           → { updatedAt }: when the collector last wrote its data
// The hosted site (scripts/build-site.mjs) has the same paths as static files, except /api/check.
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, normalize, extname } from "node:path";
import { checkCoin, CheckError } from "./check.mjs";
import { cleanCheck, cleanLaunches } from "./names.mjs";
import { verdictApi } from "../public/verdict.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATA = join(root, "data", "launches.json");
const PORT = Number(process.env.PORT || 4177);
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml" };
const CACHE_MS = 3 * 60 * 1000;
const cache = new Map(); // mint -> { at, result }

// The collector's sampled launches: the coin's own launch if it was sampled, and the rest for
// spotting early buyers who also sniped other coins.
async function readSample() {
  try {
    return JSON.parse(await readFile(DATA, "utf8")).launches || [];
  } catch {
    return [];
  }
}

async function handleCheck(req, res, mint) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
  let closed = false;
  req.on("close", () => (closed = true));
  const send = (event, data) => !closed && res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const hit = cache.get(mint);
  if (hit && Date.now() - hit.at < CACHE_MS) {
    send("result", { ...hit.result, cached: true });
    return res.end();
  }
  const started = Date.now();
  try {
    const sample = await readSample();
    // Offensive coin names and tickers are blanked before anything reaches a page (names.mjs).
    const result = cleanCheck(await checkCoin(mint, { cachedLaunch: sample.find((l) => l.mint === mint) || null, sample, step: (text) => send("step", { text }) }));
    result.seconds = Math.round((Date.now() - started) / 100) / 10;
    cache.set(mint, { at: Date.now(), result });
    send("result", result);
  } catch (e) {
    send("fail", { message: e instanceof CheckError ? e.message : `The check failed: ${e.message}` });
    if (!(e instanceof CheckError)) console.warn(`check ${mint}:`, e);
  }
  res.end();
}

createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/api/check") return handleCheck(req, res, (url.searchParams.get("mint") || "").trim());
  // The .json paths are the ones the hosted (static) site has; the bare ones are kept for old links.
  if (url.pathname === "/api/status" || url.pathname === "/api/status.json") {
    // When the collector last wrote its data file: the top bar's live / stale indicator.
    let updatedAt = null;
    try { updatedAt = Math.floor((await stat(DATA)).mtimeMs / 1000); } catch { /* no data yet */ }
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    return res.end(JSON.stringify({ updatedAt }));
  }
  if (url.pathname === "/api/verdict" || url.pathname === "/api/verdict.json") {
    // The same verdict the home page shows, for bots, posts and anyone checking the numbers.
    try {
      const [data, criteria] = await Promise.all([readFile(DATA, "utf8"), readFile(join(root, "public", "criteria.json"), "utf8")]).then((x) => x.map((t) => JSON.parse(t)));
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store", "access-control-allow-origin": "*" });
      return res.end(JSON.stringify(verdictApi(data, criteria), null, 2));
    } catch (e) {
      res.writeHead(503, { "content-type": "text/plain", "cache-control": "no-store" });
      return res.end(e.code === "ENOENT" ? "no data yet: start the collector" : "the data file is being written; try again");
    }
  }
  if (url.pathname === "/data/launches.json") {
    // Served with offensive names and tickers blanked; the file on disk keeps the raw data.
    let body;
    try {
      body = JSON.stringify(cleanLaunches(JSON.parse(await readFile(DATA, "utf8"))));
    } catch (e) {
      const missing = e.code === "ENOENT";
      res.writeHead(missing ? 404 : 503, { "content-type": "text/plain", "cache-control": "no-store" });
      return res.end(missing ? "no data yet: start the collector" : "the data file is being written; try again");
    }
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    return res.end(body);
  }
  const path = url.pathname === "/" ? "/index.html" : url.pathname === "/check" ? "/check.html" : url.pathname;
  const rel = normalize(path).replace(/^([/\\])+/, "");
  if (rel.startsWith("..")) return res.writeHead(403).end();
  const file = join(root, "public", rel);
  try {
    const body = await readFile(file);
    res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream", "cache-control": "no-store" });
    res.end(body);
  } catch {
    res.writeHead(404, { "content-type": "text/plain" }).end("not found");
  }
}).listen(PORT, () => console.log(`Block0 Watch: http://localhost:${PORT}  ·  coin check: http://localhost:${PORT}/check`));
