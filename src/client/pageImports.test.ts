import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The game pages must not pull in the validation library (zod). It is only needed where
 * messages are checked, on the server, and it was 31 KB of every phone's download until the
 * shared files were split (strokes.ts / strokeSchema.ts, theme.ts / themeSchema.ts, lists.ts).
 * One careless `import { SOMETHING } from "@/shared/protocol"` in a page brings it back, so
 * this follows the imports of each page the way the bundler does and says which chain did it.
 */
const src = path.resolve(__dirname, "..");

function resolve(from: string, spec: string): string | null {
  const base = spec.startsWith("@/") ? path.join(src, spec.slice(2)) : spec.startsWith(".") ? path.resolve(path.dirname(from), spec) : null;
  if (!base) return spec === "zod" || spec.startsWith("zod/") ? "zod" : null;
  for (const c of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")]) if (/\.tsx?$/.test(c) && existsSync(c)) return c;
  return null;
}

/** What a file imports for real: `import type` and imports of nothing but types cost nothing. */
function importsOf(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const out: string[] = [];
  for (const m of text.matchAll(/^(?:import|export)\s+(type\s+)?([^;]*?)\s+from\s+"([^"]+)"/gms)) {
    if (m[1]) continue;
    const braces = /^\{([^}]*)\}$/s.exec(m[2].trim());
    if (braces && braces[1].split(",").map((s) => s.trim()).filter(Boolean).every((n) => n.startsWith("type "))) continue;
    const to = resolve(file, m[3]);
    if (to) out.push(to);
  }
  for (const m of text.matchAll(/^import\s+"([^"]+)"/gm)) {
    const to = resolve(file, m[1]);
    if (to) out.push(to);
  }
  return out;
}

/** The chains of imports by which `entry` reaches zod, shortest first. */
function chainsToZod(entry: string): string[] {
  const from = new Map<string, string | null>([[entry, null]]);
  const queue = [entry];
  const chains: string[] = [];
  while (queue.length) {
    const file = queue.shift()!;
    for (const to of importsOf(file)) {
      if (to === "zod") {
        const chain = [];
        for (let x: string | null | undefined = file; x; x = from.get(x)) chain.unshift(path.relative(src, x));
        chains.push(`${chain.join(" -> ")} -> zod`);
      } else if (!from.has(to)) {
        from.set(to, file);
        queue.push(to);
      }
    }
  }
  return chains;
}

describe("what the game pages download", () => {
  for (const page of ["app/play/[code]/PlayerClient.tsx", "app/display/[code]/DisplayClient.tsx", "app/host/[code]/HostClient.tsx", "app/join/page.tsx"]) {
    it(`${page} does not pull in the validation library`, () => {
      expect(chainsToZod(path.join(src, page))).toEqual([]);
    });
  }

  it("would notice if it did (the check itself works)", () => {
    expect(chainsToZod(path.join(src, "shared/protocol.ts")).length).toBeGreaterThan(0);
  });
});
