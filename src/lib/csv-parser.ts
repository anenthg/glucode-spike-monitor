import Papa from "papaparse";
import { fromZonedTime } from "date-fns-tz";

export interface ParseConfig {
  tsColumn: string;
  glucoseColumn: string;
  // IANA TZ used to interpret timestamps that lack an explicit UTC offset.
  // Ignored when the parsed timestamp already encodes an offset (e.g.
  // "2026-06-01T14:30:00+05:30" or trailing Z).
  sourceTz: string;
}

export interface ParsedRow {
  takenAt: Date;
  mgDl: number;
}

export interface ParseResult {
  rows: ParsedRow[];
  skipped: number;
  errors: string[];
}

// Detects "...Z" or "...±HH:MM" / "...±HHMM" suffixes that mean the string
// already encodes a UTC offset. Match logic stays narrow: we look at the
// final 6 characters only so that internal punctuation can't trigger it.
const OFFSET_SUFFIX = /(Z|[+-]\d{2}:?\d{2})$/;

export function parseGlucoseCsv(
  csv: string,
  config: ParseConfig,
): ParseResult {
  const result: ParseResult = { rows: [], skipped: 0, errors: [] };
  if (csv.trim().length === 0) {
    result.errors.push("empty file");
    return result;
  }
  const parsed = Papa.parse<Record<string, string>>(csv, {
    header: true,
    skipEmptyLines: true,
    transformHeader: (h) => h.trim(),
  });

  for (const row of parsed.data) {
    const tsRaw = row[config.tsColumn]?.trim();
    const mgRaw = row[config.glucoseColumn]?.trim();
    if (!tsRaw || !mgRaw) {
      result.skipped += 1;
      continue;
    }
    const takenAt = parseTimestamp(tsRaw, config.sourceTz);
    const mgDl = Number(mgRaw);
    if (!takenAt || !Number.isFinite(mgDl)) {
      result.skipped += 1;
      continue;
    }
    result.rows.push({ takenAt, mgDl: Math.round(mgDl) });
  }
  return result;
}

function parseTimestamp(raw: string, sourceTz: string): Date | null {
  // Native parse handles ISO-with-offset cleanly; date-fns-tz handles naive
  // strings by interpreting them in the source TZ and returning the UTC instant.
  if (OFFSET_SUFFIX.test(raw)) {
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  // Normalize "2026-06-01 14:30:00" → "2026-06-01T14:30:00" so date-fns-tz
  // can read it. Anything that still fails returns null and is counted as skipped.
  const normalized = raw.includes("T") ? raw : raw.replace(" ", "T");
  const utc = fromZonedTime(normalized, sourceTz);
  return Number.isNaN(utc.getTime()) ? null : utc;
}
