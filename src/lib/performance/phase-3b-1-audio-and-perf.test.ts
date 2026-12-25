import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchInboundAudioInMemory,
  MAX_INBOUND_AUDIO_BYTES,
} from "@/lib/ai/audio";
import { mirrorInboundMedia } from "@/lib/whatsapp/mirror-inbound-media";
import { createPerfTracker, isPerfLoggingEnabled } from "@/lib/whatsapp/perf";

describe("Phase 3B.1 — Voice Note Buffer Reuse & AI Perf Instrumentation", () => {
  const origEnv = { ...process.env };

  beforeEach(() => {
    delete process.env.WHATSAPP_PERF_LOGS;
  });

  afterEach(() => {
    process.env = { ...origEnv };
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("downloads voice note only once when mirroring is enabled and reuses the in-memory buffer", async () => {
    const audioBytes = Buffer.from("OggS-voice-note-bytes");
    const downloadSpy = vi.fn(async () => ({
      buffer: audioBytes,
      contentType: "audio/ogg; codecs=opus",
    }));
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    let captured: { buffer: Buffer; mimeType: string } | undefined;
    const publicUrl = await mirrorInboundMedia({
      storage: {
        from: () => ({
          upload: async () => ({ error: null }),
          getPublicUrl: () => ({
            data: { publicUrl: "https://cdn.example.com/chat-media/voice.ogg" },
          }),
        }),
      },
      accountId: "acc-1",
      mediaId: "media-123",
      downloadUrl: "https://lookaside.fbsbx.com/audio",
      accessToken: "wa-secret-token",
      mimeType: "audio/ogg; codecs=opus",
      download: downloadSpy,
      onBufferDownloaded: (d) => {
        captured = d;
      },
    });

    expect(publicUrl).toBe("https://cdn.example.com/chat-media/voice.ogg");
    expect(downloadSpy).toHaveBeenCalledTimes(1);
    expect(captured).toBeDefined();

    const inMemory = await fetchInboundAudioInMemory({
      mediaId: "media-123",
      mimeType: "audio/ogg; codecs=opus",
      mediaUrl: publicUrl,
      accessToken: "wa-secret-token",
      preloadedBuffer: captured!.buffer,
      preloadedMimeType: captured!.mimeType,
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(inMemory).toEqual({
      base64: audioBytes.toString("base64"),
      mimeType: "audio/ogg",
    });
  });

  it("falls back to mediaUrl fetch when mirroring is disabled or preloadedBuffer is unavailable/oversized", async () => {
    const fallbackBytes = Buffer.from("fallback-audio");
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      headers: new Headers({ "content-length": String(fallbackBytes.byteLength) }),
      arrayBuffer: async () =>
        fallbackBytes.buffer.slice(
          fallbackBytes.byteOffset,
          fallbackBytes.byteOffset + fallbackBytes.byteLength,
        ),
    }));
    vi.stubGlobal("fetch", fetchSpy);

    // Non-mirrored / no preloadedBuffer
    const res1 = await fetchInboundAudioInMemory({
      mediaId: "media-456",
      mimeType: "audio/ogg",
      mediaUrl: "https://cdn.example.com/voice.ogg",
      accessToken: "wa-secret-token",
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(res1?.base64).toBe(fallbackBytes.toString("base64"));

    // Oversized preloadedBuffer falls back instead of loading oversized payload
    const oversized = Buffer.alloc(MAX_INBOUND_AUDIO_BYTES + 1);
    const res2 = await fetchInboundAudioInMemory({
      mediaId: "media-456",
      mimeType: "audio/ogg",
      mediaUrl: "https://cdn.example.com/voice.ogg",
      accessToken: "wa-secret-token",
      preloadedBuffer: oversized,
      preloadedMimeType: "audio/ogg",
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(res2?.base64).toBe(fallbackBytes.toString("base64"));
  });

  it("keeps WHATSAPP_PERF_LOGS disabled by default and logs no sensitive data when enabled", async () => {
    expect(isPerfLoggingEnabled()).toBe(false);
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    const disabledPerf = createPerfTracker("whatsapp_webhook", "wamid.1");
    await disabledPerf.measure("ai.audio_fetch", async () => "ok", {
      reusedBuffer: true,
    });
    disabledPerf.finish();
    expect(infoSpy).not.toHaveBeenCalled();

    process.env.WHATSAPP_PERF_LOGS = "1";
    expect(isPerfLoggingEnabled()).toBe(true);
    const enabledPerf = createPerfTracker("whatsapp_webhook", "wamid.2");
    await enabledPerf.measure("ai.claim_reply_slot", async () => true);
    await enabledPerf.measure("status_updates", async () => {}, { count: 3 });
    enabledPerf.finish();

    expect(infoSpy).toHaveBeenCalledTimes(1);
    const logged = String(infoSpy.mock.calls[0]?.[1] ?? "");
    expect(logged).toContain("ai.claim_reply_slot");
    expect(logged).toContain("status_updates");
    expect(logged).not.toContain("wa-secret-token");
  });
});
