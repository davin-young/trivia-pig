-- A phone or TV that was asleep when the next game started asks "what came after this game?"
-- when it comes back (src/server/nextGame.ts).
CREATE INDEX "Game_rematchOfId_idx" ON "Game"("rematchOfId");

-- A paired device that follows the room to the next game keeps the end time of its first pairing.
ALTER TABLE "PairingToken" ADD COLUMN "grantUntil" TIMESTAMP(3);
