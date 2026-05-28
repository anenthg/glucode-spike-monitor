"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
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
  type MealRow,
} from "@/lib/db";
import {
  baseline as computeBaseline,
  type GlucoseReading,
} from "@/lib/glucose-math";
import { DISPLAY_TZ, formatLocal, midnightUtcForDay } from "@/lib/tz";

const LOOKBACK_DAYS = 14;
const TOP_N = 8;
const MIN_INSTANCES = 1;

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

