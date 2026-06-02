"use client";

import { getSupabase, getUserId } from "./supabase";
import type { ParsedRow } from "./csv-parser";

export interface MealRow {
  id: string;
  user_id: string;
  eaten_at: string;
  name: string;
  notes: string | null;
  portion: string | null;
  kind: "meal" | "exercise" | "note";
  created_at: string;
}

export interface GlucoseRow {
  id: number;
  user_id: string;
  taken_at: string;
  mg_dl: number;
  source: string | null;
  created_at: string;
}

export interface NewMeal {
  eaten_at: Date;
  name: string;
  notes?: string;
  portion?: string;
  kind?: "meal" | "exercise" | "note";
}

const CHUNK_SIZE = 1000;

export async function listMeals(
  rangeFromUtc?: Date,
  rangeToUtc?: Date,
): Promise<MealRow[]> {
  let q = getSupabase().from("meals").select("*").eq("user_id", getUserId());
  if (rangeFromUtc) q = q.gte("eaten_at", rangeFromUtc.toISOString());
  if (rangeToUtc) q = q.lte("eaten_at", rangeToUtc.toISOString());
  const { data, error } = await q.order("eaten_at", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

export async function createMeal(input: NewMeal): Promise<MealRow> {
  const { data, error } = await getSupabase()
    .from("meals")
    .insert({
      user_id: getUserId(),
      eaten_at: input.eaten_at.toISOString(),
      name: input.name,
      notes: input.notes ?? null,
      portion: input.portion ?? null,
      kind: input.kind ?? "meal",
    })
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function updateMeal(
  id: string,
  input: Partial<NewMeal>,
): Promise<void> {
  const patch: Record<string, unknown> = {};
  if (input.eaten_at) patch.eaten_at = input.eaten_at.toISOString();
  if (input.name !== undefined) patch.name = input.name;
  if (input.notes !== undefined) patch.notes = input.notes ?? null;
  if (input.portion !== undefined) patch.portion = input.portion ?? null;
  if (input.kind !== undefined) patch.kind = input.kind;
  const { error } = await getSupabase()
    .from("meals")
    .update(patch)
    .eq("id", id)
    .eq("user_id", getUserId());
  if (error) throw error;
}

export async function deleteMeal(id: string): Promise<void> {
  const { error } = await getSupabase()
    .from("meals")
    .delete()
    .eq("id", id)
    .eq("user_id", getUserId());
  if (error) throw error;
}

export async function listWorkouts(
  rangeFromUtc?: Date,
  rangeToUtc?: Date,
): Promise<MealRow[]> {
  let q = getSupabase()
    .from("meals")
    .select("*")
    .eq("user_id", getUserId())
    .eq("kind", "exercise");
  if (rangeFromUtc) q = q.gte("eaten_at", rangeFromUtc.toISOString());
  if (rangeToUtc) q = q.lte("eaten_at", rangeToUtc.toISOString());
  const { data, error } = await q.order("eaten_at", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

// Returns the distinct meal names from the user's most recent N meals,
// preserving most-recent-first ordering. Powers the quick-add bar.
export async function listRecentMealNames(limit: number): Promise<string[]> {
  const { data, error } = await getSupabase()
    .from("meals")
    .select("name, eaten_at")
    .eq("user_id", getUserId())
    .eq("kind", "meal")
    .order("eaten_at", { ascending: false })
    .limit(limit * 4); // fetch extra; dedupe client-side
  if (error) throw error;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const row of data ?? []) {
    const key = row.name.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row.name);
    if (out.length >= limit) break;
  }
  return out;
}

// Returns the most recent reading's timestamp, or null if no readings exist.
// Used by /glucose to anchor the "last N hours of data" view at the latest
// reading rather than at the machine clock — handles uploads that contain
// timestamps beyond `now`, or analysis done after the trial ends.
export async function getLatestReadingTs(): Promise<Date | null> {
  const { data, error } = await getSupabase()
    .from("glucose_readings")
    .select("taken_at")
    .eq("user_id", getUserId())
    .order("taken_at", { ascending: false })
    .limit(1);
  if (error) throw error;
  if (!data?.[0]) return null;
  return new Date(data[0].taken_at);
}

// Supabase enforces a project-level `db-max-rows` (default 1000) that caps
// every PostgREST response, regardless of client .limit() — the only honest
// way to get all rows in a long range is to paginate. We loop with .range()
// until a page returns fewer than PAGE_SIZE rows. Safety cap MAX_PAGES keeps
// a runaway query bounded for the worst case (15 days × 1440 ≈ 21,600 rows
// = 22 pages, so 50 leaves comfortable headroom).
const PAGE_SIZE = 1000;
const MAX_PAGES = 50;

export async function listReadings(
  fromUtc: Date,
  toUtc: Date,
): Promise<GlucoseRow[]> {
  const all: GlucoseRow[] = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const from = page * PAGE_SIZE;
    const to = from + PAGE_SIZE - 1;
    const { data, error } = await getSupabase()
      .from("glucose_readings")
      .select("*")
      .eq("user_id", getUserId())
      .gte("taken_at", fromUtc.toISOString())
      .lte("taken_at", toUtc.toISOString())
      .order("taken_at", { ascending: true })
      .range(from, to);
    if (error) throw error;
    if (!data || data.length === 0) break;
    all.push(...data);
    if (data.length < PAGE_SIZE) break;
  }
  return all;
}

// ---------------------------------------------------------------------------
// Chat threads + messages
// ---------------------------------------------------------------------------

export interface ChatThread {
  id: string;
  user_id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface ChatMessage {
  id: string;
  thread_id: string;
  user_id: string;
  role: "user" | "assistant";
  content: string;
  created_at: string;
}

export async function listThreads(): Promise<ChatThread[]> {
  const { data, error } = await getSupabase()
    .from("chat_threads")
    .select("*")
    .eq("user_id", getUserId())
    .order("updated_at", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

export async function createThread(title?: string): Promise<ChatThread> {
  const { data, error } = await getSupabase()
    .from("chat_threads")
    .insert({ user_id: getUserId(), title: title ?? "New conversation" })
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function updateThreadTitle(
  id: string,
  title: string,
): Promise<void> {
  const { error } = await getSupabase()
    .from("chat_threads")
    .update({ title, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("user_id", getUserId());
  if (error) throw error;
}

export async function touchThread(id: string): Promise<void> {
  const { error } = await getSupabase()
    .from("chat_threads")
    .update({ updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("user_id", getUserId());
  if (error) throw error;
}

export async function deleteThread(id: string): Promise<void> {
  const { error } = await getSupabase()
    .from("chat_threads")
    .delete()
    .eq("id", id)
    .eq("user_id", getUserId());
  if (error) throw error;
}

export async function listMessages(threadId: string): Promise<ChatMessage[]> {
  const { data, error } = await getSupabase()
    .from("chat_messages")
    .select("*")
    .eq("thread_id", threadId)
    .eq("user_id", getUserId())
    .order("created_at", { ascending: true });
  if (error) throw error;
  return (data ?? []) as ChatMessage[];
}

export async function saveMessage(
  threadId: string,
  role: "user" | "assistant",
  content: string,
): Promise<ChatMessage> {
  const { data, error } = await getSupabase()
    .from("chat_messages")
    .insert({ thread_id: threadId, user_id: getUserId(), role, content })
    .select()
    .single();
  if (error) throw error;
  return data as ChatMessage;
}

export interface InsertProgress {
  batchIndex: number;
  batchCount: number;
  inserted: number;
}

export interface InsertSummary {
  attempted: number;
  inserted: number;
  skipped: number;
}

// Batches rows into CHUNK_SIZE chunks and inserts with ON CONFLICT DO NOTHING
// via upsert+ignoreDuplicates. Re-uploading overlapping CSVs is idempotent
// because (user_id, taken_at) is unique at the schema level.
export async function insertReadings(
  rows: ParsedRow[],
  source: string,
  onProgress?: (p: InsertProgress) => void,
): Promise<InsertSummary> {
  const attempted = rows.length;
  let inserted = 0;
  const batchCount = Math.ceil(rows.length / CHUNK_SIZE);
  for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
    const chunk = rows.slice(i, i + CHUNK_SIZE).map((r) => ({
      user_id: getUserId(),
      taken_at: r.takenAt.toISOString(),
      mg_dl: r.mgDl,
      source,
    }));
    const { data, error } = await getSupabase()
      .from("glucose_readings")
      .upsert(chunk, {
        onConflict: "user_id,taken_at",
        ignoreDuplicates: true,
      })
      .select("id");
    if (error) throw error;
    const insertedThisBatch = data?.length ?? 0;
    inserted += insertedThisBatch;
    onProgress?.({
      batchIndex: Math.floor(i / CHUNK_SIZE),
      batchCount,
      inserted,
    });
  }
  return { attempted, inserted, skipped: attempted - inserted };
}
