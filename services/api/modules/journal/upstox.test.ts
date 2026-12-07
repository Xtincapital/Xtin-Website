import { describe, it, expect, vi } from "vitest";
import { UpstoxError, fetchUpstoxFills, historyToBrokerFill, pairUpstoxFills, toBrokerFill, upstoxApp, upstoxFillTime, upstoxLoginUrl, type UpstoxFill, type UpstoxHistoryFill } from "./upstox.js";
import { validateUpstoxSync } from "./upstox.controller.js";

const DAY = "2026-12-07";
const TODAY = { from: DAY, to: DAY };

function past(over: Partial<UpstoxHistoryFill>): UpstoxHistoryFill {
    return {
        exchange: "NSE",
        segment: "EQ",
        option_type: "",
        quantity: 10,
        price: 1250,
        trade_id: "h1",
        trade_date: "2026-12-03",
        transaction_type: "BUY",
        scrip_name: "RELIANCE",
        symbol: "RELIANCE",
        strike_price: "0.0",
        expiry: "",
        ...over,
    };
}

function fill(over: Partial<UpstoxFill>): UpstoxFill {
    return {
        trade_id: "t1",
        order_id: "o1",
        exchange: "NSE",
        instrument_token: "NSE_EQ|INE002A01018",
        trading_symbol: "RELIANCE",
        product: "I",
        transaction_type: "BUY",
        quantity: 10,
        average_price: 1250,
        exchange_timestamp: `${DAY} 09:20:00`,
        order_timestamp: `${DAY} 09:19:58`,
        ...over,
    };
}

describe("upstoxFillTime", () => {
    it("uses the exchange time", () => {
        expect(upstoxFillTime({ exchange_timestamp: "07-Dec-2026 10:15:30", order_timestamp: "07-Dec-2026 10:15:29" })).toBe("10:15:30");
    });

    it("corrects an exchange time sent 5½ hours late", () => {
        expect(upstoxFillTime({ exchange_timestamp: `${DAY} 17:18:59`, order_timestamp: `${DAY} 11:48:58` })).toBe("11:48:59");
    });

    it("falls back to the order time", () => {
        expect(upstoxFillTime({ exchange_timestamp: null, order_timestamp: `${DAY} 13:00:00` })).toBe("13:00:00");
    });
});

describe("toBrokerFill", () => {
    it("reads cash equity and intraday", () => {
        expect(toBrokerFill(fill({}))).toMatchObject({ market: "Equity", asset: "RELIANCE", contract: null, type: "Intraday", side: "buy", time: "09:20:00" });
        expect(toBrokerFill(fill({ product: "D", trading_symbol: "SBIN-EQ" }))).toMatchObject({ asset: "SBIN", type: null });
    });

    it("reads compact and spaced option symbols", () => {
        expect(toBrokerFill(fill({ exchange: "NFO", instrument_token: "NSE_FO|43919", trading_symbol: "NIFTY26DEC24500CE", product: "D" }))).toMatchObject({
            market: "Options",
            strike_price: 24500,
            option_type: "call",
            contract: "NIFTY26DEC24500CE",
        });
        expect(toBrokerFill(fill({ exchange: "NSE", instrument_token: "NSE_FO|50123", trading_symbol: "BANKNIFTY 52000 PE 30 DEC 26" }))).toMatchObject({
            market: "Options",
            strike_price: 52000,
            option_type: "put",
        });
    });

    it("reads futures and commodities", () => {
        expect(toBrokerFill(fill({ exchange: "NFO", instrument_token: "NSE_FO|1", trading_symbol: "RELIANCE26DECFUT" }))).toMatchObject({ market: "Futures" });
        expect(toBrokerFill(fill({ exchange: "MCX", instrument_token: "MCX_FO|2", trading_symbol: "GOLDM26DECFUT" }))).toMatchObject({ market: "Commodities" });
    });
});

