"use client";

import { useEffect, useState } from "react";
import {
  deleteMeal,
  listMeals,
  updateMeal,
  type MealRow,
} from "@/lib/db";
import { DISPLAY_TZ, formatLocal } from "@/lib/tz";

// ---------------------------------------------------------------------------
// Calorie estimation — keyword-based heuristic for common Indian foods.
// Returns null when the name is unrecognisable. Estimates are intentionally
// rough (±30%) and presented as "~X kcal" in the UI.
// ---------------------------------------------------------------------------
const KCAL_TABLE: Array<[RegExp, number]> = [
  [/\bidli\b/i, 80],
  [/\bdosa\b/i, 170],
  [/\bmasala dosa\b/i, 300],
  [/\bupma\b/i, 200],
  [/\bpoha\b/i, 250],
  [/\bchapp?ati\b|roti/i, 100],       // chapati / chappati spelling variants
  [/\bparatha\b/i, 200],
  [/\bnaan\b/i, 280],
  [/\bpuri\b/i, 130],
  [/\brice\b/i, 220],
  [/\bbiryani\b/i, 450],
  [/\bfried rice\b/i, 400],
  [/\bdal\b|lentil/i, 150],
  [/\bsambar\b/i, 80],
  [/\bsabzi\b|subzi|curry|sabji/i, 180],
  [/\bpaneer\b/i, 250],
  [/\bchicken\b/i, 280],
  [/\bfish\b/i, 200],
  [/\bquinoa\b/i, 320],               // quinoa + typical accompaniments — before egg so "quinoa with eggs" lands here
  [/\beggs?\b/i, 80],                  // egg / eggs
  [/\bcurd\b|yogurt|dahi/i, 100],
  [/\bmilk\b/i, 150],
  [/\bcoffee\b/i, 60],
  [/\btea\b|\bchai\b/i, 50],
  [/\bjuice\b/i, 110],
  [/\bbanana\b/i, 100],
  [/\bmango\b/i, 130],
  [/\bapple\b/i, 95],
  [/\bgrape\b/i, 70],
  [/\borange\b/i, 80],
  [/\bwatermelon\b/i, 45],
  [/\bbread\b/i, 80],
  [/\bbiscuit\b|cookie/i, 80],
  [/\bchocolate\b/i, 170],
  [/ice.?cream/i, 200],               // "ice cream" and "ice-cream"
  [/\bsamosa\b/i, 150],
  [/\bvada\b/i, 150],
  [/\bpongal\b/i, 220],
  [/\bkhichdi\b/i, 250],
  [/\boats\b|oatmeal/i, 160],
  [/\bmuesli\b|museli/i, 300],        // muesli / museli (often served with milk)
  [/\bcereal\b/i, 180],
  [/\bcornflake\b/i, 170],
  [/\bpasta\b|noodle/i, 300],
  [/\bpizza\b/i, 285],
  [/\bburger\b/i, 400],
  [/\bburrito\b/i, 350],
  [/\bsandwich\b/i, 300],
  [/\bsnack\b/i, 150],
  [/\bnut\b|almond|cashew|walnut/i, 170],
  [/\bprotein\b/i, 120],
  [/\bsmoothie\b/i, 200],
  [/\bghee\b/i, 45],
  [/\bdates?\b/i, 280],               // date / dates (the fruit — calorie-dense)
  [/\bsemiya\b|vermicelli/i, 200],    // South Indian semiya upma
  [/sweet potato/i, 180],
  [/\bsalad\b/i, 80],                 // plain salad; composite salads hit earlier rules
  [/tender coconut|coconut water/i, 60],
  [/\bwater\b/i, 0],
];

function estimateCalories(name: string): number | null {
  for (const [pattern, kcal] of KCAL_TABLE) {
    if (pattern.test(name)) return kcal;
  }
  return null;
}

// Mifflin-St Jeor (male): 10×65 + 6.25×172 − 5×39 + 5 = 1535 kcal BMR
// Activity multiplier 1.725 (very active — daily 45-min Crossfit)
// TDEE ≈ 1535 × 1.725 ≈ 2648 → rounded to 2650
const DAILY_KCAL_TARGET = 2650;

// ---------------------------------------------------------------------------
// Time segments
// ---------------------------------------------------------------------------
type Segment = "morning" | "lunch" | "dinner" | "night";

