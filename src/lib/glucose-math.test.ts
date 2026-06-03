import { describe, expect, it } from "vitest";
import {
  baseline,
  closestReading,
  computeMetrics,
  downsample,
  normalizeFood,
  peak,
  timeToPeak,
  trough,
  type GlucoseReading,
} from "./glucose-math";

// Test helpers. midnight is UTC 2026-06-01 00:00:00; treat it as local midnight
// in a 0-offset TZ so window math is trivial to reason about.
const MIDNIGHT = new Date("2026-06-01T00:00:00Z");

function readings(...pairs: Array<[string, number]>): GlucoseReading[] {
  return pairs.map(([iso, mgDl]) => ({ takenAt: new Date(iso), mgDl }));
}

describe("baseline", () => {
  // Test 1: happy path with 6 overnight readings.
  it("returns the median of 02:00-05:00 readings when >= 5 samples", () => {
    const r = readings(
      ["2026-06-01T02:30:00Z", 90],
      ["2026-06-01T03:00:00Z", 95],
      ["2026-06-01T03:30:00Z", 100],
      ["2026-06-01T04:00:00Z", 88],
      ["2026-06-01T04:15:00Z", 92],
      ["2026-06-01T04:45:00Z", 110],
    );
    expect(baseline(r, MIDNIGHT)).toBe(93.5);
  });

  // Test 2: sparse window (< 5 samples) returns null.
  it("returns null when fewer than 5 overnight readings", () => {
    const r = readings(
      ["2026-06-01T02:30:00Z", 90],
      ["2026-06-01T03:00:00Z", 95],
      ["2026-06-01T04:00:00Z", 88],
      ["2026-06-01T04:30:00Z", 92],
    );
    expect(baseline(r, MIDNIGHT)).toBeNull();
  });

  // Test 3: empty day returns null.
  it("returns null when no readings on the day", () => {
    expect(baseline([], MIDNIGHT)).toBeNull();
  });

  // Test 4: readings outside 02:00-05:00 are excluded.
  it("ignores readings outside the overnight window", () => {
    const r = readings(
      ["2026-06-01T01:30:00Z", 200],
      ["2026-06-01T02:30:00Z", 90],
      ["2026-06-01T03:00:00Z", 90],
      ["2026-06-01T03:30:00Z", 90],
      ["2026-06-01T04:00:00Z", 90],
      ["2026-06-01T04:30:00Z", 90],
      ["2026-06-01T05:30:00Z", 200],
    );
    expect(baseline(r, MIDNIGHT)).toBe(90);
  });
});

describe("peak", () => {
  // Test 5: standard rise + fall, peak at the maximum.
  it("returns the max reading in the window with its offset", () => {
    const t0 = new Date("2026-06-01T08:00:00Z");
    const r = readings(
      ["2026-06-01T08:05:00Z", 110],
      ["2026-06-01T08:30:00Z", 145],
      ["2026-06-01T09:00:00Z", 168],
      ["2026-06-01T09:30:00Z", 150],
      ["2026-06-01T10:00:00Z", 120],
    );
    expect(peak(r, t0)).toEqual({ mgDl: 168, atOffsetMin: 60 });
  });

  // Test 6: flat readings return the first reading at offset 0.
  it("returns the first reading when all values are equal", () => {
    const t0 = new Date("2026-06-01T08:00:00Z");
    const r = readings(
      ["2026-06-01T08:00:00Z", 95],
      ["2026-06-01T08:30:00Z", 95],
      ["2026-06-01T09:00:00Z", 95],
    );
    expect(peak(r, t0)).toEqual({ mgDl: 95, atOffsetMin: 0 });
  });

  // Test 7: empty window returns null (gap in CSV coverage).
  it("returns null when no readings in the window", () => {
    const t0 = new Date("2026-06-01T08:00:00Z");
    const r = readings(["2026-06-01T12:00:00Z", 100]);
    expect(peak(r, t0)).toBeNull();
  });

  // Test 8: respects custom window length.
  it("respects the windowMin parameter", () => {
    const t0 = new Date("2026-06-01T08:00:00Z");
    const r = readings(
      ["2026-06-01T08:30:00Z", 130],
      ["2026-06-01T09:30:00Z", 180], // outside 60-min window
    );
    expect(peak(r, t0, 60)).toEqual({ mgDl: 130, atOffsetMin: 30 });
  });
});

