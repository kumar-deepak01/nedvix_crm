import { ImageResponse } from "next/og";

// Replaces the default Next.js favicon with the Nedvix Ventures brand mark
// (orange V + white N monogram on dark rounded square) — matching the
// sidebar and auth logo in `src/components/brand-logo.tsx`. Next.js renders
// this at build time and auto-injects <link rel="icon"> into <head>.
//
// This route takes precedence over src/app/favicon.ico, which is the
// Next.js default and can stay on disk harmlessly (or be removed).

export const runtime = "edge";
export const size = { width: 32, height: 32 };
export const contentType = "image/png";

export default function Icon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#111111",
          borderRadius: 7,
        }}
      >
        <svg
          width="24"
          height="24"
          viewBox="0 0 32 32"
          fill="none"
        >
          {/* Orange V */}
          <path
            d="M11 4L17 14L23 6H27L17 26L8 10L11 4Z"
            fill="#ff6a13"
          />
          {/* White N */}
          <path
            d="M6 22V8H9.5L16.5 17.5V8H20V22H16.5L9.5 12.5V22H6Z"
            fill="#ffffff"
          />
        </svg>
      </div>
    ),
    { ...size },
  );
}
