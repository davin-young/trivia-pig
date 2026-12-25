-- "How the buzzer did" for a finished game, kept with the game so the results page can show it
-- after the event-log files it was built from have been rotated away.
ALTER TABLE "Game" ADD COLUMN "buzzSummary" JSONB;
