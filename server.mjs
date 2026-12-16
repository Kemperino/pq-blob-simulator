// Serves site/ on PORT. No dependencies.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { extname, join, normalize } from "node:path";

const ROOT = join(import.meta.dirname, "site");
const TYPES = { ".bin": "application/octet-stream", ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml" };

createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^(\.\.[/\\])+/, "");
  const file = join(ROOT, path.endsWith("/") ? path + "index.html" : path);
  if (!file.startsWith(ROOT)) return res.writeHead(403).end();
  try {
    // A file stored only as <file>.gz is sent compressed to clients that accept gzip, decompressed to others.
    const stored = await readFile(file).catch(() => null);
    const gzFile = stored ? null : await readFile(file + ".gz");
    const gz = gzFile && /\bgzip\b/.test(req.headers["accept-encoding"] || "") ? gzFile : null;
    const body = stored ?? gz ?? gunzipSync(gzFile);
    res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream", "cache-control": "no-cache", ...(gz ? { "content-encoding": "gzip" } : {}) });
    res.end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
}).listen(Number(process.env.PORT || 8000), "0.0.0.0");
