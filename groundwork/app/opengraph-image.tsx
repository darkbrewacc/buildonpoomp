import { ImageResponse } from "next/og";

export const alt = "Groundwork: which Solana tokens are still being built";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

// A still of the index's own signature: a row of build-pulse cells.
const CELLS = [0, 1, 0, 2, 3, 3, 2, 1, 3, 3, 2, 0, 1, 2, 3, 3, 3, 2, 3, 1, 2, 3, 3, 2, 3, 3];
const FILL = ["#e4e7eb", "#c3d6f0", "#7fa5dc", "#1d5fbf"];

export default function OpenGraph() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", background: "#f2f4f7", display: "flex", flexDirection: "column", justifyContent: "space-between", padding: 72, color: "#0a0a0a" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 18, fontSize: 36, fontWeight: 500 }}>
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 5 }}>
            <div style={{ width: 20, height: 10, background: "#141414" }} />
            <div style={{ width: 34, height: 10, background: "#141414" }} />
            <div style={{ width: 48, height: 10, background: "#141414" }} />
          </div>
          Groundwork
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 28 }}>
          <div style={{ fontSize: 76, fontWeight: 700, letterSpacing: -2, lineHeight: 1.05, maxWidth: 980 }}>
            Which Solana tokens are still being built
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            {CELLS.map((c, i) => (
              <div key={i} style={{ width: 32, height: 96, borderRadius: 4, background: FILL[c] }} />
            ))}
          </div>
        </div>
      </div>
    ),
    size,
  );
}
