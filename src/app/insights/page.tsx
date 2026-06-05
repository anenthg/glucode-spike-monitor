"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  computeImpact,
  notablePairings,
  spikeByHourOfDay,
  summarizeFoods,
  summarizePairings,
  type FoodSummary,
  type NotablePairing,
} from "@/lib/analytics";
import {
  getLatestReadingTs,
  listMeals,
  listReadings,
  listWorkouts,
  type MealRow,
} from "@/lib/db";
import {
  baseline as computeBaseline,
  closestReading,
  computeMetrics,
  trough,
  type GlucoseMetrics,
  type GlucoseReading,
} from "@/lib/glucose-math";
import { DISPLAY_TZ, formatLocal, midnightUtcForDay } from "@/lib/tz";

const LOOKBACK_DAYS = 14;
const TOP_N = 8;
const MIN_INSTANCES = 1;
const TIR_LOW = 70;
const TIR_HIGH = 140;

// Workout analyzer constants
const WA_PRE_MIN = 60;
const WA_POST_MIN = 90;
const WA_BUCKET_STEP = 5;
const WA_COLORS = [
  "#10b981", "#3b82f6", "#f59e0b", "#a855f7",
  "#ef4444", "#06b6d4", "#f97316", "#84cc16",
];
const WA_OFFSETS: number[] = [];
for (let o = -WA_PRE_MIN; o <= WA_POST_MIN; o += WA_BUCKET_STEP) {
  WA_OFFSETS.push(o);
}

interface WorkoutTrace {
  label: string;
  color: string;
  preMgDl: number | null;
  postMinMgDl: number | null;
  deltaMgDl: number | null;
}
type WorkoutChartRow = { offset: number } & Record<string, number | null>;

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

