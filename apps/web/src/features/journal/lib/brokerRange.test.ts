import { describe, it, expect } from "vitest";
import { indiaToday, resolveRange } from "./brokerRange";

const TODAY = "2026-12-07";

describe("resolveRange", () => {
  it("turns presets into dates ending today", () => {
    expect(resolveRange({ preset: "today", from: "", to: "" }, TODAY)).toEqual({ range: { from: TODAY, to: TODAY } });
    expect(resolveRange({ preset: "7", from: "", to: "" }, TODAY)).toEqual({ range: { from: "2026-12-01", to: TODAY } });
    expect(resolveRange({ preset: "365", from: "", to: "" }, TODAY)).toEqual({ range: { from: "2025-12-08", to: TODAY } });
  });

  it("checks picked dates", () => {
    expect(resolveRange({ preset: "custom", from: "2026-11-01", to: "2026-11-30" }, TODAY)).toEqual({ range: { from: "2026-11-01", to: "2026-11-30" } });
    expect(resolveRange({ preset: "custom", from: "", to: TODAY }, TODAY).error).toMatch(/both dates/);
    expect(resolveRange({ preset: "custom", from: "2026-12-05", to: "2026-12-01" }, TODAY).error).toMatch(/after the end/);
    expect(resolveRange({ preset: "custom", from: "2026-12-01", to: "2026-12-08" }, TODAY).error).toMatch(/after today/);
    expect(resolveRange({ preset: "custom", from: "2025-12-06", to: TODAY }, TODAY).error).toMatch(/a year/);
  });
});

describe("indiaToday", () => {
  it("uses India's date, not the browser's", () => {
    expect(indiaToday(new Date("2026-12-06T20:00:00Z"))).toBe("2026-12-07");
  });
});
