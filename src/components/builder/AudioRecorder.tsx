"use client";

import { useEffect, useRef, useState } from "react";

export const MAX_RECORD_SECONDS = 60;

/** iPhone Safari records (and can only play) MP4, so prefer it; Chrome/Firefox fall back to WebM. */
const RECORD_TYPES = ["audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/webm;codecs=opus", "audio/webm"];

export function recordingMime(): string | null {
  if (typeof window === "undefined" || typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) return null;
  return RECORD_TYPES.find((t) => MediaRecorder.isTypeSupported(t)) ?? null;
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

type Stage = { at: "idle" } | { at: "asking" } | { at: "recording"; started: number } | { at: "done"; blob: Blob; url: string; seconds: number };

/** Record a short clip with the microphone: record, stop, listen back, then use it or try again. */
export function AudioRecorder({ onUse, onCancel }: { onUse: (file: File) => void; onCancel: () => void }) {
  const [stage, setStage] = useState<Stage>({ at: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const rec = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const urlRef = useRef<string | null>(null);

  const releaseMic = () => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  };
  const dropTake = () => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
  };

  useEffect(
    () => () => {
      if (rec.current?.state === "recording") {
        rec.current.ondataavailable = null;
        rec.current.onstop = null;
        rec.current.stop();
      }
      releaseMic();
      dropTake();
    },
    [],
  );

  const recording = stage.at === "recording";
  const started = recording ? stage.started : 0;
  useEffect(() => {
    if (!started) return;
    setElapsed(0);
    const id = setInterval(() => {
      const s = (Date.now() - started) / 1000;
      setElapsed(s);
      if (s >= MAX_RECORD_SECONDS && rec.current?.state === "recording") rec.current.stop();
    }, 250);
    return () => clearInterval(id);
  }, [started]);

  async function start() {
    const mime = recordingMime();
    if (!mime) return setError("This browser can't record audio.");
    setError(null);
    dropTake();
    setStage({ at: "asking" });
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      setStage({ at: "idle" });
      const name = (e as DOMException).name;
      return setError(
        name === "NotAllowedError" || name === "SecurityError"
          ? "Microphone access was blocked. Allow the microphone for this site in your browser settings, then try again."
          : name === "NotFoundError"
            ? "No microphone found."
            : "Couldn't start the microphone.",
      );
    }
    const chunks: Blob[] = [];
    const r = new MediaRecorder(stream.current, { mimeType: mime });
    const started = Date.now();
    r.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    r.onstop = () => {
      releaseMic();
      const blob = new Blob(chunks, { type: (r.mimeType || mime).split(";")[0] });
      if (!blob.size) {
        setStage({ at: "idle" });
        return setError("Nothing was recorded. Try again.");
      }
      urlRef.current = URL.createObjectURL(blob);
      setStage({ at: "done", blob, url: urlRef.current, seconds: Math.min(MAX_RECORD_SECONDS, (Date.now() - started) / 1000) });
    };
    rec.current = r;
    r.start(1000);
    setStage({ at: "recording", started });
  }

  function stop() {
    if (rec.current?.state === "recording") rec.current.stop();
  }

  function use() {
    if (stage.at !== "done") return;
    const ext = stage.blob.type.includes("webm") ? "webm" : "m4a";
    onUse(new File([stage.blob], `recording.${ext}`, { type: stage.blob.type }));
  }

  function discard() {
    dropTake();
    setStage({ at: "idle" });
  }

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-line bg-black/20 p-3 text-sm">
      {stage.at === "done" ? (
        <>
          <audio src={stage.url} controls className="w-full" />
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-primary !px-3 !py-1.5" onClick={use}>
              Use this ({clock(stage.seconds)})
            </button>
            <button type="button" className="btn-ghost !px-3 !py-1.5" onClick={discard}>
              Discard
            </button>
          </div>
        </>
      ) : recording ? (
        <div className="flex items-center gap-3">
          <span className="h-3 w-3 animate-pulse rounded-full bg-red-500" aria-hidden />
          <span className="money tabular-nums" aria-live="off">
            {clock(elapsed)} / {clock(MAX_RECORD_SECONDS)}
          </span>
          <button type="button" className="btn-primary ml-auto !px-3 !py-1.5" onClick={stop}>
            ■ Stop
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn-primary !px-3 !py-1.5" onClick={() => void start()} disabled={stage.at === "asking"}>
            {stage.at === "asking" ? "Waiting for the microphone…" : "● Record"}
          </button>
          <span className="text-xs text-white/50">Up to {MAX_RECORD_SECONDS} seconds.</span>
        </div>
      )}
      {error && <div className="text-red-300">{error}</div>}
      <button type="button" className="self-start text-xs text-white/50 underline" onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}
