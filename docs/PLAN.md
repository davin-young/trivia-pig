# Trivia Pig — plan, data model, socket schema

## Architecture

One long-lived Node process (`server.ts`) runs **Next.js (App Router)** request handling **and**
**Socket.IO** on the same port. No serverless anywhere: the process holds live game state in memory
and writes it through to Postgres after every action.

```
 phones (/play)  ──┐                 ┌── Postgres (Prisma): users, boards, games, action logs
 iPad   (/host)  ──┼─ Socket.IO ─┐   │
 TV     (/display)─┘             ▼   │
                           server.ts ┼── Storage: local ./uploads (dev) | S3/R2/MinIO (prod)
 browser (dashboard, ─ HTTP ─►  Next  │   media is streamed back through /media/:key so the
          builder)                    │   bucket never needs to be public
```

Deviations from the brief (all minor, no new infrastructure):
- **Postgres everywhere** (dev runs it via `docker compose up db`). Prisma can't switch provider by
  env var, and keeping one dialect avoids drift between dev and prod.
- **Media is proxied through the app** (`/media/<key>`) instead of handing out public bucket URLs,
  so homelab MinIO stays private behind the tunnel.
- **Own auth** (bcrypt + DB sessions + magic-link tokens) rather than NextAuth: the socket server
  needs to read the same session cookie, and pairing tokens are a custom flow anyway.

### Game engine: event-sourced
`src/engine` is pure TypeScript with no I/O.

- `GameState = replay(setup, actions.filter(a => !a.undone))`
- Every host/player action is appended to an **action log** with a server timestamp and any
  randomness already resolved (for example, random Daily Double placement is chosen when the round
  starts and stored in the action).
- **Undo any step**: mark that log entry `undone` and replay. Actions that no longer make sense
  after replay are ignored by the reducer, so replay is always total. Undo can itself be undone
  (redo).
- `views.ts` redacts state per audience: **host** gets everything. **Display** and **player** get
  clue text only once a clue is opened, answers only once revealed, and Final Jeopardy answers only
  once revealed. A player also sees their own FJ drawing. Answers never leave the server early.
- `effects.ts` maps action → sound/animation cues (sent to the display only, not replayed on undo).

## Data model (Prisma)

| Model | Key fields |
|---|---|
| `User` | email, passwordHash?, name, isAdmin, gameDefaults (Json) |
| `Session` | tokenHash, userId, expiresAt |
| `MagicLink` | tokenHash, email, expiresAt, usedAt |
| `Membership` | ownerId → memberId, role `COHOST`/`SCOREKEEPER` (invite by email) |
| `Invite` | ownerId, email, role, tokenHash |
| `Board` | ownerId, title, description, tags[], folder, content (Json, `BoardContent`), status `ACTIVE`/`ARCHIVED`/`TRASHED`, trashedAt, shareToken?, shareMode `VIEW`/`COPY` |
| `BoardVersion` | boardId, content, title, createdAt, label |
| `Media` | ownerId, key, mime, size, filename |
| `Game` | code (5 chars, unique while active), ownerId, boardId, status `LOBBY`/`ACTIVE`/`FINISHED`, settings (Json), boardSnapshot (Json), actions (Json[] log), state (Json cache), finishedAt, rematchOfId |
| `GamePlayer` | gameId, playerId (public), tokenHash (reconnect secret), name, signature (Json strokes), teamId, banned |
| `PairingToken` | tokenHash, gameId, userId, role `HOST`/`COHOST`/`SCOREKEEPER`, expiresAt (5 min), usedAt |
| `HostGrant` | tokenHash, gameId, role, expiresAt (game-scoped host cookie issued by pairing) |

`BoardContent` (zod `boardContentSchema`):
```ts
{ rounds: [
    { kind: "single" | "double", name, values: number[],
      categories: [{ id, name, clues: [{ id, text, answer, media?, answerMedia?, dailyDouble }] }] },
  ],
  final?: { category, text, answer, media?, answerMedia? } }
media = { type: "image" | "video" | "audio" | "youtube", url }
```

Strokes (`src/shared/strokes.ts`): `{ v: 1, w, h, strokes: [{ c: "#hex"|"rainbow", s: size, fx?: "glow", p: [x,y,pressure][] }] }`
with hard caps (300 strokes, 1,500 points per stroke, 30k points total, ~200 KB serialized).
The eraser removes whole strokes it touches, so the saved data stays plain vector strokes.

## Socket event schema (all payloads validated with zod, `src/shared/protocol.ts`)

