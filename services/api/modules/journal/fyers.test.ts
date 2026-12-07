import { createHash } from "node:crypto";
import { describe, it, expect, vi } from "vitest";
import { FyersError, fetchFyersFills, fyersApp, fyersFillDate, fyersFillTime, fyersLoginUrl, pairFyersFills, toBrokerFill, type FyersFill } from "./fyers.js";
import { validateFyersSync } from "./fyers.controller.js";

const DAY = "2026-12-07";
const TODAY = { from: DAY, to: DAY };
const app = { appId: "ABCD1234-100", secretKey: "sec1", redirectUri: "http://localhost:5173/journal/trades" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function fill(over: Partial<FyersFill>): FyersFill {
    return {
        symbol: "NSE:RELIANCE-EQ",
        side: 1,
        exchange: 10,
        segment: 10,
        productType: "INTRADAY",
        tradedQty: 10,
        tradePrice: 1250,
        orderDateTime: "07-Dec-2026 09:20:00",
        tradeNumber: "t1",
        ...over,
    };
}

describe("fyersFillTime", () => {
    it("reads the date-time string and epoch seconds as India time", () => {
        expect(fyersFillTime("07-Dec-2026 10:15:30")).toBe("10:15:30");
        expect(fyersFillTime(Date.UTC(2026, 11, 7, 4, 45, 30) / 1000)).toBe("10:15:30");
    });
});

describe("toBrokerFill", () => {
    it("reads cash equity, intraday and side", () => {
        expect(toBrokerFill(fill({}))).toMatchObject({ market: "Equity", asset: "RELIANCE", contract: null, type: "Intraday", side: "buy", time: "09:20:00" });
        expect(toBrokerFill(fill({ side: -1, productType: "CNC", exchange: 12, symbol: "BSE:SBIN-A" }))).toMatchObject({ side: "sell", type: null });
    });

    it("reads monthly and weekly options", () => {
        expect(toBrokerFill(fill({ symbol: "NSE:NIFTY26DEC24500CE", segment: 11, productType: "MARGIN" }))).toMatchObject({
            market: "Options",
            strike_price: 24500,
            option_type: "call",
            contract: "NIFTY26DEC24500CE",
        });
        expect(toBrokerFill(fill({ symbol: "NSE:BANKNIFTY26D0952000PE", segment: 11 }))).toMatchObject({ strike_price: 52000, option_type: "put" });
    });

    it("reads futures, commodities and currency", () => {
        expect(toBrokerFill(fill({ symbol: "NSE:RELIANCE26DECFUT", segment: 11 }))).toMatchObject({ market: "Futures" });
        expect(toBrokerFill(fill({ symbol: "MCX:GOLDM26DECFUT", exchange: 11, segment: 20 }))).toMatchObject({ market: "Commodities" });
        expect(toBrokerFill(fill({ symbol: "NSE:USDINR26DECFUT", segment: 12 }))).toMatchObject({ market: "Forex" });
    });

    it("reads the snake_case field names in Fyers' docs", () => {
        const row = { symbol: "NSE:TCS-EQ", side: 1, product_type: "INTRADAY", traded_qty: 3, trade_price: 3990, orderDateTime: "07-Dec-2026 11:00:00" };
        expect(toBrokerFill(row)).toMatchObject({ quantity: 3, price: 3990, type: "Intraday" });
    });
});

describe("pairFyersFills", () => {
    it("pairs a day's trades and tags them fyers", () => {
        const { trades, open } = pairFyersFills(
            [
                fill({ tradeNumber: "1", side: -1, tradePrice: 1260 }),
                fill({ tradeNumber: "2", side: 1, tradePrice: 1250, orderDateTime: "07-Dec-2026 11:00:00" }),
                fill({ tradeNumber: "3", symbol: "NSE:TCS-EQ", productType: "CNC", tradedQty: 2 }),
            ],
            TODAY,
        );
        expect(trades).toHaveLength(1);
        expect(trades[0]).toMatchObject({ asset: "RELIANCE", buy_sell: "sell", entry_price: 1260, exit_price: 1250, pnl: 100, tags: ["fyers"] });
        expect(open).toEqual([{ asset: "TCS", side: "long", quantity: 2 }]);
    });
});

describe("pairFyersFills over several days", () => {
    it("pairs a past buy with today's sell even when the product names differ", () => {
        const { trades, open } = pairFyersFills(
            [
                fill({ tradeNumber: "1", productType: "Overnight", orderDateTime: "02-Dec-2026 10:00:00" }),
                fill({ tradeNumber: "2", productType: "CNC", side: -1, tradePrice: 1300, orderDateTime: "07-Dec-2026 11:00:00" }),
            ],
            { from: "2026-12-01", to: DAY },
        );
        expect(trades).toHaveLength(1);
        expect(trades[0]).toMatchObject({ date: "2026-12-02", exit_date: DAY, entry_time: "10:00:00", pnl: 500 });
        expect(open).toEqual([]);
    });
});

describe("fyersFillDate", () => {
    it("reads the date from text or epoch seconds, in India time", () => {
        expect(fyersFillDate("13-Jun-2025 20:05:38")).toBe("2025-06-13");
        expect(fyersFillDate("3-Dec-2026 09:15:00")).toBe("2026-12-03");
        expect(fyersFillDate(Date.parse("2026-12-06T20:00:00Z") / 1000)).toBe("2026-12-07");
        expect(fyersFillDate(undefined)).toBeNull();
    });
});

describe("fyersApp", () => {
    it("needs the app ID, secret and redirect URL", () => {
        expect(fyersApp({ FYERS_APP_ID: "A-100", FYERS_SECRET_KEY: "s" } as NodeJS.ProcessEnv)).toBeNull();
        expect(fyersApp({ FYERS_APP_ID: "A-100", FYERS_SECRET_KEY: "s", FYERS_REDIRECT_URI: "http://x/journal/trades" } as NodeJS.ProcessEnv)).toEqual({
            appId: "A-100",
            secretKey: "s",
            redirectUri: "http://x/journal/trades",
        });
    });

    it("builds Fyers' login URL with the app ID, redirect URL and state", () => {
        const url = new URL(fyersLoginUrl(app));
        expect(url.origin + url.pathname).toBe("https://api-t1.fyers.in/api/v3/generate-authcode");
        expect(Object.fromEntries(url.searchParams)).toEqual({
            client_id: "ABCD1234-100",
            redirect_uri: "http://localhost:5173/journal/trades",
            response_type: "code",
            state: "fyers",
        });
    });
});

describe("fetchFyersFills", () => {
    it("validates the auth code with the hashed secret, reads trades, then logs out", async () => {
        const fetchMock = vi.fn(async (url: string | URL | Request) => {
            const u = String(url);
            if (u.endsWith("/validate-authcode")) return json({ s: "ok", code: 200, access_token: "at1" });
            if (u.endsWith("/tradebook")) return json({ s: "ok", code: 200, tradeBook: [fill({})] });
            return json({ s: "ok", code: 200, message: "you are successfully logged out" });
        });
        expect(await fetchFyersFills(app, "ac1", TODAY, DAY, fetchMock as unknown as typeof fetch)).toHaveLength(1);

        const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
        expect(JSON.parse(String(calls[0][1].body))).toEqual({
            grant_type: "authorization_code",
            appIdHash: createHash("sha256").update("ABCD1234-100:sec1").digest("hex"),
            code: "ac1",
        });
        expect((calls[1][1].headers as Record<string, string>).Authorization).toBe("ABCD1234-100:at1");
        expect(calls[2][0]).toMatch(/\/api\/v3\/logout$/);
        expect(calls[2][1].method).toBe("POST");
    });

    it("reads past days from the trade history page by page, then today's book", async () => {
        const fetchMock = vi.fn(async (url: string | URL | Request) => {
            const u = String(url);
            if (u.endsWith("/validate-authcode")) return json({ s: "ok", access_token: "at1" });
            if (u.endsWith("/tradebook")) return json({ s: "ok", tradeBook: [fill({ tradeNumber: "today" })] });
            if (u.includes("/trade-history")) {
                const page = Number(new URL(u).searchParams.get("page_no"));
                const rows = page === 1 ? Array.from({ length: 100 }, (_, i) => fill({ tradeNumber: `a${i}` })) : [fill({ tradeNumber: "b0" })];
                return json({ s: "ok", data: rows });
            }
            return json({ s: "ok" });
        });
        const fills = await fetchFyersFills(app, "ac", { from: "2026-11-01", to: DAY }, DAY, fetchMock as unknown as typeof fetch);
        expect(fills).toHaveLength(102);
        const urls = (fetchMock.mock.calls as unknown as Array<[string]>).map(([u]) => u);
        const history = urls.filter((u) => u.includes("/trade-history")).map((u) => Object.fromEntries(new URL(u).searchParams));
        expect(history).toEqual([
            { from_date: "2026-11-01", to_date: "2026-12-06", page_no: "1", page_size: "100" },
            { from_date: "2026-11-01", to_date: "2026-12-06", page_no: "2", page_size: "100" },
        ]);
        expect(urls.at(-1)).toMatch(/\/logout$/);
    });

    it("passes on Fyers' reason when the code is refused", async () => {
        const fetchMock = vi.fn(async () => json({ s: "error", code: -413, message: "Invalid auth code" }, 400));
        const err = await fetchFyersFills(app, "used", TODAY, DAY, fetchMock as unknown as typeof fetch).catch((e) => e);
        expect(err).toBeInstanceOf(FyersError);
        expect(err).toMatchObject({ message: "Invalid auth code", code: -413, loginFailed: true });
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
});

describe("validateFyersSync", () => {
    it("needs an auth code", () => {
        expect(validateFyersSync({}).errors).toBeDefined();
        expect(validateFyersSync({ auth_code: "abc" }).errors).toBeUndefined();
    });
});
