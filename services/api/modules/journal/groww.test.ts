import { describe, it, expect, vi } from "vitest";
import { GrowwError, fetchTodaysGrowwFills, growwFillTime, hasFills, pairGrowwFills, toBrokerFill, type GrowwFill } from "./groww.js";
import { validateGrowwSync } from "./groww.controller.js";

const DAY = "2026-12-07";

function fill(over: Partial<GrowwFill>): GrowwFill {
    return {
        groww_order_id: "G1",
        groww_trade_id: "T1",
        trade_status: "COMPLETED",
        trading_symbol: "RELIANCE",
        exchange: "NSE",
        segment: "CASH",
        product: "MIS",
        transaction_type: "BUY",
        price: 1250,
        quantity: 10,
        trade_date_time: `${DAY}T09:20:00`,
        ...over,
    };
}

describe("growwFillTime", () => {
    it("reads India time as sent", () => {
        expect(growwFillTime({ trade_date_time: `${DAY}T10:15:30` })).toBe("10:15:30");
    });

    it("converts a UTC stamp to India time", () => {
        expect(growwFillTime({ trade_date_time: `${DAY}T04:45:30Z` })).toBe("10:15:30");
        expect(growwFillTime({ trade_date_time: `${DAY}T04:45:30+00:00` })).toBe("10:15:30");
    });

    it("keeps a stamp marked UTC that is really India time", () => {
        expect(growwFillTime({ trade_date_time: `${DAY}T14:15:22Z` })).toBe("14:15:22");
    });

    it("falls back to created_at, or nothing", () => {
        expect(growwFillTime({ trade_date_time: null, created_at: `${DAY} 13:00:00` })).toBe("13:00:00");
        expect(growwFillTime({})).toBe("");
    });
});

describe("toBrokerFill", () => {
    it("reads cash equity and intraday", () => {
        expect(toBrokerFill(fill({}))).toMatchObject({ market: "Equity", asset: "RELIANCE", contract: null, type: "Intraday", side: "buy", time: "09:20:00" });
        expect(toBrokerFill(fill({ product: "CNC", trading_symbol: "SBIN-EQ" }))).toMatchObject({ asset: "SBIN", type: null });
    });

    it("reads compact and dashed option symbols", () => {
        expect(toBrokerFill(fill({ segment: "FNO", product: "NRML", trading_symbol: "NIFTY26DEC24500CE" }))).toMatchObject({
            market: "Options",
            strike_price: 24500,
            option_type: "call",
            contract: "NIFTY26DEC24500CE",
        });
        expect(toBrokerFill(fill({ segment: "FNO", trading_symbol: "NSE-BANKNIFTY-30Dec26-52000-PE" }))).toMatchObject({
            market: "Options",
            strike_price: 52000,
            option_type: "put",
        });
    });

    it("reads futures", () => {
        expect(toBrokerFill(fill({ segment: "FNO", trading_symbol: "RELIANCE26DECFUT" }))).toMatchObject({ market: "Futures", option_type: null });
    });
});

describe("pairGrowwFills", () => {
    it("pairs a day's trades and tags them groww", () => {
        const { trades, open } = pairGrowwFills(
            [
                fill({ groww_trade_id: "1", transaction_type: "SELL", price: 1260 }),
                fill({ groww_trade_id: "2", transaction_type: "BUY", price: 1250, trade_date_time: `${DAY}T11:00:00` }),
                fill({ groww_trade_id: "3", trading_symbol: "TCS", product: "CNC", quantity: 2 }),
            ],
            DAY,
        );
        expect(trades).toHaveLength(1);
        expect(trades[0]).toMatchObject({ asset: "RELIANCE", buy_sell: "sell", entry_price: 1260, exit_price: 1250, pnl: 100, tags: ["groww"] });
        expect(open).toEqual([{ asset: "TCS", side: "long", quantity: 2 }]);
    });
});

describe("hasFills", () => {
    it("keeps orders that traded", () => {
        expect(hasFills({ groww_order_id: "a", order_status: "EXECUTED", filled_quantity: 0 })).toBe(true);
        expect(hasFills({ groww_order_id: "a", order_status: "CANCELLED", filled_quantity: 5 })).toBe(true);
        expect(hasFills({ groww_order_id: "a", order_status: "REJECTED", filled_quantity: 0 })).toBe(false);
    });
});

