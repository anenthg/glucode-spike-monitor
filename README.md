# Glucose Monitor

Personal CGM food-correlation tool. Single user, 15-day trial, not for distribution.

Design doc:
`~/.gstack/projects/glucose-monitor/anenth-anenthg-lusaka-design-20260525-203531.md`

## What's in here so far

- Next.js 15 + TypeScript + Tailwind + App Router scaffold.
- `src/lib/glucose-math.ts` — pure functions (baseline, peak, timeToPeak, downsample, normalizeFood). 100% test coverage.
- `src/lib/csv-parser.ts` — CGM CSV parser with TZ normalization. Includes the critical TZ alignment test against `glucose-math.peak`.
- `supabase/migrations/0001_init.sql` — schema for `meals` and `glucose_readings` with unique constraint, composite indexes, RLS disabled.
- Vitest suite: 25 tests, all green.

## What's NOT in here yet

- App screens (`/log`, `/history`, `/upload`, `/glucose`, `/fingerprint/[food]`, `/report`).
- Supabase client wiring (`src/lib/supabase.ts`).
- Real CGM CSV format (the parser is generic; finalize once you have a sample).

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
2. Apply `supabase/migrations/0001_init.sql` in the Supabase SQL editor.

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
