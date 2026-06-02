"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  listThreads,
  createThread,
  deleteThread,
  type ChatThread,
} from "@/lib/db";

function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

export default function AskPage() {
  const router = useRouter();
  const [threads, setThreads] = useState<ChatThread[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        setThreads(await listThreads());
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  async function handleNew() {
    setCreating(true);
    try {
      const thread = await createThread();
      router.push(`/ask/${thread.id}`);
    } catch (e) {
      setError((e as Error).message);
      setCreating(false);
    }
  }

  async function handleDelete(id: string, e: React.MouseEvent) {
    e.stopPropagation();
    e.preventDefault();
    setDeleting(id);
    try {
      await deleteThread(id);
      setThreads((prev) => prev.filter((t) => t.id !== id));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setDeleting(null);
    }
  }

  return (
    <main className="max-w-md mx-auto font-mono">
      <header className="p-4 border-b border-neutral-800 flex items-center justify-between">
        <div>
          <h1 className="text-xl">Ask</h1>
          <p className="text-xs text-neutral-500 mt-1">
            AI-powered chat over your CGM data
          </p>
        </div>
        <button
          onClick={handleNew}
          disabled={creating}
          className="px-3 py-1.5 bg-white text-black text-sm font-semibold rounded disabled:bg-neutral-700 disabled:text-neutral-400"
        >
          {creating ? "..." : "+ New"}
        </button>
      </header>

      {error && (
        <div className="mx-4 mt-4 px-3 py-2 bg-red-950 border border-red-800 rounded text-sm text-red-300">
          {error}
        </div>
      )}

      <div className="divide-y divide-neutral-800">
        {loading && (
          <p className="p-4 text-sm text-neutral-500">Loading threads…</p>
        )}
        {!loading && threads.length === 0 && (
          <div className="p-8 text-center">
            <p className="text-neutral-500 text-sm mb-4">No conversations yet</p>
            <button
              onClick={handleNew}
              disabled={creating}
              className="px-4 py-2 bg-white text-black text-sm font-semibold rounded"
            >
              Start your first conversation
            </button>
          </div>
        )}
        {threads.map((t) => (
          <button
            key={t.id}
            onClick={() => router.push(`/ask/${t.id}`)}
            className="w-full text-left px-4 py-3 hover:bg-neutral-900 flex items-center justify-between gap-3 group"
          >
            <div className="flex-1 min-w-0">
              <p className="text-sm truncate">{t.title}</p>
              <p className="text-xs text-neutral-500 mt-0.5">
                {relativeTime(t.updated_at)}
              </p>
            </div>
            <button
              onClick={(e) => handleDelete(t.id, e)}
              disabled={deleting === t.id}
              className="text-neutral-600 hover:text-red-400 text-xs px-1 opacity-0 group-hover:opacity-100 transition-opacity"
            >
              {deleting === t.id ? "…" : "✕"}
            </button>
          </button>
        ))}
      </div>
    </main>
  );
}
