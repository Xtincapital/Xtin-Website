import { describe, expect, it } from "vitest";
import { lookup } from "./lookup.js";

const PLANS = { pro_monthly: { amount: 99 }, pro_yearly: { amount: 999 } };

describe("lookup", () => {
    it("finds own keys", () => {
        expect(lookup(PLANS, "pro_yearly")).toEqual({ amount: 999 });
    });

    it("returns undefined for unknown, non-string and inherited keys", () => {
        expect(lookup(PLANS, "nope")).toBeUndefined();
        expect(lookup(PLANS, 42)).toBeUndefined();
        expect(lookup(PLANS, undefined)).toBeUndefined();
        expect(lookup(PLANS, "constructor")).toBeUndefined();
        expect(lookup(PLANS, "__proto__")).toBeUndefined();
        expect(lookup(PLANS, "toString")).toBeUndefined();
    });
});
