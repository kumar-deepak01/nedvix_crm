import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GET as faviconGet } from "@/app/favicon.ico/route";

describe("Phase 2A.1 — RootLayout script, ThemeProvider hydration & favicon", () => {
  it("uses plain inline <script id='theme-boot'> in RootLayout without next/script beforeInteractive", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/app/layout.tsx"),
      "utf8",
    );
    expect(src).not.toContain('from "next/script"');
    expect(src).not.toContain('strategy="beforeInteractive"');
    expect(src).toContain('<script');
    expect(src).toContain('id="theme-boot"');
  });

  it("gates ThemeProvider exposed mode behind useSyncExternalStore for SSR/hydration parity without suppressHydrationWarning on ModeToggle", () => {
    const themeSrc = fs.readFileSync(
      path.join(process.cwd(), "src/hooks/use-theme.tsx"),
      "utf8",
    );
    expect(themeSrc).toContain("useSyncExternalStore");
    expect(themeSrc).toContain("mode: isClient ? mode : DEFAULT_MODE");

    const toggleSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/layout/mode-toggle.tsx"),
      "utf8",
    );
    expect(toggleSrc).not.toContain("suppressHydrationWarning");
  });

  it("serves /favicon.ico with status 200 using the NEDVIX brand icon", () => {
    const res = faviconGet();
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    expect(res.headers.get("Cache-Control")).toContain("max-age=86400");
  });
});
