// The response every broker sync endpoint sends: today's round-trip trades,
// flagged like a file import (already in the journal, or repeated), plus the
// positions that couldn't be paired. Nothing is saved here; the user picks what
// to keep and the frontend saves it through POST /journal/trades.
import type { Response } from "express";
import { HTTP_STATUS } from "../../constants/constants.js";
import type { BrokerTrade, OpenPosition } from "./brokerFills.js";
import { existingTradeKeys, markDuplicates } from "./tradeDuplicates.js";

export async function sendBrokerPreview(res: Response, userId: string, fills: number, paired: { trades: BrokerTrade[]; open: OpenPosition[] }) {
    const marked = markDuplicates(paired.trades, await existingTradeKeys(userId, paired.trades));
    const duplicates = {
        journal: marked.filter((t) => t.duplicate === "journal").length,
        file: marked.filter((t) => t.duplicate === "file").length,
    };
    return res.status(HTTP_STATUS.OK).json({ trades: marked, count: marked.length, fills, open_positions: paired.open, duplicates });
}

/** A broker refusing or failing, as opposed to a bug: `loginFailed` means the user should log in again. */
export interface BrokerFailure extends Error {
    code?: string;
    loginFailed: boolean;
}

export function sendBrokerError(res: Response, broker: string, err: unknown) {
    const failure = err as Partial<BrokerFailure>;
    if (err instanceof Error && typeof failure.loginFailed === "boolean") {
        console.error(`[Journal] ${broker} sync failed:`, failure.code || "", err.message);
        const status = failure.loginFailed ? HTTP_STATUS.BAD_REQUEST : HTTP_STATUS.BAD_GATEWAY;
        return res.status(status).json({ error: err.message, code: failure.code });
    }
    console.error(`[Journal] ${broker} sync failed:`, (err as Error)?.message || err);
    return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ error: `Couldn't sync with ${broker}` });
}

/** Days of past trades one sync can cover. */
export const MAX_RANGE_DAYS = 366;

export interface TradeRange {
    from: string;
    to: string;
}

const DAY_MS = 86_400_000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The days between two YYYY-MM-DD dates (0 for the same day). */
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/** YYYY-MM-DD shifted by whole days. */
export const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/**
 * The date range a sync asked for: `from` and `to` (YYYY-MM-DD, India dates), both
 * defaulting to today, never after today and at most MAX_RANGE_DAYS long.
 */
export function readRange(body: unknown, today: string): { range: TradeRange; error?: undefined } | { error: string; range?: undefined } {
    const input = (body && typeof body === "object" ? body : {}) as { from?: unknown; to?: unknown };
    const pick = (v: unknown) => (v === undefined || v === null || v === "" ? undefined : String(v).trim());
    const from = pick(input.from) ?? pick(input.to) ?? today;
    const to = pick(input.to) ?? today;
    for (const d of [from, to]) {
        if (!ISO_DATE.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`)) || new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) !== d) {
            return { error: "Dates must be in YYYY-MM-DD form." };
        }
    }
    if (from > to) return { error: "The start date is after the end date." };
    if (to > today) return { error: "The end date can't be after today." };
    if (daysBetween(from, to) >= MAX_RANGE_DAYS) return { error: `Pick at most ${MAX_RANGE_DAYS} days at a time.` };
    return { range: { from, to } };
}
