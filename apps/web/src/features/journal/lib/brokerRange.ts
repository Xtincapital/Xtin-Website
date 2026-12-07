// Date ranges for broker imports of past trades (Upstox, Dhan, Fyers, ICICI
// Direct). The API checks the same limits (brokerSync.ts readRange).
import type { TradeRange } from "./api";

/** Today in India: brokers and the API count trading days in India time. */
export const indiaToday = (now: Date = new Date()) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
const shiftDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export type RangePreset = "today" | "7" | "30" | "90" | "365" | "custom";
export const RANGE_PRESETS: Array<{ id: RangePreset; label: string }> = [
  { id: "today", label: "Today" },
  { id: "7", label: "Last 7 days" },
  { id: "30", label: "Last 30 days" },
  { id: "90", label: "Last 90 days" },
  { id: "365", label: "Last 12 months" },
  { id: "custom", label: "Pick dates" },
];
/** The server takes at most this many days in one fetch. */
const MAX_RANGE_DAYS = 366;

export interface RangeChoice {
  preset: RangePreset;
  from: string;
  to: string;
}

/** The dates a choice stands for, or why they can't be fetched. */
export function resolveRange(choice: RangeChoice, today: string = indiaToday()): { range: TradeRange; error?: undefined } | { error: string; range?: undefined } {
  if (choice.preset === "today") return { range: { from: today, to: today } };
  if (choice.preset !== "custom") return { range: { from: shiftDays(today, -(Number(choice.preset) - 1)), to: today } };
  const { from, to } = choice;
  if (!from || !to) return { error: "Pick both dates" };
  if (from > to) return { error: "The start date is after the end date" };
  if (to > today) return { error: "The end date can't be after today" };
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 >= MAX_RANGE_DAYS) return { error: "Pick at most a year at a time" };
  return { range: { from, to } };
}
