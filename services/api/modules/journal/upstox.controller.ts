// Upstox sync endpoints, the same shape as Zerodha's (zerodha.controller.ts).
//
//   GET  /journal/upstox/config  → whether XTIN's Upstox app is set up, and its login URL
//   POST /journal/upstox/today   → { code } from Upstox's login redirect, plus an optional
//                                  { from, to } date range (YYYY-MM-DD; both default to today)
import type { Request, Response } from "express";
import * as z from "zod/v4";
import { HTTP_STATUS } from "../../constants/constants.js";
import { istDate } from "./brokerFills.js";
import { readRange, sendBrokerError, sendBrokerPreview } from "./brokerSync.js";
import { fetchUpstoxFills, pairUpstoxFills, upstoxApp, upstoxLoginUrl } from "./upstox.js";

const NOT_SET_UP = "Upstox sync isn't set up on this server yet (UPSTOX_API_KEY, UPSTOX_API_SECRET and UPSTOX_REDIRECT_URI).";

export const getUpstoxConfig = (_req: Request<Record<string, string>>, res: Response) => {
    const app = upstoxApp();
    return res.status(HTTP_STATUS.OK).json(app ? { configured: true, login_url: upstoxLoginUrl(app) } : { configured: false });
};

const syncSchema = z.object({
    code: z.string().trim().min(1, "Log in to Upstox first").max(500),
});

export const validateUpstoxSync = (input: unknown) => {
    const result = syncSchema.safeParse(input || {});
    if (!result.success) return { errors: result.error.issues.map((i) => i.message), message: "Validation failed" };
    return { data: result.data, message: "Validation successful" };
};

export const syncUpstoxToday = async (req: Request<Record<string, string>>, res: Response) => {
    const app = upstoxApp();
    if (!app) return res.status(HTTP_STATUS.SERVICE_UNAVAILABLE).json({ error: NOT_SET_UP, code: "UPSTOX_NOT_CONFIGURED" });

    const validation = validateUpstoxSync(req.body);
    if (validation.errors) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({ error: validation.errors[0], details: validation.errors });
    }

    const today = istDate();
    const { range, error } = readRange(req.body, today);
    if (!range) return res.status(HTTP_STATUS.BAD_REQUEST).json({ error });

    try {
        const books = await fetchUpstoxFills(app, validation.data.code, range, today);
        return await sendBrokerPreview(res, req.user.authId, books.day.length + books.history.length, pairUpstoxFills(books, range));
    } catch (err) {
        return sendBrokerError(res, "Upstox", err);
    }
};
