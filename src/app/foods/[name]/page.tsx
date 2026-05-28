"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { use } from "react";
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
  extractComponents,
  summarizeFoods,
  summarizePairings,
  type ComponentPairings,
  type FoodSummary,
} from "@/lib/analytics";
import {
  getLatestReadingTs,
  listMeals,
  listReadings,
  type MealRow,
} from "@/lib/db";
import {
  baseline as computeBaseline,
  type GlucoseReading,
} from "@/lib/glucose-math";
import { DISPLAY_TZ, formatLocal, midnightUtcForDay } from "@/lib/tz";

const LOOKBACK_DAYS = 14;
const WINDOW_BEFORE_MIN = 30;
const WINDOW_AFTER_MIN = 180;

function buildBaselineCache(readings: GlucoseReading[]) {
  const cache = new Map<string, number | null>();
  return (t: Date): number | null => {
    const dayKey = formatLocal(t, DISPLAY_TZ, "yyyy-MM-dd");
    if (cache.has(dayKey)) return cache.get(dayKey) ?? null;
    const midnight = midnightUtcForDay(t, DISPLAY_TZ);
    const b = computeBaseline(readings, midnight);
    cache.set(dayKey, b);
    return b;
  };
}

interface PageProps {
  params: Promise<{ name: string }>;
}