describe("trough", () => {
  it("returns the lowest reading in the window with its offset", () => {
    const t0 = new Date("2026-06-01T19:00:00Z"); // workout start
    const r = readings(
      ["2026-06-01T19:05:00Z", 108],
      ["2026-06-01T19:45:00Z", 95],
      ["2026-06-01T20:00:00Z", 88], // post-workout dip
      ["2026-06-01T20:30:00Z", 92],
    );
    expect(trough(r, t0, 90)).toEqual({ mgDl: 88, atOffsetMin: 60 });
  });

  it("returns null when no readings in window", () => {
    expect(trough([], new Date("2026-06-01T19:00:00Z"))).toBeNull();
  });
});

describe("closestReading", () => {
  it("finds the reading nearest to t, in either direction", () => {
    const r = readings(
      ["2026-06-01T18:55:00Z", 110], // 5 min before
      ["2026-06-01T19:02:00Z", 108], // 2 min after — winner
      ["2026-06-01T19:10:00Z", 105],
    );
    const t = new Date("2026-06-01T19:00:00Z");
    expect(closestReading(r, t)).toEqual({
      takenAt: new Date("2026-06-01T19:02:00Z"),
      mgDl: 108,
    });
  });

  it("returns null when no reading is within tolerance", () => {
    const r = readings(["2026-06-01T17:00:00Z", 110]);
    const t = new Date("2026-06-01T19:00:00Z");
    expect(closestReading(r, t, 10)).toBeNull();
  });

  it("respects the toleranceMin parameter", () => {
    const r = readings(["2026-06-01T18:55:00Z", 110]);
    const t = new Date("2026-06-01T19:00:00Z");
    expect(closestReading(r, t, 3)).toBeNull();
    expect(closestReading(r, t, 5)?.mgDl).toBe(110);
  });
});

describe("timeToPeak", () => {
  // Test 9: thin wrapper around peak().
  it("returns the peak offset minutes", () => {
    const t0 = new Date("2026-06-01T08:00:00Z");
    const r = readings(
      ["2026-06-01T08:30:00Z", 140],
      ["2026-06-01T09:15:00Z", 170],
    );
    expect(timeToPeak(r, t0)).toBe(75);
  });

  it("returns null when no readings in window", () => {
    expect(timeToPeak([], new Date("2026-06-01T08:00:00Z"))).toBeNull();
  });
});

describe("downsample", () => {
  // Test 10: bucketMin <= 1 returns the input unchanged (raw passthrough).
  it("returns a shallow copy when bucketMin <= 1", () => {
    const r = readings(
      ["2026-06-01T08:00:00Z", 100],
      ["2026-06-01T08:01:00Z", 110],
    );
    const result = downsample(r, 1);
    expect(result).toEqual(r);
    expect(result).not.toBe(r);
  });

  // Test 11: 5-min buckets average correctly.
  it("averages readings into 5-minute buckets", () => {
    const r = readings(
      ["2026-06-01T08:00:00Z", 100],
      ["2026-06-01T08:01:00Z", 110],
      ["2026-06-01T08:04:00Z", 120],
      ["2026-06-01T08:05:00Z", 150],
      ["2026-06-01T08:08:00Z", 170],
    );
    const result = downsample(r, 5);
    expect(result).toEqual([
      { takenAt: new Date("2026-06-01T08:00:00Z"), mgDl: 110 },
      { takenAt: new Date("2026-06-01T08:05:00Z"), mgDl: 160 },
    ]);
  });

  // Test 12: 15-min bucket with sparse data preserves single-reading buckets.
  it("handles sparse readings without crashing", () => {
    const r = readings(
      ["2026-06-01T08:00:00Z", 100],
      ["2026-06-01T08:45:00Z", 200],
    );
    const result = downsample(r, 15);
    expect(result).toHaveLength(2);
    expect(result[0].mgDl).toBe(100);
    expect(result[1].mgDl).toBe(200);
  });

  it("returns empty array for empty input", () => {
    expect(downsample([], 5)).toEqual([]);
  });
});

