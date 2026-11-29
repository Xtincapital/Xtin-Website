/**
 * Local-dev safety net for payments.
 *
 * The local `.env` can end up holding LIVE Razorpay keys (copied from Render).
 * A checkout clicked while testing on a laptop would then charge a real card.
 *
 * Outside production, live keys (`rzp_live_…`) are swapped for a dummy TEST
 * key pair, so every order request fails at Razorpay and nothing can be
 * charged. The keys are swapped rather than removed on purpose: with no keys
 * at all, the "dev activate" shortcuts turn on and would grant free plans in
 * the (shared, live) database.
 *
 * Production (NODE_ENV=production, set in render.yaml) is never touched.
 * To deliberately use live keys locally, set ALLOW_LIVE_PAYMENTS_IN_DEV=true.
 */
export const DISABLED_KEY_ID = "rzp_test_live_keys_disabled_in_dev";

export function guardLiveRazorpayKeysInDev(env: NodeJS.ProcessEnv = process.env): boolean {
    if (env.NODE_ENV === "production") return false;
    if (env.ALLOW_LIVE_PAYMENTS_IN_DEV === "true") return false;
    if (!env.RAZORPAY_KEY_ID?.startsWith("rzp_live_")) return false;

    env.RAZORPAY_KEY_ID = DISABLED_KEY_ID;
    env.RAZORPAY_KEY_SECRET = "disabled";
    console.warn(
        "[Payments] LIVE Razorpay keys found outside production — replaced with a dummy test key, " +
            "so checkouts fail instead of charging real cards. Put rzp_test_ keys in .env to test payments " +
            "(or set ALLOW_LIVE_PAYMENTS_IN_DEV=true to override).",
    );
    return true;
}
