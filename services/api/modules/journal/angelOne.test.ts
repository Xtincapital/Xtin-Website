import { describe, it, expect, vi } from "vitest";
import { AngelOneError, fetchTodaysFills, istDate, pairFills, type AngelOneFill } from "./angelOne.js";
import { validateAngelOneSync } from "./angelOne.controller.js";

const DAY = "2026-12-04";

function fill(over: Partial<AngelOneFill>): AngelOneFill {
    return {
        exchange: "NSE",
        producttype: "INTRADAY",
        tradingsymbol: "SBIN-EQ",
        instrumenttype: "",
        strikeprice: "-1",
        optiontype: "",
        transactiontype: "BUY",
        fillprice: "800",
        fillsize: "10",
        filltime: "09:20:00",
        ...over,
    };
}

describe("pairFills", () => {
    it("turns a buy then a sell into one long trade", () => {
        const { trades, open } = pairFills(
            [fill({ transactiontype: "BUY", fillprice: "800", filltime: "09:20:00" }), fill({ transactiontype: "SELL", fillprice: "812.5", filltime: "10:05:31" })],
            DAY,
        );
        expect(open).toEqual([]);
        expect(trades).toHaveLength(1);
        expect(trades[0]).toMatchObject({
            date: DAY,
            asset: "SBIN",
            market: "Equity",
            type: "Intraday",
            buy_sell: "buy",
            quantity: 10,
            entry_price: 800,
            exit_price: 812.5,
            entry_time: "09:20:00",
            exit_time: "10:05:31",
            pnl: 125,
            contract: null,
            tags: ["angel-one"],
        });
    });

    it("averages partial fills and handles shorts", () => {
        const { trades } = pairFills(
            [
                fill({ transactiontype: "SELL", fillprice: "100", fillsize: "5", filltime: "09:30:00" }),
                fill({ transactiontype: "SELL", fillprice: "102", fillsize: "5", filltime: "09:31:00" }),
                fill({ transactiontype: "BUY", fillprice: "95", fillsize: "10", filltime: "11:00:00" }),
            ],
            DAY,
        );
        expect(trades).toHaveLength(1);
        expect(trades[0]).toMatchObject({ buy_sell: "sell", quantity: 10, entry_price: 101, exit_price: 95, pnl: 60 });
    });

    it("splits a fill that flips the position", () => {
        const { trades, open } = pairFills(
            [
                fill({ transactiontype: "BUY", fillprice: "100", fillsize: "10", filltime: "09:30:00" }),
                fill({ transactiontype: "SELL", fillprice: "110", fillsize: "15", filltime: "10:00:00" }),
                fill({ transactiontype: "BUY", fillprice: "105", fillsize: "5", filltime: "10:30:00" }),
            ],
            DAY,
        );
        expect(open).toEqual([]);
        expect(trades.map((t) => [t.buy_sell, t.quantity, t.entry_price, t.exit_price])).toEqual([
            ["buy", 10, 100, 110],
            ["sell", 5, 110, 105],
        ]);
    });

    it("keeps separate round trips in the same stock apart", () => {
        const { trades } = pairFills(
            [
                fill({ transactiontype: "BUY", fillprice: "100", filltime: "09:30:00" }),
                fill({ transactiontype: "SELL", fillprice: "101", filltime: "09:45:00" }),
                fill({ transactiontype: "BUY", fillprice: "102", filltime: "13:00:00" }),
                fill({ transactiontype: "SELL", fillprice: "99", filltime: "14:00:00" }),
            ],
            DAY,
        );
        expect(trades.map((t) => t.pnl)).toEqual([10, -30]);
    });

    it("reports positions not closed today instead of inventing a trade", () => {
        const { trades, open } = pairFills(
            [
                fill({ producttype: "DELIVERY", transactiontype: "BUY", fillsize: "20" }),
                fill({ tradingsymbol: "TCS-EQ", producttype: "DELIVERY", transactiontype: "SELL", fillsize: "3" }),
            ],
            DAY,
        );
        expect(trades).toEqual([]);
        expect(open).toEqual([
            { asset: "SBIN", side: "long", quantity: 20 },
            { asset: "TCS", side: "short", quantity: 3 },
        ]);
    });

    it("reads options contracts", () => {
        const opt = { exchange: "NFO", producttype: "CARRYFORWARD", tradingsymbol: "NIFTY30DEC2624000CE", instrumenttype: "OPTIDX", strikeprice: "24000.000000", optiontype: "CE" };
        const { trades } = pairFills(
            [fill({ ...opt, transactiontype: "BUY", fillprice: "120", fillsize: "75" }), fill({ ...opt, transactiontype: "SELL", fillprice: "95", fillsize: "75", filltime: "12:00:00" })],
            DAY,
        );
        expect(trades[0]).toMatchObject({
            market: "Options",
            asset: "NIFTY30DEC2624000CE",
            contract: "NIFTY30DEC2624000CE",
            type: null,
            strike_price: 24000,
            option_type: "call",
            pnl: -1875,
        });
    });

    it("doesn't pair the same symbol across different products", () => {
        const { trades, open } = pairFills(
            [fill({ producttype: "INTRADAY", transactiontype: "BUY" }), fill({ producttype: "DELIVERY", transactiontype: "SELL", filltime: "10:00:00" })],
            DAY,
        );
        expect(trades).toEqual([]);
        expect(open).toHaveLength(2);
    });
});