describe("pairUpstoxFills", () => {
    it("pairs a day's trades and tags them upstox", () => {
        const { trades, open } = pairUpstoxFills(
            {
                day: [
                    fill({ trade_id: "1", transaction_type: "SELL", average_price: 1260, quantity: 10 }),
                    fill({ trade_id: "2", transaction_type: "BUY", average_price: 1250, quantity: 10, exchange_timestamp: `${DAY} 11:00:00`, order_timestamp: `${DAY} 11:00:00` }),
                    fill({ trade_id: "3", trading_symbol: "TCS", product: "D", quantity: 2 }),
                ],
                history: [],
            },
            TODAY,
        );
        expect(trades).toHaveLength(1);
        expect(trades[0]).toMatchObject({ date: DAY, exit_date: DAY, asset: "RELIANCE", buy_sell: "sell", entry_price: 1260, exit_price: 1250, pnl: 100, tags: ["upstox"] });
        expect(open).toEqual([{ asset: "TCS", side: "long", quantity: 2 }]);
    });

    it("pairs past days, across days and into today", () => {
        const { trades, open } = pairUpstoxFills(
            {
                day: [fill({ trade_id: "9", trading_symbol: "INFY", transaction_type: "SELL", quantity: 5, average_price: 1800 })],
                history: [
                    past({ trade_id: "101", trade_date: "2026-12-03" }),
                    past({ trade_id: "102", trade_date: "2026-12-04", transaction_type: "SELL", price: 1290 }),
                    past({ trade_id: "103", trade_date: "2026-12-04", symbol: "INFY", scrip_name: "INFY", quantity: 5, price: 1750 }),
                    past({ trade_id: "104", trade_date: "2026-12-05", segment: "MF", symbol: "", scrip_name: "SOME FUND" }),
                ],
            },
            { from: "2026-12-01", to: DAY },
        );
        expect(trades.map((t) => [t.asset, t.date, t.exit_date, t.pnl])).toEqual([
            ["RELIANCE", "2026-12-03", "2026-12-04", 400],
            ["INFY", "2026-12-04", DAY, 250],
        ]);
        expect(open).toEqual([]);
    });
});

describe("historyToBrokerFill", () => {
    it("builds option and future contracts from the report's fields", () => {
        expect(historyToBrokerFill(past({ exchange: "NFO", segment: "FO", symbol: "NIFTY", option_type: "PE", strike_price: "24500.0", expiry: "2026-12-29" }))).toMatchObject({
            market: "Options",
            asset: "NIFTY 2026-12-29 24500 PE",
            strike_price: 24500,
            option_type: "put",
            time: "",
            date: "2026-12-03",
        });
        expect(historyToBrokerFill(past({ exchange: "NFO", segment: "FO", symbol: "NIFTY", expiry: "2026-12-29" }))).toMatchObject({ market: "Futures", contract: "NIFTY 2026-12-29 FUT" });
        expect(historyToBrokerFill(past({ exchange: "MCX", segment: "COM", symbol: "", scrip_name: "GOLDM", expiry: "2027-01-05" }))).toMatchObject({ market: "Commodities" });
    });
});

describe("upstoxApp", () => {
    it("needs the key, secret and redirect URL", () => {
        expect(upstoxApp({ UPSTOX_API_KEY: "k", UPSTOX_API_SECRET: "s" } as NodeJS.ProcessEnv)).toBeNull();
        expect(upstoxApp({ UPSTOX_API_KEY: "k", UPSTOX_API_SECRET: "s", UPSTOX_REDIRECT_URI: "http://localhost:5173/journal/trades" } as NodeJS.ProcessEnv)).toEqual({
            apiKey: "k",
            apiSecret: "s",
            redirectUri: "http://localhost:5173/journal/trades",
        });
    });

    it("builds Upstox's login URL with the key, redirect URL and state", () => {
        const url = new URL(upstoxLoginUrl({ apiKey: "abc", apiSecret: "s", redirectUri: "http://localhost:5173/journal/trades" }));
        expect(url.origin + url.pathname).toBe("https://api.upstox.com/v2/login/authorization/dialog");
        expect(Object.fromEntries(url.searchParams)).toEqual({
            response_type: "code",
            client_id: "abc",
            redirect_uri: "http://localhost:5173/journal/trades",
            state: "upstox",
        });
    });
});

