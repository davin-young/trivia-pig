/**
 * The size of a clue's text on the big screen, as a CSS length: the longer the text, the smaller.
 * Never too small to read on a phone (on a TV the 15px never counts). The editor's preview uses it too.
 */
export function clueSize(text: string, hasMedia: boolean, share = 1): string {
  const len = text.length;
  const base = len < 60 ? 7.5 : len < 120 ? 6 : len < 200 ? 5 : 4;
  return `max(15px, ${(base * (hasMedia ? 0.7 : 1) * share).toFixed(2)}vmin)`;
}
