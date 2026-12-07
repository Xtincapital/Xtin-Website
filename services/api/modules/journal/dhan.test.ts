import { describe, it, expect, vi } from "vitest";
import { DhanError, dhanApp, fetchDhanFills, pairDhanFills, startDhanLogin, toBrokerFill, type DhanFill } from "./dhan.js";
import { validateDhanLogin, validateDhanSync } from "./dhan.controller.js";

const DAY = "2026-12-07";
const TODAY = { from: DAY, to: DAY };
const app = { apiKey: "key1", apiSecret: "secret1" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function fill(over: Partial<DhanFill>): DhanFill {
    return {
        orderId: "o1",
        exchangeTradeId: "t1",
        transactionType: "BUY",
        exchangeSegment: "NSE_EQ",
        productType: "INTRADAY",
        tradingSymbol: "RELIANCE",
        tradedQuantity: 10,
        tradedPrice: 1250,
        exchangeTime: `${DAY} 09:20:00`,
        drvOptionType: null,
        drvStrikePrice: 0,
        ...over,
    };
}

describe("toBrokerFill", () => {
    it("reads cash equity and intraday", () => {
        expect(toBrokerFill(fill({}))).toMatchObject({ market: "Equity", asset: "RELIANCE", contract: null, type: "Intraday", side: "buy", time: "09:20:00" });
        expect(toBrokerFill(fill({ productType: "CNC", exchangeSegment: "BSE_EQ", tradingSymbol: "SBIN-EQ" }))).toMatchObject({ asset: "SBIN", type: null });
    });

    it("reads options from Dhan's CALL/PUT and strike fields", () => {
        expect(toBrokerFill(fill({ exchangeSegment: "NSE_FNO", tradingSymbol: "NIFTY-Dec2026-24500-CE", drvOptionType: "CALL", drvStrikePrice: 24500 }))).toMatchObject({
            market: "Options",
            strike_price: 24500,
            option_type: "call",
            contract: "NIFTY-Dec2026-24500-CE",
        });
        expect(toBrokerFill(fill({ exchangeSegment: "BSE_FNO", tradingSymbol: "SENSEX-Dec2026-80000-PE", drvOptionType: "PUT", drvStrikePrice: 80000 }))).toMatchObject({
            market: "Options",
            option_type: "put",
        });
    });

    it("reads futures, commodities and currency", () => {
        expect(toBrokerFill(fill({ exchangeSegment: "NSE_FNO", tradingSymbol: "RELIANCE-Dec2026-FUT" }))).toMatchObject({ market: "Futures" });
        expect(toBrokerFill(fill({ exchangeSegment: "MCX_COMM", tradingSymbol: "GOLDM-Dec2026-FUT" }))).toMatchObject({ market: "Commodities" });
        expect(toBrokerFill(fill({ exchangeSegment: "NSE_CURRENCY", tradingSymbol: "USDINR-Dec2026-FUT" }))).toMatchObject({ market: "Forex" });
    });
});

describe("pairDhanFills", () => {
    it("pairs a day's trades and tags them dhan", () => {
        const { trades, open } = pairDhanFills(
            [
                fill({ exchangeTradeId: "1", transactionType: "SELL", tradedPrice: 1260 }),
                fill({ exchangeTradeId: "2", transactionType: "BUY", tradedPrice: 1250, exchangeTime: `${DAY} 11:00:00` }),
                fill({ exchangeTradeId: "3", tradingSymbol: "TCS", productType: "CNC", tradedQuantity: 2 }),
            ],
            DAY,
        );
        expect(trades).toHaveLength(1);
        expect(trades[0]).toMatchObject({ asset: "RELIANCE", buy_sell: "sell", entry_price: 1260, exit_price: 1250, pnl: 100, tags: ["dhan"] });
        expect(open).toEqual([{ asset: "TCS", side: "long", quantity: 2 }]);
    });
});

describe("pairDhanFills across days", () => {
    it("pairs a delivery buy on a past day with today's sell by security id", () => {
        const { trades } = pairDhanFills(
            [
                fill({ productType: "CNC", tradingSymbol: undefined, customSymbol: "Reliance Industries", securityId: "2885", exchangeTime: "2026-12-02 10:00:00" }),
                fill({ productType: "CNC", securityId: "2885", transactionType: "SELL", tradedPrice: 1300, exchangeTime: `${DAY} 11:00:00` }),
            ],
            DAY,
        );
        expect(trades).toHaveLength(1);
        expect(trades[0]).toMatchObject({ date: "2026-12-02", exit_date: DAY, pnl: 500 });
    });
});

describe("dhanApp", () => {
    it("needs the key and secret", () => {
        expect(dhanApp({ DHAN_API_KEY: "k" } as NodeJS.ProcessEnv)).toBeNull();
        expect(dhanApp({ DHAN_API_KEY: "k", DHAN_API_SECRET: "s" } as NodeJS.ProcessEnv)).toEqual({ apiKey: "k", apiSecret: "s" });
    });
});

describe("startDhanLogin", () => {
    it("asks Dhan for a consent and returns its login page", async () => {
        const fetchMock = vi.fn(async () => json({ consentAppId: "c-1", consentAppStatus: "GENERATED", status: "success" }));
        const url = await startDhanLogin(app, "1100003626", fetchMock as unknown as typeof fetch);
        expect(url).toBe("https://auth.dhan.co/login/consentApp-login?consentAppId=c-1");
        const [called, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(called).toBe("https://auth.dhan.co/app/generate-consent?client_id=1100003626");
        expect(init.method).toBe("POST");
        expect(init.headers).toMatchObject({ app_id: "key1", app_secret: "secret1" });
    });

    it("passes on Dhan's reason when it refuses", async () => {
        const fetchMock = vi.fn(async () => json({ errorCode: "DH-901", errorMessage: "Invalid app credentials" }, 401));
        const err = await startDhanLogin(app, "1", fetchMock as unknown as typeof fetch).catch((e) => e);
        expect(err).toBeInstanceOf(DhanError);
        expect(err).toMatchObject({ message: "Invalid app credentials", code: "DH-901", loginFailed: true });
    });
});

describe("fetchDhanFills", () => {
    it("swaps the tokenId for an access token, then reads trades with it", async () => {
        const fetchMock = vi.fn(async (url: string | URL | Request) => {
            if (String(url).includes("consumeApp-consent")) return json({ dhanClientId: "1100003626", accessToken: "at1" });
            return json([fill({})]);
        });
        expect(await fetchDhanFills(app, "tok1", TODAY, DAY, fetchMock as unknown as typeof fetch)).toHaveLength(1);
        const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
        expect(calls[0][0]).toBe("https://auth.dhan.co/app/consumeApp-consent?tokenId=tok1");
        expect(calls[0][1].headers).toMatchObject({ app_id: "key1", app_secret: "secret1" });
        expect(calls[1][0]).toBe("https://api.dhan.co/v2/trades");
        expect(calls[1][1].headers).toMatchObject({ "access-token": "at1", "client-id": "1100003626" });
    });

    it("reads past days page by page from the trade history, then today's book", async () => {
        const fetchMock = vi.fn(async (url: string | URL | Request) => {
            const u = String(url);
            if (u.includes("consumeApp-consent")) return json({ accessToken: "at1" });
            if (u.endsWith("/v2/trades")) return json([fill({ exchangeTradeId: "today" }), fill({ exchangeTradeId: "dup" })]);
            const page = Number(u.split("/").at(-1));
            return json(page < 2 ? [fill({ exchangeTradeId: page === 1 ? "dup" : `h${page}`, exchangeTime: "2026-12-03 10:00:00" })] : []);
        });
        const fills = await fetchDhanFills(app, "t", { from: "2026-11-01", to: DAY }, DAY, fetchMock as unknown as typeof fetch);
        expect(fills.map((f) => f.exchangeTradeId)).toEqual(["h0", "dup", "today"]);
        const urls = (fetchMock.mock.calls as unknown as Array<[string]>).map(([u]) => u);
        expect(urls.slice(1, 4)).toEqual([
            "https://api.dhan.co/v2/trades/2026-11-01/2026-12-06/0",
            "https://api.dhan.co/v2/trades/2026-11-01/2026-12-06/1",
            "https://api.dhan.co/v2/trades/2026-11-01/2026-12-06/2",
        ]);
    });

    it("stops when Dhan refuses the tokenId", async () => {
        const fetchMock = vi.fn(async () => json({ errorCode: "DH-906", errorMessage: "Invalid Token" }, 400));
        const err = await fetchDhanFills(app, "used", TODAY, DAY, fetchMock as unknown as typeof fetch).catch((e) => e);
        expect(err).toMatchObject({ message: "Invalid Token", loginFailed: true });
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
});

describe("validators", () => {
    it("needs a numeric client ID and a token ID", () => {
        expect(validateDhanLogin({ client_id: "abc" }).errors).toBeDefined();
        expect(validateDhanLogin({ client_id: "1100003626" }).errors).toBeUndefined();
        expect(validateDhanSync({}).errors).toBeDefined();
        expect(validateDhanSync({ token_id: "x" }).errors).toBeUndefined();
    });
});
