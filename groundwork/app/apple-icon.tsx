import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", background: "#141414", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 14 }}>
        <div style={{ width: 44, height: 22, background: "#fff" }} />
        <div style={{ width: 78, height: 22, background: "#fff" }} />
        <div style={{ width: 112, height: 22, background: "#fff" }} />
      </div>
    ),
    size,
  );
}
