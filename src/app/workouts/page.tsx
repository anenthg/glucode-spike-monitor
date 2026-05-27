"use client";

import { useEffect, useState } from "react";
import {
  createMeal,
  getLatestReadingTs,
  listReadings,
  listWorkouts,
  type MealRow,
} from "@/lib/db";
import {
  closestReading,
  trough,
  type GlucoseReading,
} from "@/lib/glucose-math";
import { DISPLAY_TZ, formatLocal } from "@/lib/tz";

const POST_WORKOUT_WINDOW_MIN = 90;
const PRE_WORKOUT_TOLERANCE_MIN = 10;
const TRIAL_LOOKBACK_DAYS = 14;
const CROSSFIT_DURATION_MIN = 45;

interface WorkoutImpact {
  workout: MealRow;
  preMgDl: number | null; // glucose at workout start
  postMinMgDl: number | null; // lowest glucose in 0-90 min after
  postMinAtMin: number | null;
  deltaMgDl: number | null; // pre - postMin (positive = glucose dropped)
}

function computeImpact(
  workout: MealRow,
  readings: GlucoseReading[],
): WorkoutImpact {
  const t0 = new Date(workout.eaten_at);
  const pre = closestReading(readings, t0, PRE_WORKOUT_TOLERANCE_MIN);
  const post = trough(readings, t0, POST_WORKOUT_WINDOW_MIN);
  return {
    workout,
    preMgDl: pre?.mgDl ?? null,
    postMinMgDl: post?.mgDl ?? null,
    postMinAtMin: post?.atOffsetMin ?? null,
    deltaMgDl:
      pre && post ? Math.round((pre.mgDl - post.mgDl) * 10) / 10 : null,
  };
}

// Local-day key in DISPLAY_TZ, e.g. "2026-05-27". Used for streak grouping
// so a workout at 23:50 and 00:10 are two different "days".
function localDayKey(d: Date): string {
  return formatLocal(d, DISPLAY_TZ, "yyyy-MM-dd");
}

// Longest consecutive run of workout days ending at the most recent workout.
// Returns 0 when there are no workouts.
function currentStreak(workouts: MealRow[]): number {
  if (workouts.length === 0) return 0;
  const days = new Set(
    workouts.map((w) => localDayKey(new Date(w.eaten_at))),
  );
  // Workouts come in eaten_at desc order; first entry is most recent.
  const startKey = localDayKey(new Date(workouts[0].eaten_at));
  let streak = 0;
  let cursor = new Date(`${startKey}T12:00:00Z`); // mid-day to dodge DST edge
  for (;;) {
    if (days.has(localDayKey(cursor))) {
      streak += 1;
      cursor = new Date(cursor.getTime() - 24 * 60 * 60 * 1000);
    } else {
      break;
    }
  }
  return streak;
}

function countThisWeek(workouts: MealRow[]): number {
  const sevenDaysAgoMs = Date.now() - 7 * 24 * 60 * 60 * 1000;
  return workouts.filter(
    (w) => new Date(w.eaten_at).getTime() >= sevenDaysAgoMs,
  ).length;
}

