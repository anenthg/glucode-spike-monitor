// Higher-level analytics that compose glucose-math primitives with meal
// events. Pure functions, 100% tested. UI layer (in /app/insights and
// /app/foods/[name]) consumes these.

import {
  normalizeFood,
  peak,
  type GlucoseReading,
} from "./glucose-math";

// Component extraction splits a meal name into separable parts so we
// can ask "for meals containing X, what was the impact?" Splits on the
// common separators the user types naturally: `+`, `,`, `&`, and the
// word boundaries `with` / `and`. Then strips leading quantity tokens
// from each part and runs normalizeFood().
const SEPARATOR_RE = /\s*(?:\+|,|&|\bwith\b|\band\b)\s*/i;
const QUANTITY_RE =
  /^(?:\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|a|an|some|few|several|half)\s+/i;
const UNIT_RE =
  /^(?:cup|cups|bowl|bowls|plate|plates|slice|slices|piece|pieces|small|medium|large|tbsp|tsp|gram|grams|g|ml|oz)\s+/i;

export function extractComponents(name: string): string[] {
  const out: string[] = [];
  for (const raw of name.split(SEPARATOR_RE)) {
    let token = raw.trim();
    while (true) {
      const next = token.replace(QUANTITY_RE, "").replace(UNIT_RE, "");
      if (next === token) break;
      token = next;
    }
    const norm = normalizeFood(token);
    if (norm && !out.includes(norm)) out.push(norm);
  }
  return out;
}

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

  // Map every meal to the next event's time so its post-meal window
  // doesn't leak into the following event's glucose response.
  const nextEventAt = buildNextEventMap(meals);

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

export interface Pairing<M extends MealLike = MealLike> {
  partner: string;
  count: number;
  avgSpikeAboveBaselineMgDl: number | null;
  // null when there's no "alone" baseline to compare against.
  deltaVsAloneMgDl: number | null;
  impacts: MealImpact<M>[];
}

export interface ComponentPairings<M extends MealLike = MealLike> {
  component: string;
  aloneCount: number;
  aloneAvgSpikeMgDl: number | null;
  pairings: Pairing<M>[]; // sorted by |delta| desc
}

// For each ingredient that appears in user-logged meals, compute:
// - avg spike when eaten alone (single-component meals only)
// - avg spike when paired with each other ingredient
// - delta vs alone, so "rice + dal: -25" tells you dal helped.
//
// Uses the same clipAt-at-next-event window as summarizeFoods so spikes
// don't bleed across adjacent meals/workouts.
export function summarizePairings<M extends MealLike>(
  meals: M[],
  readings: GlucoseReading[],
  baselineFn: (t: Date) => number | null,
  windowMin: number = DEFAULT_POST_MEAL_WINDOW_MIN,
): Map<string, ComponentPairings<M>> {
  const clipMap = buildNextEventMap(meals);
  const enriched = meals
    .filter((m) => m.kind === "meal")
    .map((m) => ({
      impact: computeImpact(m, readings, baselineFn, {
        windowMin,
        clipAt: clipMap.get(m.id) ?? null,
      }),
      components: extractComponents(m.name),
    }))
    .filter((e) => e.components.length > 0);

  // Index entries by every component they contain.
  type Entry = (typeof enriched)[number];
  const byComponent = new Map<string, Entry[]>();
  for (const e of enriched) {
    for (const c of e.components) {
      let list = byComponent.get(c);
      if (!list) {
        list = [];
        byComponent.set(c, list);
      }
      list.push(e);
    }
  }

  const result = new Map<string, ComponentPairings<M>>();
  for (const [component, entries] of byComponent) {
    const alone = entries.filter((e) => e.components.length === 1);
    const aloneSpikes = collectSpikes(alone);
    const aloneAvg = mean(aloneSpikes);

    // Group multi-component entries by EACH other component (so a
    // 3-ingredient meal contributes to two partner buckets).
    const byPartner = new Map<string, Entry[]>();
    for (const e of entries) {
      if (e.components.length < 2) continue;
      for (const p of e.components) {
        if (p === component) continue;
        let list = byPartner.get(p);
        if (!list) {
          list = [];
          byPartner.set(p, list);
        }
        list.push(e);
      }
    }

    const pairings: Pairing<M>[] = [];
    for (const [partner, partnerEntries] of byPartner) {
      const spikes = collectSpikes(partnerEntries);
      const avgSpike = mean(spikes);
      const delta =
        avgSpike !== null && aloneAvg !== null
          ? Math.round(avgSpike - aloneAvg)
          : null;
      pairings.push({
        partner,
        count: partnerEntries.length,
        avgSpikeAboveBaselineMgDl:
          avgSpike !== null ? Math.round(avgSpike) : null,
        deltaVsAloneMgDl: delta,
        impacts: partnerEntries.map((e) => e.impact),
      });
    }
    pairings.sort(
      (a, b) =>
        Math.abs(b.deltaVsAloneMgDl ?? 0) -
        Math.abs(a.deltaVsAloneMgDl ?? 0),
    );

    result.set(component, {
      component,
      aloneCount: alone.length,
      aloneAvgSpikeMgDl: aloneAvg !== null ? Math.round(aloneAvg) : null,
      pairings,
    });
  }
  return result;
}

// Notable pairings across all components: significant deltas where both
// the alone group and the paired group have enough instances to trust.
// Used on /insights to surface a small list of headline insights.
export interface NotablePairing<M extends MealLike = MealLike>
  extends Pairing<M> {
  component: string;
}

export function notablePairings<M extends MealLike>(
  byComponent: Map<string, ComponentPairings<M>>,
  options: { minAlone?: number; minPaired?: number; minDelta?: number } = {},
): NotablePairing<M>[] {
  const { minAlone = 2, minPaired = 2, minDelta = 10 } = options;
  const out: NotablePairing<M>[] = [];
  for (const [, cp] of byComponent) {
    if (cp.aloneCount < minAlone) continue;
    for (const p of cp.pairings) {
      if (p.count < minPaired) continue;
      if (p.deltaVsAloneMgDl === null) continue;
      if (Math.abs(p.deltaVsAloneMgDl) < minDelta) continue;
      out.push({ component: cp.component, ...p });
    }
  }
  out.sort(
    (a, b) =>
      Math.abs(b.deltaVsAloneMgDl ?? 0) -
      Math.abs(a.deltaVsAloneMgDl ?? 0),
  );
  return out;
}

function buildNextEventMap<M extends MealLike>(
  meals: M[],
): Map<string, Date | null> {
  const asc = [...meals].sort(
    (a, b) =>
      new Date(a.eaten_at).getTime() - new Date(b.eaten_at).getTime(),
  );
  const m = new Map<string, Date | null>();
  for (let i = 0; i < asc.length; i += 1) {
    m.set(asc[i].id, asc[i + 1] ? new Date(asc[i + 1].eaten_at) : null);
  }
  return m;
}

function collectSpikes<T extends { impact: MealImpact }>(
  entries: T[],
): number[] {
  const out: number[] = [];
  for (const e of entries) {
    if (e.impact.spikeAboveBaselineMgDl !== null) {
      out.push(e.impact.spikeAboveBaselineMgDl);
    }
  }
  return out;
}

function mean(nums: number[]): number | null {
  if (nums.length === 0) return null;
  return nums.reduce((s, x) => s + x, 0) / nums.length;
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
