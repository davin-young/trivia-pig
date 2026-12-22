# The buzzer: how it works and how it is measured

A buzz has to be **fair** (the thumb that came down first gets in, whatever the Wi-Fi),
**fast** (the room knows who got in at once) and **small** (a phone on a weak signal is sent as
little as possible). This page says how each is done, and how to measure all three.

## How a buzz is decided

1. **Every screen reads the server's clock.** A screen asks "what time is it there?" a few
   times on connecting and every quarter second while a clue is live. Each answer boxes in the
   difference between the two clocks; the boxes are intersected (`src/shared/clockSync.ts`).
   The server does the same in the other direction with its round-trip probes, so each side
   knows the other's clock to within a few milliseconds on a normal link. A phone whose own
   clock is hours out is no worse off.

2. **Screens light "buzzers open" at an agreed instant.** The host presses *open*; the server
   waits its random 0.3 to 1 second. Just before the end of that wait (long enough for the
   slowest link in the room, 60 to 250 ms) it tells every screen the exact instant. Each screen
   lights then, by its own reading of the server's clock. Before, each lit when its message
   arrived: a phone on a slow link saw "BUZZ!" up to a quarter of a second after one on a fast
   link, and the host's screen could trail both.

3. **The phone stamps its press** with its own clock and the clue it was for. The server turns
   the stamp into its own time and believes it only as far as that phone's link allows: never
   later than the press arrived, never earlier than its slowest recent round trip plus 20 ms
   (at most 150 ms). A phone whose clock the server has not measured falls back to half its
   round trip, as before. A press stamped before the buzzers opened is an early buzz even when
   it only arrives after; a press for a clue that has gone is dropped.

   When the page was busy as the thumb came down, the press is dated from the touch itself
   (the input event's own time), if the browser's two clocks visibly agree
   (`src/client/inputTime.ts`). At most 40 ms.

4. **The server decides as soon as it safely can.** With the first press in hand it must be
   sure no earlier press is still on its way from a slower phone. A phone that has not pressed
   says so every 12 ms for the first second and a half the buzzers are open, then every 30 ms
   (a 23-byte message). Once every phone still able to buzz has been heard from since the
   leading press, or its link's allowance has run out, the earliest press wins. The wait is
   never longer than the host's setting *Longest wait for a slow phone* (150 ms by default; every
   buzz used to cost a fixed 80). A room of quick links is decided in a few milliseconds.

5. **One message per screen.** All presses of a decision go out together, phones first. Presses
   that come after someone is in are written down in batches (120 ms), and a phone is told only
   of the winner, the runner-up and its own press; the full order goes to the host and the big
   screen.

A wrong answer opens the buzzers again on the same clue. That is a new race: every phone that
lost the first one may press again, and a press from the first race that was stuck on the way
is dropped, not taken for an early one.

The phone's button answers the thumb at once ("Buzzed!"), then shows the reaction time and the
margin: "212 ms · 9 ms ahead of Sam", or "14 ms ahead of you". The press is sent before anything
else the touch sets off: starting the sound system on a phone's first touch holds the page up
for 40 ms or more, so it runs after the buzz has gone, not before.

## What is sent

After the first whole state, a screen gets **patches** (`src/shared/patch.ts`): only the fields
that changed. Drawings (signatures, avatars) go whole once and are a number after that. A patch
carries a count; a screen that misses one asks for the state whole and keeps asking until it
comes. Tabs still open from before an update keep getting whole states (`wire` level in the
connection handshake: 1 whole, 2 drawings as numbers, 3 patches, clock and stamps).

Typical sizes to one phone, 14 players: opening a clue about 400 bytes, buzzers open about
100, a buzz 200 to 300, judging 150. Before patches every one of those was the whole state,
about 5,000 bytes.

The page itself:

- The app's scripts and styles never change once built, so the server packs each once with
  brotli at its strongest setting and keeps it in memory (`src/server/staticBrotli.ts`), about
  13% smaller than the gzip Next.js would send.
- The validation library (zod) stays on the server. The shared files are split so that a page
  can use the plain lists, shapes and helpers (`shared/lists.ts`, `shared/strokes.ts`,
  `shared/theme.ts`, `engine/reading.ts`) without the schemas coming along
  (`shared/protocol.ts`, `shared/strokeSchema.ts`, `shared/themeSchema.ts`). That was 31 KB of
  every phone's download. `src/client/pageImports.test.ts` fails if a page imports it again.
- The clue lettering (a 21 KB font) is no longer fetched ahead of the page. A screen that shows
  clues asks for it as it starts, a phone a moment after its page is working
  (`src/client/warmFont.ts`). The QR code drawing is loaded only by the screens that draw one.

