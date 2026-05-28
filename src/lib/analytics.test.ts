import { describe, expect, it } from "vitest";
import {
  computeImpact,
  spikeByHourOfDay,
  summarizeFoods,
  type MealLike,
} from "./analytics";
import type { GlucoseReading } from "./glucose-math";

function meal(
  id: string,
  name: string,
  iso: string,
  kind: MealLike["kind"] = "meal",
): MealLike {
  return { id, name, eaten_at: iso, kind };
}

function readings(...pairs: Array<[string, number]>): GlucoseReading[] {
  return pairs.map(([iso, mgDl]) => ({ takenAt: new Date(iso), mgDl }));
}

const FLAT_BASELINE = () => 90;
const NO_BASELINE = () => null;

describe("computeImpact", () => {
  it("returns peak, time-to-peak, baseline, and spike-above-baseline", () => {
    const m = meal("m1", "rice", "2026-06-01T08:00:00Z");
    const r = readings(
      ["2026-06-01T08:30:00Z", 130],
      ["2026-06-01T09:00:00Z", 150], // peak
      ["2026-06-01T10:00:00Z", 110],
    );
    expect(computeImpact(m, r, FLAT_BASELINE)).toEqual({
      meal: m,
      peakMgDl: 150,
      timeToPeakMin: 60,
      baselineMgDl: 90,
      spikeAboveBaselineMgDl: 60, // 150 - 90
    });
  });

  it("returns null spike when baseline is unknown", () => {
    const m = meal("m1", "rice", "2026-06-01T08:00:00Z");
    const r = readings(["2026-06-01T08:30:00Z", 150]);
    const result = computeImpact(m, r, NO_BASELINE);
    expect(result.peakMgDl).toBe(150);
    expect(result.baselineMgDl).toBeNull();
    expect(result.spikeAboveBaselineMgDl).toBeNull();
  });

  it("returns null peak when no readings in window", () => {
    const m = meal("m1", "rice", "2026-06-01T08:00:00Z");
    const result = computeImpact(m, [], FLAT_BASELINE);
    expect(result.peakMgDl).toBeNull();
    expect(result.timeToPeakMin).toBeNull();
    expect(result.spikeAboveBaselineMgDl).toBeNull();
  });

  it("clips the post-meal window at clipAt if it's earlier", () => {
    const m = meal("m1", "rice", "2026-06-01T08:00:00Z");
    const r = readings(
      ["2026-06-01T08:30:00Z", 130],
      ["2026-06-01T09:30:00Z", 180], // OUTSIDE the 60-min clip
    );
    const clipped = computeImpact(m, r, FLAT_BASELINE, {
      clipAt: new Date("2026-06-01T09:00:00Z"),
    });
    expect(clipped.peakMgDl).toBe(130); // 180 was excluded by the clip
    const unclipped = computeImpact(m, r, FLAT_BASELINE);
    expect(unclipped.peakMgDl).toBe(180); // sanity: full window sees both
  });
});

