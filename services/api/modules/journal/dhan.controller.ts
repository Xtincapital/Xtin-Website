// Dhan sync endpoints. Like the other broker syncs, nothing is saved here.
//
//   GET  /journal/dhan/config  → whether XTIN's Dhan API key is set up
//   POST /journal/dhan/login   → { client_id } → { login_url } (Dhan's login page for that account)
//   POST /journal/dhan/today   → { token_id } from Dhan's login redirect, plus an optional
//                                { from, to } date range (YYYY-MM-DD; both default to today)
import type { Request, Response } from "express";
import * as z from "zod/v4";
import { HTTP_STATUS } from "../../constants/constants.js";
import { istDate } from "./brokerFills.js";
import { readRange, sendBrokerError, sendBrokerPreview } from "./brokerSync.js";
import { dhanApp, fetchDhanFills, pairDhanFills, startDhanLogin } from "./dhan.js";

const NOT_SET_UP = "Dhan sync isn't set up on this server yet (DHAN_API_KEY and DHAN_API_SECRET).";

export const getDhanConfig = (_req: Request<Record<string, string>>, res: Response) => {
    return res.status(HTTP_STATUS.OK).json({ configured: Boolean(dhanApp()), needs_client_id: true });
};

const loginSchema = z.object({
    client_id: z.string().trim().regex(/^\d{4,20}$/, "Enter your Dhan Client ID (digits only)"),
});
const syncSchema = z.object({
    token_id: z.string().trim().min(1, "Log in to Dhan first").max(500),
});

const check = <T>(schema: z.ZodType<T>, input: unknown) => {
    const result = schema.safeParse(input || {});
    if (!result.success) return { errors: result.error.issues.map((i) => i.message), message: "Validation failed" };
    return { data: result.data, message: "Validation successful" };
};
export const validateDhanLogin = (input: unknown) => check(loginSchema, input);
export const validateDhanSync = (input: unknown) => check(syncSchema, input);

export const startDhanLoginHandler = async (req: Request<Record<string, string>>, res: Response) => {
    const app = dhanApp();
    if (!app) return res.status(HTTP_STATUS.SERVICE_UNAVAILABLE).json({ error: NOT_SET_UP, code: "DHAN_NOT_CONFIGURED" });
    const validation = validateDhanLogin(req.body);
    if (validation.errors) return res.status(HTTP_STATUS.BAD_REQUEST).json({ error: validation.errors[0], details: validation.errors });
    try {
        return res.status(HTTP_STATUS.OK).json({ login_url: await startDhanLogin(app, validation.data.client_id) });
    } catch (err) {
        return sendBrokerError(res, "Dhan", err);
    }
};

export const syncDhanToday = async (req: Request<Record<string, string>>, res: Response) => {
    const app = dhanApp();
    if (!app) return res.status(HTTP_STATUS.SERVICE_UNAVAILABLE).json({ error: NOT_SET_UP, code: "DHAN_NOT_CONFIGURED" });
    const validation = validateDhanSync(req.body);
    if (validation.errors) return res.status(HTTP_STATUS.BAD_REQUEST).json({ error: validation.errors[0], details: validation.errors });
    const today = istDate();
    const { range, error } = readRange(req.body, today);
    if (!range) return res.status(HTTP_STATUS.BAD_REQUEST).json({ error });
    try {
        const fills = await fetchDhanFills(app, validation.data.token_id, range, today);
        return await sendBrokerPreview(res, req.user.authId, fills.length, pairDhanFills(fills, range.to));
    } catch (err) {
        return sendBrokerError(res, "Dhan", err);
    }
};