export default function InsightsPage() {
  const [meals, setMeals] = useState<MealRow[]>([]);
  const [workouts, setWorkouts] = useState<MealRow[]>([]);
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
        const [m, w, r] = await Promise.all([
          listMeals(fromUtc, latest),
          listWorkouts(fromUtc, latest),
          listReadings(fromUtc, latest),
        ]);
        setMeals(m);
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
    })();
  }, []);

  const { trialMetrics, dailyMetrics } = useMemo(() => {
    if (readings.length === 0) {
      return {
        trialMetrics: null as GlucoseMetrics | null,
        dailyMetrics: [] as { dayKey: string; metrics: GlucoseMetrics }[],
      };
    }
    const overall = computeMetrics(readings, TIR_LOW, TIR_HIGH);
    const byDay = new Map<string, GlucoseReading[]>();
    for (const r of readings) {
      const dayKey = formatLocal(r.takenAt, DISPLAY_TZ, "yyyy-MM-dd");
      const arr = byDay.get(dayKey);
      if (arr) arr.push(r);
      else byDay.set(dayKey, [r]);
    }
    const days = [...byDay.entries()]
      .sort((a, b) => (a[0] < b[0] ? 1 : -1)) // most recent first
      .map(([dayKey, rs]) => ({
        dayKey,
        metrics: computeMetrics(rs, TIR_LOW, TIR_HIGH)!,
      }));
    return { trialMetrics: overall, dailyMetrics: days };
  }, [readings]);

  const {
    foods,
    topSpike,
    friendliest,
    byHour,
    pairings,
    mealCount,
    foodCount,
  } = useMemo(() => {
    const baselineFn = buildBaselineCache(readings);
    const summaries = summarizeFoods(meals, readings, baselineFn);
    const allImpacts = summaries.flatMap((s) => s.impacts);
    const eligible = summaries.filter(
      (s) =>
        s.count >= MIN_INSTANCES &&
        s.avgSpikeAboveBaselineMgDl !== null,
    );
    const byComponent = summarizePairings(meals, readings, baselineFn);
    return {
      foods: summaries,
      topSpike: [...eligible]
        .sort(
          (a, b) =>
            (b.avgSpikeAboveBaselineMgDl ?? 0) -
            (a.avgSpikeAboveBaselineMgDl ?? 0),
        )
        .slice(0, TOP_N),
      friendliest: [...eligible]
        .sort(
          (a, b) =>
            (a.avgSpikeAboveBaselineMgDl ?? 0) -
            (b.avgSpikeAboveBaselineMgDl ?? 0),
        )
        .slice(0, TOP_N),
      byHour: spikeByHourOfDay(allImpacts, (t) =>
        Number.parseInt(formatLocal(t, DISPLAY_TZ, "H"), 10),
      ),
      pairings: notablePairings(byComponent).slice(0, 5),
      mealCount: allImpacts.length,
      foodCount: summaries.length,
    };
  }, [meals, readings]);

  const { waTraces, waChartData } = useMemo(() => {
    if (workouts.length === 0 || readings.length === 0) {
      return { waTraces: [] as WorkoutTrace[], waChartData: [] as WorkoutChartRow[] };
    }

    // Oldest-first for consistent color assignment across re-renders
    const sorted = [...workouts].sort(
      (a, b) => new Date(a.eaten_at).getTime() - new Date(b.eaten_at).getTime(),
    );

    // Deduplicate labels (in case of 2 sessions on same day)
    const labelCounts = new Map<string, number>();
    const traces: WorkoutTrace[] = sorted.map((w, i) => {
      const t0 = new Date(w.eaten_at);
      const baseLabel = formatLocal(t0, DISPLAY_TZ, "MMM d");
      const count = (labelCounts.get(baseLabel) ?? 0) + 1;
      labelCounts.set(baseLabel, count);
      const label = count > 1 ? `${baseLabel} #${count}` : baseLabel;

      const pre = closestReading(readings, t0, 10);
      const post = trough(readings, t0, WA_POST_MIN);
      return {
        label,
        color: WA_COLORS[i % WA_COLORS.length],
        preMgDl: pre?.mgDl ?? null,
        postMinMgDl: post?.mgDl ?? null,
        deltaMgDl:
          pre && post ? Math.round(pre.mgDl - post.mgDl) : null,
      };
    });

    // Build the per-trace window lookup
    const windows = sorted.map((w) => {
      const t0ms = new Date(w.eaten_at).getTime();
      const windowStart = t0ms - WA_PRE_MIN * 60_000;
      const windowEnd = t0ms + WA_POST_MIN * 60_000;
      return {
        t0ms,
        inWindow: readings.filter(
          (r) =>
            r.takenAt.getTime() >= windowStart &&
            r.takenAt.getTime() <= windowEnd,
        ),
      };
    });

    const toleranceMs = (WA_BUCKET_STEP / 2) * 60_000;

    const chartData: WorkoutChartRow[] = WA_OFFSETS.map((offset) => {
      const row: WorkoutChartRow = { offset };
      windows.forEach(({ t0ms, inWindow }, i) => {
        const targetMs = t0ms + offset * 60_000;
        let best: GlucoseReading | null = null;
        let bestDist = toleranceMs;
        for (const r of inWindow) {
          const dist = Math.abs(r.takenAt.getTime() - targetMs);
          if (dist <= bestDist) {
            best = r;
            bestDist = dist;
          }
        }
        row[traces[i].label] = best?.mgDl ?? null;
      });
      return row;
    });

    return { waTraces: traces, waChartData: chartData };
  }, [workouts, readings]);

  const maxHourSpike = byHour.reduce(
    (m, b) => (b.avgSpike !== null && b.avgSpike > m ? b.avgSpike : m),
    0,
  );

  return (
    <main className="p-4 max-w-md mx-auto font-mono">
      <h1 className="text-xl mb-2">Insights</h1>
      <p className="text-xs text-neutral-500 mb-4">
        Last {LOOKBACK_DAYS} days · {mealCount} meals · {foodCount} unique
        foods
      </p>

      {loading && <p className="text-sm text-neutral-500">Loading...</p>}
      {error && <p className="text-sm text-red-400">{error}</p>}

      {!loading && !error && foods.length === 0 && (
        <p className="text-sm text-neutral-500">
          No meals logged in the last {LOOKBACK_DAYS} days. Log a few from the
          Log tab and check back.
        </p>
      )}

      {!loading && !error && trialMetrics && (
        <Section
          title="Daily metrics"
          subtitle={`Target range ${TIR_LOW}–${TIR_HIGH} mg/dL · ${LOOKBACK_DAYS}-day overview`}
        >
          <TrialSummary metrics={trialMetrics} dayCount={dailyMetrics.length} />
          <div className="mt-3 space-y-1">
            {dailyMetrics.map((d) => (
              <DayRow key={d.dayKey} dayKey={d.dayKey} metrics={d.metrics} />
            ))}
          </div>
          <p className="text-[10px] text-neutral-500 mt-2">
            TIR = % time in range · CV = SD/mean × 100 (below 36% is stable).
          </p>
        </Section>
      )}

      {!loading && !error && topSpike.length > 0 && (
        <Section title="Top spike foods" subtitle="Highest avg rise above your daily baseline">
          {topSpike.map((f) => (
            <FoodRow key={f.normalizedName} food={f} highlight="spike" />
          ))}
        </Section>
      )}

      {!loading && !error && friendliest.length > 0 && (
        <Section
          title="Friendliest foods"
          subtitle="Lowest avg rise — your body handles these well"
        >
          {friendliest.map((f) => (
            <FoodRow key={f.normalizedName} food={f} highlight="friendly" />
          ))}
        </Section>
      )}

      {!loading && !error && pairings.length > 0 && (
        <Section
          title="Notable pairings"
          subtitle="Combinations that meaningfully change a food's impact"
        >
          {pairings.map((p) => (
            <PairingRow key={`${p.component}-${p.partner}`} pairing={p} />
          ))}
        </Section>
      )}

      {!loading && !error && mealCount > 0 && (
        <Section
          title="Time of day pattern"
          subtitle="Avg spike by hour eaten (local time)"
        >
          <div className="bg-neutral-900 border border-neutral-800 rounded p-2">
            <div className="grid grid-cols-12 gap-px h-32 items-end">
              {byHour.map((b) => {
                const height =
                  maxHourSpike > 0 && b.avgSpike !== null
                    ? Math.max(2, (b.avgSpike / maxHourSpike) * 100)
                    : 0;
                return (
                  <div
                    key={b.hour}
                    className="flex flex-col items-center justify-end h-full"
                    title={
                      b.count > 0
                        ? `${b.hour}:00 — avg +${b.avgSpike} (${b.count})`
                        : `${b.hour}:00 — no data`
                    }
                  >
                    <div
                      className={`w-full ${b.count > 0 ? "bg-amber-500" : "bg-neutral-800"}`}
                      style={{ height: `${height}%` }}
                    />
                  </div>
                );
              })}
            </div>
            <div className="grid grid-cols-12 gap-px mt-1">
              {byHour.map((b) => (
                <div
                  key={b.hour}
                  className="text-[8px] text-neutral-500 text-center"
                >
                  {b.hour % 6 === 0 ? b.hour : ""}
                </div>
              ))}
            </div>
          </div>
          <p className="text-[10px] text-neutral-500 mt-2">
            Hover a bar for the count + average. Empty bars = no meals logged
            in that hour.
          </p>
        </Section>
      )}

      {!loading && !error && (
        <Section
          title="Workout analyzer"
          subtitle={`Glucose −${WA_PRE_MIN} to +${WA_POST_MIN} min around each session`}
        >
          <WorkoutAnalyzer traces={waTraces} chartData={waChartData} />
        </Section>
      )}
    </main>
  );
}

