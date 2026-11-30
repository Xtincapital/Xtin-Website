// Algorithm Subscriptions — Server-authoritative Razorpay payment flow
//
// Security model (identical to Learn Plan & Newsletter Plan):
//   • The ONLY code path that grants algorithm access is verifyAlgoPayment,
//     and only after the Razorpay HMAC signature checks out.
//   • Rows are written with the Supabase service-role client (bypasses RLS);
//     clients can only SELECT their own row (see database/algorithm_subscriptions.sql).
//   • Amounts come from THIS server-side catalogue — the client never sends a price.
//   • Only algo_name, tradingview_username, and phone_number come from the client.

import type { Request, Response } from "express";
import { verifyRazorpaySignature } from "../../utils/razorpay.js";
import { addDays, stackValidUntil } from "../../utils/planExpiry.js";
import { HTTP_STATUS } from "../../constants/constants.js";
import { validateAlgoOrder, validateAlgoVerify } from "./algorithm.validator.js";
import { getAlgorithmSubscriptionsByUserId, upsertAlgorithmSubscription } from "./algorithm.repository.js";
import { upsertEntitlement } from "../auth/entitlement.repository.js";
import { buyerNotes, fulfillRazorpayOrder, FulfillmentError, registerFulfiller, requireCatalogAmount, sendFulfillmentError, type Fulfiller } from "../payments/fulfillment.js";
import { priceOrderOrRespond } from "../coupons/coupons.service.js";
import { lookup } from "../../utils/lookup.js";

// Server-authoritative pricing catalogue.
// Current strategies first; the legacy entries below stay so that subscriptions
// already sold (and payments still in flight) under the old names keep verifying.
const monthly = (name: string, label: string) => ({
    name,
    label,
    plan_type: "monthly",
    amount: 499900, // ₹4,999 in paise
    currency: "INR",
    durationDays: 31,
});

const ALGO_PLANS = {
    AurumV: monthly("AurumV", "AurumV — Systematic Gold Strategy"),
    "Bird Eye": monthly("Bird Eye", "Bird Eye — Multi-Engine Portfolio Strategy"),
    Gamma: monthly("Gamma", "Gamma — 15-Minute Gold Strategy"),
    Z1: monthly("Z1", "Z1 — Systematic Investment Strategy"),

    // Legacy names (no longer sold — see algorithm.validator.ts).
    "XTIN Alpha 1.0": monthly("XTIN Alpha 1.0", "XTIN Alpha 1.0 — Momentum Signal Generator"),
    "XTIN ALPHA V1": monthly("XTIN ALPHA V1", "XTIN ALPHA V1 — Intraday Fast Signals"),
    "XTIN GammaV1": monthly("XTIN GammaV1", "XTIN GammaV1 — 4H Swing Trading"),
    "XTIN Z1": monthly("XTIN Z1", "XTIN Z1 — Long-term Investment"),
};

const razorpayConfigured = () =>
    Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);

/* GET /api/algorithm/subscriptions — get all active subscriptions for the user. */
export const getAlgoSubscriptions = async (req: Request<Record<string, string>>, res: Response) => {
    try {
        const { data, error } = await getAlgorithmSubscriptionsByUserId(req.user.userId);

        if (error && error.code !== "PGRST116") {
            console.error("[AlgoSub] read failed:", error.message);
        }

        // Filter out expired subscriptions
        const activeSubs = (data || []).filter((sub) => {
            if (sub.valid_until && new Date(sub.valid_until).getTime() < Date.now()) {
                return false;
            }
            return sub.status === "active";
        });

        return res.status(HTTP_STATUS.OK).json({
            status: HTTP_STATUS.OK,
            data: activeSubs,
        });
    } catch (err: any) {
        console.error("[AlgoSub] get error:", err);
        return res.status(500).json({ error: "Failed to read algorithm subscriptions" });
    }
};

