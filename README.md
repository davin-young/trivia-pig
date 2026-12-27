# 🐷 Trivia Pig

A self-hosted, real-time quiz-show game in the style of Jeopardy!: a big-screen **display**, **host
controls** on a laptop, iPad, or phone, and **buzzers** on everyone's phone. Players sign their names by
hand, multi-color, and write their Final Jeopardy answers the same way.

Built to replace jeopardylabs.com, with a better board editor, real admin controls, and instant phone join.

**Open source.** The code lives at <https://github.com/davin-young/trivia-pig>, and you can host your
own copy (see [Quick start](#quick-start-docker)). A public instance runs at <https://triviapig.lol>.

> _Screenshots / GIFs:_
> `docs/screenshots/display-board.png` · `docs/screenshots/host-ipad.png` · `docs/screenshots/player-buzzer.png` · `docs/screenshots/final-reveal.gif`

## Features
- **Three synced views of one live game**
  - `/display/CODE`: no login, view-only, fullscreen, cast/AirPlay/HDMI friendly. Answers are never
    sent to it until revealed.
  - `/host/CODE`: full controls. It's responsive (laptop, iPad landscape/portrait, or phone) and has
    keyboard shortcuts on a laptop.
  - `/join` → `/play/CODE`: phone buzzer with lockout feedback, handwritten name, Final Jeopardy
    wager and answer.
- **Join screen.** Before the game, the display is a party-game style room screen: where to go, a
  big room code and QR, original lobby music, and a wall of hand-drawn name cards that pop in as
  people join. Cards resize to fit, so 3 players or 300 both fill the screen. There is no cap on
  players or teams unless the host sets one.
- **Player card (optional).** Tick "Remember me on this device" when joining and the next game
  starts with your name, signature and doodle filled in, and finished games add to your stats
  (games, wins, best score, right answers) at `/player`. The device is found again by a cookie
  holding a random secret; only its hash is stored. Signing in is optional and keeps the card on
  every device. A player can change or delete everything from that page. Nobody needs one to play.
- **Back to lobby.** If a game starts before everyone is ready, the host can send it back to the
  lobby until the first clue is opened. Everyone who joined stays.
- **Board themes.** Each board can have its own look: eight presets or your own board colour,
  accent colour and lettering. The big screen, phones and host controls all follow it. Colours are
  adjusted automatically if a pick would make clue text hard to read.
- **Board checklist.** The editor lists blank cells, clues with no answer, unnamed categories and a
  half-filled final round, and jumps to each one. Pressing Play with open items asks first.
- **Phone-friendly builder.** On a phone the editor shows one category at a time with large fields.
- **Party-game touches.**
  - *Practice buzz:* before the game starts the host can give everyone a go on the real buzzer, with no points, to see every phone work.
  - *Lobby games:* while the room waits, anyone can start a game from their phone and it plays out
    on the big screen. The host picks the game, shuffles them, restarts a round or stops it from
    the lobby screen, and can remove anything a player typed or drew. They never affect the trivia
    game, live in memory only, and can be turned off. Sixteen so far:
    - *Quick ones:* Pig race (tap fastest), Quick draw (tap first after GO), Stop the clock (stop
      a hidden clock at 7.00), Count the pigs, Tug of war (two sides).
    - *Against each other:* Hot potato (pass the mud bomb before it pops), Mud fight (throw, duck
      or scoop each turn), Pig sumo (steer your pig and bump the others out of the ring).
    - *Make something:* Doodle guess (one draws a secret word, the rest guess), Doodle chain (take
      turns on one drawing, then vote on a title), Caption vote (answer a silly prompt, vote for
      the best).
    - *Read the room:* Most likely to (vote for a player), Closest guess (a number question),
      Split the room (pick the side you think most people will pick).
    - *Skill:* Copy the pattern (repeat a growing run of colours), Pig maze (tilt the phone or use
      arrows to reach the corn first).

    Typed answers go through the same word filter as names. Each game has its own sounds on the
    big screen. Emoji reactions work in the lobby too.
  - *Everybody's in (off by default):* the host starts the game. Turn this on in Settings and
    the first player to join gets a crown and can start it from their phone, so a casual night
    needs no host device.
  - *Start countdown:* a "starting in 5…" countdown on the display; people can still join.
  - *Audience:* extra people join to watch, send reactions and cheer for a player. The most-cheered
    player wins a Crowd Favorite award. The audience can join even when the room is locked.
    An audience link (`/join?code=CODE&audience=1`) opens straight on "join the audience", and
    the host can set an audience limit.
  - *Boards from your AI:* `/ai` has a prompt to paste into any assistant and a box for its
    reply. Assistants that support MCP connect to `/mcp` and save boards straight to the account:
    add the address as a connector and sign in (OAuth), or use a personal token, which also
    works on `/api/v1/boards`. Either way an app reaches only its owner's boards, and can be
    disconnected from `/ai`.
  - *Spectators and streaming:* `/watch/CODE` lets anyone follow the game on their own screen
    without joining. For streaming software, `/display/CODE?obs=1` is the big screen with no
    buttons and sound that starts by itself (`&mute=1` for silence), and `/overlay/CODE` is a
    see-through score strip to lay over a camera (`?pos=top`, `?reactions=0`). Streamer mode
    keeps the room code and QR off the screen. The host copies all of these from Display.
  - *Doodle avatars:* an optional small drawing next to the name, shown on the join screen,
    podiums and winner screen.
  - *Winner gallery and shareable results:* the end screen shows everyone's card with awards and a
    QR code to a public, read-only results page (`/r/<game id>`).
  - *Play again:* the host picks the next board on the end screen and the whole room moves over,
    with the settings as they were at the end. A phone or TV that was asleep follows when it wakes.
  - *Family friendly:* one switch makes the host approve every drawing before it reaches the display.
  - *Take your seat back:* a player whose phone died picks their name on the join screen. Only
    seats with no connected phone can be taken.
  - *Accessibility:* 1.5× or 2× timers, and captions on the display for sound cues.
  - *Streamer mode:* keeps the room code and QR off the display.
- **Device pairing.** Hand the host controls to an iPad or phone by scanning a QR code. You can
  hand off as host, co-host, or scorekeeper (who sees only rulings and scores). The device keeps its controls when the room moves to
  the next game (18 hours from the scan), and a host or co-host can start that game from it.
  Online/reconnecting/offline status shows for every device.
- **Connect a TV by scanning it.** `/display` with no code shows a QR and a short TV code. Scan it
  with the phone you host with, pick the game, and the TV opens it.
- **Handwriting.** Names and Final answers are drawn with perfect-freehand. Strokes are stored as
  vector data, so they stay crisp on a 4K TV. You get 10 bright swatches plus a custom color, three
  brush sizes, an eraser, undo/redo, and rainbow and neon-glow brushes.
- **Server-authoritative game engine.** It's pure, tested, and event-sourced, so the host can
  **undo any step** (not just the last) and redo it. State persists to Postgres, so a refresh or
  dropped connection resumes exactly where you were.
- **Fair buzzers.** Buzzes are ordered by when the button was *pressed*, so the best Wi-Fi doesn't
  win (toggle in Settings). Each phone reads the server's clock and stamps its press; the server
  believes the stamp only as far as that phone's measured link allows. Every screen lights
  "buzzers open" at the same agreed instant on its own clock, the host's included. The server says
  who got in as soon as no slower phone can still turn up with an earlier press, and never later
  than a limit the host sets. An optional early-buzz lockout penalizes buzzing before the host
  unlocks, and a setting controls whether wrong answerers can buzz again. How it works, and how
  it is measured: [`docs/BUZZER.md`](docs/BUZZER.md).
- **Small on the wire.** After the first state, a screen is sent only what changed: a buzz is a
  couple of hundred bytes to each phone, where it used to be the whole game.
- **Measured.** A **Speed** panel on the host screen shows each phone's link, how long deciding a
  buzz took and what every message costs in bytes. Admins get the same figures for the whole
  server at `/api/admin/metrics`.
- **No timing the host.** When the host opens the buzzers they open a random 0.3 to 1 second later,
  so players have to react to the buzzers, not to the host's hand.
- **Hide answers on the host's screen.** One button keeps answers, unopened clues, Daily Doubles and
  Final wagers off this device, so nobody can read them over the host's shoulder. Press and hold to
  peek; they go away on release.
- **Live controls.** Open, reveal, and close clues. "Nobody got it" auto-returns to the board.
  Daily Double wagers, the full Final Jeopardy reveal flow, manual score edits, and passing control.
  Skip, re-open, or mark clues used. Fix a typo mid-game. Pause, BRB or blank screen, scoreboard
  overlay, announcements, show/hide the join QR, switch rounds, and take a break with a countdown.
- **Put a ruling right later.** History names every ruling with its clue, player and points. Change
  one to right, wrong or no points at any time: only that score moves, nothing is replayed.
- **All-play clues.** Open any clue as "all-play": everyone types an answer on their phone at once,
  the host judges each one, right answers score and wrong ones cost nothing. Answers that match the
  written one are gathered under one button ("Mark the 12 that match right"); an answer typed while
  the phone was offline is sent when it is back.
- **Ways to play.** Starting a game asks how you want to play: individuals or teams, buzz in or
  "everyone answers" (every clue is all-play, good for big or remote groups), and full board or a
  quick game (first round, three rows, then the final: about 15 minutes).
- **Solo practice.** Play any of your boards, or a shared one, alone against a 30 second clock.
  Typed answers are checked leniently and you can overrule the check. It runs in the browser only:
  no game is made and nothing is saved on the server.
- **Game recap.** The public results link shows the final standings, a chart of every score
  through the game, lead changes, the biggest swing, the toughest category, and a player by
  player breakdown (right, wrong, points per round, and score without wagers). It never shows clue
  text or answers.
- **Auto-open buzzers.** Optionally the buzzers open by themselves after a reading time based on
  the clue's length, with countdown light bars on the display so nobody has to guess.
- **Reactions, awards and practice bots.** Players can send emoji reactions to the display. The
  winner screen hands out awards (fastest buzzer, longest streak, biggest comeback and more). The
  host can add bot players to rehearse a board alone.
- **Players and teams.** Kick, ban, rename, reset or hide a drawing, drag onto teams, auto-balance,
  a profanity filter, and automatic seat and score recovery on reconnect.
- **Sound.** All original audio, synthesized with the Web Audio API (no copyrighted show music),
  plus a host soundboard.
- **Board builder.** Inline grid editing with keyboard navigation and autosave, images (drag, drop,
  or paste), video/audio/YouTube links, Daily Doubles, JSON export, drag to reorder, undo, preview,
  version history, share links, and templates. "Paste a board" reads spreadsheet rows or grids,
  numbered lists, CSV and AI replies, and shows what it understood before anything changes. Work
  survives a lost connection: it is kept in the browser and saved when the network is back. Two
  people editing the same board (or a typo fix made mid-game) never silently overwrite each other:
  changes to different clues are merged, and only the same clue changed twice asks which to keep.
- **Try it without an account.** `/try` opens the builder with no sign-in. The draft is kept in
  the browser and moves into the account when the person signs in.
- **Public gallery.** Owners can list a copyable board at `/gallery`, where anyone can search,
  preview and copy it.
- **AI board drafts (optional).** With `ANTHROPIC_API_KEY` set, hosts can describe a topic and get
  a full editable draft from Claude. Drafts are rate limited per host and always need a human
  fact-check before game night.
- **Season leaderboard.** Wins, podiums, totals and averages across finished games, by player or
  team name, for the last 30/90/365 days or all time. Share it as a public page if you want to; it
  is off until you do.
- **Dashboard.** Search, tags, folders, archive, trash and restore. Active games with resume, game
  history, results with CSV export, and rematch. *Same as last time* starts a game with the last
  one's settings and teams, and a room with people waiting can be moved to any board.
- **Accounts.** **Keycloak/OIDC** single sign-on and/or email + password + magic link. Co-host and
  scorekeeper invites. A super-admin page.

## Architecture
```
 phones (/play) ──┐                          ┌─ Postgres (Prisma): users, boards, games + action logs
 host   (/host) ──┼── Socket.IO ──► server.ts ┤
 TV  (/display) ──┘   (same port)   Next.js   └─ media: ./uploads or S3/R2/MinIO, served via /media/*
```
- **`server.ts`** runs Next.js (App Router pages + API routes) **and** Socket.IO in one long-lived
  Node process. Don't deploy it serverless.
- **`src/engine/`** is the pure game engine: `GameState = replay(setup, actionLog)`. Undo marks a log
  entry undone and replays. `views.ts` redacts state per audience (host / display / player).
- **`src/server/live.ts`** keeps live games in memory, writes each action through to Postgres, and
  broadcasts a redacted view to every socket.
- **`src/shared/protocol.ts`** holds the zod schemas for every socket message. Host intents are
  validated, permission-checked (scorekeepers get score actions only), then resolved to engine
  actions.
- Host sockets authenticate **only** via the httpOnly session cookie or a game-scoped pairing grant
  cookie. Players reconnect with a per-game secret token kept in localStorage.
- Rate limits: a token bucket per socket, extra cost for drawings, a 2-second drawing throttle,
  stroke/point caps, a 256 KB max message size, and per-IP limits on sign-in and upload routes.

See [`docs/PLAN.md`](docs/PLAN.md) for the data model and the full socket event schema.

**Built to recover.** Every action is saved to Postgres within about 0.3 s. If the process
crashes, hangs (a watchdog exits it), or the box reboots, the supervisor restarts it, devices
reconnect by themselves, and the game continues. If Postgres is briefly down, games keep running
from memory and saves retry. `/healthz` is liveness; `/readyz` reports database status, version,
and live games. Details: [`deploy/homelab/README.md`](deploy/homelab/README.md#recovery-what-happens-when-things-go-wrong).

> **Scaling note:** live game state is held in one process, so run **one** app instance. A single
> small instance handles many concurrent games.

## Quick start (Docker)
```bash
docker compose up --build        # app + Postgres at http://localhost:3000
```
`SEED_DEMO=true` creates **demo@example.com** with the "Pig Trivia" demo board. Its password is
random and printed once, on the first start: `docker compose logs app | grep Seeded`.

The compose file holds no passwords: the first start generates a random database password and
`AUTH_SECRET` and keeps them in the `secrets` volume. If you used the quick start before this
change, your database volume still has the old password: run `docker compose down -v` to start
fresh (this deletes the quick-start data).

## Local development
```bash
cp .env.example .env             # then set POSTGRES_PASSWORD and the same password in DATABASE_URL
docker compose up -d db          # or point DATABASE_URL at any Postgres 14+
npm install
npx prisma generate              # Prisma 7 no longer does this on install
npx prisma migrate dev
npm run db:seed                  # demo@example.com / demo1234
npm run dev                      # http://localhost:3000 (tsx watch: server + Next dev)
```
Useful scripts:
| Command | What it does |
|---|---|
| `npm test` | unit tests (engine, pairing, socket auth, limits, OIDC, import, results) |
| `npm run lint` / `npm run typecheck` | ESLint / tsc |
| `npx tsx scripts/smoke.ts` | end-to-end test against a running server (2 players, a clue, undo, Final) |
| `npx tsx scripts/crash-test.ts` | hard-kills the built server mid-game, restarts it, and checks every device resumes |
| `npx tsx scripts/dev-bots.ts` | creates a game and joins 3 bot players, for UI work |
| `npm run bench:buzz` | buzzer benchmark against a running server: simulated phones on slow links, scored for fairness, speed and bytes ([`docs/BUZZER.md`](docs/BUZZER.md)) |
| `npm run check:browser` | the real pages in headless Chrome against a running server: host, big screen and a phone on a slow link, through a practice buzz, a short game, the results page and the crash screen (see the top of `scripts/browser-check.ts`) |
| `npm run bench:page` | page weight against a running production build: what a phone downloads to open the game |
| `npm run bench:light` | when the phone's buzzer really turns red, read off the frames a real Chrome draws, with the page idle, slowed and held busy |

To test on phones on your LAN, set `APP_URL=http://<your-lan-ip>:3000`.

## Configuration
All settings are environment variables. See [`.env.example`](.env.example).

| Variable | Purpose |
|---|---|
| `APP_URL` | Public URL, used for QR codes, sign-in redirects, and secure cookies |
| `AUTH_SECRET` | Required in production |
| `DATABASE_URL` | Postgres connection string |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | Keycloak sign-in (empty disables it) |
| `OIDC_ADMIN_ROLE` / `OIDC_REQUIRED_ROLE` | Role that grants super-admin / role required to sign in |
| `LOCAL_AUTH` | `false` makes Keycloak the only sign-in method |
| `ALLOW_SIGNUP`, `ADMIN_EMAILS` | Local accounts. The first account is always admin. `ADMIN_EMAILS` applies to emails proven by a magic link or verified by Keycloak, not to password sign-up |
| `TRUST_PROXY` | Set `true` when the app sits behind Cloudflare or a reverse proxy (the homelab stack does): client addresses for rate limits then come from `CF-Connecting-IP` / `X-Forwarded-For`. Default `false`: those headers are ignored and the connection's own address is used |
| `SMTP_URL`, `MAIL_FROM` | Magic links and invites. Without SMTP, links are printed to the log (`MAGIC_LINK_DEV=true` also shows them on the sign-in page, development only) |
| `ANTHROPIC_API_KEY` | Optional. Enables "Draft with AI" (`ANTHROPIC_MODEL`, `AI_DRAFTS_PER_HOUR` tune it) |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Optional. Lock-screen alerts for players (Web Push). Generate the pair once with `npx web-push generate-vapid-keys`; `VAPID_SUBJECT` is a `mailto:` contact |
| `STORAGE_DRIVER` | `local` (`UPLOAD_DIR`) or `s3` (`S3_ENDPOINT`, `S3_BUCKET`, keys, `S3_FORCE_PATH_STYLE`) |

## Deploy
- **Homelab behind a domain (triviapig.lol, Cloudflare Tunnel, optional bundled Keycloak):** see
  **[`deploy/homelab/README.md`](deploy/homelab/README.md)**.
- **Fly.io:** `fly.toml` is included. Run `fly launch --no-deploy --copy-config`, attach Fly
  Postgres, create the `trivia_data` volume, set `AUTH_SECRET` and `APP_URL`, then `fly deploy`.
  Keep one machine running (auto-stop is disabled because games live in memory).
- **Behind a reverse proxy:** forward WebSocket upgrades for `/socket.io/` and use long read
  timeouts. Snippets are in the homelab README.
- **Images:** GitHub Actions publishes `ghcr.io/<owner>/<repo>:latest` on every push to `main`.

## License
[MIT](LICENSE). Use it, change it, host it.

## Sound licenses
Every sound effect and the ~30-second Final "think" music are **original**. They're generated at
runtime by `src/client/sound.ts` with the Web Audio API (oscillators, filtered noise, a simple
sequencer). The repo bundles no audio files. They are not based on, and do not imitate, the
Jeopardy! theme or its official sound effects. You may use them under this project's license.

## Seed data
`prisma/seed.ts` (and every new account) gets the **Pig Trivia** demo board: one category per
round, 5 clues each in Jeopardy and Double Jeopardy, plus Final Jeopardy (“In the nursery tale, the
third little pig builds his house out of these” → *What are bricks?*).

## Legal
Jeopardy! is a trademark of Jeopardy Productions, Inc. This is an independent hobby project for
private games and is not affiliated with or endorsed by them.
