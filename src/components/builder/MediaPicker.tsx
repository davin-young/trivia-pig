"use client";

import { useEffect, useRef, useState } from "react";
import type { Media } from "@/shared/board";
import { MediaView, youtubeId } from "@/components/game";
import { AudioRecorder, recordingMime } from "./AudioRecorder";

/** Longest side worth sending: the big screen is a 1080p TV. */
const MAX_SIDE = 1920;

/** Animated WebP and PNG keep a marker near the start. Drawing one would keep only its first frame. */
async function isAnimated(file: File): Promise<boolean> {
  const head = new TextDecoder("latin1").decode(await file.slice(0, 4096).arrayBuffer());
  return head.includes("ANIM") || head.includes("acTL");
}

/**
 * A large photo made smaller before it is sent, for the upload and for every phone and TV that
 * loads it later. Anything that cannot be shrunk safely is sent as it is.
 */
export async function shrinkPhoto(file: File): Promise<File> {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) return file;
  try {
    if (await isAnimated(file)) return file;
    // from-image: phones store photos sideways with a note saying which way is up.
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = MAX_SIDE / Math.max(bmp.width, bmp.height);
    if (scale >= 1) return file;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    const ctx = canvas.getContext("2d")!;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    const encode = (type: string) => new Promise<Blob | null>((r) => canvas.toBlob(r, type, 0.85));
    let blob = await encode("image/webp");
    if (blob?.type !== "image/webp") {
      // Safari cannot write WebP and hands back a PNG. JPEG has no transparency, so look first.
      const seeThrough = file.type !== "image/jpeg" && ctx.getImageData(0, 0, canvas.width, canvas.height).data.some((v, i) => i % 4 === 3 && v < 255);
      if (!seeThrough) blob = await encode("image/jpeg");
    }
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.\w+$/, "") + (blob.type === "image/webp" ? ".webp" : blob.type === "image/jpeg" ? ".jpg" : ".png"), { type: blob.type });
  } catch {
    return file;
  }
}

/** Does this address show a picture? "unknown" when the site is too slow to say. */
export function probeImage(url: string, timeoutMs = 8000): Promise<"ok" | "bad" | "unknown"> {
  return new Promise((resolve) => {
    const img = new Image();
    const timer = setTimeout(() => resolve("unknown"), timeoutMs);
    img.onload = () => (clearTimeout(timer), resolve("ok"));
    // Offline, every picture fails, which says nothing about the link.
    img.onerror = () => (clearTimeout(timer), resolve(navigator.onLine ? "bad" : "unknown"));
    img.src = url;
  });
}

export async function uploadFile(original: File): Promise<Media> {
  const file = await shrinkPhoto(original);
  const fd = new FormData();
  fd.append("file", file);
  const res = await fetch("/api/media", { method: "POST", body: fd });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? "Upload failed");
  return { type: data.type === "audio" ? "audio" : data.type === "video" ? "video" : "image", url: data.url };
}

/** Guess the media type of a pasted URL. */
export function mediaFromUrl(url: string): Media | null {
  const u = url.trim();
  if (!/^(https?:\/\/|\/media\/)/i.test(u)) return null;
  if (youtubeId(u) && /youtu/i.test(u)) return { type: "youtube", url: u };
  if (/\.(mp3|ogg|wav|m4a|aac|weba)(\?|$)/i.test(u)) return { type: "audio", url: u };
  if (/\.(mp4|webm|mov|m4v)(\?|$)/i.test(u)) return { type: "video", url: u };
  return { type: "image", url: u };
}

/**
 * Media slot for a clue or an answer: drag & drop, paste, or pick an image /
 * audio / video file, or paste a video/audio/YouTube/image URL. On phones it can also
 * take a photo or record a sound clip.
 */
