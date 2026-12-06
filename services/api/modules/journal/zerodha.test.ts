import { createHash } from "node:crypto";
import { describe, it, expect, vi } from "vitest";
import { ZerodhaError, fetchTodaysZerodhaFills, pairZerodhaFills, toBrokerFill, zerodhaApp, zerodhaLoginUrl, type ZerodhaFill } from "./zerodha.js";
import { validateZerodhaSync } from "./zerodha.controller.js";

const DAY = "2026-12-07";

function fill(over: Partial<ZerodhaFill>): ZerodhaFill {
    return {
        trade_id: "1",
        order_id: "o1",
        exchange: "NSE",
        tradingsymbol: "INFY",
        product: "MIS",
        average_price: 1800,
        quantity: 10,
        transaction_type: "BUY",
        fill_timestamp: `${DAY} 09:20:00`,
        ...over,
    };
}

describe("toBrokerFill", () => {
    it("reads monthly and weekly option symbols", () => {
        expect(toBrokerFill(fill({ exchange: "NFO", tradingsymbol: "NIFTY26DEC24500CE", product: "NRML" }))).toMatchObject({
            market: "Options",
            contract: "NIFTY26DEC24500CE",
            strike_price: 24500,
            option_type: "call",
            type: null,
        });
        expect(toBrokerFill(fill({ exchange: "NFO", tradingsymbol: "BANKNIFTY2612852000PE" }))).toMatchObject({
            market: "Options",
            strike_price: 52000,
            option_type: "put",
        });
    });

    it("reads futures, commodities and cash equity", () => {
        expect(toBrokerFill(fill({ exchange: "NFO", tradingsymbol: "RELIANCE26DECFUT" }))).toMatchObject({ market: "Futures", strike_price: null });
        expect(toBrokerFill(fill({ exchange: "MCX", tradingsymbol: "GOLDM26DECFUT" }))).toMatchObject({ market: "Commodities" });
        expect(toBrokerFill(fill({}))).toMatchObject({ market: "Equity", asset: "INFY", contract: null, type: "Intraday", time: "09:20:00" });
    });

    it("falls back to the exchange or order time when there's no fill time", () => {
        expect(toBrokerFill(fill({ fill_timestamp: null, exchange_timestamp: `${DAY} 10:01:02` })).time).toBe("10:01:02");
        expect(toBrokerFill(fill({ fill_timestamp: null, order_timestamp: "11:11:11" })).time).toBe("11:11:11");
    });
});

describe("pairZerodhaFills", () => {
    it("pairs a day's trades and tags them zerodha", () => {
        const { trades, open } = pairZerodhaFills(
            [
                fill({ trade_id: "1", transaction_type: "BUY", average_price: 1800, quantity: 10 }),
                fill({ trade_id: "2", transaction_type: "SELL", average_price: 1812, quantity: 10, fill_timestamp: `${DAY} 11:00:00` }),
                fill({ trade_id: "3", tradingsymbol: "HDFCBANK", product: "CNC", transaction_type: "BUY", quantity: 5 }),
            ],
            DAY,
        );
        expect(trades).toHaveLength(1);
        expect(trades[0]).toMatchObject({ asset: "INFY", buy_sell: "buy", quantity: 10, entry_price: 1800, exit_price: 1812, pnl: 120, tags: ["zerodha"], date: DAY });
        expect(open).toEqual([{ asset: "HDFCBANK", side: "long", quantity: 5 }]);
    });
});

describe("zerodhaApp", () => {
    it("needs both the key and the secret", () => {
        expect(zerodhaApp({ ZERODHA_API_KEY: "k" } as NodeJS.ProcessEnv)).toBeNull();
        expect(zerodhaApp({ ZERODHA_API_KEY: "k", ZERODHA_API_SECRET: "s" } as NodeJS.ProcessEnv)).toEqual({ apiKey: "k", apiSecret: "s" });
    });

    it("builds Zerodha's login URL with the app key", () => {
        expect(zerodhaLoginUrl({ apiKey: "abc", apiSecret: "s" })).toBe("https://kite.zerodha.com/connect/login?v=3&api_key=abc");
    });
});

describe("fetchTodaysZerodhaFills", () => {
    const app = { apiKey: "key1", apiSecret: "secret1" };
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

    it("exchanges the token with the checksum, reads trades, then logs out", async () => {
        const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
            const u = String(url);
            if (u.endsWith("/session/token") && init?.method === "POST") return json({ status: "success", data: { access_token: "at1" } });
            if (u.endsWith("/trades")) return json({ status: "success", data: [fill({})] });
            return json({ status: "success", data: true });
        });
        const fills = await fetchTodaysZerodhaFills(app, "rt1", fetchMock as unknown as typeof fetch);
        expect(fills).toHaveLength(1);

        const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
        const form = new URLSearchParams(String(calls[0][1].body));
        expect(form.get("request_token")).toBe("rt1");
        expect(form.get("checksum")).toBe(createHash("sha256").update("key1rt1secret1").digest("hex"));
        expect((calls[1][1].headers as Record<string, string>).Authorization).toBe("token key1:at1");
        expect((calls[1][1].headers as Record<string, string>)["X-Kite-Version"]).toBe("3");
        expect(calls[2][1].method).toBe("DELETE");
        expect(calls[2][0]).toContain("access_token=at1");
    });

    it("passes on Zerodha's reason when the token is refused", async () => {
        const fetchMock = vi.fn(async () => json({ status: "error", message: "Token is invalid or has expired.", error_type: "TokenException" }));
        const err = await fetchTodaysZerodhaFills(app, "old", fetchMock as unknown as typeof fetch).catch((e) => e);
        expect(err).toBeInstanceOf(ZerodhaError);
        expect(err).toMatchObject({ code: "TokenException", loginFailed: true });
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
});

describe("validateZerodhaSync", () => {
    it("needs a request token", () => {
        expect(validateZerodhaSync({}).errors).toBeDefined();
        expect(validateZerodhaSync({ request_token: "abc" }).errors).toBeUndefined();
    });
});
