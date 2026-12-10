import { ImageResponse } from "next/og";
import { APP_NAME } from "@/shared/app";
import { loadPublicRecap } from "@/server/publicRecap";

export const alt = `Final results of a ${APP_NAME} game`;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const GOLD = "#ffcf3f";
const BG = "linear-gradient(135deg, #0a1a9e 0%, #0a1066 55%, #0b0f24 100%)";

function money(n: number) {
  return (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString("en-US");
}

/** Share card for a game recap: title, winner, standings and a few highlights. No clue text or answers. */
export default async function RecapImage({ params }: { params: Promise<{ id: string }> }) {
  const data = await loadPublicRecap((await params).id);
  if (!data) {
    return new ImageResponse(
      (
        <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", background: BG, color: GOLD, fontSize: 64, fontWeight: 800, fontFamily: "sans-serif" }}>
          {APP_NAME}
        </div>
      ),
      size,
    );
  }
  const { standings, highlights } = data;
  const top = standings[0]?.score;
  const winners = standings.filter((s) => s.score === top);
  const headline = !winners.length ? "Nobody played" : winners.length > 1 ? `${winners.map((w) => w.name).join(" & ")} tied` : `${winners[0].name} wins`;

  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", background: BG, color: "white", padding: 48, fontFamily: "sans-serif" }}>
        <div style={{ display: "flex", fontSize: 26, fontWeight: 700, color: GOLD, letterSpacing: 5, textTransform: "uppercase" }}>{APP_NAME} · Final results</div>
        <div style={{ display: "flex", fontSize: 36, fontWeight: 700, marginTop: 10, color: "rgba(255,255,255,0.85)", overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" }}>{data.title}</div>
        <div style={{ display: "flex", fontSize: 60, fontWeight: 800, lineHeight: 1.05, marginTop: 6, color: GOLD, overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" }}>{headline}</div>
        <div style={{ display: "flex", flex: 1, gap: 40, marginTop: 24 }}>
          <div style={{ display: "flex", flexDirection: "column", flex: 1, gap: 8 }}>
            {standings.slice(0, 5).map((s, i) => (
              <div key={s.id} style={{ display: "flex", alignItems: "center", fontSize: 32, padding: "6px 16px", borderRadius: 10, background: s.score === top ? "rgba(255,207,63,0.15)" : "rgba(255,255,255,0.06)" }}>
                <div style={{ display: "flex", width: 44, color: "rgba(255,255,255,0.6)" }}>{i + 1}</div>
                <div style={{ display: "flex", flex: 1, fontWeight: 700, overflow: "hidden", whiteSpace: "nowrap" }}>{s.name}</div>
                <div style={{ display: "flex", fontWeight: 800, color: s.score < 0 ? "#f87171" : GOLD }}>{money(s.score)}</div>
              </div>
            ))}
            {standings.length > 5 && <div style={{ display: "flex", fontSize: 24, color: "rgba(255,255,255,0.6)", paddingLeft: 16 }}>and {standings.length - 5} more</div>}
          </div>
          {highlights.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", width: 470, gap: 10 }}>
              {highlights.slice(0, 3).map((h) => (
                <div key={h.id} style={{ display: "flex", flexDirection: "column", padding: "8px 16px", borderRadius: 10, background: "#0a1a9e", border: "3px solid #02043a" }}>
                  <div style={{ display: "flex", fontSize: 17, color: "rgba(255,255,255,0.7)", textTransform: "uppercase", letterSpacing: 2 }}>{h.title}</div>
                  <div style={{ display: "flex", fontSize: 30, fontWeight: 800, lineHeight: 1.15, color: GOLD, overflow: "hidden", whiteSpace: "nowrap" }}>{h.value}</div>
                  <div style={{ display: "flex", fontSize: 18, color: "rgba(255,255,255,0.8)", overflow: "hidden", whiteSpace: "nowrap" }}>{h.detail}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    ),
    size,
  );
}
