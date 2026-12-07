// ICICI Direct (Breeze API v1) live sync. XTIN's Breeze app lives in the API's
// environment (ICICI_API_KEY, ICICI_SECRET_KEY); its redirect URL is set on the
// app in ICICI's API portal. The trader signs in on ICICI's own login page,
// which sends them back to the journal with a one-time `apisession` key.
//
//   1. customerdetails: swap the apisession for a session token.
//   2. trades (list): the range's orders that traded, on NSE and NFO, read in
//      windows of WINDOW_DAYS.
//   3. trades (detail): each order's fills, with their exchange times. Skipped
//      when there are more than MAX_DETAIL_ORDERS orders (a long range), to stay
//      inside Breeze's 100 calls a minute; the list's average prices are used.
//
// Breeze has no logout call; the session is used for this one request and
// never stored. Fills are paired by brokerFills.ts.
//
// Breeze reads its parameters from a JSON body even on GET requests, which
// fetch() refuses to send, so requests go through node:http(s) directly.
import { createHash } from "node:crypto";
import http from "node:http";
import https from "node:https";
import { marketFor, pairFills, type BrokerFill, type BrokerTrade, type OpenPosition } from "./brokerFills.js";
import { addDays, type TradeRange } from "./brokerSync.js";

const DEFAULT_BASE_URL = "https://api.icicidirect.com";
const TIMEOUT_MS = 15_000;
/** Breeze serves NSE cash and NSE F&O only. */
const EXCHANGES = ["NSE", "NFO"] as const;
/** Detail calls in flight at once (Breeze allows 100 calls a minute). */
const PARALLEL = 4;
/** Most orders read fill by fill in one sync, well inside Breeze's 100-a-minute limit. */
const MAX_DETAIL_ORDERS = 60;
/** Days per trades-list call. */
const WINDOW_DAYS = 30;

/** ICICI_BASE_URL points the sync (and its login page) at a local stand-in for testing; ignored in production. */
function baseUrl(): string {
    const override = process.env.ICICI_BASE_URL;
    return override && process.env.NODE_ENV !== "production" ? override.replace(/\/+$/, "") : DEFAULT_BASE_URL;
}

export interface IciciApp {
    apiKey: string;
    secretKey: string;
}

/** XTIN's Breeze app from the environment, or null when it isn't set up. */
export function iciciApp(env: NodeJS.ProcessEnv = process.env): IciciApp | null {
    const apiKey = env.ICICI_API_KEY?.trim();
    const secretKey = env.ICICI_SECRET_KEY?.trim();
    return apiKey && secretKey ? { apiKey, secretKey } : null;
}

/** ICICI's login page for the app; it returns to the app's redirect URL with ?apisession=…. */
export function iciciLoginUrl(app: IciciApp): string {
    return `${baseUrl()}/apiuser/login?api_key=${encodeURIComponent(app.apiKey)}`;
}

/** One row of the trade list. Numbers arrive as strings. */
export interface IciciOrder {
    trade_date?: string;
    stock_code: string;
    action: string;
    quantity: string | number;
    average_cost: string | number;
    /** cash, margin, futures, options, btst, ... */
    product_type?: string;
    exchange_code: string;
    order_id: string;
    expiry_date?: string | null;
    /** Call, Put or Others. */
    right?: string | null;
    strike_price?: string | number | null;
}

/** One row of the trade detail of an order (one fill). */
export interface IciciTradeDetail {
    exchange_trade_id?: string;
    trade_id?: string;
    executed_quantity: string | number;
    execution_price: string | number;
    /** "B" or "S". */
    action?: string;
    /** "07-Dec-2026 10:41:24". */
    exchange_trade_time?: string;
}

/** A fill with what the order list knows about its contract. */
export interface IciciFill {
    order: IciciOrder;
    quantity: number;
    price: number;
    time: string;
    seq: string;
}

export class IciciError extends Error {
    code?: string;
    loginFailed: boolean;
    constructor(message: string, opts: { code?: string; loginFailed?: boolean } = {}) {
        super(message);
        this.code = opts.code;
        this.loginFailed = opts.loginFailed ?? false;
    }
}

/** Sends a request with a JSON body (on GET too) and returns the parsed reply. */
export type BreezeTransport = (url: string, method: "GET", headers: Record<string, string>, body: string) => Promise<{ status: number; body: unknown }>;

