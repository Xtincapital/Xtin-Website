// POST /journal/groww/today — reads today's Groww trades with the trader's own
// access token and returns the round-trip trades in it for preview (see
// brokerSync.ts). Groww has no login page for other apps, so the trader makes
// the token in Groww and pastes it here. It is used for this one request and
// never stored or logged (errors are logged by message only).
import type { Request, Response } from "express";
import * as z from "zod/v4";
import { HTTP_STATUS } from "../../constants/constants.js";
import { istDate } from "./brokerFills.js";
import { sendBrokerError, sendBrokerPreview } from "./brokerSync.js";
import { fetchTodaysGrowwFills, pairGrowwFills } from "./groww.js";

const syncSchema = z.object({
    access_token: z
        .string()
        .trim()
        .min(1, "Paste your Groww access token")
        .max(4000)
        .regex(/^\S+$/, "The access token shouldn't contain spaces"),
});

export const validateGrowwSync = (input: unknown) => {
    const result = syncSchema.safeParse(input || {});
    if (!result.success) return { errors: result.error.issues.map((i) => i.message), message: "Validation failed" };
    return { data: result.data, message: "Validation successful" };
};

export const syncGrowwToday = async (req: Request<Record<string, string>>, res: Response) => {
    const validation = validateGrowwSync(req.body);
    if (validation.errors) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({ error: validation.errors[0], details: validation.errors });
    }

    try {
        const today = istDate();
        const fills = await fetchTodaysGrowwFills(validation.data.access_token, fetch, today);
        return await sendBrokerPreview(res, req.user.authId, fills.length, pairGrowwFills(fills, today));
    } catch (err) {
        return sendBrokerError(res, "Groww", err);
    }
};
