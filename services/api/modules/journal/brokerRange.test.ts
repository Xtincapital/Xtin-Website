import { describe, it, expect } from "vitest";
import { addDays, daysBetween, readRange } from "./brokerSync.js";

const TODAY = "2026-12-07";

describe("readRange", () => {
    it("defaults to today, and a lone date to that one day", () => {
        expect(readRange({}, TODAY)).toEqual({ range: { from: TODAY, to: TODAY } });
        expect(readRange(undefined, TODAY)).toEqual({ range: { from: TODAY, to: TODAY } });
        expect(readRange({ from: "2026-12-01" }, TODAY)).toEqual({ range: { from: "2026-12-01", to: TODAY } });
        expect(readRange({ to: "2026-12-03" }, TODAY)).toEqual({ range: { from: "2026-12-03", to: "2026-12-03" } });
    });

    it("refuses bad dates, backwards ranges, the future and over a year", () => {
        expect(readRange({ from: "07-12-2026" }, TODAY).error).toMatch(/YYYY-MM-DD/);
        expect(readRange({ from: "2026-02-30" }, TODAY).error).toMatch(/YYYY-MM-DD/);
        expect(readRange({ from: "2026-12-05", to: "2026-12-01" }, TODAY).error).toMatch(/after the end/);
        expect(readRange({ to: "2026-12-08" }, TODAY).error).toMatch(/after today/);
        expect(readRange({ from: "2025-12-06", to: TODAY }, TODAY).error).toMatch(/at most 366/);
        expect(readRange({ from: "2025-12-07", to: TODAY }, TODAY).range).toBeDefined();
    });
});

describe("date helpers", () => {
    it("adds days and counts them across months", () => {
        expect(addDays("2026-12-01", -1)).toBe("2026-11-30");
        expect(daysBetween("2026-11-30", "2026-12-07")).toBe(7);
    });
});
