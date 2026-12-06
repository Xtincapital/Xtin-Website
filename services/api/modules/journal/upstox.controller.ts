// Upstox sync endpoints, the same shape as Zerodha's (zerodha.controller.ts).
//
//   GET  /journal/upstox/config  → whether XTIN's Upstox app is set up, and its login URL
//   POST /journal/upstox/today   → { code } from Upstox's login redirect
import type { Request, Response } from "express";
import * as z from "zod/v4";
import { HTTP_STATUS } from "../../constants/constants.js";
import { istDate } from "./brokerFills.js";
import { sendBrokerError, sendBrokerPreview } from "./brokerSync.js";
import { fetchTodaysUpstoxFills, pairUpstoxFills, upstoxApp, upstoxLoginUrl } from "./upstox.js";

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

    try {
        const fills = await fetchTodaysUpstoxFills(app, validation.data.code);
        return await sendBrokerPreview(res, req.user.authId, fills.length, pairUpstoxFills(fills, istDate()));
    } catch (err) {
        return sendBrokerError(res, "Upstox", err);
    }
};