Handshake `auth`: `{ role: "display" | "host" | "player", code, playerToken?, wire? }`. `wire` says
what the page understands: 1 whole states, 2 drawings sent once, 3 patches, clock reading and
stamped presses (see [`BUZZER.md`](BUZZER.md)).
Host identity comes from the session cookie or a `HostGrant` cookie, never from the payload.

Client → server
| Event | Who | Payload |
|---|---|---|
| `player:join` | player | `{ name, signature?, teamId? }` → ack `{ playerId, playerToken }` |
| `player:signature` | player | `{ signature }` (lobby redraw) |
| `player:buzz` | player | `{ c?: clueId, t?: deviceClockMs }` → ack `{ accepted, first, locked }` |
| `clock` | all | none → ack: the server's clock (ms). Not rate-limited with the rest |
| `h` | player | the phone's clock (ms): "still not pressed", while the buzzers are open |
| `client:perf` | all | how the last clue went on this screen (ms figures) |
| `host:diag` | host | `{ on }` the Speed panel is open: send `diag` every 2 s |
| `state:resync` | all | `{}` send the state whole again |
| `player:wager` | player | `{ amount }` (Daily Double is host-entered; FJ is player-entered) |
| `player:final` | player | `{ drawing }` |
| `host:action` | host/cohost/scorekeeper | `{ action: HostAction }` (discriminated union, ~45 types) |
| `host:undo` / `host:redo` | host | `{ seq }` |
| `host:sound` | host | `{ id }` soundboard |
| `presence:ping` | all | `{}` |

Server → client
| Event | To | Payload |
|---|---|---|
| `state` | each socket | redacted `GameView` for that audience |
| `d` | each socket at wire 3 | `n, patch`: what changed since the last message (`src/shared/patch.ts`) |
| `arm` | each socket at wire 3 | `{ c: clueId, at }` the buzzers open at `at` (server clock); `at: null` calls it off |
| `rtt` | each socket | none → ack: the device's clock. The server's round-trip probe |
| `diag` | hosts with the Speed panel open | timing and size figures |
| `fx` | display (+ buzzing player) | `{ cue, playerId? }` sound/animation cues |
| `presence` | host + display | `{ display, hosts, players: { id: online/reconnecting/offline } }` |
| `kicked` / `redirect` | player(s) | reason / new game code (rematch) |
| `error` | sender | `{ message }` |

Rate limits: a token bucket per socket (20 msg/s burst, 10/s sustained), buzz debounce,
signature/final uploads at most 1 per 2 s, and a 256 KB `maxHttpBufferSize`.

## Build order
data model → engine (+tests) → socket/auth/pairing → host → display → player → lobby/mgmt →
sound → Final Jeopardy → builder → media → dashboard/history/post-game → roles/sharing → deploy
(Docker, Fly.io, homelab via Cloudflare Tunnel for triviapig.lol).

## To do

- [x] **Let people plug their own AI in to make boards** (done 2026-11-12, see `/ai`):
  1. *A published board format* (`src/shared/simpleBoard.ts`): text only, no ids. Its JSON Schema
     is served at `/api/schema/board.json`, the Import button accepts it, and `/ai` has a
     copy-paste prompt plus a box to paste the assistant's reply into.
  2. *Personal API tokens* (`ApiToken`, shown once, stored hashed, revocable, 10 per account,
     120 requests a minute) for `/api/v1/boards` (list, create, read, replace, check).
  3. *An MCP server* at `/mcp` (stateless streamable HTTP, token in the Authorization header):
     `get_board_format`, `list_boards`, `get_board`, `check_board`, `create_board`, `update_board`.
  A token reaches its owner's own boards and nothing else: not games, not team mates' boards,
  not the account or the token list. `scripts/api-smoke.mjs` checks all of that end to end.
  4. *Sign-in for MCP apps* (`src/server/oauth.ts`, done 2026-11-12): add the `/mcp` address as a
     connector and press Allow. OAuth 2.1 with public clients only, dynamic client registration,
     PKCE S256 required, one-hour access tokens and rotating refresh tokens, all stored as hashes.
     Same reach as a personal token. `scripts/oauth-smoke.mjs` walks the whole flow.
- [ ] Set `ALERT_URL` on the homelab so the monitor's notifications reach a phone.
- [ ] Set NTP on the ESXi host (its clock was about 6 minutes fast on 2026-11-12).
- [ ] Submit `sitemap.xml` in Google Search Console.
