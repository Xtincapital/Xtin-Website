// Gini Pro plan purchase API — Node/TS port of
// `features-incoming/gini/api/razorpay-plan-order.js` +
// `api/razorpay-plan-verify.js` (Phase 10c).
//
// Follows this codebase's established per-module Razorpay pattern (Buffer
// basic-auth + `fetch` to `https://api.razorpay.com/v1/orders`), same as
// aiWallet.controller.ts / journal/proPlan.controller.ts, reusing the
// existing `RAZORPAY_KEY_ID`/`RAZORPAY_KEY_SECRET` env vars.
//
// Auth: every route requires `authenticate` (see proPlan.routes.ts).
// `req.user.authId`/`req.user.email` are the trusted user id/email — unlike
// the original (whose request bodies carried client-supplied `userId`/
// `userEmail` fields the Vercel function trusted outright), request bodies
// here never carry either.
//
// Two side effects on a verified purchase, both ported from the original's
// `razorpay-plan-verify.js`'s `persistProPlan` plus one deliberate
// improvement:
//   1. persist the plan to `gini_pro_plans` (upsert by user_id — one row per
//      user, matches the table's primary key). This was already
//      server-side in the original (a Vercel function using the service
//      role key), so this part is a faithful port, not a fix.
//   2. grant a 100,000 AI-token bonus via aiWallet.repository.ts's
//      `addTokens` ("pro_included" source). The ORIGINAL never granted this
//      bonus server-side at all — `CHAT_LIMITS.proIncludedTokens = 100000`
//      (app.js line 16) was applied purely client-side, to a wallet that
//      itself lived only in localStorage (see gini/aiWallet.repository.ts's
//      header — there was no real server-side Gini AI wallet before Phase
//      10b). Now that a real wallet exists, this endpoint grants the same
//      bonus server-side, idempotency-guarded the same way
//      aiWallet.controller.ts guards token-pack purchases (via
//      gini_ai_wallet_purchases — addTokens itself does not dedupe on
//      payment_id, so callers must check first).
// Also invalidates planTier.ts's 60s cache so the tier upgrade is visible
// immediately.
import type { Request, Response } from "express";
import { verifyRazorpaySignature } from "../../utils/razorpay.js";
import { addDays, stackValidUntil } from "../../utils/planExpiry.js";
import { HTTP_STATUS } from "../../constants/constants.js";
import { validateProPlanOrder, validateProPlanVerify } from "./proPlan.validator.js";
import { getProPlanByUser, upsertProPlan } from "./proPlan.repository.js";
import { addTokens } from "./aiWallet.repository.js";
import { findPurchaseByPaymentId, insertAiWalletPurchase } from "./aiWalletPurchases.repository.js";
import { invalidateGiniPlanTierCache } from "./planTier.js";
import { buyerNotes, fulfillRazorpayOrder, FulfillmentError, registerFulfiller, requireCatalogAmount, sendFulfillmentError, type Fulfiller } from "../payments/fulfillment.js";
import { priceOrderOrRespond } from "../coupons/coupons.service.js";

// Port of features-incoming/gini/api/razorpay-plan-order.js's PRO_PLANS.
// Amounts are whole units per currency (multiplied by 100 for paise/cents
// only at Razorpay order-creation time, matching the source's
// `amountWhole * 100`).
const PRO_PLANS: Record<
    string,
    { id: string; label: string; billing: string; durationDays: number; amounts: Record<string, number> }
> = {
    pro_monthly: {
        id: "pro_monthly",
        label: "Gini Pro — Monthly",
        billing: "monthly",
        durationDays: 31,
        amounts: { INR: 499, USD: 9, GBP: 7, EUR: 8 },
    },
    pro_yearly: {
        id: "pro_yearly",
        label: "Gini Pro — Yearly",
        billing: "yearly",
        durationDays: 366,
        amounts: { INR: 3999, USD: 79, GBP: 59, EUR: 69 },
    },
};
const SUPPORTED_CURRENCIES = ["INR", "USD", "GBP", "EUR"];
const PRO_INCLUDED_AI_TOKENS = 100_000;

