import { describe, expect, it } from "vitest";
import { assetsOf } from "./pageAssets";

describe("what a page makes a browser fetch up front", () => {
  const html = `<html><head>
    <link rel="stylesheet" href="/_next/static/chunks/app.css" data-precedence="next"/>
    <link rel="preload" as="script" fetchPriority="low" href="/_next/static/chunks/runtime.js"/>
    <link rel="preload" as="image" href="/hero.png"/>
    <link rel="icon" href="/favicon.svg"/>
    <script src="/_next/static/chunks/main.js" async=""></script>
    <script src="/_next/static/chunks/polyfills.js" noModule=""></script>
    <script src="https://elsewhere.example/x.js"></script>
    <script>inline()</script>
  </head></html>`;

  it("counts scripts, styles and preloads in the HTML", () => {
    expect(assetsOf(html).now).toEqual(["/_next/static/chunks/main.js", "/_next/static/chunks/app.css", "/_next/static/chunks/runtime.js"]);
  });

  it("leaves out scripts only an old browser would fetch, and says which", () => {
    expect(assetsOf(html).old).toEqual(["/_next/static/chunks/polyfills.js"]);
  });

  it("counts what the answer's Link header preloads: that is where the fonts are", () => {
    const link = '</_next/static/media/a.woff2>; rel=preload; as="font"; crossorigin=""; type="font/woff2", </_next/static/media/b.woff2>; rel=preload; as="font"; crossorigin="", </other>; rel=canonical, </pic.png>; rel=preload; as="image"';
    expect(assetsOf("", link).now).toEqual(["/_next/static/media/a.woff2", "/_next/static/media/b.woff2"]);
  });

  it("reads tags whatever case they are written in", () => {
    expect(assetsOf('<SCRIPT SRC="/a.js"></SCRIPT><LINK REL="stylesheet" HREF="/a.css"/>').now).toEqual(["/a.js", "/a.css"]);
  });

  it("counts a file once however many times it is asked for", () => {
    expect(assetsOf('<script src="/a.js"></script><link rel="preload" as="script" href="/a.js"/>', '</a.js>; rel=preload; as="script"').now).toEqual(["/a.js"]);
  });
});
