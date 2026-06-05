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
import { DISPLAY_TZ, formatLocal, midnightUtcForDay } from "@/lib/tz";

type Range = "today" | "3d" | "trial" | "day";

const RANGE_CONFIG: Record<
  Exclude<Range, "day">,
  { hours: number; bucketMin: number; label: string }
> = {
  today: { hours: 24, bucketMin: 1, label: "Today" },
  "3d": { hours: 72, bucketMin: 5, label: "3 days" },
  trial: { hours: 15 * 24, bucketMin: 15, label: "Full trial" },
};

function rangeBounds(
  range: Exclude<Range, "day">,
  anchor: Date,
): { fromUtc: Date; toUtc: Date } {
  return {
    fromUtc: new Date(
      anchor.getTime() - RANGE_CONFIG[range].hours * 3600 * 1000,
    ),
    toUtc: anchor,
  };
}

function dayBounds(dayKey: string): { fromUtc: Date; toUtc: Date } {
  const midnight = midnightUtcForDay(
    new Date(`${dayKey}T12:00:00Z`),
    DISPLAY_TZ,
  );
  return {
    fromUtc: midnight,
    toUtc: new Date(midnight.getTime() + 24 * 60 * 60 * 1000),
  };
}

function buildAvailableDays(
  anchor: Date,
): { dayKey: string; label: string }[] {
  const seen = new Set<string>();
  const days: { dayKey: string; label: string }[] = [];
  for (let i = 0; i < 16; i++) {
    const d = new Date(anchor.getTime() - i * 24 * 60 * 60 * 1000);
    const dayKey = formatLocal(d, DISPLAY_TZ, "yyyy-MM-dd");
    if (seen.has(dayKey)) continue;
    seen.add(dayKey);
    days.push({
      dayKey,
      label: d.toLocaleDateString("en-US", {
        weekday: "short",
        month: "short",
        day: "numeric",
        timeZone: DISPLAY_TZ,
      }),
    });
  }
  return days;
}

