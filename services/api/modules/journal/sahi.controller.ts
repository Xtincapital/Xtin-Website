// Sahi sync endpoints.
//
//   GET  /journal/sahi/config  → whether Sahi's base URLs are set on this server
//   POST /journal/sahi/today   → { key_id, secret, totp? }: the trader's own Sahi API key
//
// The key id and secret (and authenticator code, for a TOTP key) are used for
// this one request to mint a read-only token, and never stored or logged
// (errors are logged by message only).
import type { Request, Response } from "express";
import * as z from "zod/v4";
import { HTTP_STATUS } from "../../constants/constants.js";
import { istDate } from "./brokerFills.js";
import { sendBrokerError, sendBrokerPreview } from "./brokerSync.js";
import { fetchTodaysSahiFills, pairSahiFills, sahiHosts } from "./sahi.js";

const NOT_SET_UP = "Sahi sync isn't set up on this server yet (SAHI_AUTH_URL and SAHI_API_URL).";

export const getSahiConfig = (_req: Request<Record<string, string>>, res: Response) =>
    res.status(HTTP_STATUS.OK).json({ configured: sahiHosts() !== null });

const syncSchema = z.object({
    key_id: z.string().trim().regex(/^pk_\S+$/, "The Sahi key id starts with pk_").max(200),
    secret: z.string().trim().regex(/^sahi_sk_\S+$/, "The Sahi secret starts with sahi_sk_").max(500),
    totp: z
        .string()
        .trim()
        .regex(/^(\d{6})?$/, "Enter the 6-digit code from your authenticator app, or leave it empty for a Regular key")
        .optional(),
});

export const validateSahiSync = (input: unknown) => {
    const result = syncSchema.safeParse(input || {});
    if (!result.success) return { errors: result.error.issues.map((i) => i.message), message: "Validation failed" };
    return { data: result.data, message: "Validation successful" };
};

export const syncSahiToday = async (req: Request<Record<string, string>>, res: Response) => {
    const hosts = sahiHosts();
    if (!hosts) return res.status(HTTP_STATUS.SERVICE_UNAVAILABLE).json({ error: NOT_SET_UP, code: "SAHI_NOT_CONFIGURED" });

    const validation = validateSahiSync(req.body);
    if (validation.errors) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({ error: validation.errors[0], details: validation.errors });
    }

    try {
        const { key_id, secret, totp } = validation.data;
        const fills = await fetchTodaysSahiFills(hosts, { key_id, secret, totp: totp || undefined });
        return await sendBrokerPreview(res, req.user.authId, fills.length, pairSahiFills(fills, istDate()));
    } catch (err) {
        return sendBrokerError(res, "Sahi", err);
    }
};
