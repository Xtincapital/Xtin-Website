import { describe, expect, it, vi } from "vitest";
import { DISABLED_KEY_ID, guardLiveRazorpayKeysInDev } from "./liveKeyGuard.js";

const env = (over: Record<string, string>) => ({ ...over }) as NodeJS.ProcessEnv;

describe("guardLiveRazorpayKeysInDev", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    it("swaps live keys for a dummy test key in development", () => {
        const e = env({ NODE_ENV: "development", RAZORPAY_KEY_ID: "rzp_live_abc", RAZORPAY_KEY_SECRET: "s" });
        expect(guardLiveRazorpayKeysInDev(e)).toBe(true);
        expect(e.RAZORPAY_KEY_ID).toBe(DISABLED_KEY_ID);
        expect(e.RAZORPAY_KEY_SECRET).toBe("disabled");
    });

    it("also guards when NODE_ENV is unset", () => {
        const e = env({ RAZORPAY_KEY_ID: "rzp_live_abc", RAZORPAY_KEY_SECRET: "s" });
        expect(guardLiveRazorpayKeysInDev(e)).toBe(true);
    });

    it("never touches production", () => {
        const e = env({ NODE_ENV: "production", RAZORPAY_KEY_ID: "rzp_live_abc", RAZORPAY_KEY_SECRET: "s" });
        expect(guardLiveRazorpayKeysInDev(e)).toBe(false);
        expect(e.RAZORPAY_KEY_ID).toBe("rzp_live_abc");
    });

    it("leaves test keys alone", () => {
        const e = env({ NODE_ENV: "development", RAZORPAY_KEY_ID: "rzp_test_abc", RAZORPAY_KEY_SECRET: "s" });
        expect(guardLiveRazorpayKeysInDev(e)).toBe(false);
        expect(e.RAZORPAY_KEY_ID).toBe("rzp_test_abc");
    });

    it("can be overridden explicitly", () => {
        const e = env({ NODE_ENV: "development", ALLOW_LIVE_PAYMENTS_IN_DEV: "true", RAZORPAY_KEY_ID: "rzp_live_abc", RAZORPAY_KEY_SECRET: "s" });
        expect(guardLiveRazorpayKeysInDev(e)).toBe(false);
        expect(e.RAZORPAY_KEY_ID).toBe("rzp_live_abc");
    });
});
