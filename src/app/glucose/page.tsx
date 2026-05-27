"use client";

import { useEffect, useMemo, useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  downsample,
  peak,
  timeToPeak,
  type GlucoseReading,
} from "@/lib/glucose-math";
import {
  getLatestReadingTs,
  listMeals,
  listReadings,
  type MealRow,
} from "@/lib/db";
import { DISPLAY_TZ, formatLocal } from "@/lib/tz";

type Range = "today" | "3d" | "trial";

const RANGE_CONFIG: Record<Range, { hours: number; bucketMin: number; label: string }> = {
  today: { hours: 24, bucketMin: 1, label: "Today" },
  "3d": { hours: 72, bucketMin: 5, label: "3 days" },
  trial: { hours: 15 * 24, bucketMin: 15, label: "Full trial" },
};

// Anchor the visible window at the latest reading rather than the machine
// clock — keeps "Last 24h" honest even when the uploaded CSV runs ahead of
// `now`, or when looking at the trial after it's over. Falls back to `now`
// for the empty-DB first-load case so the empty state still renders.
function rangeBounds(range: Range, anchor: Date): { fromUtc: Date; toUtc: Date } {
  const fromUtc = new Date(anchor.getTime() - RANGE_CONFIG[range].hours * 3600 * 1000);
  return { fromUtc, toUtc: anchor };
}

