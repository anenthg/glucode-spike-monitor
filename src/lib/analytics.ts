// Higher-level analytics that compose glucose-math primitives with meal
// events. Pure functions, 100% tested. UI layer (in /app/insights and
// /app/foods/[name]) consumes these.

import {
  normalizeFood,
  peak,
  type GlucoseReading,
} from "./glucose-math";

// Minimal structural shape that the analytics layer needs from a meal
// record. Keeping it narrow lets us test without dragging Supabase types
// into the lib, and lets the consumer pass `MealRow` directly.
export interface MealLike {
  id: string;
  name: string;
  eaten_at: string;
  kind: "meal" | "exercise" | "note";
}

export interface MealImpact<M extends MealLike = MealLike> {
  meal: M;
  peakMgDl: number | null;
  timeToPeakMin: number | null;
  baselineMgDl: number | null;
  spikeAboveBaselineMgDl: number | null;
}

export interface FoodSummary<M extends MealLike = MealLike> {
  normalizedName: string; // grouping key
  displayName: string; // a human-readable label (most recent spelling)
  count: number;
  avgPeakMgDl: number | null;
  avgTimeToPeakMin: number | null;
  avgSpikeAboveBaselineMgDl: number | null;
  impacts: MealImpact<M>[]; // most-recent first
}

const DEFAULT_POST_MEAL_WINDOW_MIN = 180;

export interface ImpactOptions {
  windowMin?: number;
  // When two events are close (e.g. workout then dinner), passing the
  // next event's time clips this meal's post-meal window so the next
  // event's glucose response doesn't contaminate this meal's peak.
  clipAt?: Date | null;
}

// Per-meal stats: where did glucose go in the 3 hours after eating, and
// how much above the day's baseline did it climb? baselineFn lets the
// caller cache by local day so we don't recompute the median per meal.
export function computeImpact<M extends MealLike>(
  meal: M,
  readings: GlucoseReading[],
  baselineFn: (t: Date) => number | null,
  options: ImpactOptions = {},
): MealImpact<M> {
  const { windowMin = DEFAULT_POST_MEAL_WINDOW_MIN, clipAt = null } = options;
  const t0 = new Date(meal.eaten_at);
  const defaultEndMs = t0.getTime() + windowMin * 60_000;
  const effectiveEndMs =
    clipAt && clipAt.getTime() < defaultEndMs ? clipAt.getTime() : defaultEndMs;
  const effectiveWindowMin = Math.max(
    1,
    Math.round((effectiveEndMs - t0.getTime()) / 60_000),
  );
  const p = peak(readings, t0, effectiveWindowMin);
  const b = baselineFn(t0);
  return {
    meal,
    peakMgDl: p?.mgDl ?? null,
    timeToPeakMin: p?.atOffsetMin ?? null,
    baselineMgDl: b,
    spikeAboveBaselineMgDl: p && b !== null ? Math.round(p.mgDl - b) : null,
  };
}

// Group meals (kind=meal only) by normalizeFood(name) and compute
// per-food summary stats. Within each group, impacts come ordered by
// eaten_at desc — caller can re-sort if needed.
//
// Each meal's post-meal window is clipped at the time of the next event
// (meal OR exercise OR note) to keep one event's glucose response from
// polluting another's peak. Looks at ALL meals, not just kind=meal, when
// computing the clip — a workout right after a meal still clips the meal.
export function summarizeFoods<M extends MealLike>(
  meals: M[],
  readings: GlucoseReading[],
  baselineFn: (t: Date) => number | null,
  windowMin: number = DEFAULT_POST_MEAL_WINDOW_MIN,
): FoodSummary<M>[] {
  type Bucket = { displayName: string; impacts: MealImpact<M>[] };
  const groups = new Map<string, Bucket>();

  // Build a map from meal id to the next event's time (any kind).
  const ascByTime = [...meals].sort(
    (a, b) =>
      new Date(a.eaten_at).getTime() - new Date(b.eaten_at).getTime(),
  );
  const nextEventAt = new Map<string, Date | null>();
  for (let i = 0; i < ascByTime.length; i += 1) {
    const next = ascByTime[i + 1];
    nextEventAt.set(
      ascByTime[i].id,
      next ? new Date(next.eaten_at) : null,
    );
  }

  // Pre-sort meals desc so the FIRST meal we see for a given normalized
  // name becomes the displayName (= most recent spelling).
  const sorted = [...meals]
    .filter((m) => m.kind === "meal")
    .sort(
      (a, b) =>
        new Date(b.eaten_at).getTime() - new Date(a.eaten_at).getTime(),
    );

  for (const m of sorted) {
    const key = normalizeFood(m.name);
    if (!key) continue;
    let bucket = groups.get(key);
    if (!bucket) {
      bucket = { displayName: m.name.trim(), impacts: [] };
      groups.set(key, bucket);
    }
    bucket.impacts.push(
      computeImpact(m, readings, baselineFn, {
        windowMin,
        clipAt: nextEventAt.get(m.id) ?? null,
      }),
    );
  }

  return [...groups.entries()].map(([key, { displayName, impacts }]) => ({
    normalizedName: key,
    displayName,
    count: impacts.length,
    avgPeakMgDl: avgRound(impacts.map((i) => i.peakMgDl), 0),
    avgTimeToPeakMin: avgRound(impacts.map((i) => i.timeToPeakMin), 0),
    avgSpikeAboveBaselineMgDl: avgRound(
      impacts.map((i) => i.spikeAboveBaselineMgDl),
      1,
    ),
    impacts,
  }));
}

// Bucket meals by hour-of-day (in the supplied TZ via hourFn) and report
// avg spike per bucket. Used for the time-of-day pattern strip on /insights.
export function spikeByHourOfDay<M extends MealLike>(
  impacts: MealImpact<M>[],
  hourFn: (t: Date) => number,
): Array<{ hour: number; count: number; avgSpike: number | null }> {
  const sums = new Array<{ sum: number; count: number }>(24);
  for (let i = 0; i < 24; i += 1) sums[i] = { sum: 0, count: 0 };
  for (const i of impacts) {
    if (i.spikeAboveBaselineMgDl === null) continue;
    const hr = hourFn(new Date(i.meal.eaten_at));
    sums[hr].sum += i.spikeAboveBaselineMgDl;
    sums[hr].count += 1;
  }
  return sums.map(({ sum, count }, hour) => ({
    hour,
    count,
    avgSpike: count > 0 ? Math.round((sum / count) * 10) / 10 : null,
  }));
}

function avgRound(vals: (number | null)[], decimals: number): number | null {
  const nums = vals.filter((v): v is number => v !== null);
  if (nums.length === 0) return null;
  const mean = nums.reduce((s, x) => s + x, 0) / nums.length;
  const m = Math.pow(10, decimals);
  return Math.round(mean * m) / m;
}