const SEGMENTS: Array<{
  id: Segment;
  label: string;
  startHour: number; // inclusive
  endHour: number;   // exclusive
  borderColor: string;
  labelColor: string;
  bgColor: string;
}> = [
  {
    id: "morning",
    label: "Morning",
    startHour: 6,
    endHour: 10,
    borderColor: "border-amber-500",
    labelColor: "text-amber-400",
    bgColor: "bg-amber-950/20",
  },
  {
    id: "lunch",
    label: "Lunch",
    startHour: 10,
    endHour: 16,
    borderColor: "border-orange-500",
    labelColor: "text-orange-400",
    bgColor: "bg-orange-950/20",
  },
  {
    id: "dinner",
    label: "Dinner",
    startHour: 16,
    endHour: 23,
    borderColor: "border-indigo-500",
    labelColor: "text-indigo-400",
    bgColor: "bg-indigo-950/20",
  },
  {
    id: "night",
    label: "Late night",
    startHour: 23,
    endHour: 30, // 6am next day; handles 23–5 via modulo check
    borderColor: "border-neutral-600",
    labelColor: "text-neutral-400",
    bgColor: "",
  },
];

function getSegment(localHour: number): Segment {
  for (const s of SEGMENTS) {
    if (s.id === "night") continue;
    if (localHour >= s.startHour && localHour < s.endHour) return s.id;
  }
  // 0–5 and 23+ → late night
  return "night";
}

function segmentMeta(id: Segment) {
  return SEGMENTS.find((s) => s.id === id)!;
}

// ---------------------------------------------------------------------------
// Grouping helpers
// ---------------------------------------------------------------------------
interface DayGroup {
  dayKey: string; // "2026-05-31"
  displayDate: string; // "May 31"
  segments: SegmentGroup[];
  dayKcal: number | null; // sum of all recognised kcal across segments
}

interface SegmentGroup {
  segment: Segment;
  meals: MealRow[];
  estimatedKcal: number | null;
}

function groupMeals(meals: MealRow[]): DayGroup[] {
  // meals arrive newest-first from listMeals
  const dayMap = new Map<string, MealRow[]>();
  for (const m of meals) {
    const dayKey = formatLocal(new Date(m.eaten_at), DISPLAY_TZ, "yyyy-MM-dd");
    const arr = dayMap.get(dayKey);
    if (arr) arr.push(m);
    else dayMap.set(dayKey, [m]);
  }

  return [...dayMap.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .map(([dayKey, dayMeals]) => {
      const d = new Date(`${dayKey}T12:00:00Z`);
      const displayDate = d.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        timeZone: DISPLAY_TZ,
      });

      const segMap = new Map<Segment, MealRow[]>();
      for (const m of dayMeals) {
        const hour = Number(
          formatLocal(new Date(m.eaten_at), DISPLAY_TZ, "H"),
        );
        const seg = getSegment(hour);
        const arr = segMap.get(seg);
        if (arr) arr.push(m);
        else segMap.set(seg, [m]);
      }

      // Build segments in display order, skip empty ones
      const segments: SegmentGroup[] = SEGMENTS.filter((s) =>
        segMap.has(s.id),
      ).map((s) => {
        const items = segMap.get(s.id)!;
        const mealItems = items.filter((m) => m.kind === "meal");
        const totalKcal = mealItems.reduce<number | null>((acc, m) => {
          const est = estimateCalories(m.name);
          if (est === null) return acc;
          return (acc ?? 0) + est;
        }, null);
        return { segment: s.id, meals: items, estimatedKcal: totalKcal };
      });

      const dayKcal = segments.reduce<number | null>((acc, sg) => {
        if (sg.estimatedKcal === null) return acc;
        return (acc ?? 0) + sg.estimatedKcal;
      }, null);

      return { dayKey, displayDate, segments, dayKcal };
    });
}

