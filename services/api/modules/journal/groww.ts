// Groww (Trade API v1) live sync. Groww has no "log in with Groww" page for
// other apps: each trader makes their own access token in Groww (Profile →
// Settings → Trading APIs → Access Token), which Groww expires at 6 AM the next
// day. The trader pastes it into the journal; XTIN uses it for this one request
// and never stores it.
//
//   1. GET /v1/order/list for the CASH and FNO segments: today's orders.
//   2. GET /v1/order/trades/{groww_order_id} for each order that filled.
//
// Groww has no single "today's trades" call, hence one trades call per filled
// order. Groww only offers cash and F&O through this API (no MCX). Fills are
// paired by brokerFills.ts.
import { istDate, marketFor, pairFills, type BrokerFill, type BrokerTrade, type OpenPosition } from "./brokerFills.js";

const DEFAULT_BASE_URL = "https://api.groww.in";
const TIMEOUT_MS = 15_000;
const SEGMENTS = ["CASH", "FNO"] as const;
const ORDER_PAGE = 100;
const TRADE_PAGE = 50;
/** Safety stop on paging, far above any real day's order count. */
const MAX_PAGES = 20;
/** Trades calls in flight at once (Groww allows 20 a second). */
const PARALLEL = 5;

/** GROWW_BASE_URL points the sync at a local stand-in for testing; it is ignored in production. */
function baseUrl(): string {
    const override = process.env.GROWW_BASE_URL;
    return override && process.env.NODE_ENV !== "production" ? override.replace(/\/+$/, "") : DEFAULT_BASE_URL;
}

/** One row of GET /v1/order/list. */
export interface GrowwOrder {
    groww_order_id: string;
    order_status?: string;
    filled_quantity?: number;
    segment?: string;
}

/** One row of GET /v1/order/trades/{groww_order_id}. */
export interface GrowwFill {
    groww_order_id?: string;
    groww_trade_id?: string;
    exchange_trade_id?: string;
    trade_status?: string;
    trading_symbol: string;
    exchange: string;
    /** CASH or FNO. */
    segment: string;
    /** CNC, MIS or NRML. */
    product: string;
    transaction_type: string;
    price: number | string;
    quantity: number | string;
    trade_date_time?: string | null;
    created_at?: string | null;
}

export class GrowwError extends Error {
    code?: string;
    loginFailed: boolean;
    constructor(message: string, opts: { code?: string; loginFailed?: boolean } = {}) {
        super(message);
        this.code = opts.code;
        this.loginFailed = opts.loginFailed ?? false;
    }
}

type FetchLike = typeof fetch;
interface GrowwReply {
    status?: string;
    payload?: Record<string, unknown>;
    error?: { code?: string; message?: string };
}