Together they took opening the game on a phone from 338 KB to 249 KB on the wire, and the join
page from 249 KB to 206 KB (measured with `bench:page`, fonts included, the old build on the live
site and the new one on a laptop).

## Measuring

### In a game: the Speed panel
Host screen, **Speed** tab. For each screen: round trip (quickest and slowest of the last few),
how long after the server opened the buzzers it lit, and press to result. For the room: how
long deciding a buzz took, how long telling every screen took, and the bytes of each kind of
message. It is only computed and sent while the panel is open.

### On the server: metrics and the event log
`GET /api/admin/metrics` (admins) returns every series since the server started, each with
count, mean, median, p90, p99 and maximum. `?prefix=wire.out.` narrows it; `DELETE` starts the
count afresh.

| Series | What it is |
|---|---|
| `wire.out.<role>.<message>`, `wire.in.<role>.<message>` | bytes of each message on the socket, by kind of screen |
| `handle.<event>` | ms the server spent on one incoming message |
| `broadcast` | ms to work out and send a change to every screen of a game |
| `buzz.wait` | ms from the first press arriving to saying who got in |
| `buzz.credit` | ms a press was dated before it arrived |
| `buzz.held` | presses in one decision |
| `open.lead`, `open.late` | ms of notice the screens were given; ms the server's own timer ran late |
| `rtt.<role>` | round trips measured by the server |
| `client.<role>.openLag` | ms after the opening that a screen showed it (reported by the screen) |
| `client.<role>.ack`, `.result`, `.paint`, `.input` | press to the server's answer; press to knowing who got in; state landing to on the glass; ms the page kept the press waiting |
| `client.<role>.clockErr` | how well a screen knows the server's clock, plus or minus ms |

The event log (stdout, and `LOG_DIR` if set) gets one line per decision (`buzz.decided`: who,
how many presses, how long it waited, the margin) and one per clue with what the screens
reported (`clue.timing`). A press that did nothing is logged with the reason (`buzz.ignored`).

### Before a change: the benchmark
```bash
npm run bench:buzz                                  # against http://localhost:3000
BASE_URL=http://localhost:3000 NET=wifi PLAYERS=14 CLUES=40 npm run bench:buzz
```
It plays a game with simulated phones. Each has its own clock (minutes out) and its own slow
link in both directions, with jitter and stalls (`NET=lan|wifi|mixed|bad`). The phones run the
page's own connection code. The script knows the true moment of every press, so it reports
whether the phone really pressed first got in, how long the server added, how far apart the
screens lit, and the bytes per clue and per message. `LEGACY=1` makes the phones behave as
they did before stamps and patches, for a comparison on the same server. `MIN_FAIR_PCT`,
`MAX_PHONE_BYTES`, `MAX_SERVER_ADDED_P50` and `MAX_OPEN_SPREAD_P90` turn it into a pass/fail
check (CI runs a short one).

It is a simulation: links are modelled, not real radios. Numbers from it compare one build with
another; they are not a promise about a given living room.

### Page weight
```bash
npm run build && npm start
npm run bench:page                                   # BUDGET_PLAY_KB=260 to fail over a budget (what CI uses)
```
Fetches the phone's page, the big screen, the host screen and the join page the way a browser
does and adds up the HTML, scripts, styles and fonts they ask for, compressed and unpacked.

## Limits worth knowing

- A phone can only be believed as far as its link allows. Someone who tampers with their own
  page, and makes their link look slow to the server, can claim at most that allowance: up to
  150 ms, where the old half-round-trip credit stopped at 80 ms. `MAX_CREDIT_MS` in
  `src/server/buzzQueue.ts` is the knob; lower it and honest phones on bad links are believed
  less.
- The advance notice (step 2) tells every page the opening moment 60 to 250 ms ahead. A page that
  has been tampered with could press at that very instant, with no reaction time. Before, such a
  page could only answer the state as it arrived, a few milliseconds slower. `buzz.decided` in the
  event log and the reaction times on the host's screen show it: nobody reacts in under 100 ms.
- On a very lopsided link (all the delay in one direction) clock readings are off by up to half
  the round trip. The bounds in step 3 keep the effect inside that phone's own allowance.
- A phone that goes quiet mid-race (its link stalls) is waited for until its allowance or the
  host's limit runs out, whichever is first. With the limit at 150 ms a press that was more than
  150 ms on its way can still lose to a later one. Lowering the limit trades fairness for speed: at
  80 ms, 8 of 120 simulated buzzes in a room of mixed links went to the wrong phone, at 150 ms none.
