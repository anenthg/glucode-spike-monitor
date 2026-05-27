import { describe, expect, it } from "vitest";
import { fromZonedTime } from "date-fns-tz";
import { parseGlucoseCsv } from "./csv-parser";
import { peak } from "./glucose-math";

const STANDARD_CONFIG = {
  tsColumn: "timestamp",
  glucoseColumn: "glucose_mg_dl",
  sourceTz: "Asia/Kolkata",
};

describe("parseGlucoseCsv", () => {
  // Test 1: standard rows with header detection.
  it("parses well-formed rows with headers", () => {
    const csv = [
      "timestamp,glucose_mg_dl",
      "2026-06-01T08:00:00Z,95",
      "2026-06-01T08:01:00Z,98",
    ].join("\n");
    const result = parseGlucoseCsv(csv, STANDARD_CONFIG);
    expect(result.skipped).toBe(0);
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toEqual({
      takenAt: new Date("2026-06-01T08:00:00Z"),
      mgDl: 95,
    });
  });

  // ====================================================================
  // Test 2: CRITICAL — TZ alignment between CSV glucose reading and a
  // meal logged at local time. This is the highest-leverage test in the
  // entire suite. A wrong implementation here silently shifts every
  // food-glucose overlay by hours and invalidates the whole 15-day trial.
  // ====================================================================
  it("aligns naive CSV timestamps with meals logged in local time", () => {
    // CSV emits naive local time (no offset). Parser must interpret it in
    // the configured sourceTz and convert to UTC.
    const csv = [
      "timestamp,glucose_mg_dl",
      "2026-06-01 14:00:00,168", // local 14:00 IST → 08:30 UTC
      "2026-06-01 14:30:00,172",
      "2026-06-01 15:00:00,150",
    ].join("\n");
    const result = parseGlucoseCsv(csv, STANDARD_CONFIG);
    expect(result.skipped).toBe(0);

    // App-side: user logs a meal at local 14:00 IST via the phone.
    const mealUtc = fromZonedTime(
      "2026-06-01T14:00:00",
      "Asia/Kolkata",
    );
    expect(mealUtc.toISOString()).toBe("2026-06-01T08:30:00.000Z");

    // The per-meal zoom window must see the parsed CSV reading.
    const p = peak(result.rows, mealUtc, 180);
    expect(p).not.toBeNull();
    expect(p!.mgDl).toBe(172);
    // Peak is at local 14:30 = 30 min after the meal.
    expect(p!.atOffsetMin).toBe(30);
  });

  // Test 3: ISO with explicit offset uses the offset, ignores sourceTz.
  it("respects explicit UTC offsets in the CSV", () => {
    const csv = [
      "timestamp,glucose_mg_dl",
      "2026-06-01T14:00:00+05:30,168",
    ].join("\n");
    const result = parseGlucoseCsv(csv, {
      ...STANDARD_CONFIG,
      sourceTz: "America/New_York", // intentionally wrong; should be ignored
    });
    expect(result.rows[0].takenAt.toISOString()).toBe(
      "2026-06-01T08:30:00.000Z",
    );
  });

  // Test 4: malformed rows are skipped and counted.
  it("skips malformed rows and reports the count", () => {
    const csv = [
      "timestamp,glucose_mg_dl",
      "2026-06-01T08:00:00Z,95",
      "garbage-timestamp,100",
      "2026-06-01T08:02:00Z,not-a-number",
      ",110",
      "2026-06-01T08:04:00Z,",
      "2026-06-01T08:05:00Z,120",
    ].join("\n");
    const result = parseGlucoseCsv(csv, STANDARD_CONFIG);
    expect(result.rows).toHaveLength(2);
    expect(result.skipped).toBe(4);
  });

  // Test 5: empty file returns an error.
  it("returns an error for an empty file", () => {
    const result = parseGlucoseCsv("", STANDARD_CONFIG);
    expect(result.rows).toEqual([]);
    expect(result.errors).toContain("empty file");
  });

  // ====================================================================
  // Test 6: REAL CGM FORMAT — fixture sampled from the actual device
  // export on 2026-05-27. Header has spaces and quotes; timestamps are
  // naive local. This is the format the /upload screen defaults to.
  // ====================================================================
  it("parses the real CGM export format (Reading Time, Reading value)", () => {
    const csv = [
      `"Reading Time","Reading value"`,
      `"2026-05-24 13:35:24",93`,
      `"2026-05-24 13:36:24",93`,
      `"2026-05-24 13:37:24",90`,
      `"2026-05-24 13:38:24",88`,
      `"2026-05-24 13:39:24",88`,
    ].join("\n");
    const result = parseGlucoseCsv(csv, {
      tsColumn: "Reading Time",
      glucoseColumn: "Reading value",
      sourceTz: "Asia/Kolkata",
    });
    expect(result.skipped).toBe(0);
    expect(result.rows).toHaveLength(5);
    // 13:35:24 IST = 08:05:24 UTC (UTC+5:30).
    expect(result.rows[0]).toEqual({
      takenAt: new Date("2026-05-24T08:05:24.000Z"),
      mgDl: 93,
    });
    expect(result.rows[4].mgDl).toBe(88);
  });
});