/**
 * Credits the 100,000 AI-token bonus that comes with Gini Pro, once per
 * Razorpay payment (addTokens itself doesn't dedupe, so the purchase row is
 * the guard). Used by the standalone Pro purchase and by bundles that include
 * Gini. Never throws: a failed bonus must not fail the payment.
 */
export async function grantProIncludedTokens(userId: string, paymentId: string, orderId: string): Promise<void> {
    try {
        const { data: existingBonus, error: lookupError } = await findPurchaseByPaymentId(paymentId);
        if (lookupError) console.error("[Gini Pro Plan] bonus lookup failed:", lookupError.message);
        if (!existingBonus) {
            await addTokens(userId, PRO_INCLUDED_AI_TOKENS, "pro_included", 0, paymentId);
            const { error: purchaseError } = await insertAiWalletPurchase({
                user_id: userId,
                package_id: "pro_included",
                tokens: PRO_INCLUDED_AI_TOKENS,
                amount_inr: 0,
                payment_id: paymentId,
                order_id: orderId,
            });
            if (purchaseError) throw purchaseError;
        }
    } catch (err) {
        console.error("[Gini Pro Plan] AI bonus grant failed:", (err as Error)?.message || err);
    }
}

const razorpayConfigured = () => Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);

/* POST /gini/plan/razorpay/order — create a Razorpay order for a Pro plan
 * in the buyer's currency. Port of razorpay-plan-order.js. */
export const createPlanOrder = async (req: Request<Record<string, string>>, res: Response) => {
    try {
        const validation = validateProPlanOrder(req.body);
        if (validation.errors) {
            return res.status(HTTP_STATUS.BAD_REQUEST).json({ error: validation.message, details: validation.errors });
        }
        const plan = PRO_PLANS[validation.data.plan_id];
        if (!plan) {
            return res.status(HTTP_STATUS.BAD_REQUEST).json({ error: "Invalid plan" });
        }
        if (!razorpayConfigured()) {
            return res.status(500).json({ error: "Payment service not configured" });
        }

        let currency = String(validation.data.currency || "INR").toUpperCase();
        if (!SUPPORTED_CURRENCIES.includes(currency)) currency = "INR";
        let amountWhole = plan.amounts[currency];
        if (amountWhole === undefined) {
            currency = "INR";
            amountWhole = plan.amounts.INR;
        }

        const userId = req.user.authId;
        const auth = Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString("base64");

        const priced = await priceOrderOrRespond(req, res, {
            product: "gini_pro_plan",
            amount: Math.round(amountWhole * 100),
            currency,
            notes: { product: "gini_pro_plan", plan_id: plan.id, user_id: String(userId || ""), ...buyerNotes(req.user) },
        });
        if (!priced) return; // invalid code (400 sent) or made free and already granted
        const rpRes = await fetch("https://api.razorpay.com/v1/orders", {
            method: "POST",
            headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
            body: JSON.stringify({
                amount: priced.amount,
                currency,
                receipt: `gini_pro_${String(userId || "").slice(-8)}_${Date.now()}`,
                notes: priced.notes,
            }),
        });
        const order: any = await rpRes.json();
        if (!rpRes.ok) {
            return res.status(rpRes.status).json({ error: order?.error?.description || "Unable to create order" });
        }

        return res.status(HTTP_STATUS.OK).json({
            success: true,
            key_id: process.env.RAZORPAY_KEY_ID,
            order,
            plan: { id: plan.id, label: plan.label, billing: plan.billing, currency, amount: amountWhole },
        });
    } catch (err) {
        console.error("[Gini Pro Plan] order error:", err);
        return res.status(500).json({ error: `Payment error: ${(err as Error)?.message || err}` });
    }
};

/* Grants Gini Pro for a paid order: persists the plan, grants the AI-token
 * bonus, invalidates the plan-tier cache. Port of razorpay-plan-verify.js.
 * Called by modules/payments/fulfillment.ts from both the verify endpoint
 * below and the Razorpay webhook — the plan comes from the order's notes,
 * never from the request body. */
