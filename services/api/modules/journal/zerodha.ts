// Zerodha (Kite Connect) live sync. XTIN's Kite Connect app key and secret
// live in the API's environment (ZERODHA_API_KEY, ZERODHA_API_SECRET). The
// trader signs in on Zerodha's own login page; Zerodha sends them back to the
// journal with a one-time `request_token`, which this module exchanges for a
// session, uses to read today's trades, and logs out straight away. No
// Zerodha password, PIN or token is ever stored by XTIN.
//
// Kite's /trades only covers the current day. Fills are paired into round-trip
// trades by brokerFills.ts.
import { createHash } from "node:crypto";
import { marketFor, pairFills, type BrokerFill, type BrokerTrade, type OpenPosition } from "./brokerFills.js";

const DEFAULT_API_URL = "https://api.kite.trade";
const LOGIN_URL = "https://kite.zerodha.com/connect/login";
const TIMEOUT_MS = 15_000;

/** ZERODHA_BASE_URL points the sync at a local stand-in for testing; it is ignored in production. */
function apiUrl(): string {
    const override = process.env.ZERODHA_BASE_URL;
    return override && process.env.NODE_ENV !== "production" ? override.replace(/\/+$/, "") : DEFAULT_API_URL;
}

export interface ZerodhaApp {
    apiKey: string;
    apiSecret: string;
}

/** XTIN's Kite Connect app from the environment, or null when it isn't set up. */
export function zerodhaApp(env: NodeJS.ProcessEnv = process.env): ZerodhaApp | null {
    const apiKey = env.ZERODHA_API_KEY?.trim();
    const apiSecret = env.ZERODHA_API_SECRET?.trim();
    return apiKey && apiSecret ? { apiKey, apiSecret } : null;
}

/** Zerodha's login page for the app; Zerodha returns to the app's registered redirect URL. */
export function zerodhaLoginUrl(app: ZerodhaApp): string {
    // ZERODHA_LOGIN_URL lets local testing use a stand-in login page.
    const base = (process.env.NODE_ENV !== "production" && process.env.ZERODHA_LOGIN_URL) || LOGIN_URL;
    return `${base}?v=3&api_key=${encodeURIComponent(app.apiKey)}`;
}

/** One row of Kite's GET /trades. */
export interface ZerodhaFill {
    trade_id: string;
    order_id?: string;
    exchange: string;
    tradingsymbol: string;
    product: string;
    average_price: number;
    quantity: number;
    transaction_type: string;
    fill_timestamp?: string | null;
    exchange_timestamp?: string | null;
    order_timestamp?: string | null;
}

export class ZerodhaError extends Error {
    /** Kite's error_type, e.g. TokenException when the login has expired or was already used. */
    code?: string;
    loginFailed: boolean;
    constructor(message: string, opts: { code?: string; loginFailed?: boolean } = {}) {
        super(message);
        this.code = opts.code;
        this.loginFailed = opts.loginFailed ?? false;
    }
}

type FetchLike = typeof fetch;
type KiteReply = { status?: string; message?: string; error_type?: string; data?: unknown };

async function call(fetchImpl: FetchLike, path: string, init: RequestInit): Promise<KiteReply> {
    let res: Response;
    try {
        res = await fetchImpl(`${apiUrl()}${path}`, {
            ...init,
            headers: { "X-Kite-Version": "3", ...(init.headers as Record<string, string>) },
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
    } catch {
        throw new ZerodhaError("Couldn't reach Zerodha. Try again in a minute.");
    }
    const body = (await res.json().catch(() => null)) as KiteReply | null;
    if (!body) throw new ZerodhaError(`Zerodha sent an unexpected reply (HTTP ${res.status}).`);
    return body;
}

/** Exchanges the login's request token for a session, reads today's trades, then logs out. */
export async function fetchTodaysZerodhaFills(app: ZerodhaApp, requestToken: string, fetchImpl: FetchLike = fetch): Promise<ZerodhaFill[]> {
    const checksum = createHash("sha256").update(app.apiKey + requestToken + app.apiSecret).digest("hex");
    const session = await call(fetchImpl, "/session/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ api_key: app.apiKey, request_token: requestToken, checksum }).toString(),
    });
    const accessToken = (session.data as { access_token?: string } | null)?.access_token;
    if (session.status !== "success" || !accessToken) {
        throw new ZerodhaError(session.message || "Zerodha refused the login. Log in again.", { code: session.error_type, loginFailed: true });
    }

    const auth = { Authorization: `token ${app.apiKey}:${accessToken}` };
    try {
        const book = await call(fetchImpl, "/trades", { method: "GET", headers: auth });
        if (book.status !== "success") throw new ZerodhaError(book.message || "Zerodha couldn't return your trades.", { code: book.error_type });
        return Array.isArray(book.data) ? (book.data as ZerodhaFill[]) : [];
    } finally {
        const qs = new URLSearchParams({ api_key: app.apiKey, access_token: accessToken }).toString();
        await call(fetchImpl, `/session/token?${qs}`, { method: "DELETE", headers: auth }).catch(() => undefined);
    }
}

// Monthly: NIFTY26DEC24500CE. Weekly: NIFTY2612824500CE (YY, month 1-9/O/N/D, DD).
const OPTION_SYMBOL = /^(.+?)(\d{2})([A-Z]{3}|[1-9OND]\d{2})(\d+(?:\.\d+)?)(CE|PE)$/;
const DERIVATIVE_EXCHANGES = new Set(["NFO", "BFO", "MCX", "CDS", "BCD", "NCO"]);

/** One Kite trade as a broker-neutral fill. */
export function toBrokerFill(fill: ZerodhaFill): BrokerFill {
    const symbol = fill.tradingsymbol.trim();
    const exchange = fill.exchange.toUpperCase();
    const derivative = DERIVATIVE_EXCHANGES.has(exchange);
    const option = derivative ? symbol.match(OPTION_SYMBOL) : null;
    const kind = option || (derivative && /(CE|PE)$/.test(symbol)) ? "option" : derivative && /FUT$/.test(symbol) ? "future" : "cash";
    const market = marketFor(exchange, kind);
    const stamp = fill.fill_timestamp || fill.exchange_timestamp || fill.order_timestamp || "";
    return {
        positionKey: `${exchange}|${symbol}|${fill.product}`,
        asset: symbol,
        market,
        contract: kind === "cash" ? null : symbol,
        type: /^MIS$/i.test(fill.product) ? "Intraday" : null,
        side: /^b/i.test(fill.transaction_type) ? "buy" : "sell",
        price: Number(fill.average_price) || 0,
        quantity: Number(fill.quantity) || 0,
        time: stamp.match(/\d{2}:\d{2}:\d{2}/)?.[0] ?? "",
        seq: String(fill.trade_id ?? ""),
        strike_price: option ? Number(option[4]) : null,
        option_type: option ? (option[5] === "CE" ? "call" : "put") : null,
    };
}

/** Pairs Kite's trades into round-trip journal trades. */
export function pairZerodhaFills(fills: ZerodhaFill[], date: string): { trades: BrokerTrade[]; open: OpenPosition[] } {
    return pairFills(fills.filter((f) => f?.tradingsymbol).map(toBrokerFill), date, "zerodha");
}
