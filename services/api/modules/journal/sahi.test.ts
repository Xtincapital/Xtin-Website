import { describe, it, expect, vi } from "vitest";
import { SahiError, fetchTodaysSahiFills, pairSahiFills, sahiFillStamp, sahiHosts, toBrokerFill, type SahiFill } from "./sahi.js";
import { validateSahiSync } from "./sahi.controller.js";

const DAY = "2026-12-07";
/** Epoch ms for an India-time clock reading on DAY. */
const ist = (hms: string) => Date.parse(`${DAY}T${hms}+05:30`);
const hosts = { authUrl: "https://auth.example", apiUrl: "https://api.example" };
const creds = { key_id: "pk_test", secret: "sahi_sk_test" };

function fill(over: Partial<SahiFill>): SahiFill {
    return {
        exchange_trade_id: "t1",
        order_id: "o1",
        exchange_segment: "NSE",
        symbol: "RELIANCE",
        txn_type: "B",
        product: "I",
        qty: 10,
        price: 125000,
        traded_at: ist("09:20:00"),
        ...over,
    };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("sahiHosts", () => {
    it("needs both base URLs", () => {
        expect(sahiHosts({ SAHI_AUTH_URL: "https://a" } as NodeJS.ProcessEnv)).toBeNull();
        expect(sahiHosts({ SAHI_AUTH_URL: "https://a/", SAHI_API_URL: "https://b//" } as NodeJS.ProcessEnv)).toEqual({ authUrl: "https://a", apiUrl: "https://b" });
    });
});

describe("sahiFillStamp", () => {
    it("turns epoch ms into India date and time", () => {
        expect(sahiFillStamp(ist("15:29:59"))).toEqual({ date: DAY, time: "15:29:59" });
        expect(sahiFillStamp(Date.parse("2026-12-06T20:00:00Z"))).toEqual({ date: "2026-12-07", time: "01:30:00" });
        expect(sahiFillStamp(undefined)).toBeNull();
    });
});

describe("toBrokerFill", () => {
    it("reads cash in rupees, with I as intraday", () => {
        expect(toBrokerFill(fill({}))).toMatchObject({ market: "Equity", asset: "RELIANCE", contract: null, type: "Intraday", side: "buy", price: 1250, time: "09:20:00" });
        expect(toBrokerFill(fill({ product: "C", txn_type: "S", symbol: "3IINFOLTD-BE" }))).toMatchObject({ asset: "3IINFOLTD", type: null, side: "sell" });
    });

    it("reads NSE and CE/PE option symbols and futures", () => {
        expect(toBrokerFill(fill({ exchange_segment: "NFO", product: "M", symbol: "NIFTY27OCT26C25000" }))).toMatchObject({
            market: "Options",
            strike_price: 25000,
            option_type: "call",
            contract: "NIFTY27OCT26C25000",
        });
        expect(toBrokerFill(fill({ exchange_segment: "BFO", symbol: "SENSEX26N1980000PE" }))).toMatchObject({ market: "Options", strike_price: 80000, option_type: "put" });
        expect(toBrokerFill(fill({ exchange_segment: "BFO", symbol: "SENSEX26NOV81000CE" }))).toMatchObject({ strike_price: 81000, option_type: "call" });
        expect(toBrokerFill(fill({ exchange_segment: "BFO", symbol: "ODDFORMATPE" }))).toMatchObject({ market: "Options", strike_price: null, option_type: "put" });
        expect(toBrokerFill(fill({ exchange_segment: "NFO", symbol: "RELIANCE23NOV26F" }))).toMatchObject({ market: "Futures", option_type: null });
        expect(toBrokerFill(fill({ exchange_segment: "BFO", symbol: "SENSEX26NOVFUT" }))).toMatchObject({ market: "Futures" });
    });
});

describe("pairSahiFills", () => {
    it("pairs today's fills and tags them sahi", () => {
        const { trades, open } = pairSahiFills(
            [
                fill({ exchange_trade_id: "1", txn_type: "S", price: 126000 }),
                fill({ exchange_trade_id: "2", txn_type: "B", price: 125000, traded_at: ist("11:00:00") }),
                fill({ exchange_trade_id: "3", symbol: "TCS", product: "C", qty: 2 }),
                fill({ exchange_trade_id: "4", symbol: "INFY", traded_at: Date.parse("2026-12-04T05:00:00Z") }),
            ],
            DAY,
        );
        expect(trades).toHaveLength(1);
        expect(trades[0]).toMatchObject({ asset: "RELIANCE", buy_sell: "sell", entry_price: 1260, exit_price: 1250, pnl: 100, tags: ["sahi"] });
        expect(open).toEqual([{ asset: "TCS", side: "long", quantity: 2 }]);
    });
});

describe("fetchTodaysSahiFills", () => {
    it("mints a read-only token, then reads the fills of orders that traded", async () => {
        const fetchMock = vi.fn(async (url: string | URL | Request) => {
            const u = String(url);
            if (u.endsWith("/apikeys/token")) return json({ access_token: "tok", token_type: "Bearer" });
            if (u.endsWith("/v1/orders"))
                return json({
                    orders: [
                        { order_id: "A", filled_qty: 10, status: "Completed" },
                        { order_id: "B", filled_qty: 0, status: "Rejected" },
                        { order_id: "C", filled_qty: 4, status: "PartialFilled" },
                    ],
                });
            const id = u.split("/").at(-2);
            return json({ trades: [fill({ order_id: id, exchange_trade_id: `${id}1` })] });
        });

        const fills = await fetchTodaysSahiFills(hosts, { ...creds, totp: "042917" }, fetchMock as unknown as typeof fetch);
        expect(fills.map((f) => f.exchange_trade_id)).toEqual(["A1", "C1"]);

        const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
        expect(calls[0][0]).toBe("https://auth.example/api/v1/apikeys/token");
        expect(JSON.parse(String(calls[0][1].body))).toEqual({ key_id: "pk_test", secret: "sahi_sk_test", scopes: ["orders.read"], totp: "042917" });
        expect(calls.slice(1).map(([u]) => u)).toEqual(["https://api.example/v1/orders", "https://api.example/v1/orders/A/trades", "https://api.example/v1/orders/C/trades"]);
        expect((calls[1][1].headers as Record<string, string>).Authorization).toBe("Bearer tok");
    });

    it("leaves the code out for a Regular key", async () => {
        const fetchMock = vi.fn(async (url: string | URL | Request) => (String(url).endsWith("/token") ? json({ access_token: "t" }) : json({ orders: [] })));
        await fetchTodaysSahiFills(hosts, creds, fetchMock as unknown as typeof fetch);
        const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
        expect(JSON.parse(String(calls[0][1].body))).not.toHaveProperty("totp");
    });

    it.each([
        [403, { code: "Forbidden", message: "not approved" }, /Approve it in Sahi/],
        [401, { code: "InvalidTotp", message: "bad code" }, /authenticator code is wrong/],
        [401, { code: "Unauthorized", message: "nope" }, /key id or secret/],
    ])("explains a refused mint (%i %o)", async (status, body, message) => {
        const fetchMock = vi.fn(async () => json(body, status));
        const err = await fetchTodaysSahiFills(hosts, creds, fetchMock as unknown as typeof fetch).catch((e) => e);
        expect(err).toBeInstanceOf(SahiError);
        expect(err.message).toMatch(message);
        expect(err.loginFailed).toBe(true);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("can't reach Sahi", async () => {
        const fetchMock = vi.fn(async () => {
            throw new Error("ECONNREFUSED");
        });
        await expect(fetchTodaysSahiFills(hosts, creds, fetchMock as unknown as typeof fetch)).rejects.toMatchObject({ loginFailed: false });
    });
});

describe("validateSahiSync", () => {
    it("needs a pk_ key id and a sahi_sk_ secret; the code is optional", () => {
        expect(validateSahiSync({ key_id: "abc", secret: "sahi_sk_x" }).errors).toBeDefined();
        expect(validateSahiSync({ key_id: "pk_x", secret: "x" }).errors).toBeDefined();
        expect(validateSahiSync({ key_id: "pk_x", secret: "sahi_sk_x", totp: "12345" }).errors).toBeDefined();
        expect(validateSahiSync({ key_id: " pk_x ", secret: "sahi_sk_x", totp: "" }).data).toEqual({ key_id: "pk_x", secret: "sahi_sk_x", totp: "" });
        expect(validateSahiSync({ key_id: "pk_x", secret: "sahi_sk_x", totp: "042917" }).errors).toBeUndefined();
    });
});