export function MediaPicker({ label, value, onChange }: { label: string; value: Media | null | undefined; onChange: (m: Media | null) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [url, setUrl] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const [recording, setRecording] = useState(false);
  const [checking, setChecking] = useState(false);
  /** A link that did not load as a picture, waiting for "Add anyway". */
  const [doubtful, setDoubtful] = useState<Media | null>(null);
  // Known only in the browser, so decided after mount.
  const [can, setCan] = useState({ camera: false, mic: false });
  useEffect(() => {
    const camera = "capture" in HTMLInputElement.prototype || matchMedia("(any-pointer: coarse)").matches;
    setCan({ camera, mic: !!recordingMime() });
  }, []);

  async function handleFile(file: File | undefined | null) {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      onChange(await uploadFile(file));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="text-sm text-white/70">{label}</div>
      {value ? (
        <div className="flex flex-col gap-2 rounded-xl border border-line bg-black/20 p-2">
          <MediaView media={value} className="max-h-40 max-w-full rounded" />
          <div className="flex items-center gap-2 text-xs text-white/50">
            <span className="min-w-0 flex-1 truncate">{value.type} · {value.url}</span>
            <button type="button" className="rounded border border-line px-2 py-1 text-red-300 hover:bg-red-500/20" onClick={() => onChange(null)}>
              Remove
            </button>
          </div>
        </div>
      ) : (
        <div
          tabIndex={0}
          role="button"
          aria-label={`${label}: drop, paste, or click to upload`}
          onClick={() => fileRef.current?.click()}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && fileRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            void handleFile(e.dataTransfer.files[0]);
          }}
          onPaste={(e) => {
            const file = [...e.clipboardData.files][0];
            if (file) {
              e.preventDefault();
              void handleFile(file);
            }
          }}
          className={`grid min-h-20 cursor-pointer place-items-center rounded-xl border-2 border-dashed p-3 text-center text-sm transition ${
            over ? "border-gold bg-gold/10" : "border-line text-white/50 hover:border-white/40"
          }`}
        >
          {busy ? "Uploading…" : "Drop an image, audio or video file — or click, or paste"}
        </div>
      )}
      {!value && !busy && (can.camera || can.mic) && (
        <div className="flex flex-wrap gap-2">
          {can.camera && (
            <button type="button" className="btn-ghost !px-3 !py-1.5 text-sm" onClick={() => cameraRef.current?.click()}>
              📷 Take photo
            </button>
          )}
          {can.mic && !recording && (
            <button type="button" className="btn-ghost !px-3 !py-1.5 text-sm" onClick={() => setRecording(true)}>
              🎙️ Record audio
            </button>
          )}
        </div>
      )}
      {!value && !busy && recording && (
        <AudioRecorder
          onCancel={() => setRecording(false)}
          onUse={(file) => {
            setRecording(false);
            void handleFile(file);
          }}
        />
      )}
      <input
        ref={cameraRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          void handleFile(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp,audio/*,video/mp4,video/webm"
        className="hidden"
        onChange={(e) => {
          void handleFile(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {!value && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const m = mediaFromUrl(url);
            if (!m) return setError("Enter an http(s) URL");
            setError(null);
            setDoubtful(null);
            void (async () => {
              if (m.type === "image") {
                setChecking(true);
                const found = await probeImage(m.url);
                setChecking(false);
                if (found === "bad") return setDoubtful(m);
              }
              onChange(m);
              setUrl("");
            })();
          }}
        >
          <input className="input !py-1.5 text-sm" placeholder="…or paste a YouTube / video / audio / image URL" value={url} disabled={checking} onChange={(e) => (setUrl(e.target.value), setDoubtful(null))} />
          <button className="btn-ghost !px-3 !py-1.5 text-sm" disabled={!url.trim() || checking}>
            {checking ? "Checking…" : "Add"}
          </button>
        </form>
      )}
      {doubtful && !value && (
        <div role="alert" className="flex flex-col items-start gap-2 rounded-xl border border-amber-400/50 bg-amber-500/10 p-3 text-sm">
          <p>That link does not open as a picture; it may be a web page. Right-click the picture itself, choose Copy image, and paste it here.</p>
          <button
            type="button"
            className="btn-ghost !px-3 !py-1.5 text-sm pointer-coarse:min-h-11"
            onClick={() => {
              onChange(doubtful);
              setDoubtful(null);
              setUrl("");
            }}
          >
            Add anyway
          </button>
        </div>
      )}
      {error && <div className="text-sm text-red-300">{error}</div>}
    </div>
  );
}
