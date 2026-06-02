"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import {
  computeImpact,
  notablePairings,
  spikeByHourOfDay,
  summarizeFoods,
  summarizePairings,
} from "@/lib/analytics";
import {
  formatContextForPrompt,
  type ContextBundle,
  type WorkoutImpact,
} from "@/lib/agent-context";
import {
  closestReading,
  baseline as computeBaseline,
  downsample,
  trough,
  type GlucoseReading,
} from "@/lib/glucose-math";
import {
  getLatestReadingTs,
  listMeals,
  listMessages,
  listReadings,
  listWorkouts,
  saveMessage,
  touchThread,
  updateThreadTitle,
  type ChatMessage,
  type MealRow,
} from "@/lib/db";
import { DISPLAY_TZ, formatLocal, midnightUtcForDay } from "@/lib/tz";

const LOOKBACK_DAYS = 14;
const TOP_N = 10;
const POST_WORKOUT_WINDOW_MIN = 90;
const PRE_WORKOUT_TOLERANCE_MIN = 10;

const SUGGESTIONS = [
  "What foods cause my worst spikes?",
  "Should I eat rice with dal or with ghee?",
  "When during the day are my spikes the worst?",
  "How much does Crossfit drop my glucose?",
  "Which pairings have helped me most so far?",
];

interface Message {
  role: "user" | "assistant";
  content: string;
}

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

function computeWorkoutImpact(
  workout: MealRow,
  readings: GlucoseReading[],
): WorkoutImpact<MealRow> {
  const t0 = new Date(workout.eaten_at);
  const pre = closestReading(readings, t0, PRE_WORKOUT_TOLERANCE_MIN);
  const post = trough(readings, t0, POST_WORKOUT_WINDOW_MIN);
  return {
    workout,
    preMgDl: pre?.mgDl ?? null,
    postMinMgDl: post?.mgDl ?? null,
    postMinAtMin: post?.atOffsetMin ?? null,
    deltaMgDl: pre && post ? Math.round(pre.mgDl - post.mgDl) : null,
  };
}