export default function WorkoutsPage() {
  const [workouts, setWorkouts] = useState<MealRow[]>([]);
  const [readings, setReadings] = useState<GlucoseReading[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  async function refresh() {
    setLoading(true);
    setError(null);
    try {
      const latest = (await getLatestReadingTs()) ?? new Date();
      const fromUtc = new Date(
        latest.getTime() - TRIAL_LOOKBACK_DAYS * 24 * 60 * 60 * 1000,
      );
      const [w, r] = await Promise.all([
        listWorkouts(fromUtc, latest),
        listReadings(fromUtc, latest),
      ]);
      setWorkouts(w);
      setReadings(
        r.map((row) => ({
          takenAt: new Date(row.taken_at),
          mgDl: row.mg_dl,
        })),
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  async function quickLogCrossfit() {
    if (saving) return;
    setSaving(true);
    setStatus(null);
    try {
      await createMeal({
        eaten_at: new Date(),
        name: "Crossfit",
        portion: `${CROSSFIT_DURATION_MIN} min`,
        kind: "exercise",
      });
      setStatus("Logged 45-min Crossfit");
      await refresh();
    } catch (err) {
      setStatus(`Save failed: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  }

  const impacts = workouts.map((w) => computeImpact(w, readings));
  const impactsWithData = impacts.filter((i) => i.deltaMgDl !== null);
  const avgDelta =
    impactsWithData.length > 0
      ? Math.round(
          (impactsWithData.reduce((s, i) => s + (i.deltaMgDl ?? 0), 0) /
            impactsWithData.length) *
            10,
        ) / 10
      : null;
  const avgPre =
    impactsWithData.length > 0
      ? Math.round(
          impactsWithData.reduce((s, i) => s + (i.preMgDl ?? 0), 0) /
            impactsWithData.length,
        )
      : null;
  const avgPostMin =
    impactsWithData.length > 0
      ? Math.round(
          impactsWithData.reduce((s, i) => s + (i.postMinMgDl ?? 0), 0) /
            impactsWithData.length,
        )
      : null;

  return (
    <main className="p-4 max-w-md mx-auto font-mono">
      <h1 className="text-xl mb-4">Workouts</h1>

      <button
        type="button"
        onClick={quickLogCrossfit}
        disabled={saving}
        className="w-full mb-4 py-4 rounded bg-blue-600 text-white font-semibold disabled:bg-neutral-800 disabled:text-neutral-500"
      >
        Log 45-min Crossfit (now)
      </button>
      {status && (
        <p className="text-sm text-neutral-400 mb-4">{status}</p>
      )}

      {loading && <p className="text-sm text-neutral-500">Loading...</p>}
      {error && <p className="text-sm text-red-400">{error}</p>}

      {!loading && !error && (
        <>
          <div className="grid grid-cols-3 gap-2 mb-4">
            <Stat label="Streak (days)" value={String(currentStreak(workouts))} />
            <Stat label="This week" value={String(countThisWeek(workouts))} />
            <Stat label={`Last ${TRIAL_LOOKBACK_DAYS}d`} value={String(workouts.length)} />
          </div>

          {impactsWithData.length > 0 ? (
            <div className="mb-6 p-3 bg-neutral-900 border border-neutral-800 rounded">
              <p className="text-xs text-neutral-500 mb-2">
                Glucose impact (avg across {impactsWithData.length} workout
                {impactsWithData.length === 1 ? "" : "s"})
              </p>
              <p className="text-sm">
                Pre: <span className="text-white">{avgPre} mg/dL</span> ·
                Post-min: <span className="text-white">{avgPostMin} mg/dL</span> ·
                Δ <span className={avgDelta && avgDelta > 0 ? "text-green-400" : "text-amber-400"}>
                  {avgDelta && avgDelta > 0 ? "-" : "+"}
                  {Math.abs(avgDelta ?? 0)} mg/dL
                </span>
              </p>
              <p className="text-[10px] text-neutral-500 mt-1">
                Δ &gt; 0 means glucose dropped after the workout (insulin sensitivity bump).
              </p>
            </div>
          ) : (
            workouts.length > 0 && (
              <p className="text-xs text-neutral-500 mb-4">
                Glucose impact unavailable — need CGM readings overlapping a workout window.
              </p>
            )
          )}

          {workouts.length === 0 ? (
            <p className="text-sm text-neutral-500">
              No workouts logged in the last {TRIAL_LOOKBACK_DAYS} days. Tap the
              button above to log one now.
            </p>
          ) : (
            <ul className="space-y-2">
              {impacts.map((i) => (
                <li
                  key={i.workout.id}
                  className="bg-neutral-900 border border-neutral-800 rounded p-3"
                >
                  <div className="flex items-baseline justify-between">
                    <span className="font-medium">{i.workout.name}</span>
                    <span className="text-xs text-neutral-500">
                      {formatLocal(
                        new Date(i.workout.eaten_at),
                        DISPLAY_TZ,
                        "MMM d, HH:mm",
                      )}
                    </span>
                  </div>
                  {i.workout.portion && (
                    <p className="text-xs text-neutral-500 mt-1">{i.workout.portion}</p>
                  )}
                  {i.deltaMgDl !== null ? (
                    <p className="text-xs text-neutral-300 mt-2">
                      Pre {i.preMgDl} · Post-min {i.postMinMgDl}
                      {i.postMinAtMin !== null && (
                        <span className="text-neutral-500"> (+{i.postMinAtMin} min)</span>
                      )} ·{" "}
                      <span className={i.deltaMgDl > 0 ? "text-green-400" : "text-amber-400"}>
                        Δ {i.deltaMgDl > 0 ? "-" : "+"}
                        {Math.abs(i.deltaMgDl)}
                      </span>
                    </p>
                  ) : (
                    <p className="text-xs text-neutral-500 mt-2">
                      No glucose readings in this window.
                    </p>
                  )}
                  {i.workout.notes && (
                    <p className="text-xs text-neutral-400 mt-1">{i.workout.notes}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </main>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-neutral-900 border border-neutral-800 rounded p-2 text-center">
      <p className="text-2xl font-semibold">{value}</p>
      <p className="text-[10px] text-neutral-500 mt-1">{label}</p>
    </div>
  );
}
