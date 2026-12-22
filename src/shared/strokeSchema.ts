import { z } from "zod";
import { LIMITS, type Drawing, type Stroke } from "./strokes";

/** The checks a drawing has to pass on its way into the server (the shapes are in strokes.ts). */
const coord = z.number().finite().min(-50).max(5000);
export const strokeSchema = z.object({
  /** "#rrggbb" or the special "rainbow" brush */
  c: z.union([z.string().regex(/^#[0-9a-fA-F]{6}$/), z.literal("rainbow")]),
  /** brush size in drawing units */
  s: z.number().min(1).max(60),
  fx: z.enum(["glow"]).optional(),
  p: z.array(z.tuple([coord, coord, z.number().min(0).max(1)])).min(1).max(LIMITS.maxPointsPerStroke),
});

export const drawingSchema = z
  .object({
    v: z.literal(1),
    w: z.number().int().min(50).max(2000),
    h: z.number().int().min(20).max(2000),
    strokes: z.array(strokeSchema).max(LIMITS.maxStrokes),
  })
  .refine((d) => d.strokes.reduce((n, s) => n + s.p.length, 0) <= LIMITS.maxTotalPoints, {
    message: "Drawing has too many points",
  });

// The schemas and the hand-written shapes have to stay the same thing.
true satisfies z.infer<typeof strokeSchema> extends Stroke ? (Stroke extends z.infer<typeof strokeSchema> ? true : false) : false;
true satisfies z.infer<typeof drawingSchema> extends Drawing ? (Drawing extends z.infer<typeof drawingSchema> ? true : false) : false;