describe("istDate", () => {
    it("uses the date in India, not UTC", () => {
        expect(istDate(new Date("2026-12-04T20:00:00Z"))).toBe("2026-12-05");
    });
});

describe("fetchTodaysFills", () => {
    const creds = { api_key: "k", client_code: "A123", pin: "1234", totp: "123456" };
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

    it("logs in, reads the trade book with the session token, then logs out", async () => {
        const fetchMock = vi.fn(async (url: string | URL | Request) => {
            const u = String(url);
            if (u.endsWith("/loginByPassword")) return json({ status: true, data: { jwtToken: "jwt-1" } });
            if (u.endsWith("/getTradeBook")) return json({ status: true, data: [fill({})] });
            return json({ status: true });
        });
        const fills = await fetchTodaysFills(creds, fetchMock as unknown as typeof fetch);
        expect(fills).toHaveLength(1);
        const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
        expect(calls.map((c) => c[0].split("/").pop())).toEqual(["loginByPassword", "getTradeBook", "logout"]);
        expect(JSON.parse(String(calls[0][1].body))).toEqual({ clientcode: "A123", password: "1234", totp: "123456" });
        expect((calls[1][1].headers as Record<string, string>).Authorization).toBe("Bearer jwt-1");
    });

    it("treats an empty trade book as no fills", async () => {
        const fetchMock = vi.fn(async (url: string | URL | Request) =>
            String(url).endsWith("/loginByPassword") ? json({ status: true, data: { jwtToken: "jwt" } }) : json({ status: true, data: null }),
        );
        expect(await fetchTodaysFills(creds, fetchMock as unknown as typeof fetch)).toEqual([]);
    });

    it("passes on Angel One's reason when the login is refused", async () => {
        const fetchMock = vi.fn(async () => json({ status: false, message: "Invalid totp", errorcode: "AB1050", data: null }));
        const err = await fetchTodaysFills(creds, fetchMock as unknown as typeof fetch).catch((e) => e);
        expect(err).toBeInstanceOf(AngelOneError);
        expect(err).toMatchObject({ message: "Invalid totp", code: "AB1050", loginFailed: true });
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
});

describe("validateAngelOneSync", () => {
    it("needs a 6-digit authenticator code", () => {
        expect(validateAngelOneSync({ api_key: "k", client_code: "A1", pin: "1234", totp: "12345" }).errors).toBeDefined();
        expect(validateAngelOneSync({ api_key: "k", client_code: "A1", pin: "1234", totp: "123456" }).errors).toBeUndefined();
    });
});