export const fulfillGiniProPlan: Fulfiller = async ({ order, payment, notes, user, extras }) => {
    const plan = PRO_PLANS[notes.plan_id];
    if (!plan) throw new FulfillmentError(`Unknown Gini plan "${notes.plan_id}"`, "invalid_order");
    const currency = String(order.currency || "INR").toUpperCase();
    requireCatalogAmount(order, plan.amounts[currency] === undefined ? undefined : Math.round(plan.amounts[currency] * 100));

    const userId = user.authId;
    if (!userId) throw new FulfillmentError("Buyer has no auth id", "no_buyer");

    const now = new Date();
    const { data: existingPlan } = await getProPlanByUser(userId);
    const validUntil = stackValidUntil({ existingValidUntil: existingPlan?.valid_until as string, existingPaymentId: existingPlan?.payment_id as string, paymentId: payment.id, extend: addDays(plan.durationDays), now });

    // Server-side, service-role write. This is the ONLY place Pro is granted.
    const { error } = await upsertProPlan({
        user_id: userId,
        plan_id: plan.id,
        billing: plan.billing,
        currency,
        region: String(notes.region || extras.region || "").toUpperCase() || null,
        activated_at: now.toISOString(),
        valid_until: validUntil.toISOString(),
        payment_id: payment.id,
        order_id: order.id,
        user_email: String(user.email || "").slice(0, 254),
        updated_at: now.toISOString(),
    });
    if (error) throw error;

    await grantProIncludedTokens(userId, payment.id, order.id);

    // Fresh tier takes effect immediately for chat depth/response length.
    invalidateGiniPlanTierCache(userId);

    return { plan, payment_id: payment.id, order_id: order.id, valid_until: validUntil.toISOString(), cloud_saved: true };
};
registerFulfiller("gini_pro_plan", fulfillGiniProPlan);

/* POST /gini/plan/razorpay/verify — HMAC-verify, then grant via the shared
 * fulfilment path (idempotent with the Razorpay webhook). */
export const verifyPlanPurchase = async (req: Request<Record<string, string>>, res: Response) => {
    try {
        const validation = validateProPlanVerify(req.body);
        if (validation.errors) {
            return res.status(HTTP_STATUS.BAD_REQUEST).json({ error: validation.message, details: validation.errors });
        }
        const { region, razorpay_order_id, razorpay_payment_id, razorpay_signature } = validation.data;

        if (!process.env.RAZORPAY_KEY_SECRET) {
            return res.status(500).json({ error: "Payment service not configured" });
        }

        if (!verifyRazorpaySignature(razorpay_order_id, razorpay_payment_id, razorpay_signature)) {
            return res.status(HTTP_STATUS.BAD_REQUEST).json({ error: "Payment signature verification failed" });
        }

        const { result } = await fulfillRazorpayOrder({
            orderId: razorpay_order_id,
            paymentId: razorpay_payment_id,
            source: "verify",
            expectedProducts: ["gini_pro_plan"],
            requestUser: req.user,
            extras: { region },
        });
        return res.status(HTTP_STATUS.OK).json({ success: true, ...result });
    } catch (err) {
        if (sendFulfillmentError(res, err, "Gini Pro Plan")) return;
        console.error("[Gini Pro Plan] verify error:", err);
        return res.status(500).json({ error: "Payment verification failed" });
    }
};

/* GET /gini/plan — authoritative current plan for the user, reading
 * `gini_pro_plans` directly. */
export const getPlan = async (req: Request<Record<string, string>>, res: Response) => {
    const userId = req.user.authId;
    try {
        const { data, error } = await getProPlanByUser(userId);
        if (error) throw error;
        if (!data) {
            return res.status(HTTP_STATUS.OK).json({ user_id: userId, plan: null, is_pro: false });
        }
        const validUntil = data.valid_until ? new Date(data.valid_until as string) : null;
        const isPro = Boolean(validUntil && validUntil.getTime() > Date.now());
        return res.status(HTTP_STATUS.OK).json({
            user_id: userId,
            plan: {
                plan_id: data.plan_id,
                billing: data.billing,
                currency: data.currency,
                region: data.region,
                activated_at: data.activated_at,
                valid_until: data.valid_until,
                payment_id: data.payment_id,
            },
            is_pro: isPro,
        });
    } catch (err) {
        console.error("[Gini Pro Plan] plan read failed:", (err as Error)?.message || err);
        return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({ error: `Error fetching plan: ${(err as Error)?.message || err}` });
    }
};
