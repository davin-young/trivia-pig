"use client";

// The parts of the phone page that its first screens (join, lobby, between clues, the buzzer) do
// not draw. Each is fetched apart from the page, so a phone downloads less before it can buzz.

import { lazy } from "react";

const loadFinal = () => import("./Final").then((m) => ({ default: m.FinalPlayer }));
const loadFinished = () => import("./Finished").then((m) => ({ default: m.Finished }));
const loadAllPlay = () => import("./AllPlay").then((m) => ({ default: m.AllPlayPlayer }));
const loadAudience = () => import("./Audience").then((m) => ({ default: m.AudienceStage }));
// The Daily Double wager and the vote on a ruling: a few times a game at most.
const loadDdWager = () => import("./extras").then((m) => ({ default: m.DdWagerCard }));
const loadVote = () => import("./extras").then((m) => ({ default: m.VoteCard }));

export const FinalPlayer = lazy(loadFinal);
export const Finished = lazy(loadFinished);
export const AllPlayPlayer = lazy(loadAllPlay);
export const AudienceStage = lazy(loadAudience);
export const DdWagerCard = lazy(loadDdWager);
export const VoteCard = lazy(loadVote);

/**
 * Fetch them all ahead of need, so none is fetched at the moment it must appear. The page calls
 * this once it is up and has had a quiet moment. A fetch that fails is tried again when the part
 * is drawn.
 */
export function warmLazyParts() {
  for (const load of [loadDdWager, loadVote, loadAllPlay, loadFinal, loadFinished, loadAudience]) void load().catch(() => {});
}
