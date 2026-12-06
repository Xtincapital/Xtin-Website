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