function Section({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="mb-6">
      <h2 className="text-sm font-semibold mb-1">{title}</h2>
      {subtitle && (
        <p className="text-xs text-neutral-500 mb-2">{subtitle}</p>
      )}
      <div className="space-y-1">{children}</div>
    </section>
  );
}

function PairingRow({ pairing }: { pairing: NotablePairing }) {
  const delta = pairing.deltaVsAloneMgDl ?? 0;
  const helped = delta < 0;
  return (
    <Link
      href={`/foods/${encodeURIComponent(pairing.component)}`}
      className="flex items-center justify-between bg-neutral-900 border border-neutral-800 rounded px-3 py-2 hover:bg-neutral-800"
    >
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium truncate">
          {pairing.component} <span className="text-neutral-500">+</span>{" "}
          {pairing.partner}
        </p>
        <p className="text-[10px] text-neutral-500">
          {pairing.count}× · avg{" "}
          {pairing.avgSpikeAboveBaselineMgDl !== null
            ? `+${pairing.avgSpikeAboveBaselineMgDl}`
            : "—"}{" "}
          vs {pairing.component} alone
        </p>
      </div>
      <div className="text-right ml-3 shrink-0">
        <p
          className={`text-base font-semibold ${
            helped ? "text-green-400" : "text-amber-400"
          }`}
        >
          {delta > 0 ? "+" : ""}
          {delta}
        </p>
        <p className="text-[10px] text-neutral-500">
          {helped ? "lower" : "higher"}
        </p>
      </div>
    </Link>
  );
}

