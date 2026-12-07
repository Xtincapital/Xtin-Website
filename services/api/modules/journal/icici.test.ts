import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, vi } from "vitest";
import {
    IciciError,
    breezeChecksum,
    breezeDate,
    breezeTimestamp,
    fetchIciciFills,
    iciciApp,
    iciciLoginUrl,
    nodeTransport,
    pairIciciFills,
    toBrokerFill,
    type BreezeTransport,
    type IciciFill,
    type IciciOrder,
} from "./icici.js";
import { validateIciciSync } from "./icici.controller.js";

const DAY = "2026-12-07";
const TODAY = { from: DAY, to: DAY };
const app = { apiKey: "key+1", secretKey: "secret1" };

function order(over: Partial<IciciOrder>): IciciOrder {
    return {
        trade_date: "07-Dec-2026",
        stock_code: "RELIND",
        action: "Buy",
        quantity: "10",
        average_cost: "1250.00",
        product_type: "margin",
        exchange_code: "NSE",
        order_id: "20261207N300000001",
        expiry_date: null,
        right: null,
        strike_price: null,
        ...over,
    };
}

const fill = (o: Partial<IciciOrder>, f: Partial<IciciFill> = {}): IciciFill => ({ order: order(o), quantity: 10, price: 1250, time: "09:20:00", seq: "1", ...f });

describe("Breeze signing", () => {
    it("formats the timestamp with whole seconds", () => {
        expect(breezeTimestamp(new Date("2026-12-07T04:15:30.789Z"))).toBe("2026-12-07T04:15:30.000Z");
    });

    it("hashes timestamp + body + secret", () => {
        const expected = createHash("sha256").update('2026-12-07T04:15:30.000Z{"a":"b"}s3cret').digest("hex");
        expect(breezeChecksum("2026-12-07T04:15:30.000Z", '{"a":"b"}', "s3cret")).toBe(`token ${expected}`);
    });

    it("reads Breeze dates", () => {
        expect(breezeDate("07-Dec-2026")).toBe("2026-12-07");
        expect(breezeDate("5-Feb-2025 10:41:24")).toBe("2025-02-05");
        expect(breezeDate("")).toBeNull();
    });
});

describe("iciciApp", () => {
    it("needs the key and secret, and encodes the key in the login URL", () => {
        expect(iciciApp({ ICICI_API_KEY: "k" } as NodeJS.ProcessEnv)).toBeNull();
        const a = iciciApp({ ICICI_API_KEY: "a+b=", ICICI_SECRET_KEY: "s" } as NodeJS.ProcessEnv);
        expect(a).toEqual({ apiKey: "a+b=", secretKey: "s" });
        expect(iciciLoginUrl(a!)).toBe("https://api.icicidirect.com/apiuser/login?api_key=a%2Bb%3D");
    });
});

describe("toBrokerFill", () => {
    it("reads cash, with margin as intraday", () => {
        expect(toBrokerFill(fill({}))).toMatchObject({ market: "Equity", asset: "RELIND", contract: null, type: "Intraday", side: "buy", time: "09:20:00" });
        expect(toBrokerFill(fill({ product_type: "cash", action: "Sell" }))).toMatchObject({ type: null, side: "sell" });
    });

    it("reads options and futures from the contract fields", () => {
        expect(
            toBrokerFill(fill({ exchange_code: "NFO", product_type: "options", stock_code: "NIFTY", expiry_date: "30-Dec-2026", right: "Put", strike_price: "24500" })),
        ).toMatchObject({ market: "Options", asset: "NIFTY 30-DEC-2026 24500 PE", strike_price: 24500, option_type: "put" });
        expect(toBrokerFill(fill({ exchange_code: "NFO", product_type: "futures", stock_code: "NIFTY", expiry_date: "30-Dec-2026", right: "Others" }))).toMatchObject({
            market: "Futures",
            contract: "NIFTY 30-DEC-2026 FUT",
            option_type: null,
        });
    });
});

