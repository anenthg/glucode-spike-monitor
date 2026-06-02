// Pure formatter that turns the user's pre-computed analytics into a
// compact markdown brief Claude can reason over. The page (/ask) builds
// the inputs from existing summaries and posts the rendered string to
// /api/ask so the API route stays Supabase-free.

import type {
  FoodSummary,
  MealImpact,
  MealLike,
  NotablePairing,
} from "./analytics";

export interface HourBucket {
  hour: number;
  count: number;
  avgSpike: number | null;
}

export interface BaselinePoint {
  dayKey: string; // "2026-05-27"
  mgDl: number;
}

export interface WorkoutImpact<M extends MealLike = MealLike> {
  workout: M;
  preMgDl: number | null;
  postMinMgDl: number | null;
  postMinAtMin: number | null;
  deltaMgDl: number | null;
}

export interface RawReadingPoint {
  iso: string; // UTC ISO string
  mgDl: number;
}

export interface ContextBundle<M extends MealLike = MealLike> {
  rangeStartIso: string | null;
  rangeEndIso: string | null;
  trialDays: number;
  totalReadings: number;
  baselineByDay: BaselinePoint[];
  topSpikeFoods: FoodSummary<M>[];
  friendliestFoods: FoodSummary<M>[];
  pairings: NotablePairing<M>[];
  byHour: HourBucket[];
  recentMeals: MealImpact<M>[]; // most-recent first
  workouts: WorkoutImpact<M>[]; // most-recent first
  rawReadings: RawReadingPoint[]; // downsampled time-series for direct lookup
  // Caller supplies a formatter to keep TZ logic out of this pure module.
  formatLocal: (iso: string) => string; // e.g. "May 27, 13:35"
}

export function formatContextForPrompt<M extends MealLike>(
  b: ContextBundle<M>,
): string {
  const lines: string[] = [];

  lines.push("## TRIAL SUMMARY");
  if (b.rangeStartIso && b.rangeEndIso) {
    lines.push(
      `- Date range: ${b.formatLocal(b.rangeStartIso)} to ${b.formatLocal(b.rangeEndIso)} (${b.trialDays.toFixed(1)} days)`,
    );
  } else {
    lines.push("- Date range: not enough data");
  }
  lines.push(`- Glucose readings: ${b.totalReadings}`);
  lines.push(`- Meals logged: ${b.recentMeals.length} (most recent 30 shown below)`);
  lines.push(`- Workouts logged: ${b.workouts.length}`);
  lines.push("");

  if (b.baselineByDay.length > 0) {
    lines.push("## DAILY OVERNIGHT BASELINE (02:00-05:00 local median, mg/dL)");
    for (const p of b.baselineByDay) {
      lines.push(`- ${p.dayKey}: ${p.mgDl}`);
    }
    lines.push("");
  }

  if (b.topSpikeFoods.length > 0) {
    lines.push("## TOP SPIKE FOODS (ranked by avg spike above baseline)");
    for (let i = 0; i < b.topSpikeFoods.length; i += 1) {
      const f = b.topSpikeFoods[i];
      lines.push(
        `${i + 1}. ${f.displayName} — ${f.count}×, avg peak ${f.avgPeakMgDl ?? "?"}, ttp ${f.avgTimeToPeakMin ?? "?"}min, spike ${formatSigned(f.avgSpikeAboveBaselineMgDl)}`,
      );
    }
    lines.push("");
  }

  if (b.friendliestFoods.length > 0) {
    lines.push("## FRIENDLIEST FOODS (lowest avg spike)");
    for (let i = 0; i < b.friendliestFoods.length; i += 1) {
      const f = b.friendliestFoods[i];
      lines.push(
        `${i + 1}. ${f.displayName} — ${f.count}×, avg peak ${f.avgPeakMgDl ?? "?"}, ttp ${f.avgTimeToPeakMin ?? "?"}min, spike ${formatSigned(f.avgSpikeAboveBaselineMgDl)}`,
      );
    }
    lines.push("");
  }

  if (b.pairings.length > 0) {
    lines.push("## NOTABLE PAIRINGS (significant deltas vs eating the component alone)");
    for (const p of b.pairings) {
      lines.push(
        `- ${p.component} + ${p.partner}: ${p.count}× avg ${formatSigned(p.avgSpikeAboveBaselineMgDl)} (delta ${formatSigned(p.deltaVsAloneMgDl)} vs ${p.component} alone)`,
      );
    }
    lines.push("");
  }

  const populatedHours = b.byHour.filter((h) => h.count > 0);
  if (populatedHours.length > 0) {
    lines.push("## TIME-OF-DAY PATTERN (avg spike per local hour)");
    for (const h of populatedHours) {
      lines.push(
        `- ${pad(h.hour)}:00 (${h.count} meal${h.count === 1 ? "" : "s"}): avg ${formatSigned(h.avgSpike)}`,
      );
    }
    lines.push("");
  }

  if (b.workouts.length > 0) {
    lines.push("## WORKOUTS (most recent first)");
    for (const w of b.workouts) {
      const parts = [
        b.formatLocal(w.workout.eaten_at),
        w.workout.name,
      ];
      if (w.preMgDl !== null && w.postMinMgDl !== null) {
        parts.push(
          `pre ${w.preMgDl} → post-min ${w.postMinMgDl}${w.postMinAtMin !== null ? ` (+${w.postMinAtMin}min)` : ""} = ${formatSigned(w.deltaMgDl !== null ? -w.deltaMgDl : null)}`,
        );
      } else {
        parts.push("no CGM coverage");
      }
      lines.push(`- ${parts.join(" — ")}`);
    }
    lines.push("");
  }

  if (b.recentMeals.length > 0) {
    lines.push("## RECENT MEALS (most-recent first, up to 30)");
    for (const m of b.recentMeals.slice(0, 30)) {
      const parts = [b.formatLocal(m.meal.eaten_at), m.meal.name];
      if (m.peakMgDl !== null) {
        parts.push(
          `peak ${m.peakMgDl}${m.timeToPeakMin !== null ? ` at +${m.timeToPeakMin}min` : ""}`,
        );
        if (m.spikeAboveBaselineMgDl !== null) {
          parts.push(`spike ${formatSigned(m.spikeAboveBaselineMgDl)}`);
        }
      } else {
        parts.push("no CGM coverage");
      }
      lines.push(`- ${parts.join(" — ")}`);
    }
    lines.push("");
  }

  if (b.rawReadings.length > 0) {
    lines.push(
      `## RAW GLUCOSE TIME-SERIES (15-min buckets, IST local time, ${b.rawReadings.length} points)`,
    );
    lines.push("Format: date time,mg_dL");
    // Group by date for readability
    let lastDate = "";
    for (const r of b.rawReadings) {
      const local = b.formatLocal(r.iso); // "May 27 13:45"
      const datePart = local.slice(0, local.lastIndexOf(" "));
      const timePart = local.slice(local.lastIndexOf(" ") + 1);
      if (datePart !== lastDate) {
        lines.push(`### ${datePart}`);
        lastDate = datePart;
      }
      lines.push(`${timePart},${r.mgDl}`);
    }
    lines.push("");
  }

  return lines.join("\n").trim();
}

function formatSigned(n: number | null): string {
  if (n === null) return "?";
  if (n > 0) return `+${n}`;
  return String(n);
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}
