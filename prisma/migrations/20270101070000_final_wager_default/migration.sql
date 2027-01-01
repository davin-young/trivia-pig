-- Final wagers of any amount used to be on unless a host turned it off, and "save as my
-- defaults" wrote that down with every other setting. It is off now unless a host chooses it
-- (a player with no points could bet their way to the win). Forget the saved value, so every
-- host's new games get the new rule; anyone who wants the old one can turn it on and save again.
UPDATE "User"
SET "gameDefaults" = "gameDefaults" - 'finalAnyWager'
WHERE jsonb_typeof("gameDefaults") = 'object' AND "gameDefaults" ? 'finalAnyWager';