async function get(fetchImpl: FetchLike, token: string, path: string): Promise<Record<string, unknown>> {
    let res: Response;
    try {
        res = await fetchImpl(`${baseUrl()}${path}`, {
            method: "GET",
            headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "X-API-VERSION": "1.0" },
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
    } catch {
        throw new GrowwError("Couldn't reach Groww. Try again in a minute.");
    }
    const body = (await res.json().catch(() => null)) as GrowwReply | null;
    if (res.status === 401 || res.status === 403) {
        // Groww's own text here ("User not authorised…") doesn't say what to do.
        throw new GrowwError("Groww refused the access token. It may have expired (they stop at 6 AM): make a new one in Groww and paste it again.", {
            code: body?.error?.code,
            loginFailed: true,
        });
    }
    if (!res.ok || !body || body.status !== "SUCCESS") {
        throw new GrowwError(body?.error?.message || `Groww couldn't return your trades (HTTP ${res.status}).`, { code: body?.error?.code });
    }
    return body.payload ?? {};
}

async function paged<T>(load: (page: number) => Promise<T[]>, size: number): Promise<T[]> {
    const all: T[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
        const rows = await load(page);
        all.push(...rows);
        if (rows.length < size) break;
    }
    return all;
}

const list = (payload: Record<string, unknown>, key: string): unknown[] => (Array.isArray(payload[key]) ? (payload[key] as unknown[]) : []);

/** Orders that left at least one fill: worth asking Groww for their trades. */
export function hasFills(order: GrowwOrder): boolean {
    return Number(order.filled_quantity) > 0 || /^(EXECUTED|COMPLETED)$/i.test(order.order_status || "");
}

/** Reads today's orders in both segments, then the fills of each order that traded. */
export async function fetchTodaysGrowwFills(token: string, fetchImpl: FetchLike = fetch, today: string = istDate()): Promise<GrowwFill[]> {
    const orders: Array<{ id: string; segment: string }> = [];
    for (const segment of SEGMENTS) {
        const rows = await paged(
            async (page) => list(await get(fetchImpl, token, `/v1/order/list?segment=${segment}&page=${page}&page_size=${ORDER_PAGE}`), "order_list") as GrowwOrder[],
            ORDER_PAGE,
        );
        for (const o of rows) if (o?.groww_order_id && hasFills(o)) orders.push({ id: o.groww_order_id, segment });
    }

    const fills: GrowwFill[] = [];
    for (let i = 0; i < orders.length; i += PARALLEL) {
        const batch = await Promise.all(
            orders.slice(i, i + PARALLEL).map(({ id, segment }) =>
                paged(
                    async (page) =>
                        list(
                            await get(fetchImpl, token, `/v1/order/trades/${encodeURIComponent(id)}?segment=${segment}&page=${page}&page_size=${TRADE_PAGE}`),
                            "trade_list",
                        ) as GrowwFill[],
                    TRADE_PAGE,
                ).then((rows) => rows.map((r) => ({ ...r, segment: r.segment || segment, groww_order_id: r.groww_order_id || id }))),
            ),
        );
        fills.push(...batch.flat());
    }
    // Rejected or cancelled fills don't count, and an order's trades could reach back past today.
    return fills.filter((f) => !/REJECT|CANCEL|FAIL/i.test(f.trade_status || "") && (!fillDate(f) || fillDate(f) === today));
}

const IST_OFFSET_MS = 330 * 60_000;
const MARKET_OPEN = "09:00:00";
const MARKET_CLOSE = "15:45:00";
const inMarketHours = (t: string) => t >= MARKET_OPEN && t <= MARKET_CLOSE;

/** The fill's date and time in India: Groww stamps are UTC when they end in Z or carry an offset. */
function istStamp(f: Pick<GrowwFill, "trade_date_time" | "created_at">): { date: string; time: string } | null {
    const raw = (f.trade_date_time || f.created_at || "").trim();
    const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})/.exec(raw);
    if (!m) return null;
    const local = { date: m[1], time: m[2] };
    if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(raw)) return local;
    const ms = Date.parse(raw);
    if (Number.isNaN(ms)) return local;
    const ist = new Date(ms + IST_OFFSET_MS).toISOString();
    const converted = { date: ist.slice(0, 10), time: ist.slice(11, 19) };
    // Groww trades only in market hours; a "UTC" stamp that only makes sense as India time already is one.
    return !inMarketHours(converted.time) && inMarketHours(local.time) ? local : converted;
}

const fillDate = (f: GrowwFill) => istStamp(f)?.date ?? null;

/** HH:MM:SS of the fill in India time, or "" when Groww sent none. */
export function growwFillTime(f: Pick<GrowwFill, "trade_date_time" | "created_at">): string {
    return istStamp(f)?.time ?? "";
}

// NIFTY25DEC24500CE, NIFTY2512324500CE (weekly), or NSE-NIFTY-30Dec25-24500-CE.
const COMPACT_OPTION = /^(.+?)(\d{2})([A-Z]{3}|[1-9OND]\d{2})(\d+(?:\.\d+)?)(CE|PE)$/;
const DASHED_OPTION = /-(\d+(?:\.\d+)?)-(CE|PE)$/;

/** One Groww fill as a broker-neutral fill. */
export function toBrokerFill(fill: GrowwFill): BrokerFill {
    const symbol = (fill.trading_symbol || "").trim().toUpperCase();
    const exchange = (fill.exchange || "").toUpperCase();
    const derivative = /^FNO$/i.test(fill.segment || "");
    const option = derivative ? COMPACT_OPTION.exec(symbol) || DASHED_OPTION.exec(symbol) : null;
    const strike = option ? Number(option[option.length - 2]) : NaN;
    const optionType = option ? option[option.length - 1] : "";
    const kind = option ? "option" : derivative ? "future" : "cash";
    const product = (fill.product || "").toUpperCase();
    return {
        positionKey: `${exchange}|${fill.segment}|${symbol}|${product}`,
        asset: kind === "cash" ? symbol.replace(/-(EQ|BE)$/, "") : symbol,
        market: marketFor(exchange, kind),
        contract: kind === "cash" ? null : symbol,
        type: product === "MIS" ? "Intraday" : null,
        side: /^b/i.test(fill.transaction_type) ? "buy" : "sell",
        price: Number(fill.price) || 0,
        quantity: Number(fill.quantity) || 0,
        time: growwFillTime(fill),
        seq: String(fill.exchange_trade_id || fill.groww_trade_id || ""),
        strike_price: option && strike > 0 ? strike : null,
        option_type: optionType === "CE" ? "call" : optionType === "PE" ? "put" : null,
    };
}

/** Pairs Groww's fills into round-trip journal trades. */
export function pairGrowwFills(fills: GrowwFill[], date: string): { trades: BrokerTrade[]; open: OpenPosition[] } {
    return pairFills(fills.filter((f) => f?.trading_symbol).map(toBrokerFill), date, "groww");
}