function toLocalDateTimeInput(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}`
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------
export default function HistoryPage() {
  const [meals, setMeals] = useState<MealRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editEatenAt, setEditEatenAt] = useState("");
  const tz = DISPLAY_TZ;

  async function refresh() {
    setLoading(true);
    setError(null);
    try {
      setMeals(await listMeals());
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  function startEdit(m: MealRow) {
    setEditingId(m.id);
    setEditName(m.name);
    setEditEatenAt(toLocalDateTimeInput(m.eaten_at));
  }

  async function saveEdit(id: string) {
    try {
      await updateMeal(id, {
        name: editName.trim(),
        eaten_at: new Date(editEatenAt),
      });
      setEditingId(null);
      refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function handleDelete(id: string, name: string) {
    if (!confirm(`Delete "${name}"?`)) return;
    try {
      await deleteMeal(id);
      refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const days = groupMeals(meals);

  return (
    <main className="p-4 max-w-md mx-auto font-mono">
      <h1 className="text-xl mb-4">History</h1>

      {loading && <p className="text-sm text-neutral-500">Loading...</p>}
      {error && <p className="text-sm text-red-400">{error}</p>}
      {!loading && meals.length === 0 && (
        <p className="text-sm text-neutral-500">
          No meals logged yet. Tap Log to add one.
        </p>
      )}

      <div className="space-y-6">
        {days.map((day) => (
          <div key={day.dayKey}>
            {/* Date separator */}
            <div className="flex items-center gap-3 mb-3">
              <span className="text-sm font-semibold text-white shrink-0">
                {day.displayDate}
              </span>
              <div className="flex-1 h-px bg-neutral-800" />
              {day.dayKcal !== null && (
                <span
                  className={`text-xs shrink-0 tabular-nums ${
                    day.dayKcal > DAILY_KCAL_TARGET
                      ? "text-amber-400"
                      : "text-green-400"
                  }`}
                >
                  ~{day.dayKcal}
                  <span className="text-neutral-600">
                    /{DAILY_KCAL_TARGET}
                  </span>
                  <span className="text-neutral-500"> kcal</span>
                </span>
              )}
            </div>

            <div className="space-y-4">
              {day.segments.map((sg) => {
                const meta = segmentMeta(sg.segment);
                return (
                  <div key={sg.segment}>
                    {/* Segment header */}
                    <div className="flex items-baseline justify-between mb-1.5 px-1">
                      <span
                        className={`text-xs font-semibold uppercase tracking-wider ${meta.labelColor}`}
                      >
                        {meta.label}
                      </span>
                      {sg.estimatedKcal !== null && (
                        <span className="text-[10px] text-neutral-500">
                          ~{sg.estimatedKcal} kcal
                        </span>
                      )}
                    </div>

                    {/* Items */}
                    <ul className="space-y-1.5">
                      {sg.meals.map((m) =>
                        editingId === m.id ? (
                          <li
                            key={m.id}
                            className="bg-neutral-900 border border-neutral-800 rounded p-3 space-y-2"
                          >
                            <input
                              value={editName}
                              onChange={(e) => setEditName(e.target.value)}
                              className="w-full px-2 py-2 bg-neutral-950 border border-neutral-800 rounded text-sm"
                            />
                            <input
                              type="datetime-local"
                              value={editEatenAt}
                              onChange={(e) => setEditEatenAt(e.target.value)}
                              className="w-full px-2 py-2 bg-neutral-950 border border-neutral-800 rounded text-sm"
                            />
                            <div className="flex gap-2">
                              <button
                                onClick={() => saveEdit(m.id)}
                                className="flex-1 py-2 bg-white text-black rounded text-sm font-semibold"
                              >
                                Save
                              </button>
                              <button
                                onClick={() => setEditingId(null)}
                                className="flex-1 py-2 bg-neutral-800 rounded text-sm"
                              >
                                Cancel
                              </button>
                            </div>
                          </li>
                        ) : (
                          <li
                            key={m.id}
                            className={`border-l-2 ${meta.borderColor} ${meta.bgColor} bg-neutral-900 border border-neutral-800 rounded-r p-3`}
                          >
                            <div className="flex items-baseline justify-between">
                              <div className="flex items-baseline gap-2 min-w-0">
                                {m.kind !== "meal" && (
                                  <span
                                    className={`shrink-0 text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded ${
                                      m.kind === "exercise"
                                        ? "bg-blue-600/30 text-blue-300"
                                        : "bg-neutral-700 text-neutral-300"
                                    }`}
                                  >
                                    {m.kind}
                                  </span>
                                )}
                                <span className="font-medium truncate">
                                  {m.name}
                                </span>
                              </div>
                              <span className="text-xs text-neutral-500 shrink-0 ml-2">
                                {formatLocal(
                                  new Date(m.eaten_at),
                                  tz,
                                  "HH:mm",
                                )}
                              </span>
                            </div>
                            {m.portion && (
                              <p className="text-xs text-neutral-500 mt-1">
                                {m.portion}
                              </p>
                            )}
                            {m.notes && (
                              <p className="text-xs text-neutral-400 mt-1">
                                {m.notes}
                              </p>
                            )}
                            <div className="flex gap-3 mt-2 text-xs">
                              <button
                                onClick={() => startEdit(m)}
                                className="text-neutral-300 hover:text-white"
                              >
                                Edit
                              </button>
                              <button
                                onClick={() => handleDelete(m.id, m.name)}
                                className="text-red-400 hover:text-red-300"
                              >
                                Delete
                              </button>
                            </div>
                          </li>
                        ),
                      )}
                    </ul>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </main>
  );
}
