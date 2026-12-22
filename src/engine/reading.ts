/**
 * How long a clue needs to be read aloud before buzzers open automatically:
 * about 3 words per second plus a beat, between 2 and 15 seconds.
 */
export function readingTimeMs(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.min(15_000, Math.max(2_000, 1_200 + words * 330));
}
