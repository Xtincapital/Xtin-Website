import { describe, expect, it } from "vitest";
import { MIN_READ_MS, reachedEnd } from "./lessonCompletion";

const base = { elapsedMs: MIN_READ_MS + 1, scrollY: 0, viewportHeight: 800, documentHeight: 5000, footerTop: 4200 };

describe("reachedEnd", () => {
  it("is false right after opening, even at the end", () => {
    expect(reachedEnd({ ...base, elapsedMs: 1000, footerTop: 300 })).toBe(false);
  });

  it("is false at the top of a long lesson", () => {
    expect(reachedEnd(base)).toBe(false);
  });

  it("is true once the footer scrolls into view after the minimum time", () => {
    expect(reachedEnd({ ...base, scrollY: 3500, footerTop: 700 })).toBe(true);
  });

  it("counts a short lesson whose footer is already on screen", () => {
    expect(reachedEnd({ ...base, documentHeight: 900, footerTop: 600 })).toBe(true);
  });

  it("uses 90% of the page when there is no footer", () => {
    expect(reachedEnd({ ...base, footerTop: null, scrollY: 3000 })).toBe(false);
    expect(reachedEnd({ ...base, footerTop: null, scrollY: 3700 })).toBe(true);
  });
});
