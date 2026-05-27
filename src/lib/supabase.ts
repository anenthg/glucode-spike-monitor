"use client";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let cached: SupabaseClient | null = null;

function getEnv(name: string): string {
  // NEXT_PUBLIC_* env vars are inlined at build time. Read via process.env
  // explicitly so the bundler can substitute, and validate lazily so missing
  // vars surface as a runtime error on first DB call rather than a build crash.
  const value =
    name === "NEXT_PUBLIC_SUPABASE_URL"
      ? process.env.NEXT_PUBLIC_SUPABASE_URL
      : name === "NEXT_PUBLIC_SUPABASE_ANON_KEY"
        ? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
        : process.env.NEXT_PUBLIC_USER_ID;
  if (!value) {
    throw new Error(
      `Missing ${name}. Copy .env.local.example to .env.local and fill in the values, ` +
        `or set the env var in your Netlify project settings.`,
    );
  }
  return value;
}

export function getSupabase(): SupabaseClient {
  if (cached) return cached;
  cached = createClient(
    getEnv("NEXT_PUBLIC_SUPABASE_URL"),
    getEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY"),
    { auth: { persistSession: false } },
  );
  return cached;
}

export function getUserId(): string {
  return getEnv("NEXT_PUBLIC_USER_ID");
}
