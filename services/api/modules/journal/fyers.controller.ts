// Fyers sync endpoints, the same shape as Upstox's (upstox.controller.ts).
//
//   GET  /journal/fyers/config  → whether XTIN's Fyers app is set up, and its login URL
//   POST /journal/fyers/today   → { auth_code } from Fyers' login redirect, plus an optional
//                                 { from, to } date range (YYYY-MM-DD; both default to today)
import type { Request, Response } from "express";
import * as z from "zod/v4";
import { HTTP_STATUS } from "../../constants/constants.js";
import { istDate } from "./brokerFills.js";
import { readRange, sendBrokerError, sendBrokerPreview } from "./brokerSync.js";
import { fetchFyersFills, pairFyersFills, fyersApp, fyersLoginUrl } from "./fyers.js";

const NOT_SET_UP = "Fyers sync isn't set up on this server yet (FYERS_APP_ID, FYERS_SECRET_KEY and FYERS_REDIRECT_URI).";

export const getFyersConfig = (_req: Request<Record<string, string>>, res: Response) => {
    const app = fyersApp();
    return res.status(HTTP_STATUS.OK).json(app ? { configured: true, login_url: fyersLoginUrl(app) } : { configured: false });
};

const syncSchema = z.object({
    auth_code: z.string().trim().min(1, "Log in to Fyers first").max(4000),
});

export const validateFyersSync = (input: unknown) => {
    const result = syncSchema.safeParse(input || {});
    if (!result.success) return { errors: result.error.issues.map((i) => i.message), message: "Validation failed" };
    return { data: result.data, message: "Validation successful" };
};

export const syncFyersToday = async (req: Request<Record<string, string>>, res: Response) => {
    const app = fyersApp();
    if (!app) return res.status(HTTP_STATUS.SERVICE_UNAVAILABLE).json({ error: NOT_SET_UP, code: "FYERS_NOT_CONFIGURED" });

    const validation = validateFyersSync(req.body);
    if (validation.errors) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({ error: validation.errors[0], details: validation.errors });
    }

    const today = istDate();
    const { range, error } = readRange(req.body, today);
    if (!range) return res.status(HTTP_STATUS.BAD_REQUEST).json({ error });

    try {
        const fills = await fetchFyersFills(app, validation.data.auth_code, range, today);
        return await sendBrokerPreview(res, req.user.authId, fills.length, pairFyersFills(fills, range));
    } catch (err) {
        return sendBrokerError(res, "Fyers", err);
    }
};
