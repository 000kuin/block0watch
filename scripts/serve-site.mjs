// Serves the built site (_site/) the way GitHub Pages does, to check a build before publishing:
// static files only, /check -> check.html, and 404.html for anything missing.
//   node scripts/serve-site.mjs [port]   (default 4178)
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, normalize, extname } from "node:path";

const SITE = join(dirname(fileURLToPath(import.meta.url)), "..", "_site");
const PORT = Number(process.argv[2] || 4178);
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml" };

createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  const rel = normalize(path).replace(/^([/\\])+/, "");
  if (rel.startsWith("..")) return res.writeHead(403).end();
  for (const f of [rel || "index.html", join(rel, "index.html"), `${rel}.html`]) {
    try {
      const body = await readFile(join(SITE, f));
      res.writeHead(200, { "content-type": TYPES[extname(f)] || "application/octet-stream", "cache-control": "no-store" });
      return res.end(body);
    } catch { /* try the next form */ }
  }
  res.writeHead(404, { "content-type": TYPES[".html"] });
  res.end(await readFile(join(SITE, "404.html")).catch(() => "not found"));
}).listen(PORT, () => console.log(`static site preview: http://localhost:${PORT}`));
