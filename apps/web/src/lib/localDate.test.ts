import { describe, it, expect } from "vitest";
import { localDateDaysAgo, localDateString, parseLocalDate } from "./localDate";

describe("localDate", () => {
  it("formats the local calendar date, not the UTC one", () => {
    // 00:30 local time on 7 Dec is still 6 Dec in UTC for zones east of UTC.
    expect(localDateString(new Date(2026, 11, 7, 0, 30))).toBe("2026-12-07");
    expect(localDateString(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
  });

  it("reads YYYY-MM-DD as a local date and round-trips", () => {
    const d = parseLocalDate("2026-03-01");
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()]).toEqual([2026, 2, 1, 0]);
    expect(localDateString(parseLocalDate("2026-12-31"))).toBe("2026-12-31");
  });

  it("counts days back across month and year ends", () => {
    expect(localDateDaysAgo(1, new Date(2026, 0, 1, 1, 0))).toBe("2025-12-31");
    expect(localDateDaysAgo(30, new Date(2026, 2, 15))).toBe("2026-02-13");
  });
});
