import { format, fromZonedTime } from "date-fns-tz";

// Returns the UTC instant of local midnight on the day that `instant`
// falls within, in `tz`. Used as the anchor for `baseline()`.
export function midnightUtcForDay(instant: Date, tz: string): Date {
  const localDate = format(instant, "yyyy-MM-dd", { timeZone: tz });
  return fromZonedTime(`${localDate}T00:00:00`, tz);
}

export function formatLocal(instant: Date, tz: string, pattern: string): string {
  return format(instant, pattern, { timeZone: tz });
}

// The user's local TZ as the browser sees it. Used for the CSV upload
// parser, where the source TZ depends on where the file was exported.
export function browserTz(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

// Display TZ for all in-app views (chart axes, history list, per-meal
// zoom). Hardcoded to IST because the CGM trial happens in India and we
// want chart times to stay consistent even if the user opens the app
// from a laptop in another TZ. Change this one constant to relocate.
export const DISPLAY_TZ = "Asia/Kolkata";
