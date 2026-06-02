import { describe, expect, it } from "vitest";
import { formatContextForPrompt, type ContextBundle } from "./agent-context";
import type { MealLike } from "./analytics";

const fmt = (iso: string) =>
  new Date(iso).toISOString().replace("T", " ").slice(0, 16);

function meal(
  id: string,
  name: string,
  iso: string,
  kind: MealLike["kind"] = "meal",
): MealLike {
  return { id, name, eaten_at: iso, kind };
}

function emptyBundle(): ContextBundle {
  return {
    rangeStartIso: null,
    rangeEndIso: null,
    trialDays: 0,
    totalReadings: 0,
    baselineByDay: [],
    topSpikeFoods: [],
    friendliestFoods: [],
    pairings: [],
    byHour: [],
    recentMeals: [],
    workouts: [],
    rawReadings: [],
    formatLocal: fmt,
  };
}

describe("formatContextForPrompt", () => {
  it("renders just the trial summary when nothing else is populated", () => {
    const text = formatContextForPrompt(emptyBundle());
    expect(text).toContain("## TRIAL SUMMARY");
    expect(text).toContain("not enough data");
    expect(text).not.toContain("## TOP SPIKE FOODS");
    expect(text).not.toContain("## WORKOUTS");
  });

  it("renders a top-spike foods section with stats", () => {
    const bundle: ContextBundle = {
      ...emptyBundle(),
      topSpikeFoods: [
        {
          normalizedName: "mango",
          displayName: "Mango",
          count: 3,
          avgPeakMgDl: 178,
          avgTimeToPeakMin: 45,
          avgSpikeAboveBaselineMgDl: 85,
          impacts: [],
        },
      ],
    };
    const text = formatContextForPrompt(bundle);
    expect(text).toContain("## TOP SPIKE FOODS");
    expect(text).toContain("Mango — 3×");
    expect(text).toContain("avg peak 178");
    expect(text).toContain("spike +85");
  });

  it("formats negative deltas with a leading minus, positive with plus", () => {
    const bundle: ContextBundle = {
      ...emptyBundle(),
      pairings: [
        {
          component: "rice",
          partner: "dal",
          count: 3,
          avgSpikeAboveBaselineMgDl: 20,
          deltaVsAloneMgDl: -30,
          impacts: [],
        },
      ],
    };
    const text = formatContextForPrompt(bundle);
    expect(text).toContain("rice + dal");
    expect(text).toContain("avg +20");
    expect(text).toContain("delta -30");
  });

  it("renders workout impacts with pre/post-min/delta", () => {
    const bundle: ContextBundle = {
      ...emptyBundle(),
      workouts: [
        {
          workout: meal("w1", "Crossfit", "2026-05-26T13:30:00Z", "exercise"),
          preMgDl: 108,
          postMinMgDl: 91,
          postMinAtMin: 60,
          deltaMgDl: 17, // pre - postMin
        },
      ],
    };
    const text = formatContextForPrompt(bundle);
    expect(text).toContain("## WORKOUTS");
    expect(text).toContain("Crossfit");
    expect(text).toContain("pre 108 → post-min 91");
    // delta is rendered as the glucose CHANGE (negative = dropped).
    expect(text).toContain("-17");
  });

  it("includes time-of-day buckets that have data, skips empty hours", () => {
    const bundle: ContextBundle = {
      ...emptyBundle(),
      byHour: [
        { hour: 0, count: 0, avgSpike: null },
        { hour: 8, count: 3, avgSpike: 55 },
        { hour: 19, count: 1, avgSpike: 12 },
      ],
    };
    const text = formatContextForPrompt(bundle);
    expect(text).toContain("08:00 (3 meals): avg +55");
    expect(text).toContain("19:00 (1 meal): avg +12");
    expect(text).not.toContain("00:00");
  });

  it("renders all sections together (range + baseline + friendliest + null-coverage rows)", () => {
    const bundle: ContextBundle = {
      ...emptyBundle(),
      rangeStartIso: "2026-05-24T08:05:24Z",
      rangeEndIso: "2026-05-27T14:41:24Z",
      trialDays: 3.3,
      totalReadings: 4717,
      baselineByDay: [
        { dayKey: "2026-05-25", mgDl: 88 },
        { dayKey: "2026-05-26", mgDl: 92 },
      ],
      friendliestFoods: [
        {
          normalizedName: "egg",
          displayName: "Eggs",
          count: 2,
          avgPeakMgDl: null, // exercises the "?" fallback
          avgTimeToPeakMin: null,
          avgSpikeAboveBaselineMgDl: 12,
          impacts: [],
        },
      ],
      workouts: [
        {
          workout: meal("w-no-cov", "Crossfit", "2026-05-24T13:30:00Z", "exercise"),
          preMgDl: null,
          postMinMgDl: null,
          postMinAtMin: null,
          deltaMgDl: null,
        },
      ],
      recentMeals: [
        // Has peak but no spike-above-baseline (baseline unknown).
        {
          meal: meal("m1", "rice", "2026-05-27T08:00:00Z"),
          peakMgDl: 150,
          timeToPeakMin: 60,
          baselineMgDl: null,
          spikeAboveBaselineMgDl: null,
        },
        // No CGM coverage at all.
        {
          meal: meal("m2", "snack", "2026-05-27T16:00:00Z"),
          peakMgDl: null,
          timeToPeakMin: null,
          baselineMgDl: null,
          spikeAboveBaselineMgDl: null,
        },
      ],
    };
    const text = formatContextForPrompt(bundle);
    expect(text).toContain("Date range:");
    expect(text).toContain("(3.3 days)");
    expect(text).toContain("Glucose readings: 4717");
    expect(text).toContain("## DAILY OVERNIGHT BASELINE");
    expect(text).toContain("2026-05-25: 88");
    expect(text).toContain("## FRIENDLIEST FOODS");
    expect(text).toContain("Eggs — 2×, avg peak ?");
    expect(text).toContain("ttp ?min");
    expect(text).toContain("Crossfit — no CGM coverage");
    expect(text).toContain("rice — peak 150 at +60min");
    expect(text).not.toContain("rice — peak 150 at +60min — spike");
    expect(text).toContain("snack — no CGM coverage");
  });

  it("renders raw readings grouped by date with time,value format", () => {
    const bundle: ContextBundle = {
      ...emptyBundle(),
      rawReadings: [
        { iso: "2026-05-27T03:00:00Z", mgDl: 88 },
        { iso: "2026-05-27T03:15:00Z", mgDl: 91 },
        { iso: "2026-05-28T04:00:00Z", mgDl: 94 },
      ],
    };
    const text = formatContextForPrompt(bundle);
    expect(text).toContain("## RAW GLUCOSE TIME-SERIES");
    expect(text).toContain("3 points");
    // Two different date groups
    const lines = text.split("\n");
    const dateSections = lines.filter((l) => l.startsWith("### "));
    expect(dateSections).toHaveLength(2);
    // Data lines contain time,mgDl
    expect(lines.some((l) => l.match(/^\d{2}:\d{2},\d+$/))).toBe(true);
  });

  it("omits raw readings section when array is empty", () => {
    const text = formatContextForPrompt(emptyBundle());
    expect(text).not.toContain("## RAW GLUCOSE TIME-SERIES");
  });

  it("caps recent meals at 30", () => {
    const recent = Array.from({ length: 50 }, (_, i) => ({
      meal: meal(
        `m${i}`,
        `meal-${i}`,
        `2026-05-${String((i % 28) + 1).padStart(2, "0")}T08:00:00Z`,
      ),
      peakMgDl: 120,
      timeToPeakMin: 30,
      baselineMgDl: 90,
      spikeAboveBaselineMgDl: 30,
    }));
    const text = formatContextForPrompt({
      ...emptyBundle(),
      recentMeals: recent,
    });
    expect(text).toContain("meal-0");
    expect(text).toContain("meal-29");
    expect(text).not.toContain("meal-30");
    expect(text).not.toContain("meal-49");
  });
});