/* POST /api/algorithm/order — create a Razorpay order for an algorithm subscription. */
export const createAlgoOrder = async (req: Request<Record<string, string>>, res: Response) => {
    try {
        const validation = validateAlgoOrder(req.body);
        if (validation.errors) {
            return res.status(HTTP_STATUS.BAD_REQUEST).json({ error: validation.message, details: validation.errors });
        }

        const { algo_name, plan_type, tradingview_username, phone_number } = validation.data;
        const plan = lookup(ALGO_PLANS, algo_name);
        if (!plan) {
            return res.status(HTTP_STATUS.BAD_REQUEST).json({ error: "Invalid algorithm" });
        }
        if (!razorpayConfigured()) {
            return res.status(503).json({
                error: "Payment service not configured",
                code: "NOT_CONFIGURED",
                message: "Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in backend/.env",
            });
        }

        const amount = plan.amount;
        const currency = plan.currency;

        const auth = Buffer.from(
            `${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`
        ).toString("base64");

        const priced = await priceOrderOrRespond(req, res, {
            product: "xtin_algo_subscription",
            amount: amount,
            currency,
            notes: {
                    product: "xtin_algo_subscription",
                    algo_name,
                    plan_type,
                    userId: String(req.user.userId || "").slice(0, 64),
                    userEmail: String(req.user.email || "").slice(0, 254),
                    tradingview_username: String(tradingview_username || "").slice(0, 100),
                    phone_number: String(phone_number || "").slice(0, 20),
                    ...buyerNotes(req.user),
                },
        });
        if (!priced) return; // invalid code (400 sent) or made free and already granted
        const rpRes = await fetch("https://api.razorpay.com/v1/orders", {
            method: "POST",
            headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
            body: JSON.stringify({
                amount: priced.amount,
                currency,
                receipt: `algo_${algo_name.replace(/[^a-zA-Z0-9]/g, "_")}_${Date.now()}`,
                notes: priced.notes,
            }),
        });
        const order: any = await rpRes.json();
        if (!rpRes.ok) {
            return res.status(rpRes.status).json({
                error: order?.error?.description || "Unable to create Razorpay order",
            });
        }

        return res.status(HTTP_STATUS.OK).json({
            status: HTTP_STATUS.OK,
            message: "Order created",
            data: {
                keyId: process.env.RAZORPAY_KEY_ID,
                order,
                plan: {
                    algo_name,
                    label: plan.label,
                    plan_type,
                    amount,
                    currency,
                },
                user: {
                    tradingview_username,
                    phone_number,
                },
            },
        });
    } catch (err: any) {
        console.error("[AlgoSub] order error:", err);
        return res.status(503).json({ error: `Payment gateway unreachable: ${err.message}` });
    }
};

/* Grants an algorithm subscription for a paid order. The algorithm comes
 * from the order's notes, never from the request body. Called by
 * modules/payments/fulfillment.ts from the verify endpoint and the webhook. */
export const fulfillAlgoSubscription: Fulfiller = async ({ order, payment, notes, user, extras }) => {
    const plan = lookup(ALGO_PLANS, notes.algo_name);
    if (!plan) throw new FulfillmentError(`Unknown algorithm "${notes.algo_name}"`, "invalid_order");
    if (order.currency !== plan.currency) throw new FulfillmentError(`Algo plans are ${plan.currency}-only`, "amount_mismatch");
    requireCatalogAmount(order, plan.amount);

    return persistAlgoSubscription({
        user,
        plan,
        algo_name: plan.name,
        plan_type: notes.plan_type,
        paymentId: payment.id,
        orderId: order.id,
        tradingview_username: extras.tradingview_username || notes.tradingview_username,
        phone_number: extras.phone_number || notes.phone_number || payment.contact,
        strict: true,
    });
};
registerFulfiller("xtin_algo_subscription", fulfillAlgoSubscription);

/* POST /api/algorithm/verify — HMAC-verify the payment, then grant algorithm
 * access via the shared fulfilment path (idempotent with the Razorpay webhook). */