describe("fetchTodaysGrowwFills", () => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

    it("lists orders in both segments, then reads trades of the filled ones", async () => {
        const fetchMock = vi.fn(async (url: string | URL | Request) => {
            const u = new URL(String(url));
            if (u.pathname === "/v1/order/list") {
                const rows =
                    u.searchParams.get("segment") === "CASH"
                        ? [
                              { groww_order_id: "C1", order_status: "EXECUTED", filled_quantity: 10 },
                              { groww_order_id: "C2", order_status: "REJECTED", filled_quantity: 0 },
                          ]
                        : [{ groww_order_id: "F1", order_status: "COMPLETED", filled_quantity: 75 }];
                return json({ status: "SUCCESS", payload: { order_list: rows } });
            }
            const id = u.pathname.split("/").pop();
            const rows =
                id === "C1"
                    ? [fill({ groww_trade_id: "c1" }), fill({ groww_trade_id: "old", trade_date_time: "2026-12-04T10:00:00" })]
                    : [fill({ groww_trade_id: "f1", segment: "", trading_symbol: "NIFTY26DEC24500CE" }), fill({ groww_trade_id: "rej", trade_status: "REJECTED" })];
            return json({ status: "SUCCESS", payload: { trade_list: rows } });
        });

        const fills = await fetchTodaysGrowwFills("tok", fetchMock as unknown as typeof fetch, DAY);
        expect(fills.map((f) => f.groww_trade_id)).toEqual(["c1", "f1"]);
        expect(fills[1].segment).toBe("FNO");

        const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
        expect(calls.map(([u]) => new URL(u).pathname + new URL(u).search)).toEqual([
            "/v1/order/list?segment=CASH&page=0&page_size=100",
            "/v1/order/list?segment=FNO&page=0&page_size=100",
            "/v1/order/trades/C1?segment=CASH&page=0&page_size=50",
            "/v1/order/trades/F1?segment=FNO&page=0&page_size=50",
        ]);
        expect(calls[0][1].headers).toMatchObject({ Authorization: "Bearer tok", "X-API-VERSION": "1.0" });
    });

    it("pages through a long order list", async () => {
        const page = (n: number) => Array.from({ length: n }, (_, i) => ({ groww_order_id: `X${i}`, order_status: "CANCELLED", filled_quantity: 0 }));
        const fetchMock = vi.fn(async (url: string | URL | Request) => {
            const u = new URL(String(url));
            return json({ status: "SUCCESS", payload: { order_list: u.searchParams.get("segment") === "CASH" && u.searchParams.get("page") === "0" ? page(100) : page(3) } });
        });
        expect(await fetchTodaysGrowwFills("tok", fetchMock as unknown as typeof fetch, DAY)).toEqual([]);
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it("asks for a new token when Groww refuses it", async () => {
        const fetchMock = vi.fn(async () => json({ status: "FAILURE", error: { code: "GA005", message: "User not authorised to perform this operation" } }, 401));
        const err = await fetchTodaysGrowwFills("bad", fetchMock as unknown as typeof fetch, DAY).catch((e) => e);
        expect(err).toBeInstanceOf(GrowwError);
        expect(err).toMatchObject({ code: "GA005", loginFailed: true });
        expect(err.message).toMatch(/make a new one in Groww/);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("reports Groww being down as not a login problem", async () => {
        const fetchMock = vi.fn(async () => json({ status: "FAILURE", error: { code: "GA003", message: "Unable to serve request currently" } }, 503));
        const err = await fetchTodaysGrowwFills("tok", fetchMock as unknown as typeof fetch, DAY).catch((e) => e);
        expect(err).toMatchObject({ code: "GA003", loginFailed: false });
    });
});

describe("validateGrowwSync", () => {
    it("needs a token without spaces", () => {
        expect(validateGrowwSync({}).errors).toBeDefined();
        expect(validateGrowwSync({ access_token: "a b" }).errors).toBeDefined();
        expect(validateGrowwSync({ access_token: " eyJabc.def " }).data).toEqual({ access_token: "eyJabc.def" });
    });
});
