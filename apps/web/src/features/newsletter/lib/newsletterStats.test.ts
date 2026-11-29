import { describe, expect, it } from "vitest";
import { countStories, readMinutes } from "./newsletterStats";

describe("countStories", () => {
  it("counts filled heading_N_subheading_M stories", () => {
    expect(
      countStories({
        heading_1: "What Moved Today",
        heading_1_subheading_1: "A",
        heading_1_subheading_1_content: "body",
        heading_1_subheading_2: "B",
        heading_2_subheading_1: "C",
        heading_2_subheading_2: "",
        heading_2_subheading_3: null,
      }),
    ).toBe(3);
  });

  it("falls back to the legacy news_items array", () => {
    expect(countStories({ news_items: [1, 2, 3, 4] })).toBe(4);
  });

  it("is 0 for nothing", () => {
    expect(countStories(null)).toBe(0);
    expect(countStories({})).toBe(0);
  });
});

describe("readMinutes", () => {
  it("is at least one minute and grows with length", () => {
    expect(readMinutes({})).toBe(1);
    const long = { heading_1_subheading_1_content: Array(1150).fill("word").join(" ") };
    expect(readMinutes(long)).toBe(5);
  });
});

describe("decodeNewsletter", async () => {
  const { decodeNewsletter } = await import("./newsletterStats");
  it("decodes string fields and leaves others alone", () => {
    expect(decodeNewsletter({ a: "Iran&apos;s &amp; Trump&#x2019;s", n: 3, b: null })).toEqual({ a: "Iran's & Trump’s", n: 3, b: null });
    expect(decodeNewsletter(null)).toBe(null);
  });
});
