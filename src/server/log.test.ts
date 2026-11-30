import { describe, expect, it } from "vitest";
import { clean, deviceOf } from "./log";

describe("event log", () => {
  it("trims what it is given", () => {
    const out = clean({ a: "x".repeat(1000), b: { c: { d: { e: 1 } } }, list: Array.from({ length: 50 }, (_, i) => i), err: new Error("boom") }) as Record<string, unknown>;
    expect((out.a as string).length).toBe(301);
    expect(out.b).toEqual({});
    expect(out.list).toHaveLength(20);
    expect(out.err).toBe("boom");
  });
  it("keeps a forged line break inside one JSON line", () => {
    expect(JSON.stringify(clean({ msg: 'a\n{"ev":"fake"}' }))).not.toContain("\n");
  });
  it("names devices", () => {
    expect(deviceOf("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1")).toBe("iPhone Safari");
    expect(deviceOf("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36")).toBe("Android Chrome");
    expect(deviceOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0")).toBe("Windows Edge");
    expect(deviceOf(undefined)).toBe("unknown");
  });
});
