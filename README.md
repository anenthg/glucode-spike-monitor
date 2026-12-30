# Glucose Monitor

Personal CGM food-correlation tool. Single user, 15-day trial, not for distribution.

Design doc:
`~/.gstack/projects/glucose-monitor/anenth-anenthg-lusaka-design-20260525-203531.md`

## What's in here so far

App screens:

- `/log`: log meals and exercise, with a one-tap Crossfit shortcut.
- `/upload`: import glucose CSV exports.
- `/glucose`: glucose chart with meal/workout markers and a by-day view.
- `/history`: entries by day and meal segment, with calorie estimates.
- `/insights`: daily metrics, top spike and friendliest foods, pairings, workout analyzer.
- `/foods/[name]`: per-food drill-down.
- `/workouts`: streak, counts, and glucose impact.
- `/ask`: Claude-powered chat over the last 14 days, with saved threads.

Libraries and schema:

- `src/lib/glucose-math.ts`: pure glucose functions (baseline, peak, daily metrics, etc.).
- `src/lib/csv-parser.ts`: CGM CSV parser with TZ normalization.
- `src/lib/analytics.ts`: meal impact, food summaries, and pairings.
- `src/lib/agent-context.ts`: builds the data summary sent to Claude.
- `src/lib/db.ts`, `src/lib/supabase.ts`: Supabase client and queries.
- `supabase/migrations/`: schema for meals, glucose readings, and chat threads/messages. RLS is disabled.
- Vitest suites for `glucose-math`, `csv-parser`, `analytics`, and `agent-context`.

## What's NOT in here yet

- `/report` screen.
- Automatic sync from the CGM (data comes in by CSV upload).

See the `## Implementation Tasks` section of the design doc for the full T1-T12 list.

## Commands

```bash
bun install            # one-time
bun run dev            # Next.js dev server on http://localhost:3000
bun run test           # run unit suite
bun run test:watch     # TDD loop
bun run test:coverage  # coverage report (lib/ enforces 100% lines/statements)
bun run typecheck      # tsc --noEmit
bun run build          # production build
```

## Before first run

1. Copy `.env.local.example` to `.env.local` and fill in:
   - `NEXT_PUBLIC_SUPABASE_URL` — your Supabase project URL
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY` — your Supabase anon key
   - `NEXT_PUBLIC_USER_ID` — a random UUID you generate once (`uuidgen`)
   - `ANTHROPIC_API_KEY` — for the /ask chat agent. Get one at
     console.anthropic.com. Server-side only (no `NEXT_PUBLIC_` prefix).
2. Apply `supabase/migrations/0001_init.sql`, then `0002_chat_threads.sql`, in
   the Supabase SQL editor.

## Getting glucose data in

Export the glucose data from the BeatO CGM as a CSV and upload it on the
`/upload` page. There is no automatic sync. The file must contain these fields:

| Field           | Format                                                        |
| --------------- | ------------------------------------------------------------- |
| `Reading Time`  | Timestamp, e.g. `2026-05-27 13:35:24` (local time, no offset) |
| `Reading value` | Glucose in mg/dL, e.g. `104`                                  |

```csv
"Reading Time","Reading value"
"2026-05-27 13:35:24",104
```

If the column names differ, change them on the upload page. Check that
**Source TZ** there matches the timezone of the export (e.g. `Asia/Kolkata`);
it defaults to the browser's timezone. Re-uploading overlapping exports is safe.

## Deploy to Netlify

1. Connect the repo in Netlify. `netlify.toml` pins Node 22 + Bun; no manual
   build configuration needed.
2. Add the four env vars under **Site settings → Environment variables**
   (same values as `.env.local`). The three `NEXT_PUBLIC_*` are inlined
   into the client bundle at build time. `ANTHROPIC_API_KEY` stays
   server-side and is only read inside `/api/ask`.
3. Enable **Site settings → Access control → Visitor access → Set password**.
   Use a long random password. Treat the deployed URL as semi-secret.
4. After the first build succeeds, install the PWA on your phone:
   open the site in mobile Safari/Chrome → Share → Add to Home Screen.

The `/api/ask` route is served as a Netlify serverless function via
`@netlify/plugin-nextjs`. Everything else is statically prerendered.

## Architecture decisions (locked)

All timestamps stored as UTC `timestamptz`. CSV parser interprets naive CGM
timestamps in `sourceTz` and writes UTC. Display layer (browser) is the only
place that converts to local TZ. See design doc for full rationale on
baseline (rolling 02:00-05:00 median), idempotent upload (unique constraint
+ `ON CONFLICT DO NOTHING`), online-only logging, and downsampled chart
queries.
