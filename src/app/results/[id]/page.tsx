import Link from "next/link";
import { notFound } from "next/navigation";
import { AppNav } from "@/components/AppNav";
import { LocalTime } from "@/components/LocalTime";
import { ShareButton } from "@/components/ShareButton";
import { CsvLink } from "@/components/ViewerTime";
import { RematchSameButton } from "@/components/dashboard/RematchSameButton";
import { requireUser } from "@/server/session";
import { gameForUser, gameLog, gameSetup } from "@/server/gameAccess";
import { getManager } from "@/server/live";
import { buildResults } from "@/server/results";
import { buildHighlights } from "@/server/highlights";
import { buzzSummaryFor } from "@/server/buzzSummaryStore";
import { computeAwards } from "@/engine/awards";
import { replay } from "@/engine/reducer";
import { APP_NAME } from "@/shared/app";
import { recapImageName, winLine } from "@/shared/recapText";

export const metadata = { title: "Results" };
export const dynamic = "force-dynamic";

function money(n: number) {
  return (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString();
}

export default async function ResultsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser(`/results/${id}`);
  const found = await gameForUser(id, user);
  if (!found) notFound();
  const { game, role } = found;
  const live = getManager().cached(game.id);
  const setup = live?.history.setup ?? gameSetup(game);
  const log = live?.history.log ?? gameLog(game);
  const res = buildResults(setup, log);
  const awards = game.status === "FINISHED" ? computeAwards(live?.state ?? replay(setup, log)) : [];
  const highlights = game.status === "FINISHED" ? buildHighlights(res.state, { clueText: true }) : [];
  const { standings, contestants, clueRows } = res;
  const top = standings[0]?.score;
  const canRematch = role === "HOST" || role === "COHOST";
  // The public recap exists once the game is over; before anybody played there is nothing to show off.
  const shareable = game.status === "FINISHED" && standings.length > 0;
  const adjusted = contestants.some((c) => res.adjustments[c.id]);
  // How the buzzer did, for the people who ran the game: saved with the game when it ends.
  const buzzer = canRematch ? await buzzSummaryFor(game) : null;
  const ms = (n: number | null | undefined) => (n === null || n === undefined ? "–" : `${n} ms`);

  return (
    <>
      <AppNav user={user} active="games" />
      <main className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-6">
        <div className="flex flex-col gap-3">
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <h1 className="text-2xl font-bold">{game.boardTitle}</h1>
              <div className="text-sm text-white/50">
                <LocalTime at={game.finishedAt ?? game.createdAt} /> · code <span className="tracking-widest">{game.code}</span>
                {game.status !== "FINISHED" && " · still in progress"}
              </div>
            </div>
            <Link className="btn-ghost" href="/dashboard/games">← History</Link>
          </div>
          <div className="flex flex-wrap gap-2">
            {shareable && (
              <>
                <ShareButton
                  className="btn-primary"
                  label="🔗 Share results"
                  url={`/r/${game.id}`}
                  title={`${game.boardTitle}: results`}
                  text={winLine(standings, game.boardTitle, APP_NAME)}
                />
                <a className="btn-ghost" href={`/r/${game.id}/opengraph-image`} download={recapImageName(game.boardTitle)}>🖼 Save picture</a>
                <a className="btn-ghost" href={`/r/${game.id}`} target="_blank" rel="noreferrer">See the public page ↗</a>
              </>
            )}
            <CsvLink className="btn-ghost" gameId={game.id} iso={(game.finishedAt ?? game.createdAt).toISOString()}>⬇ CSV</CsvLink>
            {canRematch && <RematchSameButton gameId={game.id} className="btn-ghost" />}
            {canRematch && <Link className="btn-ghost" href={`/dashboard?rematch=${game.id}`}>🔁 Rematch, new board</Link>}
          </div>
        </div>

        <section className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {standings.map((s) => (
            <div key={s.id} className={`card !p-3 ${s.score === top && standings.length > 0 ? "border-gold" : ""}`}>
              <div className="text-sm text-white/50">#{s.rank}{s.score === top ? " 🏆" : ""}</div>
              <div className="truncate text-lg font-semibold" style={{ color: s.color }}>{s.name}</div>
              <div className={`money text-3xl ${s.score < 0 ? "!text-red-400" : ""}`}>{money(s.score)}</div>
            </div>
          ))}
          {!standings.length && <div className="card text-white/60">No contestants.</div>}
        </section>

        {awards.length > 0 && (
          <section>
            <h2 className="mb-2 text-lg font-semibold">Awards</h2>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {awards.map((a) => (
                <div key={a.id} className="card !p-3">
                  <div className="text-2xl">{a.emoji}</div>
                  <div className="text-sm font-semibold text-gold">{a.title}</div>
                  <div className="truncate font-semibold">{a.name}</div>
                  <div className="text-xs text-white/50">{a.detail}</div>
                </div>
              ))}
            </div>
          </section>
        )}

        {highlights.length > 0 && (
          <section>
            <h2 className="mb-2 text-lg font-semibold">Highlights</h2>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {highlights.map((h) => (
                <div key={h.id} className="card !p-3">
                  <div className="text-sm text-white/60">
                    {h.emoji} {h.title}
                  </div>
                  <div className="truncate text-xl font-bold">{h.value}</div>
                  <div className="text-xs text-white/50">{h.detail}</div>
                  {h.clue && (
                    <div className="mt-1 border-t border-line pt-1 text-xs">
                      <div className="line-clamp-2 text-white/70">{h.clue.text}</div>
                      <div className="text-gold/80">{h.clue.answer}</div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        {buzzer && (
          <section>
            <h2 className="mb-1 text-lg font-semibold">How the buzzer did</h2>
            <p className="mb-2 text-sm text-white/50">Only hosts see this. It comes from the server&apos;s record of every race and is saved with the game when it ends.</p>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <div className="card !p-3">
                <div className="text-sm text-white/60">Races</div>
                <div className="text-2xl font-bold tabular-nums">{buzzer.races}</div>
                <div className="text-xs text-white/50">
                  {buzzer.contested} with more than one press
                  {buzzer.practiceRaces > 0 && ` · ${buzzer.practiceRaces} practice`}
                </div>
              </div>
              <div className="card !p-3">
                <div className="text-sm text-white/60">Closest finish</div>
                <div className="text-2xl font-bold tabular-nums">{buzzer.closest ? `${buzzer.closest.ms} ms` : "–"}</div>
                <div className="truncate text-xs text-white/50">{buzzer.closest ? `${buzzer.closest.first} ahead of ${buzzer.closest.second}` : "No race had two presses"}</div>
              </div>
              <div className="card !p-3">
                <div className="text-sm text-white/60">Phones lit together</div>
                <div className="text-2xl font-bold tabular-nums">{buzzer.lit ? `within ${buzzer.lit.max} ms` : "–"}</div>
                <div className="text-xs text-white/50">
                  {buzzer.lit ? `usually ${buzzer.lit.mid} ms off the agreed moment` : "No phone reported"}
                  {buzzer.notToldAhead > 0 && ` · ${buzzer.notToldAhead} opening${buzzer.notToldAhead === 1 ? "" : "s"} not told ahead`}
                </div>
              </div>
              <div className="card !p-3">
                <div className="text-sm text-white/60">Press to answer on the phone</div>
                <div className="text-2xl font-bold tabular-nums">{buzzer.answer ? `${Math.round(buzzer.answer.mid)} ms` : "–"}</div>
                <div className="text-xs text-white/50">
                  {buzzer.answer ? `slowest ${Math.round(buzzer.answer.max)} ms` : "No press reported"}
                  {buzzer.wait && ` · server decided in ${Math.round(buzzer.wait.mid)} ms`}
                </div>
              </div>
            </div>
            {buzzer.wonOnPressNotArrival > 0 && (
              <p className="mt-2 text-sm text-white/70">
                In {buzzer.wonOnPressNotArrival} race{buzzer.wonOnPressNotArrival === 1 ? "" : "s"} the player who pressed first won even though someone else&apos;s press reached the server sooner.
              </p>
            )}
            {buzzer.players.length > 0 && (
              <div className="card mt-2 overflow-x-auto !p-0">
                <table className="w-full min-w-[640px] text-sm">
                  <thead className="bg-panel-2 text-left text-white/60">
                    <tr>
                      <th className="px-3 py-2">Player</th>
                      <th className="px-3 py-2">Connection</th>
                      <th className="px-3 py-2 text-right">Round trip</th>
                      <th className="px-3 py-2 text-right">Slowest</th>
                      <th className="px-3 py-2 text-right">Presses</th>
                      <th className="px-3 py-2 text-right">Credited back</th>
                      <th className="px-3 py-2">Trouble</th>
                    </tr>
                  </thead>
                  <tbody>
                    {buzzer.players.map((p) => {
                      const trouble = [
                        p.drops > 0 && `dropped ${p.drops}×`,
                        p.away > 0 && `page hidden for ${p.away} race${p.away === 1 ? "" : "s"}`,
                        p.holdUps > 0 && `page held up ${p.holdUps}×`,
                        p.unstamped > 0 && `${p.unstamped} press${p.unstamped === 1 ? "" : "es"} timed from the round trip`,
                      ].filter(Boolean);
                      return (
                        <tr key={p.id} className="border-t border-line">
                          <td className="px-3 py-2">
                            <div className="font-semibold">{p.name}</div>
                            <div className="text-xs text-white/50">{p.device}</div>
                          </td>
                          <td className={`px-3 py-2 font-semibold ${p.grade === "poor" ? "text-red-300" : p.grade === "fair" ? "text-yellow-300" : p.grade === "good" ? "text-green-400" : "text-white/55"}`}>
                            {p.grade === "poor" ? "Weak" : p.grade === "fair" ? "Slow" : p.grade === "good" ? "Good" : "Not measured"}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums">{ms(p.rttMid)}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{ms(p.rttHigh)}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{p.presses}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{ms(p.datedBackMid === null ? null : Math.round(p.datedBackMid))}</td>
                          <td className="px-3 py-2 text-white/70">{trouble.length ? trouble.join(", ") : <span className="text-white/55">none</span>}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <p className="mt-2 text-xs text-white/55">
              Round trip is phone to server and back. Credited back is how far a press was dated before it arrived, to make up for the time it spent on the way. A weak connection is slower than the buzzer can fully make up for.
            </p>
          </section>
        )}

        {res.speed.length > 0 && (
          <section>
            <h2 className="mb-2 text-lg font-semibold">Buzzer speed</h2>
            <div className="card overflow-x-auto !p-0">
              <table className="w-full min-w-[480px] text-sm">
                <thead className="bg-panel-2 text-left text-white/60">
                  <tr>
                    <th className="px-3 py-2">Player</th>
                    <th className="px-3 py-2 text-right">Fastest</th>
                    <th className="px-3 py-2 text-right">Average</th>
                    <th className="px-3 py-2 text-right">Buzzes</th>
                    <th className="px-3 py-2 text-right">Won the race</th>
                  </tr>
                </thead>
                <tbody>
                  {res.speed.map((p, i) => {
                    const fastestOverall = Math.min(...res.speed.map((x) => x.fastestMs));
                    return (
                      <tr key={p.id} className="border-t border-line">
                        <td className="px-3 py-2 font-semibold">
                          {i === 0 && "⚡ "}
                          {p.name}
                        </td>
                        <td className={`px-3 py-2 text-right tabular-nums ${p.fastestMs === fastestOverall ? "font-bold text-gold" : ""}`}>{p.fastestMs} ms</td>
                        <td className="px-3 py-2 text-right tabular-nums">{p.averageMs} ms</td>
                        <td className="px-3 py-2 text-right tabular-nums text-white/70">{p.buzzes}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-white/70">{p.wins}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="mt-1 text-xs text-white/55">Time from the buzzers opening to the press, corrected for each phone&apos;s connection lag.</p>
          </section>
        )}

        {clueRows.length > 0 && (
          <section className="card overflow-x-auto !p-0">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="bg-panel-2 text-left text-white/60">
                <tr>
                  <th className="px-3 py-2">Round</th>
                  <th className="px-3 py-2">Category</th>
                  <th className="px-3 py-2 text-right">Value</th>
                  <th className="px-3 py-2">Clue</th>
                  {contestants.map((c) => (
                    <th key={c.id} className="px-3 py-2 text-right" style={{ color: c.color }}>{c.name}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {clueRows.map((r) => (
                  <tr key={r.clueId} className="border-t border-line align-top">
                    <td className="px-3 py-2 whitespace-nowrap text-white/60">{r.roundName}</td>
                    <td className="px-3 py-2">{r.category}</td>
                    <td className="px-3 py-2 text-right">${r.value}</td>
                    <td className="max-w-xs px-3 py-2">
                      <div className="line-clamp-2">{r.text}</div>
                      <div className="text-xs text-gold/80">{r.answer}</div>
                    </td>
                    {contestants.map((c) => {
                      const d = r.deltas[c.id];
                      return (
                        <td key={c.id} className={`px-3 py-2 text-right font-semibold ${d > 0 ? "text-green-400" : d < 0 ? "text-red-400" : "text-white/20"}`}>
                          {d ? `${d > 0 ? "+" : ""}${d.toLocaleString()}` : "—"}
                        </td>
                      );
                    })}
                  </tr>
                ))}
                {adjusted && (
                  <tr className="border-t border-line">
                    <td className="px-3 py-2 text-white/60" colSpan={4}>Manual adjustments</td>
                    {contestants.map((c) => {
                      const d = res.adjustments[c.id];
                      return (
                        <td key={c.id} className="px-3 py-2 text-right text-white/70">{d ? `${d > 0 ? "+" : ""}${d.toLocaleString()}` : "—"}</td>
                      );
                    })}
                  </tr>
                )}
                {res.final && (
                  <tr className="border-t border-line">
                    <td className="px-3 py-2 text-white/60">Final</td>
                    <td className="px-3 py-2">{res.final.category}</td>
                    <td />
                    <td className="max-w-xs px-3 py-2">
                      <div className="line-clamp-2">{res.final.text}</div>
                      <div className="text-xs text-gold/80">{res.final.answer}</div>
                    </td>
                    {contestants.map((c) => {
                      const row = res.final!.rows.find((r) => r.id === c.id);
                      if (!row) return <td key={c.id} className="px-3 py-2 text-right text-white/20">sat out</td>;
                      const d = row.correct === null || row.wager === null ? null : row.correct ? row.wager : -row.wager;
                      return (
                        <td key={c.id} className={`px-3 py-2 text-right font-semibold ${d === null ? "text-white/55" : d >= 0 ? "text-green-400" : "text-red-400"}`}>
                          {d === null ? (row.wager === null ? "no wager" : "not revealed") : `${d >= 0 ? "+" : ""}${d.toLocaleString()}`}
                        </td>
                      );
                    })}
                  </tr>
                )}
                <tr className="border-t-2 border-line bg-panel-2">
                  <td className="px-3 py-2 font-semibold" colSpan={4}>Final score</td>
                  {contestants.map((c) => (
                    <td key={c.id} className="money px-3 py-2 text-right">{money(res.state.scores[c.id] ?? 0)}</td>
                  ))}
                </tr>
              </tbody>
            </table>
          </section>
        )}

        {res.final && res.final.rows.length > 0 && (
          <section className="card">
            <h2 className="mb-2 font-semibold">Final Jeopardy — {res.final.category}</h2>
            <div className="flex flex-col gap-1 text-sm">
              {res.final.rows.map((r) => (
                <div key={r.id} className="flex flex-wrap items-center gap-3 border-b border-line py-1 last:border-0">
                  <span className="w-40 truncate font-semibold" style={{ color: r.color }}>{r.name}</span>
                  <span>wager {r.wager === null ? "—" : `$${r.wager.toLocaleString()}`}</span>
                  <span>{r.correct === null ? "not judged" : r.correct ? "✓ correct" : "✗ wrong"}</span>
                  {r.typed && <span className="text-white/60">typed: “{r.typed}”</span>}
                  {r.hasDrawing && <span className="text-white/55">(handwritten)</span>}
                </div>
              ))}
            </div>
          </section>
        )}
      </main>
    </>
  );
}