describe("summarizeFoods", () => {
  it("groups meals by normalized name and aggregates stats", () => {
    // Each meal on a different day with isolated readings so the
    // post-meal windows don't overlap and pollute each other's peak.
    const meals = [
      meal("a", "Rice", "2026-06-03T08:00:00Z"),
      meal("b", "rice", "2026-06-02T08:00:00Z"),
      meal("c", "RICES", "2026-06-01T08:00:00Z"),
      meal("d", "Oats", "2026-06-04T08:00:00Z"),
    ];
    const r = readings(
      ["2026-06-03T08:30:00Z", 160],
      ["2026-06-02T08:30:00Z", 140],
      ["2026-06-01T08:30:00Z", 150],
      ["2026-06-04T08:30:00Z", 110], // oats
    );
    const summaries = summarizeFoods(meals, r, FLAT_BASELINE);

    const rice = summaries.find((s) => s.normalizedName === "rice");
    expect(rice).toBeDefined();
    expect(rice!.count).toBe(3);
    expect(rice!.displayName).toBe("Rice"); // most recent spelling
    expect(rice!.avgPeakMgDl).toBe(150); // (160+140+150)/3
    expect(rice!.avgSpikeAboveBaselineMgDl).toBe(60); // avg(70, 50, 60)

    const oats = summaries.find((s) => s.normalizedName === "oat");
    expect(oats?.count).toBe(1);
    expect(oats?.avgPeakMgDl).toBe(110);
  });

  it("ignores exercise and note kinds", () => {
    const meals = [
      meal("e1", "Crossfit", "2026-06-01T19:00:00Z", "exercise"),
      meal("n1", "Felt tired", "2026-06-01T20:00:00Z", "note"),
      meal("m1", "rice", "2026-06-01T08:00:00Z"),
    ];
    const summaries = summarizeFoods(meals, [], FLAT_BASELINE);
    expect(summaries).toHaveLength(1);
    expect(summaries[0].normalizedName).toBe("rice");
  });

  it("handles empty input", () => {
    expect(summarizeFoods([], [], FLAT_BASELINE)).toEqual([]);
  });

  it("ignores entries that normalize to empty (only punctuation/whitespace)", () => {
    const meals = [meal("m1", "...", "2026-06-01T08:00:00Z")];
    expect(summarizeFoods(meals, [], FLAT_BASELINE)).toEqual([]);
  });

  it("clips a meal's window at the next event so spikes don't bleed across", () => {
    // Rice at 08:00, Crossfit at 08:30. Without clipping, rice's 180-min
    // window would include any glucose drop from the workout (140 reading).
    // With clipping, rice's window stops at 08:30.
    const meals = [
      meal("rice", "rice", "2026-06-01T08:00:00Z"),
      meal("xfit", "Crossfit", "2026-06-01T08:30:00Z", "exercise"),
    ];
    const r = readings(
      ["2026-06-01T08:15:00Z", 160], // post-rice rise — inside clipped window
      ["2026-06-01T09:30:00Z", 200], // post-xfit OR something else; pollutes if not clipped
    );
    const summaries = summarizeFoods(meals, r, FLAT_BASELINE);
    const rice = summaries.find((s) => s.normalizedName === "rice")!;
    expect(rice.avgPeakMgDl).toBe(160); // 200 was correctly excluded
  });
});

describe("spikeByHourOfDay", () => {
  it("buckets impacts by hour and averages spike", () => {
    const m1 = meal("m1", "rice", "2026-06-01T08:00:00Z");
    const m2 = meal("m2", "rice", "2026-06-02T08:00:00Z");
    const m3 = meal("m3", "oats", "2026-06-03T07:00:00Z");
    const impacts = [
      {
        meal: m1,
        peakMgDl: 150,
        timeToPeakMin: 30,
        baselineMgDl: 90,
        spikeAboveBaselineMgDl: 60,
      },
      {
        meal: m2,
        peakMgDl: 140,
        timeToPeakMin: 30,
        baselineMgDl: 90,
        spikeAboveBaselineMgDl: 50,
      },
      {
        meal: m3,
        peakMgDl: 110,
        timeToPeakMin: 30,
        baselineMgDl: 90,
        spikeAboveBaselineMgDl: 20,
      },
    ];
    // Treat input timestamps as already-local-hours (UTC for test simplicity).
    const result = spikeByHourOfDay(impacts, (t) => t.getUTCHours());
    expect(result[8]).toEqual({ hour: 8, count: 2, avgSpike: 55 });
    expect(result[7]).toEqual({ hour: 7, count: 1, avgSpike: 20 });
    expect(result[12]).toEqual({ hour: 12, count: 0, avgSpike: null });
  });

  it("skips impacts with null spike", () => {
    const m = meal("m", "rice", "2026-06-01T08:00:00Z");
    const result = spikeByHourOfDay(
      [
        {
          meal: m,
          peakMgDl: null,
          timeToPeakMin: null,
          baselineMgDl: null,
          spikeAboveBaselineMgDl: null,
        },
      ],
      (t) => t.getUTCHours(),
    );
    expect(result[8].count).toBe(0);
  });
});
