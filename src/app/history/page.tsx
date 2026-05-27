"use client";

import { useEffect, useState } from "react";
import {
  deleteMeal,
  listMeals,
  updateMeal,
  type MealRow,
} from "@/lib/db";
import { DISPLAY_TZ, formatLocal } from "@/lib/tz";

function toLocalDateTimeInput(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}`
  );
}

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

      <ul className="space-y-2">
        {meals.map((m) =>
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
              className="bg-neutral-900 border border-neutral-800 rounded p-3"
            >
              <div className="flex items-baseline justify-between">
                <div className="flex items-baseline gap-2">
                  {m.kind !== "meal" && (
                    <span
                      className={`text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded ${
                        m.kind === "exercise"
                          ? "bg-blue-600/30 text-blue-300"
                          : "bg-neutral-700 text-neutral-300"
                      }`}
                    >
                      {m.kind}
                    </span>
                  )}
                  <span className="font-medium">{m.name}</span>
                </div>
                <span className="text-xs text-neutral-500">
                  {formatLocal(new Date(m.eaten_at), tz, "MMM d, HH:mm")}
                </span>
              </div>
              {m.portion && (
                <p className="text-xs text-neutral-500 mt-1">{m.portion}</p>
              )}
              {m.notes && (
                <p className="text-xs text-neutral-400 mt-1">{m.notes}</p>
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
    </main>
  );
}