function tirColor(tir: number): string {
  if (tir >= 90) return "text-green-400";
  if (tir >= 70) return "text-amber-400";
  return "text-red-400";
}

function cvColor(cv: number): string {
  // ADA stable threshold: CV < 36%
  if (cv < 36) return "text-green-400";
  if (cv < 45) return "text-amber-400";
  return "text-red-400";
}

function TrialSummary({
  metrics,
  dayCount,
}: {
  metrics: GlucoseMetrics;
  dayCount: number;
}) {
  return (
    <div className="bg-neutral-900 border border-neutral-800 rounded p-3">
      <div className="grid grid-cols-2 gap-3">
        <Stat label="TIR" value={`${metrics.tirPct}%`} color={tirColor(metrics.tirPct)} />
        <Stat label="Mean" value={`${metrics.mean}`} suffix="mg/dL" />
        <Stat label="CV" value={`${metrics.cv}%`} color={cvColor(metrics.cv)} />
        <Stat label="SD" value={`${metrics.sd}`} suffix="mg/dL" />
      </div>
      <div className="mt-3 flex h-2 rounded overflow-hidden bg-neutral-800">
        <div
          className="bg-red-500"
          style={{ width: `${metrics.belowPct}%` }}
          title={`below: ${metrics.belowPct}%`}
        />
        <div
          className="bg-green-500"
          style={{ width: `${metrics.tirPct}%` }}
          title={`in range: ${metrics.tirPct}%`}
        />
        <div
          className="bg-amber-500"
          style={{ width: `${metrics.abovePct}%` }}
          title={`above: ${metrics.abovePct}%`}
        />
      </div>
      <p className="text-[10px] text-neutral-500 mt-2">
        {dayCount} day{dayCount === 1 ? "" : "s"} · {metrics.count} readings ·
        range {metrics.min}–{metrics.max} mg/dL
      </p>
    </div>
  );
}

function Stat({
  label,
  value,
  suffix,
  color,
}: {
  label: string;
  value: string;
  suffix?: string;
  color?: string;
}) {
  return (
    <div>
      <p className="text-[10px] text-neutral-500 uppercase tracking-wide">
        {label}
      </p>
      <p className={`text-lg font-semibold ${color ?? ""}`}>
        {value}
        {suffix && (
          <span className="text-[10px] text-neutral-500 ml-1 font-normal">
            {suffix}
          </span>
        )}
      </p>
    </div>
  );
}

function DayRow({
  dayKey,
  metrics,
}: {
  dayKey: string;
  metrics: GlucoseMetrics;
}) {
  // dayKey is yyyy-MM-dd; render as "May 27" for compactness
  const d = new Date(`${dayKey}T12:00:00Z`);
  const label = d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: DISPLAY_TZ,
  });
  return (
    <div className="flex items-center bg-neutral-900 border border-neutral-800 rounded px-3 py-2 gap-3">
      <div className="w-16 shrink-0">
        <p className="text-xs font-medium">{label}</p>
        <p className="text-[10px] text-neutral-500">{metrics.count} pts</p>
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex h-1.5 rounded overflow-hidden bg-neutral-800">
          <div className="bg-red-500" style={{ width: `${metrics.belowPct}%` }} />
          <div className="bg-green-500" style={{ width: `${metrics.tirPct}%` }} />
          <div className="bg-amber-500" style={{ width: `${metrics.abovePct}%` }} />
        </div>
        <div className="flex justify-between mt-1 text-[10px] text-neutral-500">
          <span>mean {metrics.mean}</span>
          <span>CV {metrics.cv}%</span>
          <span>{metrics.min}–{metrics.max}</span>
        </div>
      </div>
      <div className="text-right shrink-0">
        <p className={`text-sm font-semibold ${tirColor(metrics.tirPct)}`}>
          {metrics.tirPct}%
        </p>
        <p className="text-[10px] text-neutral-500">TIR</p>
      </div>
    </div>
  );
}

