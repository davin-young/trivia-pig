// Who is where. Everybody with the same score has the same place, as on the big screen.

export interface Standing {
  /** 1 for the lead; 0 for someone who is not in the list. */
  place: number;
  /** Somebody else has the same score. */
  tied: boolean;
}

export function standingOf(id: string | null, ids: readonly string[], scores: Readonly<Record<string, number>>): Standing {
  if (id === null || !ids.includes(id)) return { place: 0, tied: false };
  const mine = scores[id] ?? 0;
  return {
    place: 1 + ids.filter((x) => (scores[x] ?? 0) > mine).length,
    tied: ids.some((x) => x !== id && (scores[x] ?? 0) === mine),
  };
}