// ---------------------------------------------------------------------------
// Custom label rendered directly on the x-axis for each event reference line.
// Recharts injects `viewBox` into label components via React.cloneElement.
// ---------------------------------------------------------------------------
function EventLabel({
  viewBox,
  name,
  kind,
}: {
  viewBox?: { x: number; y: number; width: number; height: number };
  name: string;
  kind: string;
}) {
  if (!viewBox) return null;
  const { x, y, height } = viewBox;
  const color = kind === "exercise" ? "#60a5fa" : "#fbbf24";
  const truncated = name.length > 16 ? name.slice(0, 15) + "…" : name;
  const lx = x + 3;
  const ly = y + height + 4;
  return (
    <text
      x={lx}
      y={ly}
      transform={`rotate(-55, ${lx}, ${ly})`}
      fill={color}
      fontSize={8.5}
      fontFamily="monospace"
      textAnchor="start"
    >
      {truncated}
    </text>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------
export default function GlucosePage() {
  const [range, setRange] = useState<Range>("today");
  const [selectedDay, setSelectedDay] = useState<string>("");
  const [availableDays, setAvailableDays] = useState<
    { dayKey: string; label: string }[]
  >([]);
  const [readings, setReadings] = useState<GlucoseReading[]>([]);
  const [meals, setMeals] = useState<MealRow[]>([]);
  const [selectedMeal, setSelectedMeal] = useState<MealRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const tz = DISPLAY_TZ;

  useEffect(() => {
    if (range === "day" && !selectedDay) return;
    setLoading(true);
    setError(null);
    setSelectedMeal(null);

    (async () => {
      try {
        const latest = await getLatestReadingTs();
        const anchor = latest ?? new Date();

        // Build day list the first time we enter day mode
        if (range === "day" && availableDays.length === 0) {
          setAvailableDays(buildAvailableDays(anchor));
        }

        const { fromUtc, toUtc } =
          range === "day"
            ? dayBounds(selectedDay)
            : rangeBounds(range, anchor);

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
  }, [range, selectedDay]); // eslint-disable-line react-hooks/exhaustive-deps

  // When entering day mode for the first time, pre-select the most recent day
  useEffect(() => {
    if (range === "day" && !selectedDay) {
      (async () => {
        const latest = await getLatestReadingTs();
        const anchor = latest ?? new Date();
        const days = buildAvailableDays(anchor);
        setAvailableDays(days);
        setSelectedDay(days[0]?.dayKey ?? "");
      })();
    }
  }, [range]); // eslint-disable-line react-hooks/exhaustive-deps

  const bucketMin =
    range === "day" ? 1 : RANGE_CONFIG[range as Exclude<Range, "day">].bucketMin;

  const { series, dayDomain } = useMemo(() => {
    const bucketed = downsample(readings, bucketMin);
    const s = bucketed.map((r) => ({ t: r.takenAt.getTime(), mgDl: r.mgDl }));

    // For day mode, lock the domain to the full 24h window so the x-axis
    // spans midnight-to-midnight even if readings don't cover the whole day.
    let domain: [number, number] | undefined;
    if (range === "day" && selectedDay) {
      const { fromUtc, toUtc } = dayBounds(selectedDay);
      domain = [fromUtc.getTime(), toUtc.getTime()];
    }
    return { series: s, dayDomain: domain };
  }, [readings, bucketMin, range, selectedDay]);

  const showEventLabels = range === "day";

  return (
    <main className="p-4 max-w-3xl mx-auto font-mono">
      <h1 className="text-xl mb-3">Glucose</h1>

      {/* Range selector */}
      <div className="flex gap-2 mb-3 flex-wrap">
        {(Object.keys(RANGE_CONFIG) as Exclude<Range, "day">[]).map((r) => (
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
        <button
          onClick={() => setRange("day")}
          className={`px-3 py-2 rounded text-sm ${
            range === "day"
              ? "bg-white text-black font-semibold"
              : "bg-neutral-800 text-neutral-300"
          }`}
        >
          By day
        </button>
      </div>

      {/* Day picker — shown only in day mode */}
      {range === "day" && availableDays.length > 0 && (
        <select
          value={selectedDay}
          onChange={(e) => setSelectedDay(e.target.value)}
          className="mb-3 w-full px-3 py-2 bg-neutral-900 border border-neutral-800 rounded text-sm text-white"
        >
          {availableDays.map((d) => (
            <option key={d.dayKey} value={d.dayKey}>
              {d.label}
            </option>
          ))}
        </select>
      )}

      {loading && <p className="text-sm text-neutral-500">Loading...</p>}
      {error && <p className="text-sm text-red-400">{error}</p>}

      {!loading && series.length === 0 && (
        <p className="text-sm text-neutral-500">
          No glucose readings in this range. Upload a CSV from the Upload tab.
        </p>
      )}

      {series.length > 0 && (
        <>
          <div
            className="bg-neutral-900 border border-neutral-800 rounded p-2"
            style={{ height: showEventLabels ? "340px" : "288px" }}
          >
            <ResponsiveContainer width="100%" height="100%">
              <LineChart
                data={series}
                margin={{
                  top: 4,
                  right: 8,
                  left: -16,
                  // Extra bottom space in day mode to fit rotated event labels
                  bottom: showEventLabels ? 80 : 4,
                }}
              >
                <CartesianGrid stroke="#1f1f1f" />
                <XAxis
                  dataKey="t"
                  type="number"
                  domain={dayDomain ?? ["dataMin", "dataMax"]}
                  ticks={
                    dayDomain
                      ? Array.from({ length: 9 }, (_, i) =>
                          dayDomain[0] + i * 3 * 3600 * 1000,
                        )
                      : undefined
                  }
                  tickFormatter={(t: number) =>
                    formatLocal(new Date(t), tz, "HH:mm")
                  }
                  tick={{ fill: "#737373", fontSize: 10 }}
                  tickLine={false}
                  axisLine={false}
                />
                <YAxis
                  tick={{ fill: "#737373", fontSize: 10 }}
                  tickLine={false}
                  axisLine={false}
                  domain={[60, "dataMax + 20"]}
                />
                <Tooltip
                  contentStyle={{
                    background: "#0a0a0a",
                    border: "1px solid #333",
                    fontFamily: "monospace",
                    fontSize: 11,
                  }}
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
                    label={
                      showEventLabels ? (
                        <EventLabel name={m.name} kind={m.kind} />
                      ) : undefined
                    }
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>

          {/* Event chips — shown in non-day mode for tap-to-zoom */}
          {!showEventLabels && (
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
                      {formatLocal(new Date(m.eaten_at), tz, "HH:mm")} ·{" "}
                      {m.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Day mode: event legend below chart */}
          {showEventLabels && meals.length > 0 && (
            <div className="mt-3">
              <p className="text-xs text-neutral-500 mb-2">
                Events — tap to zoom
              </p>
              <div className="flex flex-wrap gap-2">
                {meals.map((m) => {
                  const isExercise = m.kind === "exercise";
                  const selected = selectedMeal?.id === m.id;
                  const base = isExercise
                    ? "border-blue-600 text-blue-300"
                    : "border-amber-600 text-amber-300";
                  const active = selected
                    ? isExercise
                      ? "bg-blue-600/30"
                      : "bg-amber-600/30"
                    : "";
                  return (
                    <button
                      key={m.id}
                      onClick={() =>
                        setSelectedMeal((prev) =>
                          prev?.id === m.id ? null : m,
                        )
                      }
                      className={`px-2 py-1 rounded border text-xs ${base} ${active}`}
                    >
                      {formatLocal(new Date(m.eaten_at), tz, "HH:mm")} ·{" "}
                      {m.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {selectedMeal && (
            <MealZoom meal={selectedMeal} readings={readings} tz={tz} />
          )}
        </>
      )}
    </main>
  );
}

// ---------------------------------------------------------------------------
// MealZoom — unchanged
// ---------------------------------------------------------------------------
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
        {formatLocal(mealUtc, tz, "MMM d, HH:mm")} · -30 min to +3 hr window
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
                  tick={{ fill: "#737373", fontSize: 10 }}
                  tickLine={false}
                  axisLine={false}
                />
                <YAxis
                  tick={{ fill: "#737373", fontSize: 10 }}
                  tickLine={false}
                  axisLine={false}
                  domain={[60, "dataMax + 10"]}
                />
                <Tooltip
                  contentStyle={{
                    background: "#0a0a0a",
                    border: "1px solid #333",
                    fontFamily: "monospace",
                    fontSize: 11,
                  }}
                  formatter={(v: number) => [`${v} mg/dL`, "glucose"]}
                  labelFormatter={(o: number) =>
                    `${o > 0 ? "+" : ""}${o} min`
                  }
                />
                <ReferenceLine
                  x={0}
                  stroke={markerColor}
                  strokeDasharray="2 3"
                />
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