export const nodeTransport: BreezeTransport = (url, method, headers, body) =>
    new Promise((resolve, reject) => {
        const target = new URL(url);
        const client = target.protocol === "http:" ? http : https;
        const req = client.request(
            target,
            { method, headers: { ...headers, "Content-Length": Buffer.byteLength(body) }, timeout: TIMEOUT_MS },
            (res) => {
                let text = "";
                res.setEncoding("utf8");
                res.on("data", (c) => (text += c));
                res.on("end", () => {
                    let parsed: unknown = null;
                    try {
                        parsed = JSON.parse(text);
                    } catch {
                        // left null: reported below as an unexpected reply
                    }
                    resolve({ status: res.statusCode ?? 0, body: parsed });
                });
            },
        );
        req.on("timeout", () => req.destroy(new Error("timeout")));
        req.on("error", reject);
        req.end(body);
    });

interface BreezeReply {
    Success?: unknown;
    Status?: number;
    Error?: string | null;
}

/** Breeze's own words for a session that's gone or never was. */
const SESSION_ERRORS = /invalid session|resource not available|session.*expired/i;

async function call(transport: BreezeTransport, url: string, headers: Record<string, string>, body: string): Promise<BreezeReply> {
    let res: { status: number; body: unknown };
    try {
        res = await transport(url, "GET", headers, body);
    } catch {
        throw new IciciError("Couldn't reach ICICI Direct. Try again in a minute.");
    }
    const reply = res.body as BreezeReply | null;
    if (!reply || typeof reply !== "object") throw new IciciError(`ICICI Direct sent an unexpected reply (HTTP ${res.status}).`);
    return reply;
}

/** X-Timestamp: ISO 8601 UTC to the second, with ".000Z". */
export const breezeTimestamp = (now: Date = new Date()) => `${now.toISOString().slice(0, 19)}.000Z`;

/** X-Checksum: "token " + SHA-256 of timestamp + body + secret. */
export const breezeChecksum = (timestamp: string, body: string, secret: string) =>
    `token ${createHash("sha256").update(timestamp + body + secret).digest("hex")}`;