export default function ThreadPage() {
  const params = useParams();
  const router = useRouter();
  const threadId = params.id as string;

  const [meals, setMeals] = useState<MealRow[]>([]);
  const [workouts, setWorkouts] = useState<MealRow[]>([]);
  const [readings, setReadings] = useState<GlucoseReading[]>([]);
  const [latestReadingIso, setLatestReadingIso] = useState<string | null>(null);
  const [contextLoading, setContextLoading] = useState(true);
  const [contextError, setContextError] = useState<string | null>(null);

  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const scrollerRef = useRef<HTMLDivElement>(null);

  // Load CGM context data
  useEffect(() => {
    setContextLoading(true);
    setContextError(null);
    (async () => {
      try {
        const latest = await getLatestReadingTs();
        const anchor = latest ?? new Date();
        setLatestReadingIso(latest ? latest.toISOString() : null);
        const fromUtc = new Date(
          anchor.getTime() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000,
        );
        const [m, w, r] = await Promise.all([
          listMeals(fromUtc, anchor),
          listWorkouts(fromUtc, anchor),
          listReadings(fromUtc, anchor),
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
        setContextError((err as Error).message);
      } finally {
        setContextLoading(false);
      }
    })();
  }, []);

  // Load thread message history
  useEffect(() => {
    (async () => {
      try {
        const rows = await listMessages(threadId);
        setMessages(
          rows.map((r: ChatMessage) => ({ role: r.role, content: r.content })),
        );
      } catch {
        // If table doesn't exist yet, start fresh
      } finally {
        setHistoryLoaded(true);
      }
    })();
  }, [threadId]);

  const contextText = useMemo(() => {
    if (contextLoading) return "";
    const baselineFn = buildBaselineCache(readings);
    const foodSummaries = summarizeFoods(meals, readings, baselineFn);
    const allImpacts = foodSummaries.flatMap((s) => s.impacts);
    const eligible = foodSummaries.filter(
      (s) => s.avgSpikeAboveBaselineMgDl !== null,
    );
    const topSpikeFoods = [...eligible]
      .sort(
        (a, b) =>
          (b.avgSpikeAboveBaselineMgDl ?? 0) -
          (a.avgSpikeAboveBaselineMgDl ?? 0),
      )
      .slice(0, TOP_N);
    const friendliestFoods = [...eligible]
      .sort(
        (a, b) =>
          (a.avgSpikeAboveBaselineMgDl ?? 0) -
          (b.avgSpikeAboveBaselineMgDl ?? 0),
      )
      .slice(0, TOP_N);
    const pairings = notablePairings(
      summarizePairings(meals, readings, baselineFn),
    );
    const byHour = spikeByHourOfDay(allImpacts, (t) =>
      Number.parseInt(formatLocal(t, DISPLAY_TZ, "H"), 10),
    );
    const workoutImpacts = workouts.map((w) =>
      computeWorkoutImpact(w, readings),
    );

    const dayKeys = new Set<string>();
    for (const r of readings) {
      dayKeys.add(formatLocal(r.takenAt, DISPLAY_TZ, "yyyy-MM-dd"));
    }
    const baselineByDay = [...dayKeys]
      .sort()
      .map((dayKey) => {
        const midnight = midnightUtcForDay(
          new Date(`${dayKey}T12:00:00Z`),
          DISPLAY_TZ,
        );
        const b = computeBaseline(readings, midnight);
        return { dayKey, mgDl: b ?? 0 };
      })
      .filter((p) => p.mgDl > 0);

    const rangeStartIso =
      readings.length > 0 ? readings[0].takenAt.toISOString() : null;
    const rangeEndIso = latestReadingIso;
    const trialDays =
      rangeStartIso && rangeEndIso
        ? (new Date(rangeEndIso).getTime() -
            new Date(rangeStartIso).getTime()) /
          (24 * 60 * 60 * 1000)
        : 0;

    const rawReadings = downsample(readings, 15).map((r) => ({
      iso: r.takenAt.toISOString(),
      mgDl: r.mgDl,
    }));

    const bundle: ContextBundle<MealRow> = {
      rangeStartIso,
      rangeEndIso,
      trialDays,
      totalReadings: readings.length,
      baselineByDay,
      topSpikeFoods,
      friendliestFoods,
      pairings,
      byHour,
      recentMeals: allImpacts
        .sort(
          (a, b) =>
            new Date(b.meal.eaten_at).getTime() -
            new Date(a.meal.eaten_at).getTime(),
        )
        .slice(0, 30),
      workouts: workoutImpacts,
      rawReadings,
      formatLocal: (iso) =>
        formatLocal(new Date(iso), DISPLAY_TZ, "MMM d HH:mm"),
    };
    return formatContextForPrompt(bundle);
  }, [meals, workouts, readings, latestReadingIso, contextLoading]);

  useEffect(() => {
    scrollerRef.current?.scrollTo({
      top: scrollerRef.current.scrollHeight,
      behavior: "smooth",
    });
  }, [messages]);

  const send = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || streaming) return;

      const userMsg: Message = { role: "user", content: trimmed };
      const nextMessages = [...messages, userMsg];
      setMessages([...nextMessages, { role: "assistant", content: "" }]);
      setInput("");
      setStreaming(true);

      // Persist user message and update thread timestamp
      const isFirstMessage = messages.length === 0;
      try {
        await Promise.all([
          saveMessage(threadId, "user", trimmed),
          touchThread(threadId),
        ]);
        // Auto-title the thread from the first user message
        if (isFirstMessage) {
          const title = trimmed.length > 60 ? trimmed.slice(0, 57) + "…" : trimmed;
          updateThreadTitle(threadId, title).catch(() => {});
        }
      } catch {
        // Non-fatal: continue even if DB save fails
      }

      try {
        const res = await fetch("/api/ask", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            messages: nextMessages,
            contextText,
          }),
        });

        if (!res.ok) {
          const errText = await res.text();
          setMessages((m) => {
            const copy = [...m];
            copy[copy.length - 1] = {
              role: "assistant",
              content: `Error: ${errText}`,
            };
            return copy;
          });
          return;
        }

        const reader = res.body!.getReader();
        const decoder = new TextDecoder();
        let assembled = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          assembled += decoder.decode(value, { stream: true });
          setMessages((m) => {
            const copy = [...m];
            copy[copy.length - 1] = {
              role: "assistant",
              content: assembled,
            };
            return copy;
          });
        }

        // Persist completed assistant response
        if (assembled) {
          saveMessage(threadId, "assistant", assembled).catch(() => {});
        }
      } catch (err) {
        setMessages((m) => {
          const copy = [...m];
          copy[copy.length - 1] = {
            role: "assistant",
            content: `Network error: ${(err as Error).message}`,
          };
          return copy;
        });
      } finally {
        setStreaming(false);
      }
    },
    [messages, contextText, streaming, threadId],
  );

  const ready = historyLoaded && !contextLoading;

  return (
    <main className="flex flex-col h-[calc(100vh-5rem)] max-w-md mx-auto font-mono">
      <header className="p-4 border-b border-neutral-800 flex items-center gap-3">
        <button
          onClick={() => router.push("/ask")}
          className="text-neutral-400 hover:text-white text-lg leading-none"
        >
          ←
        </button>
        <div className="flex-1 min-w-0">
          <p className="text-xs text-neutral-500 truncate">
            {contextLoading
              ? "Loading your data…"
              : contextError
                ? `Data error: ${contextError}`
                : `${meals.length} meals · ${readings.length} readings`}
          </p>
        </div>
      </header>

      <div ref={scrollerRef} className="flex-1 overflow-y-auto p-4 space-y-3">
        {ready && messages.length === 0 && (
          <div className="space-y-2">
            <p className="text-xs text-neutral-500">Try asking:</p>
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                onClick={() => send(s)}
                className="block w-full text-left px-3 py-2 bg-neutral-900 border border-neutral-800 rounded text-sm hover:bg-neutral-800"
              >
                {s}
              </button>
            ))}
          </div>
        )}

        {messages.map((m, i) => (
          <div
            key={i}
            className={
              m.role === "user"
                ? "ml-8 px-3 py-2 bg-blue-600 text-white rounded text-sm whitespace-pre-wrap"
                : "mr-8 px-3 py-2 bg-neutral-900 border border-neutral-800 rounded text-sm whitespace-pre-wrap"
            }
          >
            {m.content || (streaming && i === messages.length - 1 ? "…" : "")}
          </div>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          send(input);
        }}
        className="p-3 border-t border-neutral-800 flex gap-2"
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={!ready ? "Loading…" : "Ask about your patterns"}
          disabled={!ready || streaming}
          className="flex-1 px-3 py-2 bg-neutral-900 border border-neutral-800 rounded text-sm"
        />
        <button
          type="submit"
          disabled={!ready || streaming || input.trim().length === 0}
          className="px-4 py-2 bg-white text-black font-semibold rounded disabled:bg-neutral-800 disabled:text-neutral-500"
        >
          Send
        </button>
      </form>
    </main>
  );
}
