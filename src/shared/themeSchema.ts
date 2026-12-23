import { z } from "zod";
import { FONT_IDS, HEX_COLOR, type BoardTheme } from "./theme";

const hex = z.string().regex(HEX_COLOR);

/** The check a saved theme has to pass (the shape and the colour maths are in theme.ts). */
export const boardThemeSchema = z.object({
  board: hex,
  accent: hex,
  font: z.enum(FONT_IDS).default("classic"),
});

// The schema and the hand-written shape have to stay the same thing.
true satisfies z.infer<typeof boardThemeSchema> extends BoardTheme ? (BoardTheme extends z.infer<typeof boardThemeSchema> ? true : false) : false;