describe("pairIciciFills", () => {
    it("pairs a day's fills and tags them icici", () => {
        const { trades, open } = pairIciciFills(
            [
                fill({ action: "Sell", order_id: "a" }, { price: 1260, time: "09:30:00" }),
                fill({ action: "Buy", order_id: "b" }, { price: 1250, time: "11:00:00" }),
                fill({ stock_code: "TCS", product_type: "cash", order_id: "c" }, { quantity: 2 }),
            ],
            DAY,
        );
        expect(trades).toHaveLength(1);
        expect(trades[0]).toMatchObject({ asset: "RELIND", buy_sell: "sell", entry_price: 1260, exit_price: 1250, pnl: 100, tags: ["icici"] });
        expect(open).toEqual([{ asset: "TCS", side: "long", quantity: 2 }]);
    });
});

describe("pairIciciFills across days", () => {
    it("pairs by each order's trade date", () => {
        const { trades } = pairIciciFills(
            [
                fill({ product_type: "cash", order_id: "a", trade_date: "02-Dec-2026" }, { time: "" }),
                fill({ product_type: "cash", order_id: "b", action: "Sell", trade_date: "07-Dec-2026" }, { price: 1300, time: "" }),
            ],
            DAY,
        );
        expect(trades).toHaveLength(1);
        expect(trades[0]).toMatchObject({ date: "2026-12-02", exit_date: DAY, pnl: 500 });
    });
});

