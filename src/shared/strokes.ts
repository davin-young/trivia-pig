/**
 * Handwriting is stored as vector stroke data so it scales crisply on a TV.
 * Points are in the drawing's own coordinate space (w × h), pressure 0..1.
 *
 * Nothing here needs the validation library, so pages can use it without shipping that
 * library to every phone. The schemas that check a drawing are in strokeSchema.ts.
 */
export const LIMITS = {
  maxStrokes: 300,
  maxPointsPerStroke: 1500,
  maxTotalPoints: 30000,
};

/** One stroke of the pen. Checked on the way in by strokeSchema (strokeSchema.ts). */
export interface Stroke {
  /** "#rrggbb" or the special "rainbow" brush */
  c: string;
  /** brush size in drawing units */
  s: number;
  fx?: "glow";
  p: [number, number, number][];
}

export interface Drawing {
  v: 1;
  w: number;
  h: number;
  strokes: Stroke[];
}

export const NAME_CANVAS = { w: 600, h: 240 };
export const FINAL_CANVAS = { w: 800, h: 450 };
export const AVATAR_CANVAS = { w: 300, h: 300 };

/** Bright swatches tuned to read on the dark-blue display. */
export const PALETTE = [
  "#ffffff",
  "#ffd23f",
  "#ff8c42",
  "#ff5d73",
  "#ff7ad9",
  "#c792ff",
  "#7bdff2",
  "#4ff0b1",
  "#b8f35d",
  "#f2e9dc",
];

export const BRUSH_SIZES = { thin: 6, medium: 11, thick: 18 } as const;

export function isEmptyDrawing(d: Drawing | null | undefined): boolean {
  return !d || d.strokes.length === 0;
}

/** Round coordinates so payloads stay small. */
export function compactDrawing(d: Drawing): Drawing {
  return {
    ...d,
    strokes: d.strokes.map((s) => ({
      ...s,
      p: s.p.map(([x, y, pr]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10, Math.round(pr * 100) / 100]),
    })),
  };
}
