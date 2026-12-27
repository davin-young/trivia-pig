import { describe, expect, it } from "vitest";
import { normaliseTvCode, TV_LINK_TTL_MS, TvLinks } from "./tvLinks";

function setup(max?: number) {
  let now = 1_700_000_000_000;
  const links = new TvLinks(() => now, max);
  return { links, advance: (ms: number) => (now += ms) };
}

describe("connecting a TV by its code", () => {
  it("tells the waiting screen, and only it, which display page to open", () => {
    const { links } = setup();
    const tv = links.create()!;
    const other = links.create()!;
    expect(tv.code).toMatch(/^[A-Z2-9]{6}$/);
    expect(links.ask(tv.key)).toEqual({ state: "waiting" });
    expect(links.connect(tv.code, "ABCDE")).toBe(true);
    // The whole answer: a path to the display, no title, no host access.
    expect(links.ask(tv.key)).toEqual({ state: "open", path: "/display/ABCDE" });
    expect(links.ask(tv.key)).toEqual({ state: "open", path: "/display/ABCDE" }); // a lost reply can be asked for again
    expect(links.ask(other.key)).toEqual({ state: "waiting" });
  });

  it("does not answer to the code on the glass", () => {
    const { links } = setup();
    const tv = links.create()!;
    links.connect(tv.code, "ABCDE");
    expect(links.ask(tv.code)).toEqual({ state: "expired" });
    expect(links.ask("")).toEqual({ state: "expired" });
    expect(links.ask("x".repeat(5000))).toEqual({ state: "expired" });
  });

  it("connects once: a second host cannot take the screen over with the same code", () => {
    const { links } = setup();
    const tv = links.create()!;
    expect(links.connect(tv.code, "ABCDE")).toBe(true);
    expect(links.waiting(tv.code)).toBe(false);
    expect(links.connect(tv.code, "ZZZZZ")).toBe(false);
    expect(links.ask(tv.key)).toMatchObject({ path: "/display/ABCDE" });
    expect(links.connect("NOSUCH", "ABCDE")).toBe(false);
  });

  it("forgets the screen after a few minutes", () => {
    const { links, advance } = setup();
    const tv = links.create()!;
    advance(TV_LINK_TTL_MS + 1);
    expect(links.waiting(tv.code)).toBe(false);
    expect(links.connect(tv.code, "ABCDE")).toBe(false);
    expect(links.ask(tv.key)).toEqual({ state: "expired" });
  });

  it("holds a limited number, and makes room as they expire", () => {
    const { links, advance } = setup(3);
    for (let i = 0; i < 3; i++) expect(links.create()).not.toBeNull();
    expect(links.create()).toBeNull();
    advance(TV_LINK_TTL_MS + 1);
    expect(links.create()).not.toBeNull();
  });

  it("reads a typed code whichever way it is written", () => {
    expect(normaliseTvCode(" k7p-mq4 ")).toBe("K7PMQ4");
    expect(normaliseTvCode("K7P MQ4")).toBe("K7PMQ4");
    for (const bad of ["", "K7PM", "K7PMQ45", "K7PMQ!", "../../x"]) expect(normaliseTvCode(bad)).toBeNull();
  });
});
