// Calendar dates in the user's own time zone.
//
// `new Date().toISOString().slice(0, 10)` gives the UTC date, which in India
// is still yesterday until 5:30 AM — so "today" filters, default form dates and
// file names were a day behind overnight. Use these instead.

const pad = (n: number) => String(n).padStart(2, "0");

/** YYYY-MM-DD for `date` (default: now) in the browser's time zone. */
export function localDateString(date: Date = new Date()): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Reads YYYY-MM-DD as local midnight (`new Date("2026-12-07")` would be UTC midnight). */
export function parseLocalDate(value: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(value);
}

/** YYYY-MM-DD for `days` days before today, in the browser's time zone. */
export function localDateDaysAgo(days: number, from: Date = new Date()): string {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() - days);
  return localDateString(d);
}