export default function GlucosePage() {
  const [range, setRange] = useState<Range>("today");
  const [readings, setReadings] = useState<GlucoseReading[]>([]);
  const [meals, setMeals] = useState<MealRow[]>([]);
  const [selectedMeal, setSelectedMeal] = useState<MealRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const tz = DISPLAY_TZ;

  useEffect(() => {
    setLoading(true);
    setError(null);
    setSelectedMeal(null);
    (async () => {
      try {
        const latest = await getLatestReadingTs();
        const { fromUtc, toUtc } = rangeBounds(range, latest ?? new Date());
        const [r, m] = await Promise.all([
          listReadings(fromUtc, toUtc),
          listMeals(fromUtc, toUtc),
        ]);
        setReadings(
          r.map((row) => ({
            takenAt: new Date(row.taken_at),
            mgDl: row.mg_dl,
          })),
        );
        setMeals(m);
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setLoading(false);
      }
    })();
  }, [range]);

  const series = useMemo(() => {
    const bucketed = downsample(readings, RANGE_CONFIG[range].bucketMin);
    return bucketed.map((r) => ({ t: r.takenAt.getTime(), mgDl: r.mgDl }));
  }, [readings, range]);

  return (
    <main className="p-4 max-w-3xl mx-auto font-mono">
      <h1 className="text-xl mb-3">Glucose</h1>

      <div className="flex gap-2 mb-3">
        {(Object.keys(RANGE_CONFIG) as Range[]).map((r) => (
          <button
            key={r}
            onClick={() => setRange(r)}
            className={`px-3 py-2 rounded text-sm ${
              range === r
                ? "bg-white text-black font-semibold"
                : "bg-neutral-800 text-neutral-300"
            }`}
          >
            {RANGE_CONFIG[r].label}
          </button>
        ))}
      </div>

      {loading && <p className="text-sm text-neutral-500">Loading...</p>}
      {error && <p className="text-sm text-red-400">{error}</p>}

      {!loading && series.length === 0 && (
        <p className="text-sm text-neutral-500">
          No glucose readings in this range. Upload a CSV from the Upload tab.
        </p>
      )}

      {series.length > 0 && (
        <>
          <div className="h-72 bg-neutral-900 border border-neutral-800 rounded p-2">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={series}>
                <CartesianGrid stroke="#1f1f1f" />
                <XAxis
                  dataKey="t"
                  type="number"
                  domain={["dataMin", "dataMax"]}
                  tickFormatter={(t: number) => formatLocal(new Date(t), tz, "HH:mm")}
                  stroke="#666"
                  tick={{ fontSize: 10 }}
                />
                <YAxis
                  stroke="#666"
                  tick={{ fontSize: 10 }}
                  domain={[60, "dataMax + 20"]}
                />
                <Tooltip
                  contentStyle={{ background: "#0a0a0a", border: "1px solid #333" }}
                  labelFormatter={(t: number) =>
                    formatLocal(new Date(t), tz, "MMM d, HH:mm")
                  }
                  formatter={(v: number) => [`${v} mg/dL`, "glucose"]}
                />
                <Line
                  type="monotone"
                  dataKey="mgDl"
                  stroke="#10b981"
                  strokeWidth={2}
                  dot={false}
                  isAnimationActive={false}
                />
                {meals.map((m) => (
                  <ReferenceLine
                    key={m.id}
                    x={new Date(m.eaten_at).getTime()}
                    stroke={m.kind === "exercise" ? "#3b82f6" : "#f59e0b"}
                    strokeDasharray="2 3"
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>

          <div className="mt-3 space-y-2">
            <p className="text-xs text-neutral-500">
              Events in range — tap to zoom (amber = meal, blue = exercise)
            </p>
            <div className="flex flex-wrap gap-2">
              {meals.length === 0 && (
                <span className="text-xs text-neutral-500">
                  No events logged in this range.
                </span>
              )}
              {meals.map((m) => {
                const isExercise = m.kind === "exercise";
                const selected = selectedMeal?.id === m.id;
                const cls = selected
                  ? isExercise
                    ? "bg-blue-500 text-black"
                    : "bg-amber-500 text-black"
                  : "bg-neutral-800 text-neutral-300";
                return (
                  <button
                    key={m.id}
                    onClick={() => setSelectedMeal(m)}
                    className={`px-2 py-1 rounded text-xs ${cls}`}
                  >
                    {formatLocal(new Date(m.eaten_at), tz, "HH:mm")} · {m.name}
                  </button>
                );
              })}
            </div>
          </div>

          {selectedMeal && (
            <MealZoom meal={selectedMeal} readings={readings} tz={tz} />
          )}
        </>
      )}
    </main>
  );
}

function MealZoom({
  meal,
  readings,
  tz,
}: {
  meal: MealRow;
  readings: GlucoseReading[];
  tz: string;
}) {
  const mealUtc = new Date(meal.eaten_at);
  const windowStart = new Date(mealUtc.getTime() - 30 * 60_000);
  const windowEnd = new Date(mealUtc.getTime() + 180 * 60_000);
  const inWindow = readings.filter(
    (r) => r.takenAt >= windowStart && r.takenAt <= windowEnd,
  );
  const series = inWindow.map((r) => ({
    t: r.takenAt.getTime(),
    mgDl: r.mgDl,
    offsetMin: Math.round((r.takenAt.getTime() - mealUtc.getTime()) / 60_000),
  }));
  const p = peak(readings, mealUtc, 180);
  const ttp = timeToPeak(readings, mealUtc, 180);

  const isExercise = meal.kind === "exercise";
  const markerColor = isExercise ? "#3b82f6" : "#f59e0b";

  return (
    <div className="mt-4 bg-neutral-900 border border-neutral-800 rounded p-3">
      <p className="text-sm font-semibold mb-1 flex items-baseline gap-2">
        {isExercise && (
          <span className="text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded bg-blue-600/30 text-blue-300">
            exercise
          </span>
        )}
        {meal.name}
        {meal.portion && (
          <span className="text-xs text-neutral-500 font-normal">
            · {meal.portion}
          </span>
        )}
      </p>
      <p className="text-xs text-neutral-500 mb-3">
        {formatLocal(mealUtc, tz, "MMM d, HH:mm")} · -30min to +3hr window
      </p>

      {series.length === 0 ? (
        <p className="text-xs text-neutral-500">
          No glucose readings in this window.
        </p>
      ) : (
        <>
          <div className="h-48">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={series}>
                <CartesianGrid stroke="#1f1f1f" />
                <XAxis
                  dataKey="offsetMin"
                  type="number"
                  domain={[-30, 180]}
                  ticks={[-30, 0, 30, 60, 90, 120, 150, 180]}
                  stroke="#666"
                  tick={{ fontSize: 10 }}
                />
                <YAxis
                  stroke="#666"
                  tick={{ fontSize: 10 }}
                  domain={[60, "dataMax + 10"]}
                />
                <Tooltip
                  contentStyle={{ background: "#0a0a0a", border: "1px solid #333" }}
                  formatter={(v: number) => [`${v} mg/dL`, "glucose"]}
                  labelFormatter={(o: number) => `${o > 0 ? "+" : ""}${o} min`}
                />
                <ReferenceLine x={0} stroke={markerColor} strokeDasharray="2 3" />
                <Line
                  type="monotone"
                  dataKey="mgDl"
                  stroke="#10b981"
                  strokeWidth={2}
                  dot={false}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
          {p && (
            <p className="text-xs text-neutral-400 mt-2">
              Peak: <span className="text-white">{p.mgDl} mg/dL</span> at{" "}
              <span className="text-white">
                {ttp !== null ? `+${ttp} min` : "unknown"}
              </span>
            </p>
          )}
        </>
      )}
    </div>
  );
}