describe("fetchUpstoxFills", () => {
    const app = { apiKey: "key1", apiSecret: "secret1", redirectUri: "http://localhost:5173/journal/trades" };
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

    it("exchanges the code, reads trades with the token, then logs out", async () => {
        const fetchMock = vi.fn(async (url: string | URL | Request) => {
            const u = String(url);
            if (u.endsWith("/authorization/token")) return json({ access_token: "at1", user_id: "U1" });
            if (u.endsWith("/get-trades-for-day")) return json({ status: "success", data: [fill({})] });
            return json({ status: "success", data: true });
        });
        expect((await fetchUpstoxFills(app, "code1", TODAY, DAY, fetchMock as unknown as typeof fetch)).day).toHaveLength(1);

        const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
        expect(Object.fromEntries(new URLSearchParams(String(calls[0][1].body)))).toEqual({
            code: "code1",
            client_id: "key1",
            client_secret: "secret1",
            redirect_uri: "http://localhost:5173/journal/trades",
            grant_type: "authorization_code",
        });
        expect((calls[1][1].headers as Record<string, string>).Authorization).toBe("Bearer at1");
        expect(calls[2][0]).toMatch(/\/v2\/logout$/);
        expect(calls[2][1].method).toBe("DELETE");
    });

    it("reads past days page by page from the history report, up to yesterday", async () => {
        const fetchMock = vi.fn(async (url: string | URL | Request) => {
            const u = String(url);
            if (u.endsWith("/authorization/token")) return json({ access_token: "at1" });
            if (u.includes("/historical-trades")) {
                const page = Number(new URL(u).searchParams.get("page_number"));
                return json({ status: "success", data: [past({ trade_id: `p${page}` })], meta_data: { page: { page_number: page, total_pages: 2 } } });
            }
            return json({ status: "success", data: [] });
        });
        const books = await fetchUpstoxFills(app, "c", { from: "2026-11-01", to: DAY }, DAY, fetchMock as unknown as typeof fetch);
        expect(books.history.map((h) => h.trade_id)).toEqual(["p1", "p2"]);
        const urls = (fetchMock.mock.calls as unknown as Array<[string]>).map(([u]) => u);
        expect(urls.filter((u) => u.includes("get-trades-for-day"))).toHaveLength(1);
        const first = new URL(urls.find((u) => u.includes("historical-trades"))!);
        expect(Object.fromEntries(first.searchParams)).toEqual({ start_date: "2026-11-01", end_date: "2026-12-06", page_number: "1", page_size: "1000" });
    });

    it("skips today's book for a range in the past", async () => {
        const fetchMock = vi.fn(async (url: string | URL | Request) =>
            String(url).endsWith("/authorization/token") ? json({ access_token: "a" }) : json({ status: "success", data: [], meta_data: { page: { total_pages: 1 } } }),
        );
        await fetchUpstoxFills(app, "c", { from: "2026-11-01", to: "2026-11-30" }, DAY, fetchMock as unknown as typeof fetch);
        const urls = (fetchMock.mock.calls as unknown as Array<[string]>).map(([u]) => u);
        expect(urls.some((u) => u.includes("get-trades-for-day"))).toBe(false);
        expect(urls.find((u) => u.includes("historical-trades"))).toContain("end_date=2026-11-30");
    });

    it("passes on Upstox's reason when the code is refused", async () => {
        const fetchMock = vi.fn(async () => json({ status: "error", errors: [{ errorCode: "UDAPI100057", message: "Invalid Auth code" }] }, 401));
        const err = await fetchUpstoxFills(app, "used", TODAY, DAY, fetchMock as unknown as typeof fetch).catch((e) => e);
        expect(err).toBeInstanceOf(UpstoxError);
        expect(err).toMatchObject({ message: "Invalid Auth code", code: "UDAPI100057", loginFailed: true });
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
});

describe("validateUpstoxSync", () => {
    it("needs a code", () => {
        expect(validateUpstoxSync({}).errors).toBeDefined();
        expect(validateUpstoxSync({ code: "abc" }).errors).toBeUndefined();
    });
});