export const verifyAlgoPayment = async (req: Request<Record<string, string>>, res: Response) => {
    try {
        const validation = validateAlgoVerify(req.body);
        if (validation.errors) {
            return res.status(HTTP_STATUS.BAD_REQUEST).json({ error: validation.message, details: validation.errors });
        }

        const {
            algo_name,
            razorpay_order_id: orderId,
            razorpay_payment_id: paymentId,
            razorpay_signature: signature,
            tradingview_username,
            phone_number,
        } = validation.data;

        if (!process.env.RAZORPAY_KEY_SECRET) {
            return res.status(503).json({ error: "Payment service not configured" });
        }
        if (!orderId || !paymentId || !signature) {
            return res.status(HTTP_STATUS.BAD_REQUEST).json({ error: "Missing payment fields" });
        }

        if (!verifyRazorpaySignature(orderId, paymentId, signature)) {
            return res.status(HTTP_STATUS.BAD_REQUEST).json({
                error: "Payment signature verification failed",
            });
        }

        const { result } = await fulfillRazorpayOrder({
            orderId,
            paymentId,
            source: "verify",
            expectedProducts: ["xtin_algo_subscription"],
            requestUser: req.user,
            extras: { tradingview_username, phone_number },
        });

        return res.status(HTTP_STATUS.OK).json({
            status: HTTP_STATUS.OK,
            message: `${result.algo_name || algo_name} subscription activated`,
            data: result,
        });
    } catch (err: any) {
        if (sendFulfillmentError(res, err, "AlgoSub")) return;
        console.error("[AlgoSub] verify error:", err);
        return res.status(500).json({ error: "Payment verification failed" });
    }
};

/* POST /api/algorithm/dev-activate — local development ONLY. */
export const devActivateAlgoPlan = async (req: Request<Record<string, string>>, res: Response) => {
    if (process.env.NODE_ENV === "production" || razorpayConfigured()) {
        return res.status(403).json({ error: "Not available" });
    }

    const { algo_name, plan_type, tradingview_username, phone_number } = req.body || {};
    const plan = lookup(ALGO_PLANS, algo_name);
    if (!plan) {
        return res.status(HTTP_STATUS.BAD_REQUEST).json({ error: "Invalid algorithm" });
    }

    const record = await persistAlgoSubscription({
        user: req.user,
        plan,
        algo_name: plan.name,
        plan_type: plan_type || "monthly",
        paymentId: "dev_simulated",
        orderId: `dev_${Date.now()}`,
        tradingview_username: tradingview_username || "dev_user",
        phone_number: phone_number || "9999999999",
    });

    return res.status(HTTP_STATUS.OK).json({
        status: HTTP_STATUS.OK,
        message: `Dev ${algo_name} subscription activated (no real payment)`,
        data: record,
    });
};

async function persistAlgoSubscription({ user, plan, algo_name, plan_type, paymentId, orderId, tradingview_username, phone_number, strict = false }: {
    user: { userId: string; authId?: string | null; email?: string };
    plan: (typeof ALGO_PLANS)[keyof typeof ALGO_PLANS];
    algo_name: string;
    plan_type?: string;
    paymentId: string;
    orderId: string;
    tradingview_username?: unknown;
    phone_number?: unknown;
    /** Throw on a failed write so the webhook retries (real payments); dev activation stays best-effort. */
    strict?: boolean;
}) {
    const now = new Date();
    const { data: existingSubs } = await getAlgorithmSubscriptionsByUserId(user.userId);
    const existingSub = (existingSubs || []).find((r) => r.algo_name === algo_name);
    const validUntil = stackValidUntil({ existingValidUntil: existingSub?.valid_until, existingPaymentId: existingSub?.payment_id, paymentId, extend: addDays(plan.durationDays), now });
    const record = {
        user_id: String(user.userId),
        auth_id: user.authId || null,
        algo_name,
        plan_type: plan_type || "monthly",
        amount: plan.amount,
        currency: plan.currency,
        activated_at: now.toISOString(),
        valid_until: validUntil.toISOString(),
        payment_id: paymentId,
        order_id: orderId,
        user_email: String(user.email || "").slice(0, 254),
        tradingview_username: String(tradingview_username || "").slice(0, 100),
        phone_number: String(phone_number || "").slice(0, 20),
        status: "active",
        updated_at: now.toISOString(),
    };

    const { error } = await upsertAlgorithmSubscription(record);
    if (error && strict) throw error;
    if (error) {
        // The payment already succeeded — never fail the response over storage;
        // the client keeps its verified state and support can reconcile.
        console.error("[AlgoSub] persist failed:", error.message);
    }
    await upsertEntitlement({
        userId: record.user_id,
        authId: record.auth_id,
        product: "algo",
        validUntil: record.valid_until,
        sourceTable: "algorithm_subscriptions",
    });
    return record;
}
