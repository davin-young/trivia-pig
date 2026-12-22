/**
 * Everything the page tells a current browser to fetch before it can run (`now`), and the
 * scripts only an old browser would fetch (`old`).
 */
export function assetsOf(html: string, linkHeader = ""): { now: string[]; old: string[] } {
  const now = new Set<string>();
  const old = new Set<string>();
  for (const m of html.matchAll(/<script\b[^>]*>/gi)) {
    const src = /\bsrc="([^"]+)"/i.exec(m[0])?.[1];
    if (src) (/\bnomodule\b/i.test(m[0]) ? old : now).add(src);
  }
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    const href = /\bhref="([^"]+)"/i.exec(tag)?.[1];
    const rel = /\brel="([^"]+)"/i.exec(tag)?.[1] ?? "";
    if (!href) continue;
    if (rel.includes("stylesheet") || (rel.includes("preload") && /\bas="(script|style|font)"/i.test(tag)) || rel.includes("modulepreload")) now.add(href);
  }
  // Link: </a.woff2>; rel=preload; as="font", </b.js>; rel=preload; as="script"
  for (const m of linkHeader.matchAll(/<([^>]+)>([^,]*)/g)) {
    if (/\brel="?[^;"]*\b(preload|modulepreload)\b/.test(m[2]) && (/\bas="?(script|style|font)"?/.test(m[2]) || /modulepreload/.test(m[2]))) now.add(m[1]);
  }
  const local = (set: Set<string>) => [...set].map((h) => h.replace(/&amp;/g, "&")).filter((h) => h.startsWith("/") && !h.startsWith("//"));
  return { now: local(now), old: local(old).filter((h) => !now.has(h)) };
}