describe("fetchIciciFills", () => {
    const NOW = () => new Date("2026-12-07T08:00:00.000Z");

    it("logs in, lists both exchanges, then reads each order's fills, signing every call", async () => {
        const transport = vi.fn<BreezeTransport>(async (url, _method, _headers, body) => {
            const b = JSON.parse(body);
            if (url.endsWith("/customerdetails")) return { status: 200, body: { Success: { session_token: "c2Vzc2lvbg==" }, Status: 200, Error: null } };
            if (b.order_id === "N1")
                return {
                    status: 200,
                    body: {
                        Success: [
                            { exchange_trade_id: "x1", executed_quantity: "6", execution_price: "1250.5", exchange_trade_time: "07-Dec-2026 09:20:01" },
                            { exchange_trade_id: "x2", executed_quantity: "4", execution_price: "1251", exchange_trade_time: "07-Dec-2026 09:20:03" },
                        ],
                    },
                };
            if (b.order_id) return { status: 200, body: { Success: null, Status: 500, Error: "No Data Found" } };
            if (b.exchange_code === "NSE")
                return {
                    status: 200,
                    body: { Success: [order({ order_id: "N1" }), order({ order_id: "OLD", trade_date: "04-Dec-2026" }), order({ order_id: "N2", average_cost: "1260" })] },
                };
            return { status: 200, body: { Success: null, Status: 500, Error: "No Data Found" } };
        });

        const fills = await fetchIciciFills(app, "12345", TODAY, transport, NOW);
        expect(fills.map((f) => [f.order.order_id, f.quantity, f.price, f.time])).toEqual([
            ["N1", 6, 1250.5, "09:20:01"],
            ["N1", 4, 1251, "09:20:03"],
            ["N2", 10, 1260, ""],
        ]);

        const calls = transport.mock.calls;
        expect(calls[0][0]).toBe("https://api.icicidirect.com/breezeapi/api/v1/customerdetails");
        expect(JSON.parse(calls[0][3])).toEqual({ SessionToken: "12345", AppKey: "key+1" });
        expect(JSON.parse(calls[1][3])).toEqual({
            from_date: `${DAY}T06:00:00.000Z`,
            to_date: `${DAY}T06:00:00.000Z`,
            exchange_code: "NSE",
            product_type: "",
            action: "",
            stock_code: "",
        });
        expect(JSON.parse(calls[2][3]).exchange_code).toBe("NFO");
        const signedHeaders = calls[1][2];
        expect(signedHeaders).toMatchObject({ "X-AppKey": "key+1", "X-SessionToken": "c2Vzc2lvbg==", "X-Timestamp": "2026-12-07T08:00:00.000Z" });
        expect(signedHeaders["X-Checksum"]).toBe(breezeChecksum("2026-12-07T08:00:00.000Z", calls[1][3], "secret1"));
        expect(calls.slice(3).map((c) => JSON.parse(c[3]).order_id)).toEqual(["N1", "N2"]);
    });

    it("reads a long range in 30-day windows and keeps orders of every day in it", async () => {
        const transport = vi.fn<BreezeTransport>(async (url, _m, _h, body) => {
            const b = JSON.parse(body);
            if (url.endsWith("/customerdetails")) return { status: 200, body: { Success: { session_token: "t" } } };
            if (b.order_id) return { status: 200, body: { Success: null, Error: "No Data Found" } };
            if (b.exchange_code === "NSE" && b.from_date.startsWith("2026-11-01"))
                return { status: 200, body: { Success: [order({ order_id: "P1", trade_date: "03-Nov-2026" }), order({ order_id: "OUT", trade_date: "30-Oct-2026" })] } };
            return { status: 200, body: { Success: null, Error: "No Data Found" } };
        });
        const fills = await fetchIciciFills(app, "s", { from: "2026-11-01", to: DAY }, transport, NOW);
        expect(fills.map((f) => f.order.order_id)).toEqual(["P1"]);
        const lists = transport.mock.calls.map((c) => JSON.parse(c[3])).filter((b) => b.from_date);
        expect(lists.map((b) => `${b.exchange_code} ${b.from_date.slice(0, 10)}..${b.to_date.slice(0, 10)}`)).toEqual([
            "NSE 2026-11-01..2026-11-30",
            "NFO 2026-11-01..2026-11-30",
            "NSE 2026-12-01..2026-12-07",
            "NFO 2026-12-01..2026-12-07",
        ]);
    });

    it("uses the list's average prices instead of fill details when there are many orders", async () => {
        const many = Array.from({ length: 61 }, (_, i) => order({ order_id: `O${i}` }));
        const transport = vi.fn<BreezeTransport>(async (url, _m, _h, body) => {
            if (url.endsWith("/customerdetails")) return { status: 200, body: { Success: { session_token: "t" } } };
            return JSON.parse(body).exchange_code === "NSE" ? { status: 200, body: { Success: many } } : { status: 200, body: { Success: null, Error: "No Data Found" } };
        });
        const fills = await fetchIciciFills(app, "s", TODAY, transport, NOW);
        expect(fills).toHaveLength(61);
        expect(fills[0]).toMatchObject({ quantity: 10, price: 1250, time: "" });
        expect(transport).toHaveBeenCalledTimes(3);
    });

    it("passes on ICICI's reason when the login is refused", async () => {
        const transport = vi.fn<BreezeTransport>(async () => ({ status: 200, body: { Success: null, Status: 500, Error: "Invalid session." } }));
        const err = await fetchIciciFills(app, "used", TODAY, transport, NOW).catch((e) => e);
        expect(err).toBeInstanceOf(IciciError);
        expect(err).toMatchObject({ message: "Invalid session.", loginFailed: true });
        expect(transport).toHaveBeenCalledTimes(1);
    });

    it("reports a session that expires mid-sync as a login problem", async () => {
        const transport = vi.fn<BreezeTransport>(async (url) =>
            url.endsWith("/customerdetails")
                ? { status: 200, body: { Success: { session_token: "t" } } }
                : { status: 401, body: { Success: null, Status: 401, Error: "Resource not available." } },
        );
        await expect(fetchIciciFills(app, "s", TODAY, transport, NOW)).rejects.toMatchObject({ loginFailed: true });
    });

    it("can't reach ICICI", async () => {
        const transport = vi.fn<BreezeTransport>(async () => {
            throw new Error("ECONNREFUSED");
        });
        await expect(fetchIciciFills(app, "s", TODAY, transport, NOW)).rejects.toMatchObject({ loginFailed: false, message: /Couldn't reach ICICI/ });
    });
});

describe("nodeTransport", () => {
    it("sends a JSON body on GET and parses the reply", async () => {
        const server = http.createServer((req, res) => {
            let body = "";
            req.on("data", (c) => (body += c));
            req.on("end", () => {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ method: req.method, body, appKey: req.headers["x-appkey"] }));
            });
        });
        await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
        const { port } = server.address() as AddressInfo;
        try {
            const res = await nodeTransport(`http://127.0.0.1:${port}/x`, "GET", { "X-AppKey": "k" }, '{"a":1}');
            expect(res).toEqual({ status: 200, body: { method: "GET", body: '{"a":1}', appKey: "k" } });
        } finally {
            server.close();
        }
    });
});

describe("validateIciciSync", () => {
    it("needs a session key without spaces", () => {
        expect(validateIciciSync({}).errors).toBeDefined();
        expect(validateIciciSync({ api_session: "a b" }).errors).toBeDefined();
        expect(validateIciciSync({ api_session: " 4505342 " }).data).toEqual({ api_session: "4505342" });
    });
});