function WorkoutAnalyzer({
  traces,
  chartData,
}: {
  traces: WorkoutTrace[];
  chartData: WorkoutChartRow[];
}) {
  const [hidden, setHidden] = useState<Set<string>>(new Set());

  // Reset visibility when traces change (e.g., data reload)
  useEffect(() => {
    setHidden(new Set());
  }, [traces.map((t) => t.label).join(",")]);

  function toggle(label: string) {
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      return next;
    });
  }

  if (traces.length === 0) {
    return (
      <p className="text-sm text-neutral-500">
        No workouts logged yet. Add one from the Log tab.
      </p>
    );
  }

  const visible = traces.filter((t) => !hidden.has(t.label));

  // Aggregate stats for visible traces
  const visibleWithDelta = visible.filter((t) => t.deltaMgDl !== null);
  const avgPre =
    visible.length > 0 && visible.some((t) => t.preMgDl !== null)
      ? Math.round(
          visible.reduce((s, t) => s + (t.preMgDl ?? 0), 0) /
            visible.filter((t) => t.preMgDl !== null).length,
        )
      : null;
  const avgPost =
    visible.length > 0 && visible.some((t) => t.postMinMgDl !== null)
      ? Math.round(
          visible.reduce((s, t) => s + (t.postMinMgDl ?? 0), 0) /
            visible.filter((t) => t.postMinMgDl !== null).length,
        )
      : null;
  const avgDelta =
    visibleWithDelta.length > 0
      ? Math.round(
          visibleWithDelta.reduce((s, t) => s + (t.deltaMgDl ?? 0), 0) /
            visibleWithDelta.length,
        )
      : null;

  return (
    <div>
      {/* Area chart */}
      <div className="bg-neutral-900 border border-neutral-800 rounded p-2">
        <ResponsiveContainer width="100%" height={260}>
          <ComposedChart
            data={chartData}
            margin={{ top: 4, right: 4, left: -16, bottom: 0 }}
          >
            <CartesianGrid stroke="#1f1f1f" />
            <XAxis
              dataKey="offset"
              type="number"
              domain={[-WA_PRE_MIN, WA_POST_MIN]}
              ticks={[-60, -30, 0, 30, 60, 90]}
              tickFormatter={(v: number) =>
                v === 0 ? "0" : v > 0 ? `+${v}` : `${v}`
              }
              tick={{ fill: "#737373", fontSize: 10 }}
              tickLine={false}
              axisLine={false}
            />
            <YAxis
              domain={["auto", "auto"]}
              tick={{ fill: "#737373", fontSize: 10 }}
              tickLine={false}
              axisLine={false}
            />
            <Tooltip
              content={({ active, payload, label: offsetLabel }) => {
                if (!active || !payload?.length) return null;
                const off = offsetLabel as number;
                return (
                  <div className="bg-neutral-950 border border-neutral-800 rounded px-2 py-1.5 text-xs font-mono">
                    <p className="text-neutral-400 mb-1">
                      {off === 0
                        ? "Workout start"
                        : off > 0
                          ? `+${off} min`
                          : `${off} min`}
                    </p>
                    {payload
                      .filter((p) => p.value != null)
                      .map((p) => (
                        <p
                          key={p.dataKey as string}
                          style={{ color: p.color }}
                        >
                          {p.dataKey}: {p.value} mg/dL
                        </p>
                      ))}
                  </div>
                );
              }}
            />
            <ReferenceLine
              x={0}
              stroke="#525252"
              strokeDasharray="3 3"
              label={{
                value: "Start",
                position: "insideTopLeft",
                fill: "#525252",
                fontSize: 9,
              }}
            />
            {visible.map((t) => (
              <Area
                key={t.label}
                dataKey={t.label}
                stroke={t.color}
                fill={t.color}
                fillOpacity={0.12}
                strokeWidth={1.5}
                dot={false}
                connectNulls
                isAnimationActive={false}
              />
            ))}
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      {/* Stats row */}
      {avgPre !== null && avgPost !== null && (
        <div className="flex gap-4 mt-2 px-1">
          <div>
            <p className="text-[10px] text-neutral-500 uppercase tracking-wide">
              Avg pre
            </p>
            <p className="text-sm font-semibold">{avgPre}</p>
          </div>
          <div>
            <p className="text-[10px] text-neutral-500 uppercase tracking-wide">
              Avg post-min
            </p>
            <p className="text-sm font-semibold">{avgPost}</p>
          </div>
          {avgDelta !== null && (
            <div>
              <p className="text-[10px] text-neutral-500 uppercase tracking-wide">
                Avg drop
              </p>
              <p
                className={`text-sm font-semibold ${
                  avgDelta > 0 ? "text-green-400" : "text-neutral-300"
                }`}
              >
                {avgDelta > 0 ? `−${avgDelta}` : `+${Math.abs(avgDelta)}`}
              </p>
            </div>
          )}
          <div className="ml-auto">
            <p className="text-[10px] text-neutral-500 uppercase tracking-wide">
              Sessions
            </p>
            <p className="text-sm font-semibold">
              {visible.length}/{traces.length}
            </p>
          </div>
        </div>
      )}

      {/* Day toggles */}
      <div className="flex flex-wrap gap-1.5 mt-3">
        <button
          onClick={() => setHidden(new Set())}
          className="text-[10px] px-2 py-1 rounded border border-neutral-700 text-neutral-400 hover:text-white hover:border-neutral-500"
        >
          All
        </button>
        <button
          onClick={() =>
            setHidden(new Set(traces.map((t) => t.label)))
          }
          className="text-[10px] px-2 py-1 rounded border border-neutral-700 text-neutral-400 hover:text-white hover:border-neutral-500"
        >
          None
        </button>
        {traces.map((t) => {
          const on = !hidden.has(t.label);
          return (
            <button
              key={t.label}
              onClick={() => toggle(t.label)}
              className="text-[10px] px-2 py-1 rounded border transition-opacity"
              style={{
                borderColor: t.color,
                color: on ? t.color : "#525252",
                opacity: on ? 1 : 0.5,
              }}
            >
              {t.label}
            </button>
          );
        })}
      </div>
      <p className="text-[10px] text-neutral-500 mt-2">
        x-axis = minutes from workout start · tap a date to hide/show it
      </p>
    </div>
  );
}

function FoodRow({
  food,
  highlight,
}: {
  food: FoodSummary;
  highlight: "spike" | "friendly";
}) {
  const spike = food.avgSpikeAboveBaselineMgDl ?? 0;
  const color = highlight === "spike" ? "text-amber-400" : "text-green-400";
  return (
    <Link
      href={`/foods/${encodeURIComponent(food.normalizedName)}`}
      className="flex items-center justify-between bg-neutral-900 border border-neutral-800 rounded px-3 py-2 hover:bg-neutral-800"
    >
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium truncate">{food.displayName}</p>
        <p className="text-[10px] text-neutral-500">
          {food.count}× · avg peak {food.avgPeakMgDl} · ttp{" "}
          {food.avgTimeToPeakMin !== null
            ? `${food.avgTimeToPeakMin} min`
            : "—"}
        </p>
      </div>
      <div className="text-right ml-3 shrink-0">
        <p className={`text-base font-semibold ${color}`}>
          {spike >= 0 ? "+" : ""}
          {spike}
        </p>
        <p className="text-[10px] text-neutral-500">vs baseline</p>
      </div>
    </Link>
  );
}

