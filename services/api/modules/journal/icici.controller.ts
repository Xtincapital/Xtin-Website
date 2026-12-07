// ICICI Direct sync endpoints, the same shape as Zerodha's (zerodha.controller.ts).
//
//   GET  /journal/icici/config  → whether XTIN's Breeze app is set up, and its login URL
//   POST /journal/icici/today   → { api_session } from ICICI's login redirect, plus an optional
//                                 { from, to } date range (YYYY-MM-DD; both default to today)
import type { Request, Response } from "express";
import * as z from "zod/v4";
import { HTTP_STATUS } from "../../constants/constants.js";
import { istDate } from "./brokerFills.js";
import { readRange, sendBrokerError, sendBrokerPreview } from "./brokerSync.js";
import { fetchIciciFills, iciciApp, iciciLoginUrl, pairIciciFills } from "./icici.js";

const NOT_SET_UP = "ICICI Direct sync isn't set up on this server yet (ICICI_API_KEY and ICICI_SECRET_KEY).";

export const getIciciConfig = (_req: Request<Record<string, string>>, res: Response) => {
    const app = iciciApp();
    return res.status(HTTP_STATUS.OK).json(app ? { configured: true, login_url: iciciLoginUrl(app) } : { configured: false });
};

const syncSchema = z.object({
    api_session: z
        .string()
        .trim()
        .min(1, "Log in to ICICI Direct first")
        .max(500)
        .regex(/^\S+$/, "The ICICI Direct session key shouldn't contain spaces"),
});

export const validateIciciSync = (input: unknown) => {
    const result = syncSchema.safeParse(input || {});
    if (!result.success) return { errors: result.error.issues.map((i) => i.message), message: "Validation failed" };
    return { data: result.data, message: "Validation successful" };
};

export const syncIciciToday = async (req: Request<Record<string, string>>, res: Response) => {
    const app = iciciApp();
    if (!app) return res.status(HTTP_STATUS.SERVICE_UNAVAILABLE).json({ error: NOT_SET_UP, code: "ICICI_NOT_CONFIGURED" });

    const validation = validateIciciSync(req.body);
    if (validation.errors) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({ error: validation.errors[0], details: validation.errors });
    }

    const { range, error } = readRange(req.body, istDate());
    if (!range) return res.status(HTTP_STATUS.BAD_REQUEST).json({ error });

    try {
        const fills = await fetchIciciFills(app, validation.data.api_session, range);
        return await sendBrokerPreview(res, req.user.authId, fills.length, pairIciciFills(fills, range.to));
    } catch (err) {
        return sendBrokerError(res, "ICICI Direct", err);
    }
};
