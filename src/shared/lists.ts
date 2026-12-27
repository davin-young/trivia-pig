/**
 * Plain lists both the pages and the server use. Kept apart from protocol.ts so that a page
 * which only needs a list does not pull in every message schema and the validation library.
 */
export const SOUNDBOARD = ["applause", "boo", "drumroll", "timer", "ding", "buzzer", "laugh", "fanfare"] as const;
export type SoundboardId = (typeof SOUNDBOARD)[number];

/** Emoji players can send to the big screen. */
export const REACTIONS = ["👏", "😂", "🔥", "😱", "🤔", "💀", "🎉", "❤️"] as const;

/** Every practice bot's player id starts with this, in saved games too. */
export const BOT_ID_PREFIX = "bot_";
export const BOT_NAMES = ["Botty McBuzz", "Ada Bot", "Sir Buzzalot", "Robo Trebek", "Quizzy", "Beep Boop", "Dot Matrix", "Captain Clue"];

export const TEAM_COLORS = ["#ff5d73", "#4ff0b1", "#ffd23f", "#7bdff2", "#c792ff", "#ff8c42", "#b8f35d", "#ff7ad9", "#f2e9dc", "#ffffff"];

/** The label of the timer that counts down a break ("Back in 9:42" on the big screen). */
export const BREAK_TIMER = "break";
