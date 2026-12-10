import { describe, expect, it } from "vitest";
import { mimeForKey, sniffMedia } from "./storage";

function box(type: string, ...children: Buffer[]): Buffer {
  const body = Buffer.concat(children);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, body]);
}
const ftyp = (brand: string) => box("ftyp", Buffer.from(`${brand}\0\0\0\0isommp41`, "latin1"));
const trak = (handler: string) => box("trak", box("mdia", box("hdlr", Buffer.alloc(8), Buffer.from(handler, "latin1"), Buffer.alloc(13))));

describe("sniffMedia", () => {
  it("keeps recognising images and plain audio", () => {
    expect(sniffMedia(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))?.mime).toBe("image/png");
    expect(sniffMedia(Buffer.from("ID3\u0004\0\0\0\0", "latin1"))?.kind).toBe("audio");
    expect(sniffMedia(Buffer.from("<svg></svg>"))).toBeNull();
  });

  it("tells a phone's audio-only MP4 recording (iPhone Safari) from a video", () => {
    const iphone = Buffer.concat([ftyp("iso5"), box("moov", box("mvhd", Buffer.alloc(20)), trak("soun")), box("mdat", Buffer.from("vide hdlr noise"))]);
    expect(sniffMedia(iphone)).toEqual({ ext: "m4a", mime: "audio/mp4", kind: "audio" });
    expect(sniffMedia(Buffer.concat([ftyp("M4A "), box("mdat", Buffer.alloc(4))]))?.kind).toBe("audio");

    // moov after mdat, as many cameras write it
    const video = Buffer.concat([ftyp("isom"), box("mdat", Buffer.alloc(64)), box("moov", trak("vide"), trak("soun"))]);
    expect(sniffMedia(video)).toEqual({ ext: "mp4", mime: "video/mp4", kind: "video" });
    // no readable moov: stays a video, as before
    expect(sniffMedia(Buffer.concat([ftyp("isom"), Buffer.from([0, 0, 0, 2])]))?.kind).toBe("video");
  });

  it("tells an audio-only WebM recording (Chrome, Firefox) from a video", () => {
    const ebml = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]);
    const audio = Buffer.concat([ebml, Buffer.from("webm....\u0086\u0086A_OPUS", "latin1")]);
    expect(sniffMedia(audio)).toEqual({ ext: "weba", mime: "audio/webm", kind: "audio" });
    const video = Buffer.concat([ebml, Buffer.from("webm....\u0086\u0085V_VP8....\u0086\u0086A_OPUS", "latin1")]);
    expect(sniffMedia(video)).toEqual({ ext: "webm", mime: "video/webm", kind: "video" });
  });

  it("serves the new audio extensions with audio types", () => {
    expect(mimeForKey("u/x.m4a")).toBe("audio/mp4");
    expect(mimeForKey("u/x.weba")).toBe("audio/webm");
  });
});
