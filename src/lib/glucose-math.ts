// Pure functions for glucose-curve analytics.
// Every screen consumes these; no math lives in app/.
// All Date values are UTC instants. Timezone math happens in the caller.

export interface GlucoseReading {
  takenAt: Date;
  mgDl: number;
}

export interface Peak {
  mgDl: number;
  atOffsetMin: number;
}

const MS_PER_MIN = 60_000;
const BASELINE_START_HOUR = 2;
const BASELINE_END_HOUR = 5;
const BASELINE_MIN_SAMPLES = 5;
const DEFAULT_PEAK_WINDOW_MIN = 180;

// Rolling per-day baseline: median of overnight readings (02:00-05:00 local).
// midnightUtc is the UTC instant of local midnight on the target day; the
// caller computes it via date-fns-tz so this function stays TZ-free.
export function baseline(
  readings: GlucoseReading[],
  midnightUtc: Date,
): number | null {
  const start = new Date(
    midnightUtc.getTime() + BASELINE_START_HOUR * 60 * MS_PER_MIN,
  );
  const end = new Date(
    midnightUtc.getTime() + BASELINE_END_HOUR * 60 * MS_PER_MIN,
  );
  const inWindow = readings
    .filter((r) => r.takenAt >= start && r.takenAt < end)
    .map((r) => r.mgDl);
  if (inWindow.length < BASELINE_MIN_SAMPLES) return null;
  return median(inWindow);
}

// Max reading in [t0, t0+windowMin]. Returns null if the window has no
// readings; flat windows return the first reading's value at offset 0.
export function peak(
  readings: GlucoseReading[],
  t0: Date,
  windowMin: number = DEFAULT_PEAK_WINDOW_MIN,
): Peak | null {
  return extreme(readings, t0, windowMin, (a, b) => a.mgDl > b.mgDl);
}

// Min reading in [t0, t0+windowMin]. Mirror of peak() — used for the
// post-workout dip analysis on /workouts.
export function trough(
  readings: GlucoseReading[],
  t0: Date,
  windowMin: number = DEFAULT_PEAK_WINDOW_MIN,
): Peak | null {
  return extreme(readings, t0, windowMin, (a, b) => a.mgDl < b.mgDl);
}

function extreme(
  readings: GlucoseReading[],
  t0: Date,
  windowMin: number,
  better: (candidate: GlucoseReading, current: GlucoseReading) => boolean,
): Peak | null {
  const end = new Date(t0.getTime() + windowMin * MS_PER_MIN);
  const inWindow = readings.filter(
    (r) => r.takenAt >= t0 && r.takenAt <= end,
  );
  if (inWindow.length === 0) return null;
  let best = inWindow[0];
  for (const r of inWindow) {
    if (better(r, best)) best = r;
  }
  return {
    mgDl: best.mgDl,
    atOffsetMin: Math.round((best.takenAt.getTime() - t0.getTime()) / MS_PER_MIN),
  };
}

// Reading closest to time `t`, within `toleranceMin` minutes either side.
// Used to estimate the "pre-event" glucose value (the reading nearest the
// event timestamp, in either direction).
export function closestReading(
  readings: GlucoseReading[],
  t: Date,
  toleranceMin: number = 10,
): GlucoseReading | null {
  const toleranceMs = toleranceMin * MS_PER_MIN;
  let best: GlucoseReading | null = null;
  let bestDistance = Infinity;
  for (const r of readings) {
    const d = Math.abs(r.takenAt.getTime() - t.getTime());
    if (d > toleranceMs) continue;
    if (d < bestDistance) {
      best = r;
      bestDistance = d;
    }
  }
  return best;
}

export function timeToPeak(
  readings: GlucoseReading[],
  t0: Date,
  windowMin: number = DEFAULT_PEAK_WINDOW_MIN,
): number | null {
  const p = peak(readings, t0, windowMin);
  return p ? p.atOffsetMin : null;
}

// Bucket-average readings into bucketMin-wide windows. bucketMin <= 1 returns
// a shallow copy (raw passthrough used for "today" view).
export function downsample(
  readings: GlucoseReading[],
  bucketMin: number,
): GlucoseReading[] {
  if (bucketMin <= 1) return [...readings];
  if (readings.length === 0) return [];
  const bucketMs = bucketMin * MS_PER_MIN;
  const buckets = new Map<number, { sum: number; count: number }>();
  for (const r of readings) {
    const key = Math.floor(r.takenAt.getTime() / bucketMs) * bucketMs;
    const b = buckets.get(key);
    if (b) {
      b.sum += r.mgDl;
      b.count += 1;
    } else {
      buckets.set(key, { sum: r.mgDl, count: 1 });
    }
  }
  return [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([key, { sum, count }]) => ({
      takenAt: new Date(key),
      mgDl: Math.round(sum / count),
    }));
}

export interface GlucoseMetrics {
  count: number;
  mean: number; // mg/dL, rounded to 1 dp
  sd: number; // population SD, mg/dL, rounded to 1 dp
  cv: number; // coefficient of variation (SD/mean × 100), rounded to 1 dp
  tirPct: number; // % readings in [targetLow, targetHigh], rounded to 1 dp
  belowPct: number; // % readings below targetLow
  abovePct: number; // % readings above targetHigh
  min: number;
  max: number;
}

// mean / SD / CV / TIR over a flat reading set. TZ-free — the caller filters
// by day (or any window) before passing in.
export function computeMetrics(
  readings: GlucoseReading[],
  targetLow: number,
  targetHigh: number,
): GlucoseMetrics | null {
  if (readings.length === 0) return null;
  let sum = 0;
  let below = 0;
  let above = 0;
  let inRange = 0;
  let min = readings[0].mgDl;
  let max = readings[0].mgDl;
  for (const r of readings) {
    sum += r.mgDl;
    if (r.mgDl < targetLow) below += 1;
    else if (r.mgDl > targetHigh) above += 1;
    else inRange += 1;
    if (r.mgDl < min) min = r.mgDl;
    if (r.mgDl > max) max = r.mgDl;
  }
  const mean = sum / readings.length;
  let sqSum = 0;
  for (const r of readings) {
    const d = r.mgDl - mean;
    sqSum += d * d;
  }
  const sd = Math.sqrt(sqSum / readings.length);
  const cv = mean > 0 ? (sd / mean) * 100 : 0;
  return {
    count: readings.length,
    mean: round1(mean),
    sd: round1(sd),
    cv: round1(cv),
    tirPct: round1((inRange / readings.length) * 100),
    belowPct: round1((below / readings.length) * 100),
    abovePct: round1((above / readings.length) * 100),
    min,
    max,
  };
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

// Group key for the fingerprint page. Case + punctuation + trailing-s strip.
// Known limitation: alternate romanizations don't merge (idli vs idly).
export function normalizeFood(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[.,!?;:'"()[\]{}]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter((w) => w.length > 0)
    .map(stripTrailingS)
    .join(" ");
}

function stripTrailingS(word: string): string {
  if (word.length <= 3) return word;
  // Protect words whose 's' is part of the stem: "ss" (pass, kiss) and
  // "us" (hummus, couscous). "is" deliberately not protected so plurals
  // like "idlis"/"rotis"/"puris" → "idli"/"roti"/"puri" merge correctly.
  // Trade-off: proper nouns ending in "is" (Doris, Paris) lose their s.
  // Acceptable for a food-logging app.
  if (/[su]s$/.test(word)) return word;
  return word.replace(/s$/, "");
}

function median(nums: number[]): number {
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}
