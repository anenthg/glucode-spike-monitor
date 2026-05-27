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

// The user's local TZ as the browser sees it. Used for display + the
// midnight anchor. Centralized so we can swap to a stored preference later.
export function browserTz(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
