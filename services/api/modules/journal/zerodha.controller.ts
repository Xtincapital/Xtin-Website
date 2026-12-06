// Zerodha sync endpoints. Like the Angel One sync (angelOne.controller.ts),
// nothing is saved here: today's trades come back flagged like a file import,
// and the user picks what to keep (saved through POST /journal/trades).
//
//   GET  /journal/zerodha/config  → whether XTIN's Kite Connect app is set up, and its login URL
//   POST /journal/zerodha/today   → { request_token } from Zerodha's login redirect
import type { Request, Response } from "express";
import * as z from "zod/v4";
import { HTTP_STATUS } from "../../constants/constants.js";
import { istDate } from "./brokerFills.js";
import { existingTradeKeys, markDuplicates } from "./tradeDuplicates.js";
import { ZerodhaError, fetchTodaysZerodhaFills, pairZerodhaFills, zerodhaApp, zerodhaLoginUrl } from "./zerodha.js";

const NOT_SET_UP = "Zerodha sync isn't set up on this server yet (ZERODHA_API_KEY and ZERODHA_API_SECRET).";

export const getZerodhaConfig = (_req: Request<Record<string, string>>, res: Response) => {
    const app = zerodhaApp();
    return res.status(HTTP_STATUS.OK).json(app ? { configured: true, login_url: zerodhaLoginUrl(app) } : { configured: false });
};

const syncSchema = z.object({
    request_token: z.string().trim().min(1, "Log in to Zerodha first").max(200),
});

export const validateZerodhaSync = (input: unknown) => {
    const result = syncSchema.safeParse(input || {});
    if (!result.success) return { errors: result.error.issues.map((i) => i.message), message: "Validation failed" };
    return { data: result.data, message: "Validation successful" };
};

export const syncZerodhaToday = async (req: Request<Record<string, string>>, res: Response) => {
    const app = zerodhaApp();
    if (!app) return res.status(HTTP_STATUS.SERVICE_UNAVAILABLE).json({ error: NOT_SET_UP, code: "ZERODHA_NOT_CONFIGURED" });

    const validation = validateZerodhaSync(req.body);
    if (validation.errors) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({ error: validation.errors[0], details: validation.errors });
    }

    try {
        const fills = await fetchTodaysZerodhaFills(app, validation.data.request_token);
        const { trades, open } = pairZerodhaFills(fills, istDate());
        const marked = markDuplicates(trades, await existingTradeKeys(req.user.authId, trades));
        const duplicates = {
            journal: marked.filter((t) => t.duplicate === "journal").length,
            file: marked.filter((t) => t.duplicate === "file").length,
        };
        return res.status(HTTP_STATUS.OK).json({ trades: marked, count: marked.length, fills: fills.length, open_positions: open, duplicates });
    } catch (err) {
        if (err instanceof ZerodhaError) {
            console.error("[Journal] Zerodha sync failed:", err.code || "", err.message);
            const status = err.loginFailed ? HTTP_STATUS.BAD_REQUEST : HTTP_STATUS.BAD_GATEWAY;
            return res.status(status).json({ error: err.message, code: err.code });
        }
        console.error("[Journal] Zerodha sync failed:", (err as Error)?.message || err);
        return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ error: "Couldn't sync with Zerodha" });
    }
};
