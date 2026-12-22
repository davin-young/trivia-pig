import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { StaticBrotli } from "./staticBrotli";

let dir = "";
let outside = "";
const script = `export const words = ${JSON.stringify(Array.from({ length: 400 }, (_, i) => `word number ${i % 37}`))};\n`;

beforeAll(() => {
  const top = mkdtempSync(path.join(tmpdir(), "tp-static-"));
  dir = path.join(top, "static");
  mkdirSync(path.join(dir, "chunks"), { recursive: true });
  writeFileSync(path.join(dir, "chunks", "app.js"), script);
  writeFileSync(path.join(dir, "chunks", "app.css"), ".a{color:red}".repeat(200));
  writeFileSync(path.join(dir, "chunks", "tiny.js"), "1");
  writeFileSync(path.join(dir, "chunks", "font.woff2"), "x".repeat(5000));
  outside = path.join(top, "secret.js");
  writeFileSync(outside, "const secret = 1;".repeat(200));
});
afterAll(() => rmSync(path.dirname(dir), { recursive: true, force: true }));

/** Ask for a path; resolves with what was answered, or "next" when it was left to Next.js. */
function ask(sb: StaticBrotli, url: string, headers: Record<string, string> = { "accept-encoding": "gzip, deflate, br" }, method = "GET") {
  return new Promise<"next" | { status: number; headers: Record<string, unknown>; body: Buffer | undefined }>((resolve) => {
    let status = 0;
    let sent: Record<string, unknown> = {};
    const res = {
      writeHead: (s: number, h: Record<string, unknown>) => ((status = s), (sent = h)),
      end: (body?: Buffer) => resolve({ status, headers: sent, body }),
    } as unknown as ServerResponse;
    const ours = sb.serve({ method, headers } as unknown as IncomingMessage, res, url, () => resolve("next"));
    if (!ours) resolve("next");
  });
}

describe("brotli for the static files", () => {
  it("answers a script with its brotli copy, marked so it is kept for good", async () => {
    const got = await ask(new StaticBrotli(dir), "/_next/static/chunks/app.js");
    if (got === "next") throw new Error("left to Next.js");
    expect(got.status).toBe(200);
    expect(got.headers).toMatchObject({ "content-encoding": "br", "content-type": "application/javascript; charset=UTF-8", "cache-control": "public, max-age=31536000, immutable", vary: "Accept-Encoding", "x-content-type-options": "nosniff" });
    expect(brotliDecompressSync(got.body!).toString()).toBe(script);
    expect(got.body!.length).toBeLessThan(script.length / 4);
    expect(got.headers["content-length"]).toBe(got.body!.length);
  });

  it("answers a stylesheet too, and a HEAD with no body", async () => {
    const sb = new StaticBrotli(dir);
    const css = await ask(sb, "/_next/static/chunks/app.css");
    expect(css !== "next" && css.headers["content-type"]).toBe("text/css; charset=UTF-8");
    const head = await ask(sb, "/_next/static/chunks/app.js", { "accept-encoding": "br" }, "HEAD");
    expect(head !== "next" && head.body).toBeUndefined();
  });

  it("leaves it to Next.js when the browser does not take brotli, or wants part of the file", async () => {
    const sb = new StaticBrotli(dir);
    expect(await ask(sb, "/_next/static/chunks/app.js", { "accept-encoding": "gzip" })).toBe("next");
    expect(await ask(sb, "/_next/static/chunks/app.js", {})).toBe("next");
    expect(await ask(sb, "/_next/static/chunks/app.js", { "accept-encoding": "gzip, br;q=0" })).toBe("next");
    expect(await ask(sb, "/_next/static/chunks/app.js", { "accept-encoding": "br", range: "bytes=0-10" })).toBe("next");
    expect(await ask(sb, "/_next/static/chunks/app.js", { "accept-encoding": "br" }, "POST")).toBe("next");
    expect(await ask(sb, "/_next/static/chunks/app.js", { "accept-encoding": "gzip;q=1.0, br;q=0.8" })).not.toBe("next");
  });

  it("leaves everything else alone: other paths, other kinds of file, tiny files, files that are not there", async () => {
    const sb = new StaticBrotli(dir);
    for (const url of ["/play/ABCDE", "/_next/static/chunks/font.woff2", "/_next/static/chunks/tiny.js", "/_next/static/chunks/missing.js", "/_next/image?url=x.js"]) {
      expect(await ask(sb, url), url).toBe("next");
    }
  });

  it("never reads outside its own folder", async () => {
    const sb = new StaticBrotli(dir);
    for (const url of ["/_next/static/../secret.js", "/_next/static/%2e%2e/secret.js", "/_next/static/chunks/..%2f..%2fsecret.js", `/_next/static/${encodeURIComponent(outside)}`, "/_next/static/%00.js", "/_next/static/%E0%A4%A.js"]) {
      expect(await ask(sb, url), url).toBe("next");
    }
  });

  it("packs each file once, and can do them all ahead of the first visitor", async () => {
    const sb = new StaticBrotli(dir);
    expect(await sb.warm()).toBe(2);
    const first = await ask(sb, "/_next/static/chunks/app.js");
    const again = await ask(sb, "/_next/static/chunks/app.js");
    // The very same bytes in memory, not a second packing.
    expect(first !== "next" && again !== "next" && first.body === again.body).toBe(true);
  });
});
