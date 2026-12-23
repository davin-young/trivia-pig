import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

const PINK = "#f7a1c4";
const DARK = "#8c2f5a";

/** Home Screen icon (iOS wants a PNG). The pig is drawn from shapes so no emoji font is needed. */
export default function AppleIcon() {
  const dot = (w: number, h: number, color: string, extra: object = {}) => ({ position: "absolute" as const, width: w, height: h, borderRadius: "50%", background: color, ...extra });
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", background: "linear-gradient(135deg, #0a1a9e 0%, #0b0f24 100%)" }}>
        <div style={{ position: "relative", display: "flex", width: 132, height: 120 }}>
          <div style={dot(40, 46, PINK, { left: 10, top: 0, transform: "rotate(-25deg)", borderRadius: "40% 60% 10% 60%" })} />
          <div style={dot(40, 46, PINK, { right: 10, top: 0, transform: "rotate(25deg)", borderRadius: "60% 40% 60% 10%" })} />
          <div style={dot(132, 108, PINK, { left: 0, top: 12 })} />
          <div style={dot(14, 16, "#1b1033", { left: 34, top: 42 })} />
          <div style={dot(14, 16, "#1b1033", { right: 34, top: 42 })} />
          <div style={dot(60, 40, "#f27aac", { left: 36, top: 66, border: `3px solid ${DARK}` })} />
          <div style={dot(11, 15, DARK, { left: 51, top: 79 })} />
          <div style={dot(11, 15, DARK, { right: 51, top: 79 })} />
        </div>
      </div>
    ),
    size,
  );
}
