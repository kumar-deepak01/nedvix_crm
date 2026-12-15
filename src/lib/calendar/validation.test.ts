import { describe, expect, it } from "vitest";
import {
  isValidHexColor,
  isValidStatusTransition,
  rangesOverlap,
  slugifyEventType,
  validateEventDateRange,
} from "./validation";

describe("calendar validation", () => {
  it("accepts valid date ranges and computes duration", () => {
    const res = validateEventDateRange(
      "2026-12-20T09:00:00.000Z",
      "2026-12-20T09:45:00.000Z",
    );
    expect(res).toEqual({
      ok: true,
      startIso: "2026-12-20T09:00:00.000Z",
      endIso: "2026-12-20T09:45:00.000Z",
      durationMinutes: 45,
    });
  });

  it("rejects end time equal to or before start time", () => {
    expect(
      validateEventDateRange(
        "2026-12-20T09:00:00.000Z",
        "2026-12-20T09:00:00.000Z",
      ).ok,
    ).toBe(false);
    expect(
      validateEventDateRange(
        "2026-12-20T10:00:00.000Z",
        "2026-12-20T09:00:00.000Z",
      ).ok,
    ).toBe(false);
  });

  it("rejects invalid date strings and excessive spans", () => {
    expect(validateEventDateRange("not-a-date", "2026-12-20T09:00:00Z").ok).toBe(false);
    expect(
      validateEventDateRange("2026-01-01T00:00:00Z", "2028-01-01T00:00:00Z").ok,
    ).toBe(false);
  });

  it("treats half-open consecutive ranges [a, b) and [b, c) as non-overlapping", () => {
    expect(
      rangesOverlap(
        "2026-12-20T09:00:00Z",
        "2026-12-20T09:30:00Z",
        "2026-12-20T09:30:00Z",
        "2026-12-20T10:00:00Z",
      ),
    ).toBe(false);
  });

  it("detects overlapping intervals", () => {
    expect(
      rangesOverlap(
        "2026-12-20T09:00:00Z",
        "2026-12-20T09:45:00Z",
        "2026-12-20T09:30:00Z",
        "2026-12-20T10:00:00Z",
      ),
    ).toBe(true);
  });

  it("enforces status lifecycle transitions", () => {
    expect(isValidStatusTransition("scheduled", "confirmed")).toBe(true);
    expect(isValidStatusTransition("confirmed", "completed")).toBe(true);
    expect(isValidStatusTransition("completed", "scheduled")).toBe(false);
    expect(isValidStatusTransition("cancelled", "confirmed")).toBe(false);
    expect(isValidStatusTransition("no_show", "confirmed")).toBe(false);
  });

  it("validates hex colors and slugifies names", () => {
    expect(isValidHexColor("#3b82f6")).toBe(true);
    expect(isValidHexColor("red")).toBe(false);
    expect(slugifyEventType("Demo Class (Pro)")).toBe("demo_class_pro");
  });
});

import {
  getDayBoundsInTimeZone,
  isValidIanaTimeZone,
  toAllDayStorageRange,
  toFullCalendarAllDayEnd,
} from "./validation";

describe("calendar timezone & all-day helpers", () => {
  it("validates IANA timezones", () => {
    expect(isValidIanaTimeZone("Asia/Kolkata")).toBe(true);
    expect(isValidIanaTimeZone("UTC")).toBe(true);
    expect(isValidIanaTimeZone("Mars/Olympus_Mons")).toBe(false);
  });

  it("computes local day bounds accurately for Asia/Kolkata (+05:30)", () => {
    const now = new Date("2026-12-15T12:00:00.000Z");
    const bounds = getDayBoundsInTimeZone(now, "Asia/Kolkata");
    expect(bounds.startOfDayIso).toBe("2026-12-14T18:30:00.000Z");
    expect(bounds.endOfDayIso).toBe("2026-12-15T18:29:59.999Z");
  });

  it("converts all-day dates without timezone shift", () => {
    const range = toAllDayStorageRange("2026-12-20", "2026-12-20");
    expect(range).toEqual({
      startIso: "2026-12-20T00:00:00.000Z",
      endIso: "2026-12-20T23:59:59.999Z",
    });
    expect(toFullCalendarAllDayEnd("2026-12-20T23:59:59.999Z")).toBe("2026-12-21");
  });
});
