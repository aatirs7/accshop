import { ImageResponse } from "next/og";

export const alt = "ACCSHOPP, established TikTok affiliate accounts";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** The picture shown when a page is shared. Same black and gold as the shop and the emails. */
export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "center", padding: 90, background: "linear-gradient(135deg, #0d0e14 55%, #2a2415)", color: "#f4f4f0" }}>
        <div style={{ fontSize: 46, letterSpacing: 14, color: "#e5c56b" }}>ACCSHOPP</div>
        <div style={{ marginTop: 36, fontSize: 76, lineHeight: 1.1, maxWidth: 900 }}>Established TikTok affiliate accounts</div>
        <div style={{ marginTop: 32, fontSize: 34, color: "#b9bac6" }}>100K+ followers. Checked before delivery. 14-day replacement warranty.</div>
      </div>
    ),
    size,
  );
}
