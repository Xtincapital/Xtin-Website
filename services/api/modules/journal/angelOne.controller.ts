// POST /journal/angelone/today — reads today's Angel One trade book and returns
// the round-trip trades in it for preview, flagged like a file import (see
// import.controller.ts). Like the import, nothing is saved here: the user picks
// what to keep and the frontend saves it through POST /journal/trades.
//
// The request carries the user's SmartAPI key, client code, PIN and
// authenticator code. They are used for this one call and never stored or
// logged (errors are logged by message only).
import type { Request, Response } from "express";
import * as z from "zod/v4";
import { HTTP_STATUS } from "../../constants/constants.js";
import { fetchTodaysFills, istDate, pairFills } from "./angelOne.js";
import { sendBrokerError, sendBrokerPreview } from "./brokerSync.js";

const syncSchema = z.object({
    api_key: z.string().trim().min(1, "SmartAPI key is required").max(200),
    client_code: z.string().trim().min(1, "Client code is required").max(50),
    pin: z.string().trim().min(1, "PIN is required").max(50),
    totp: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code from your authenticator app"),
});

export const validateAngelOneSync = (input: unknown) => {
    const result = syncSchema.safeParse(input || {});
    if (!result.success) return { errors: result.error.issues.map((i) => i.message), message: "Validation failed" };
    return { data: result.data, message: "Validation successful" };
};

export const syncAngelOneToday = async (req: Request<Record<string, string>>, res: Response) => {
    const validation = validateAngelOneSync(req.body);
    if (validation.errors) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({ error: validation.errors[0], details: validation.errors });
    }

    try {
        const fills = await fetchTodaysFills(validation.data);
        return await sendBrokerPreview(res, req.user.authId, fills.length, pairFills(fills, istDate()));
    } catch (err) {
        return sendBrokerError(res, "Angel One", err);
    }
};
