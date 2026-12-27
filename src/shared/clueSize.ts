/** Clue lettering on the big screen, in vmin: the longer the text, the smaller. The editor's preview uses it too. */
export function clueSize(text: string, hasMedia: boolean) {
  const len = text.length;
  const base = len < 60 ? 7.5 : len < 120 ? 6 : len < 200 ? 5 : 4;
  return hasMedia ? base * 0.7 : base;
}
