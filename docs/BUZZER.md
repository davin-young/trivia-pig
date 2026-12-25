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
   picks its random 0.3 to 1 second and tells every screen the exact instant at once, the whole
   wait ahead. Each screen lights then, by its own reading of the server's clock. A page shows
   nothing until the instant, so the wait is as secret to the room as it was. Before, each
   screen lit when its message arrived: a phone on a slow link saw "BUZZ!" up to a quarter of
   a second after one on a fast link, and the host's screen could trail both. (For a while the
   notice went out only 60 to 250 ms ahead; a link that stalled for longer than that lit late.)

   Two tiny messages follow the notice, 4 and 12 ms behind it. A notice lost on the way is the
   last thing sent to that phone for a while, and a network stack finds a lost last packet only
   by a timer of 200 ms or more; a packet behind it shows the gap at once, so the notice is
   sent again within about one round trip. (Reasoned from how TCP recovers, RFC 8985; the
   benchmark's links do not lose packets, so it is not measured.)

   **On a phone the light does not wait for the page.** A moment ahead (160 ms) the page sets
   an animation going that the browser runs by itself, timed to the instant, and the alert
   sound is set on the sound hardware's clock the same way. A cheap phone, or a page that is
   busy just then, lights when a fast idle one does. Before, it lit as much later as its page
   took: in headless Chrome, 19 ms on a fast page, 28 ms on one six times slower, 204 ms on one
   held busy for a quarter of a second; now 11, 9 and 15 (`npm run bench:light`, medians of ten). Chrome and
   its kin draw an animation as it stood at the start of a frame, so there the animation
   starts one measured frame ahead, to reach the glass at the first refresh at or after the
   instant; other browsers get no head start. (The frame is measured when the clue comes up,
   so a phone that hears of an opening late has the same head start as one that hears early.)
   While the light is on and the page has yet to catch up, a press on it counts. The sound is not moved earlier by the speaker's
   delay: that delay is about a screen's own, so the sound and the light land together.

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

   A phone whose page is hidden (locked, or its owner is in another app) says so, and is not
   waited for: nobody can press on it, and a hidden page's timers stop, so it would otherwise
   cost every buzz in the room that phone's whole allowance. It says so again when it is back.

   Behind a press the phone sends three 7-byte messages, 8, 20 and 40 ms later. They carry
   nothing. If the press's packet is lost on the way, the packets behind it are how the
   phone's network stack finds out at once and sends it again; a lost packet with nothing
   behind it waits for a timer, 200 ms and more. (Reasoned from how TCP recovers a loss,
   RFC 8985. Not measured: the benchmark's links delay packets, they do not drop them.)

5. **One message per screen.** All presses of a decision go out together, phones first. Presses
   that come after someone is in are written down in batches (120 ms), and a phone is told only
   of the winner, the runner-up and its own press; the full order goes to the host and the big
   screen.

A wrong answer opens the buzzers again on the same clue. That is a new race: every phone that
lost the first one may press again, and a press from the first race that was stuck on the way
is dropped, not taken for an early one.

**The second race starts at an agreed instant too.** When the host rules an answer wrong, the
ruling takes effect a moment later (100 to 250 ms: long enough for the slowest link in the
room), at an instant every screen is told ahead, exactly as when the buzzers first open. Until
then no screen shows anything of the ruling; then every phone lights together. The ruling used
to take effect at once, and each phone lit when the news reached it: in a simulated room of
mixed links the first phone lit a tenth of a second before the last, and the second race went
to the quick link, not the quick thumb. Over 120 simulated second races the phones on the
slowest links got in 7 times where an even share was 27; with the instant agreed, 31 times,
and the phones lit 2 ms apart (`WRONG=1 npm run bench:buzz`). The host's voice is the only cue before the instant,
and the whole room hears that together. A press before the instant costs nothing and does
nothing (the buzzers are not open). Pressing "wrong" twice is one ruling; a ruling the host
overtakes with something else inside that moment (the answer was right after all) is dropped. If the host presses "undo" before the ruling has landed, it is the ruling that is taken back. A press the
server reckons was made before the instant is turned down without a penalty, and that phone can press again.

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

### Before a game: the practice buzz
In the lobby the host has **Practice buzz**. Every phone gets the real buzzer with no clue: the
host opens the buzzers, everyone presses, and the host sees the order, each time, and who has
not pressed yet. "Go again" starts over; "Back to the lobby" ends it. Nothing is scored and
nothing reaches the results: no reaction times, no stats, no clue marked used. The races are in
the detailed record under the clue id `practice`. It is a step in the game's history like any
other (`practice/start`), only before the game starts and not during the countdown.

### In a game: each player's link
Next to each connected player the host screen marks a link that is slow or weak (lobby, scores,
Players and Devices). The grade is from the server's own round-trip probes, by the slowest of
the last few: under 130 ms good (no mark), 130 to 300 ms "slow link" (the buzzer still makes up
for all of it), 300 ms and over "weak link" (more than the 150 ms a press can be dated back, so
this player's presses can count as later than they were made). It rides on the presence
message hosts already get; the server looks every five seconds and sends it again only when a
grade changed, and never while a race is on.

### In a game: the Speed panel
Host screen, **Speed** tab. For each screen: round trip (quickest and slowest of the last few),
how long after the server opened the buzzers it lit, and press to result. A phone whose page
is hidden is marked "screen off". For the room: how long deciding a buzz took, how long
telling every screen took, and the bytes of each kind of message; and a line when the server
itself has run 30 ms or more behind. It is only computed and sent while the panel is open.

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
| `loop.lag` | ms the server's own timers ran late, the worst in each two seconds: what a busy server adds to everything |
| `rtt.<role>` | round trips measured by the server |
| `client.<role>.openLag` | ms after the opening that a screen showed it (reported by the screen) |
| `client.<role>.ack`, `.result`, `.paint`, `.input` | press to the server's answer; press to knowing who got in; state landing to on the glass; ms the page kept the press waiting |
| `client.<role>.clockErr` | how well a screen knows the server's clock, plus or minus ms |

The event log (stdout, and `LOG_DIR` if set) gets one line per decision (`buzz.decided`: who,
how many presses, how long it waited, the margin) and one per clue with what the screens
reported (`clue.timing`). A press that did nothing is logged with the reason (`buzz.ignored`).

### After a game: the summary on the results page
The results page shows hosts and co-hosts **How the buzzer did**: how many races and how many
were contested, the closest finish, how close to the agreed moment the phones lit, press to
answer, and a row per player with their connection grade, round trip, how far their presses
were dated back, and trouble (drops, a hidden page, a page held up, presses timed from the
round trip because the phone's clock was not known). It is worked out from the detailed record
below (`src/server/buzzSummary.ts`), so it needs `LOG_DIR`. Fifteen seconds after a game ends
the summary is saved with the game in the database (`src/server/buzzSummaryStore.ts`), so it
stays on the results page after the log files are rotated away (14 days on the homelab). A
game that finished before summaries were saved gets its copy the first time the page is
opened, if its log files are still there.

### After a game: the detailed record
For "what happened on that buzz?", every race is written down in full, by the server and by
every screen. It is on unless `BUZZ_DETAIL_LOG=off`.

| Line | When | What it holds |
|---|---|---|
| `buzz.open` | the buzzers open (again for each time on one clue) | how far ahead the screens were told, how late the server's own timer ran, how far behind the server had been running, and every screen's link: device, round trip (quickest and slowest), how well its clock is known, the allowance a press from it would get |
| `buzz.detail` | someone gets in | every press: when it was made and when it arrived (ms after that opening), how far back it was dated and by what (its own stamp, or the round trip), whether it counted; what the decision waited for (`why`: `heard`, `allowance`, `limit`, `nobody out`, or `first to arrive` with latency-fair buzzing off); `out`, the phones it had to wait for, each with the last moment it was known not to have pressed and how its "still not pressed" messages had been arriving; and `idle`, the phones it did not (page hidden, in the audience, could not press on this clue any more) |
| `clue.detail` | a clue is over, one line per screen | that screen's own account, step by step: told of the opening, timer set, lit (and how far off the instant), when the page's own next frame began, the press and how long the page kept it waiting, the server's answer, knowing who got in, that on the glass; plus the page being held up 50 ms or more, going out of sight, dropping its connection, and clock readings that moved its clock. With a few facts about the device (cores, memory, kind of network) |

**None of it is sent or written while a race is on.** A race, for this, is from the moment an
opening is planned until someone is in, and again from a wrong answer being ruled until
someone is in. (Buzzers left open with nobody pressing stop counting after 15 seconds, and
a clue that opens by itself counts from 3 seconds before it does.)

- A screen keeps its account in memory, an array entry a step, and sends it after the clue is
  over: each screen at its own moment in the second and a half after, and only if no clue is
  on by then. If the host is already on the next clue, it waits for the next gap (the last six
  are kept). 150 steps at most; about 400 bytes a screen a clue on the wire, from an allowance
  of its own, so it can never use up what a press needs. The server counts any that land
  during a race all the same (`detail.inRace` in the metrics, and `inRace` on the line): there
  should be none.
- The server never writes a log line in the middle of handling a message, the ordinary lines
  included (`LogGate` in `src/server/log.ts`). A line waits in memory and goes out with the
  others up to 200 ms later, to stdout and to the file in `LOG_DIR` together; during a race
  they all wait, and go out within 200 ms of its end. Each carries the time it was made. A
  detailed record is not even put into words until then. Nothing waits longer than 20
  seconds. `log.held.lines` and `log.held.ms` in the metrics say how many waited and for how
  long.
- With `LOG_DIR` set and working, these three lines go to the files only, and stdout stays
  short. About 1 to 2 MB of them for a game of 60 clues and 16 screens.
- A page that has been tampered with cannot fill the log with them: a record is taken only
  for a clue that was really up, is checked against fixed limits (6,000 characters of steps
  at the most), and the game as a whole takes about one a screen for each clue, whoever sends
  them and however often they connect.

To read it (on the homelab the files are in `./data/logs`):

```bash
npm run buzz:report -- V2PZW data/logs/events-2026-12-23.jsonl      # the whole game
npm run buzz:report -- V2PZW --clue qmxy54zcw6kzid4 data/logs/*.jsonl
ssh <homelab> '<deploy folder>/scripts/game-log.sh V2PZW timing' | npm run -s buzz:report -- V2PZW
```

It prints each clue: the links as each race began, the presses and what the decision waited
for, then each screen's own steps. Times with a sign are ms after the buzzers first opened on
the clue; a press's reaction is counted from the opening of its own race. A screen's steps
are put on the server's clock by that screen's reading of it, good to the "±" it shows; a
screen whose clock was never read (a tab from before the update) is shown in its own time.
If the server is killed without warning (the watchdog, a power cut), the lines still waiting
are lost: 200 ms of them as a rule, at most the last 20 seconds.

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
they did before stamps and patches, for a comparison on the same server. `AWAY=3` hides the
page of three of the phones. `WRONG=0.5` rules half of the first answers wrong, so the other
phones race a second time; the report then says how far apart the phones lit for that race and
whether each kind of link won its even share of them. The report also says, for each kind of link, how often its phones
pressed first and how often they got in: a kind that gets in less often than it pressed first
is being short-changed. `MIN_FAIR_PCT`,
`MAX_PHONE_BYTES`, `MAX_SERVER_ADDED_P50`, `MAX_OPEN_SPREAD_P90` and `MAX_AGAIN_SPREAD_P50` turn it into a pass/fail
check (CI runs a short one).

It is a simulation: links are modelled, not real radios. Numbers from it compare one build with
another; they are not a promise about a given living room.

### When the button really lights
```bash
npm run build && npm start
npm run bench:light                                  # PAGES=idle,slow6,slow20,busy40,busy250 TRIALS=10
```
Opens the phone's page in a real Chrome (headless) and reads the lighting off the frames the
browser draws, with the page idle, slowed down, and held busy across the opening moment. A
frame that shows the button red before the server's moment fails the run. A headless browser
has no display to wait for, so the numbers compare builds and states of the page; they are not
what a given phone's glass does.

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
- The advance notice (step 2) tells every page the opening moment ahead of time: the whole wait,
  0.3 to 1 second, or the whole reading time when clues open by themselves. A page that has been
  tampered with could press at that very instant, with no reaction time. With 60 ms of notice it
  could do the same, and with none it could answer the state as it arrived, a few milliseconds
  slower. `buzz.decided` in the event log and the reaction times on the host's screen show it:
  nobody reacts in under 100 ms.
- The phone's lighting (step 2) was measured in desktop Chrome, headless. It has not been
  measured on a phone's glass. In WebKit, the engine Safari is built on, the page was tried
  once by hand (a test build of the engine, not an iPhone): nothing showed before the instant
  and the button lit 4 to 6 ms after it, by the page's own timer as before; the animation was
  not seen to light it sooner there, and a busy page in Safari was not tried. The head start is given only to Chrome and its kin,
  is at most 16 ms, and is one frame as measured on that phone: if a browser showed frames
  sooner than that, the light would be early by the difference. Filming two phones side by
  side in slow motion would settle it.
- A phone says by its own word that its page is hidden. A page that lied would only hurt
  itself: its own late press is not waited for.
- On a very lopsided link (all the delay in one direction) clock readings are off by up to half
  the round trip. The bounds in step 3 keep the effect inside that phone's own allowance.
- A phone that goes quiet mid-race (its link stalls) is waited for until its allowance or the
  host's limit runs out, whichever is first. With the limit at 150 ms a press that was more than
  150 ms on its way can still lose to a later one. Lowering the limit trades fairness for speed: at
  80 ms, 8 of 120 simulated buzzes in a room of mixed links went to the wrong phone, at 150 ms none.
