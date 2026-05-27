"use client";

import { useEffect, useState } from "react";
import { createMeal, listRecentMealNames } from "@/lib/db";

type Kind = "meal" | "exercise";

function nowLocalDateTimeInputValue(): string {
  // <input type="datetime-local"> expects "YYYY-MM-DDTHH:mm" in local time.
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` +
    `T${pad(now.getHours())}:${pad(now.getMinutes())}`
  );
}

const CROSSFIT_DURATION_MIN = 45;

export default function LogPage() {
  const [kind, setKind] = useState<Kind>("meal");
  const [name, setName] = useState("");
  const [eatenAtLocal, setEatenAtLocal] = useState(nowLocalDateTimeInputValue());
  const [notes, setNotes] = useState("");
  const [portion, setPortion] = useState("");
  const [recent, setRecent] = useState<string[]>([]);
  const [online, setOnline] = useState(true);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    setOnline(navigator.onLine);
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    listRecentMealNames(10).then(setRecent).catch(() => {
      // ignore — quick-add is best-effort
    });
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);

  // One-tap quick-log for the daily Crossfit session. Saves immediately
  // with `now` as the timestamp; no form interaction.
  async function quickLogCrossfit() {
    if (!online || saving) return;
    setSaving(true);
    setStatus(null);
    try {
      await createMeal({
        eaten_at: new Date(),
        name: "Crossfit",
        portion: `${CROSSFIT_DURATION_MIN} min`,
        kind: "exercise",
      });
      setStatus(`Logged 45-min Crossfit`);
    } catch (err) {
      setStatus(`Save failed: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!online || !name.trim() || saving) return;
    setSaving(true);
    setStatus(null);
    try {
      await createMeal({
        eaten_at: new Date(eatenAtLocal),
        name: name.trim(),
        kind,
        notes: notes.trim() || undefined,
        portion: portion.trim() || undefined,
      });
      setStatus(`Saved "${name.trim()}"`);
      setName("");
      setNotes("");
      setPortion("");
      setEatenAtLocal(nowLocalDateTimeInputValue());
      if (kind === "meal") {
        listRecentMealNames(10).then(setRecent).catch(() => undefined);
      }
    } catch (err) {
      setStatus(`Save failed: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  }

  const canSave = online && name.trim().length > 0 && !saving;
  const isExercise = kind === "exercise";

  return (
    <main className="p-4 max-w-md mx-auto font-mono">
      <h1 className="text-xl mb-4">Log</h1>

      <button
        type="button"
        onClick={quickLogCrossfit}
        disabled={!online || saving}
        className="w-full mb-4 py-4 rounded bg-blue-600 text-white font-semibold disabled:bg-neutral-800 disabled:text-neutral-500"
      >
        Log 45-min Crossfit (now)
      </button>

      <div className="mb-4 flex gap-2">
        <button
          type="button"
          onClick={() => setKind("meal")}
          className={`flex-1 py-2 rounded text-sm ${
            kind === "meal"
              ? "bg-white text-black font-semibold"
              : "bg-neutral-800 text-neutral-300"
          }`}
        >
          Meal
        </button>
        <button
          type="button"
          onClick={() => setKind("exercise")}
          className={`flex-1 py-2 rounded text-sm ${
            kind === "exercise"
              ? "bg-white text-black font-semibold"
              : "bg-neutral-800 text-neutral-300"
          }`}
        >
          Exercise
        </button>
      </div>

      {kind === "meal" && recent.length > 0 && (
        <div className="mb-4">
          <p className="text-xs text-neutral-500 mb-2">Recent meals</p>
          <div className="flex flex-wrap gap-2">
            {recent.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setName(r)}
                className="px-3 py-2 rounded bg-neutral-800 text-sm hover:bg-neutral-700"
              >
                {r}
              </button>
            ))}
          </div>
        </div>
      )}

      <form onSubmit={handleSave} className="space-y-3">
        <label className="block">
          <span className="text-xs text-neutral-500">
            {isExercise ? "What workout?" : "What did you eat?"}
          </span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={
              isExercise ? "e.g. running, yoga" : "e.g. two idlis + sambar"
            }
            autoFocus
            className="w-full mt-1 px-3 py-3 bg-neutral-900 border border-neutral-800 rounded text-base"
          />
        </label>

        <label className="block">
          <span className="text-xs text-neutral-500">When</span>
          <input
            type="datetime-local"
            value={eatenAtLocal}
            onChange={(e) => setEatenAtLocal(e.target.value)}
            className="w-full mt-1 px-3 py-3 bg-neutral-900 border border-neutral-800 rounded text-base"
          />
        </label>

        <label className="block">
          <span className="text-xs text-neutral-500">
            {isExercise ? "Duration (optional)" : "Portion (optional)"}
          </span>
          <input
            value={portion}
            onChange={(e) => setPortion(e.target.value)}
            placeholder={
              isExercise ? "e.g. 30 min, 5 km" : "e.g. small bowl, 1 cup"
            }
            className="w-full mt-1 px-3 py-3 bg-neutral-900 border border-neutral-800 rounded text-base"
          />
        </label>

        <label className="block">
          <span className="text-xs text-neutral-500">Notes (optional)</span>
          <input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={
              isExercise
                ? "e.g. felt strong, sore knees"
                : "e.g. ate slowly, dessert after"
            }
            className="w-full mt-1 px-3 py-3 bg-neutral-900 border border-neutral-800 rounded text-base"
          />
        </label>

        <button
          type="submit"
          disabled={!canSave}
          className="w-full py-4 rounded bg-white text-black font-semibold disabled:bg-neutral-800 disabled:text-neutral-500"
        >
          {saving ? "Saving..." : online ? "Save" : "Offline — log on paper"}
        </button>

        {status && <p className="text-sm text-neutral-400">{status}</p>}
      </form>
    </main>
  );
}
