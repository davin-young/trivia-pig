/**
 * Brotli for the app's own scripts and styles.
 *
 * Next.js packs what it serves with gzip. The files under /_next/static never change (each
 * name carries a hash of the contents), so every one can be packed once with brotli at its
 * strongest setting and kept in memory: about 13% fewer bytes than gzip for a phone to
 * download before the buzzer is on screen. A browser that does not ask for brotli, a request
 * for part of a file, and anything that goes wrong all fall through to Next.js as before.
 */
import { readdir, readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { brotliCompress, constants } from "node:zlib";
import { metrics } from "./metrics";

const PREFIX = "/_next/static/";
const TYPES: Record<string, string> = { ".js": "application/javascript; charset=UTF-8", ".css": "text/css; charset=UTF-8" };
/** Smaller than this, packing saves nothing worth a special case. */
const MIN_BYTES = 1024;

export class StaticBrotli {
  private packed = new Map<string, Promise<Buffer | null>>();

  constructor(private root = path.join(process.cwd(), ".next", "static")) {}

  /** The file for a request path, or null when it is not one of ours (wrong kind, or a path that climbs out). */
  private fileFor(urlPath: string): string | null {
    if (!urlPath.startsWith(PREFIX) || !TYPES[path.extname(urlPath)]) return null;
    let rel: string;
    try {
      rel = decodeURIComponent(urlPath.slice(PREFIX.length));
    } catch {
      return null;
    }
    if (rel.includes("\0")) return null;
    const file = path.resolve(this.root, rel);
    return file.startsWith(this.root + path.sep) ? file : null;
  }

  private pack(file: string): Promise<Buffer | null> {
    let p = this.packed.get(file);
    if (!p) {
      p = readFile(file).then(
        (raw) =>
          raw.length < MIN_BYTES
            ? null
            : new Promise<Buffer | null>((resolve) =>
                brotliCompress(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }, (err, out) => {
                  if (!err) metrics.observe("static.brotli.saved", raw.length - out.length);
                  resolve(err ? null : out);
                }),
              ),
        () => null,
      );
      this.packed.set(file, p);
      // A file that is not there is not remembered: the names asked for are the caller's to choose.
      void p.then((out) => out === null && this.packed.delete(file));
    }
    return p;
  }

  /**
   * Answer the request with the brotli copy if it is for one of the static files and the
   * browser takes brotli. Returns false when it is not ours to answer; calls `fallback` when
   * it looked like ours but could not be served.
   */
  serve(req: IncomingMessage, res: ServerResponse, urlPath: string | undefined, fallback: () => void): boolean {
    if (!urlPath || (req.method !== "GET" && req.method !== "HEAD") || req.headers.range) return false;
    if (!/(^|,)\s*br\s*(;(?!\s*q=0(\.0*)?\s*(,|$))[^,]*)?(,|$)/i.test(String(req.headers["accept-encoding"] ?? ""))) return false;
    const file = this.fileFor(urlPath);
    if (!file) return false;
    void this.pack(file).then((body) => {
      if (!body) return fallback();
      res.writeHead(200, {
        "content-type": TYPES[path.extname(file)],
        "content-encoding": "br",
        "content-length": body.length,
        "cache-control": "public, max-age=31536000, immutable",
        vary: "Accept-Encoding",
        "x-content-type-options": "nosniff",
      });
      res.end(req.method === "HEAD" ? undefined : body);
    });
    return true;
  }

  /** Pack everything now, one file at a time, so no visitor waits for it. Returns how many were packed. */
  async warm(): Promise<number> {
    let n = 0;
    const walk = async (dir: string): Promise<void> => {
      for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) await walk(full);
        else if (TYPES[path.extname(e.name)] && (await this.pack(full))) n++;
      }
    };
    await walk(this.root);
    return n;
  }
}
