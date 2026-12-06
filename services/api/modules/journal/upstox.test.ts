import { describe, it, expect, vi } from "vitest";
import { UpstoxError, fetchTodaysUpstoxFills, pairUpstoxFills, toBrokerFill, upstoxApp, upstoxFillTime, upstoxLoginUrl, type UpstoxFill } from "./upstox.js";
import { validateUpstoxSync } from "./upstox.controller.js";

const DAY = "2026-12-07";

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
            [
                fill({ trade_id: "1", transaction_type: "SELL", average_price: 1260, quantity: 10 }),
                fill({ trade_id: "2", transaction_type: "BUY", average_price: 1250, quantity: 10, exchange_timestamp: `${DAY} 11:00:00`, order_timestamp: `${DAY} 11:00:00` }),
                fill({ trade_id: "3", trading_symbol: "TCS", product: "D", quantity: 2 }),
            ],
            DAY,
        );
        expect(trades).toHaveLength(1);
        expect(trades[0]).toMatchObject({ asset: "RELIANCE", buy_sell: "sell", entry_price: 1260, exit_price: 1250, pnl: 100, tags: ["upstox"] });
        expect(open).toEqual([{ asset: "TCS", side: "long", quantity: 2 }]);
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

describe("fetchTodaysUpstoxFills", () => {
    const app = { apiKey: "key1", apiSecret: "secret1", redirectUri: "http://localhost:5173/journal/trades" };
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

    it("exchanges the code, reads trades with the token, then logs out", async () => {
        const fetchMock = vi.fn(async (url: string | URL | Request) => {
            const u = String(url);
            if (u.endsWith("/authorization/token")) return json({ access_token: "at1", user_id: "U1" });
            if (u.endsWith("/get-trades-for-day")) return json({ status: "success", data: [fill({})] });
            return json({ status: "success", data: true });
        });
        expect(await fetchTodaysUpstoxFills(app, "code1", fetchMock as unknown as typeof fetch)).toHaveLength(1);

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

    it("passes on Upstox's reason when the code is refused", async () => {
        const fetchMock = vi.fn(async () => json({ status: "error", errors: [{ errorCode: "UDAPI100057", message: "Invalid Auth code" }] }, 401));
        const err = await fetchTodaysUpstoxFills(app, "used", fetchMock as unknown as typeof fetch).catch((e) => e);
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