describe("normalizeFood", () => {
  // Test 13: case normalization.
  it("lowercases and trims", () => {
    expect(normalizeFood("Rice")).toBe("rice");
    expect(normalizeFood("RICE")).toBe("rice");
    expect(normalizeFood("  rice  ")).toBe("rice");
  });

  // Test 14: trailing-s plural strip.
  it("strips trailing s for naive pluralization", () => {
    expect(normalizeFood("idli")).toBe("idli");
    expect(normalizeFood("idlis")).toBe("idli");
    expect(normalizeFood("Apples")).toBe("apple");
  });

  // Test 15: punctuation strip + whitespace collapse.
  it("strips punctuation and collapses whitespace", () => {
    expect(normalizeFood("Rice, fried!")).toBe("rice fried");
    expect(normalizeFood("two  idlis.")).toBe("two idli");
  });

  it("preserves words ending in ss/us (stem-s, not plural-s)", () => {
    expect(normalizeFood("pass")).toBe("pass");
    expect(normalizeFood("hummus")).toBe("hummus");
    expect(normalizeFood("couscous")).toBe("couscous");
  });

  it("merges Indian food plurals with i-stems", () => {
    expect(normalizeFood("rotis")).toBe("roti");
    expect(normalizeFood("puris")).toBe("puri");
    expect(normalizeFood("chapatis")).toBe("chapati");
  });

  it("handles empty input", () => {
    expect(normalizeFood("")).toBe("");
    expect(normalizeFood("   ")).toBe("");
  });
});

describe("computeMetrics", () => {
  it("returns null on empty input", () => {
    expect(computeMetrics([], 70, 140)).toBeNull();
  });

  it("computes mean, SD, CV, TIR for a flat-in-range series", () => {
    const r = readings(
      ["2026-06-01T08:00:00Z", 100],
      ["2026-06-01T08:05:00Z", 100],
      ["2026-06-01T08:10:00Z", 100],
      ["2026-06-01T08:15:00Z", 100],
    );
    const m = computeMetrics(r, 70, 140)!;
    expect(m.count).toBe(4);
    expect(m.mean).toBe(100);
    expect(m.sd).toBe(0);
    expect(m.cv).toBe(0);
    expect(m.tirPct).toBe(100);
    expect(m.belowPct).toBe(0);
    expect(m.abovePct).toBe(0);
    expect(m.min).toBe(100);
    expect(m.max).toBe(100);
  });

  it("splits readings across below / in-range / above by target band", () => {
    const r = readings(
      ["2026-06-01T01:00:00Z", 60], // below
      ["2026-06-01T02:00:00Z", 80], // in range
      ["2026-06-01T03:00:00Z", 100], // in range
      ["2026-06-01T04:00:00Z", 120], // in range
      ["2026-06-01T05:00:00Z", 200], // above
    );
    const m = computeMetrics(r, 70, 140)!;
    expect(m.belowPct).toBe(20);
    expect(m.tirPct).toBe(60);
    expect(m.abovePct).toBe(20);
    expect(m.min).toBe(60);
    expect(m.max).toBe(200);
  });

  it("treats range edges as inclusive (target boundary is in-range)", () => {
    const r = readings(
      ["2026-06-01T01:00:00Z", 70], // low edge
      ["2026-06-01T02:00:00Z", 140], // high edge
    );
    const m = computeMetrics(r, 70, 140)!;
    expect(m.tirPct).toBe(100);
    expect(m.belowPct).toBe(0);
    expect(m.abovePct).toBe(0);
  });

  it("computes SD and CV from a known set", () => {
    // mean = 100, population SD = 20, CV = 20%
    const r = readings(
      ["2026-06-01T01:00:00Z", 80],
      ["2026-06-01T02:00:00Z", 100],
      ["2026-06-01T03:00:00Z", 120],
    );
    // mean = 100, deviations = -20, 0, +20 → variance = 800/3 ≈ 266.67 → sd ≈ 16.33
    const m = computeMetrics(r, 70, 140)!;
    expect(m.mean).toBe(100);
    expect(m.sd).toBeCloseTo(16.3, 1);
    expect(m.cv).toBeCloseTo(16.3, 1);
  });
});