export default function FoodPage({ params }: PageProps) {
  const { name } = use(params);
  const normalized = decodeURIComponent(name);
  const [meals, setMeals] = useState<MealRow[]>([]);
  const [readings, setReadings] = useState<GlucoseReading[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const latest = (await getLatestReadingTs()) ?? new Date();
        const fromUtc = new Date(
          latest.getTime() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000,
        );
        const [m, r] = await Promise.all([
          listMeals(fromUtc, latest),
          listReadings(fromUtc, latest),
        ]);
        setMeals(m);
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
    })();
  }, []);

  const food: FoodSummary<MealRow> | null = useMemo(() => {
    const baselineFn = buildBaselineCache(readings);
    const summaries = summarizeFoods(meals, readings, baselineFn);
    return summaries.find((s) => s.normalizedName === normalized) ?? null;
  }, [meals, readings, normalized]);

  // Pairing data is only meaningful for single-component foods ("rice",
  // "oats"). Multi-component meals ("rice + dal") are themselves an
  // expression of a pairing already; we hide the section for them.
  const componentPairings: ComponentPairings<MealRow> | null = useMemo(() => {
    if (!food) return null;
    const components = extractComponents(food.displayName);
    if (components.length !== 1) return null;
    const baselineFn = buildBaselineCache(readings);
    const all = summarizePairings(meals, readings, baselineFn);
    return all.get(components[0]) ?? null;
  }, [food, meals, readings]);

  // Build per-instance curves: slice readings to [t0 - 30min, t0 + 180min],
  // re-express each reading as offset minutes from the meal time. Then a
  // mean curve at common offsets, so the user can see the shape.
  const { series, mean } = useMemo(() => {
    if (!food) return { series: [], mean: [] };
    const perInstance = food.impacts.map((i) => {
      const t0 = new Date(i.meal.eaten_at);
      const start = new Date(t0.getTime() - WINDOW_BEFORE_MIN * 60_000);
      const end = new Date(t0.getTime() + WINDOW_AFTER_MIN * 60_000);
      return {
        meal: i.meal,
        points: readings
          .filter((r) => r.takenAt >= start && r.takenAt <= end)
          .map((r) => ({
            offsetMin: Math.round(
              (r.takenAt.getTime() - t0.getTime()) / 60_000,
            ),
            mgDl: r.mgDl,
          })),
      };
    });
    // Mean curve: bucket by 5-min offset across all instances.
    const buckets = new Map<number, { sum: number; count: number }>();
    for (const inst of perInstance) {
      for (const p of inst.points) {
        const bucket = Math.round(p.offsetMin / 5) * 5;
        const b = buckets.get(bucket);
        if (b) {
          b.sum += p.mgDl;
          b.count += 1;
        } else {
          buckets.set(bucket, { sum: p.mgDl, count: 1 });
        }
      }
    }
    const meanCurve = [...buckets.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([offsetMin, { sum, count }]) => ({
        offsetMin,
        mgDl: Math.round(sum / count),
      }));
    return { series: perInstance, mean: meanCurve };
  }, [food, readings]);

  return (
    <main className="p-4 max-w-md mx-auto font-mono">
      <Link
        href="/insights"
        className="text-xs text-neutral-500 hover:text-white"
      >
        ← Insights
      </Link>

      {loading && <p className="text-sm text-neutral-500 mt-4">Loading...</p>}
      {error && <p className="text-sm text-red-400 mt-4">{error}</p>}

      {!loading && !error && !food && (
        <p className="text-sm text-neutral-500 mt-4">
          No meals logged for &quot;{normalized}&quot; in the last{" "}
          {LOOKBACK_DAYS} days.
        </p>
      )}

      {food && (
        <>
          <h1 className="text-xl mt-2 mb-1">{food.displayName}</h1>
          <p className="text-xs text-neutral-500 mb-4">
            {food.count}× in last {LOOKBACK_DAYS} days
          </p>

          <div className="grid grid-cols-3 gap-2 mb-4">
            <Stat
              label="Avg peak"
              value={
                food.avgPeakMgDl !== null ? `${food.avgPeakMgDl}` : "—"
              }
              unit="mg/dL"
            />
            <Stat
              label="Avg ttp"
              value={
                food.avgTimeToPeakMin !== null
                  ? `${food.avgTimeToPeakMin}`
                  : "—"
              }
              unit="min"
            />
            <Stat
              label="Avg spike"
              value={
                food.avgSpikeAboveBaselineMgDl !== null
                  ? `${food.avgSpikeAboveBaselineMgDl >= 0 ? "+" : ""}${food.avgSpikeAboveBaselineMgDl}`
                  : "—"
              }
              unit="vs base"
            />
          </div>

          {mean.length > 0 && (
            <div className="bg-neutral-900 border border-neutral-800 rounded p-2 mb-4">
              <p className="text-xs text-neutral-500 mb-1 px-2">
                Stacked curves (faint = each instance, bright = mean)
              </p>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart>
                    <CartesianGrid stroke="#1f1f1f" />
                    <XAxis
                      dataKey="offsetMin"
                      type="number"
                      domain={[-WINDOW_BEFORE_MIN, WINDOW_AFTER_MIN]}
                      ticks={[-30, 0, 30, 60, 90, 120, 150, 180]}
                      stroke="#666"
                      tick={{ fontSize: 10 }}
                      allowDuplicatedCategory={false}
                    />
                    <YAxis
                      stroke="#666"
                      tick={{ fontSize: 10 }}
                      domain={[60, "dataMax + 10"]}
                    />
                    <Tooltip
                      contentStyle={{
                        background: "#0a0a0a",
                        border: "1px solid #333",
                      }}
                      labelFormatter={(o: number) =>
                        `${o > 0 ? "+" : ""}${o} min`
                      }
                      formatter={(v: number) => [`${v} mg/dL`, "glucose"]}
                    />
                    <ReferenceLine
                      x={0}
                      stroke="#f59e0b"
                      strokeDasharray="2 3"
                    />
                    {series.map((s) => (
                      <Line
                        key={s.meal.id}
                        data={s.points}
                        dataKey="mgDl"
                        type="monotone"
                        stroke="#10b981"
                        strokeWidth={1}
                        strokeOpacity={0.25}
                        dot={false}
                        isAnimationActive={false}
                      />
                    ))}
                    <Line
                      data={mean}
                      dataKey="mgDl"
                      type="monotone"
                      stroke="#10b981"
                      strokeWidth={2.5}
                      dot={false}
                      isAnimationActive={false}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          {componentPairings && componentPairings.pairings.length > 0 && (
            <section className="mb-6">
              <h2 className="text-sm font-semibold mb-1">When paired with…</h2>
              <p className="text-xs text-neutral-500 mb-2">
                {componentPairings.aloneCount > 0 &&
                componentPairings.aloneAvgSpikeMgDl !== null
                  ? `Alone (${componentPairings.aloneCount}×): avg spike +${componentPairings.aloneAvgSpikeMgDl} mg/dL`
                  : `No "alone" instances yet — log this food by itself to see deltas.`}
              </p>
              <ul className="space-y-1">
                {componentPairings.pairings.map((p) => (
                  <li
                    key={p.partner}
                    className="flex items-center justify-between bg-neutral-900 border border-neutral-800 rounded px-3 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium truncate">
                        + {p.partner}
                      </p>
                      <p className="text-[10px] text-neutral-500">
                        {p.count}× · avg{" "}
                        {p.avgSpikeAboveBaselineMgDl !== null
                          ? `+${p.avgSpikeAboveBaselineMgDl}`
                          : "—"}
                      </p>
                    </div>
                    <div className="text-right ml-3 shrink-0">
                      {p.deltaVsAloneMgDl !== null ? (
                        <p
                          className={`text-base font-semibold ${
                            p.deltaVsAloneMgDl < 0
                              ? "text-green-400"
                              : p.deltaVsAloneMgDl > 0
                                ? "text-amber-400"
                                : "text-neutral-300"
                          }`}
                        >
                          {p.deltaVsAloneMgDl > 0 ? "+" : ""}
                          {p.deltaVsAloneMgDl}
                        </p>
                      ) : (
                        <p className="text-sm text-neutral-500">—</p>
                      )}
                      <p className="text-[10px] text-neutral-500">vs alone</p>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section>
            <h2 className="text-sm font-semibold mb-2">Every instance</h2>
            <ul className="space-y-2">
              {food.impacts.map((i) => (
                <li
                  key={i.meal.id}
                  className="bg-neutral-900 border border-neutral-800 rounded p-3"
                >
                  <div className="flex items-baseline justify-between">
                    <span className="text-sm">{i.meal.name}</span>
                    <span className="text-xs text-neutral-500">
                      {formatLocal(
                        new Date(i.meal.eaten_at),
                        DISPLAY_TZ,
                        "MMM d, HH:mm",
                      )}
                    </span>
                  </div>
                  <p className="text-xs text-neutral-400 mt-1">
                    {i.peakMgDl !== null ? (
                      <>
                        Peak{" "}
                        <span className="text-white">{i.peakMgDl}</span> at{" "}
                        <span className="text-white">
                          {i.timeToPeakMin !== null
                            ? `+${i.timeToPeakMin} min`
                            : "—"}
                        </span>
                        {i.spikeAboveBaselineMgDl !== null && (
                          <>
                            {" · "}
                            <span
                              className={
                                i.spikeAboveBaselineMgDl > 0
                                  ? "text-amber-400"
                                  : "text-green-400"
                              }
                            >
                              {i.spikeAboveBaselineMgDl >= 0 ? "+" : ""}
                              {i.spikeAboveBaselineMgDl} vs base
                            </span>
                          </>
                        )}
                      </>
                    ) : (
                      <span className="text-neutral-500">No CGM data</span>
                    )}
                  </p>
                  {i.meal.notes && (
                    <p className="text-xs text-neutral-500 mt-1">
                      {i.meal.notes}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </main>
  );
}

function Stat({
  label,
  value,
  unit,
}: {
  label: string;
  value: string;
  unit: string;
}) {
  return (
    <div className="bg-neutral-900 border border-neutral-800 rounded p-2 text-center">
      <p className="text-xl font-semibold">{value}</p>
      <p className="text-[10px] text-neutral-500 mt-1">{label}</p>
      <p className="text-[10px] text-neutral-600">{unit}</p>
    </div>
  );
}