/** Breeze dates: "07-Dec-2026" (and "07-Dec-2026 10:41:24"). */
const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
export function breezeDate(value: string | null | undefined): string | null {
    const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})/.exec((value || "").trim());
    if (!m) return null;
    const month = MONTHS.indexOf(m[2].toUpperCase());
    return month < 0 ? null : `${m[3]}-${String(month + 1).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
}

/** Logs in with the apisession, then reads the range's fills on NSE and NFO. */
export async function fetchIciciFills(
    app: IciciApp,
    apiSession: string,
    range: TradeRange,
    transport: BreezeTransport = nodeTransport,
    now: () => Date = () => new Date(),
): Promise<IciciFill[]> {
    const api = `${baseUrl()}/breezeapi/api/v1`;
    const login = await call(transport, `${api}/customerdetails`, { "Content-Type": "application/json" }, JSON.stringify({ SessionToken: apiSession, AppKey: app.apiKey }));
    const details = login.Success as { session_token?: unknown } | null | undefined;
    const sessionToken = typeof details?.session_token === "string" ? details.session_token : "";
    if (!sessionToken) {
        throw new IciciError(login.Error || "ICICI Direct refused the login. Log in again.", { loginFailed: true });
    }

    const signed = async (payload: Record<string, string>) => {
        const body = JSON.stringify(payload);
        const timestamp = breezeTimestamp(now());
        const reply = await call(
            transport,
            `${api}/trades`,
            {
                "Content-Type": "application/json",
                "X-Checksum": breezeChecksum(timestamp, body, app.secretKey),
                "X-Timestamp": timestamp,
                "X-AppKey": app.apiKey,
                "X-SessionToken": sessionToken,
            },
            body,
        );
        if (reply.Error && SESSION_ERRORS.test(reply.Error)) throw new IciciError(reply.Error, { loginFailed: true });
        return reply;
    };

    // Breeze reads the date part of these; mid-morning UTC is the same day in India.
    const at = (date: string) => `${date}T06:00:00.000Z`;
    const orders: IciciOrder[] = [];
    for (let start = range.from; start <= range.to; start = addDays(start, WINDOW_DAYS)) {
        const end = addDays(start, WINDOW_DAYS - 1) < range.to ? addDays(start, WINDOW_DAYS - 1) : range.to;
        for (const exchange of EXCHANGES) {
            const reply = await signed({ from_date: at(start), to_date: at(end), exchange_code: exchange, product_type: "", action: "", stock_code: "" });
            // An empty window comes back as an error ("No Data Found") rather than an empty list.
            if (!Array.isArray(reply.Success)) {
                if (reply.Error && !/no data/i.test(reply.Error)) throw new IciciError(reply.Error);
                continue;
            }
            for (const row of reply.Success as IciciOrder[]) {
                if (!row?.order_id || !row.stock_code) continue;
                const date = breezeDate(row.trade_date);
                if (date && (date < range.from || date > range.to)) continue;
                orders.push({ ...row, exchange_code: row.exchange_code || exchange });
            }
        }
    }

    // The list has one row per order with an average price; the detail call gives each fill and its time.
    const byOrder = new Map<string, IciciOrder>();
    for (const o of orders) if (!byOrder.has(`${o.exchange_code}|${o.order_id}`)) byOrder.set(`${o.exchange_code}|${o.order_id}`, o);
    const unique = [...byOrder.values()];
    const listRow = (order: IciciOrder): IciciFill => ({ order, quantity: Number(order.quantity) || 0, price: Number(order.average_cost) || 0, time: "", seq: order.order_id });
    if (unique.length > MAX_DETAIL_ORDERS) return unique.map(listRow);

    const fills: IciciFill[] = [];
    for (let i = 0; i < unique.length; i += PARALLEL) {
        const batch = await Promise.all(
            unique.slice(i, i + PARALLEL).map(async (order): Promise<IciciFill[]> => {
                const reply = await signed({ exchange_code: order.exchange_code, order_id: order.order_id });
                const details = (Array.isArray(reply.Success) ? reply.Success : []) as IciciTradeDetail[];
                const parsed = details
                    .map((d) => ({
                        order,
                        quantity: Number(d.executed_quantity) || 0,
                        price: Number(d.execution_price) || 0,
                        time: (d.exchange_trade_time || "").match(/\d{2}:\d{2}:\d{2}/)?.[0] ?? "",
                        seq: String(d.exchange_trade_id || d.trade_id || ""),
                    }))
                    .filter((f) => f.quantity > 0 && f.price > 0);
                // No detail: fall back to the list row's total and average price.
                return parsed.length ? parsed : [listRow(order)];
            }),
        );
        fills.push(...batch.flat());
    }
    return fills;
}

/** One ICICI fill as a broker-neutral fill. */
export function toBrokerFill(fill: IciciFill): BrokerFill {
    const { order } = fill;
    const exchange = (order.exchange_code || "").toUpperCase();
    const product = (order.product_type || "").toLowerCase();
    const right = (order.right || "").toLowerCase();
    const strike = Number(order.strike_price);
    const isOption = product === "options" || right === "call" || right === "put";
    const kind = isOption ? "option" : product === "futures" || exchange === "NFO" ? "future" : "cash";
    const stock = (order.stock_code || "").trim().toUpperCase();
    const expiry = (order.expiry_date || "").trim().toUpperCase();
    const contract =
        kind === "cash"
            ? null
            : [stock, expiry, kind === "option" && strike > 0 ? String(strike) : "", kind === "option" ? (right === "put" ? "PE" : "CE") : "FUT"]
                  .filter(Boolean)
                  .join(" ");
    return {
        positionKey: `${exchange}|${contract ?? stock}|${product}`,
        asset: kind === "cash" ? stock : (contract as string),
        market: marketFor(exchange, kind),
        contract,
        // In Breeze, "margin" is the intraday product.
        type: product === "margin" ? "Intraday" : null,
        side: /^b/i.test(order.action) ? "buy" : "sell",
        price: fill.price,
        quantity: fill.quantity,
        time: fill.time,
        ...(breezeDate(order.trade_date) ? { date: breezeDate(order.trade_date)! } : {}),
        seq: fill.seq,
        strike_price: kind === "option" && strike > 0 ? strike : null,
        option_type: kind !== "option" ? null : right === "put" ? "put" : "call",
    };
}

/** Pairs ICICI Direct's fills into round-trip journal trades. `date` is the day of fills without a trade date. */
export function pairIciciFills(fills: IciciFill[], date: string): { trades: BrokerTrade[]; open: OpenPosition[] } {
    return pairFills(fills.filter((f) => f.order?.stock_code).map(toBrokerFill), date, "icici");
}
