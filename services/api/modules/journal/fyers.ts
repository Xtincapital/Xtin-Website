// Fyers live sync (API v3). XTIN's Fyers app lives in the API's environment
// (FYERS_APP_ID, FYERS_SECRET_KEY, FYERS_REDIRECT_URI). The trader signs in on
// Fyers' own login page; Fyers sends them back to the journal with a one-time
// `auth_code` (and state=fyers), which this module exchanges for an access
// token, uses to read today's trade book, and logs out straight away. No Fyers
// password, PIN or token is ever stored by XTIN.
//
// The trade book only covers the current day. Fills are paired into round-trip
// trades by brokerFills.ts.
import { createHash } from "node:crypto";
import { marketFor, pairFills, type BrokerFill, type BrokerTrade, type OpenPosition } from "./brokerFills.js";

const DEFAULT_API_URL = "https://api-t1.fyers.in";
const TIMEOUT_MS = 15_000;
/** Sent as OAuth `state` so the Trades page knows the login came back from Fyers. */
export const FYERS_STATE = "fyers";

/** FYERS_BASE_URL points the sync (and its login page) at a local stand-in for testing; ignored in production. */
function apiUrl(): string {
    const override = process.env.FYERS_BASE_URL;
    return override && process.env.NODE_ENV !== "production" ? override.replace(/\/+$/, "") : DEFAULT_API_URL;
}

export interface FyersApp {
    /** The app's App ID, e.g. "ABCD1234-100". */
    appId: string;
    secretKey: string;
    /** Must match the redirect URL registered on the Fyers app exactly. */
    redirectUri: string;
}

/** XTIN's Fyers app from the environment, or null when it isn't set up. */
export function fyersApp(env: NodeJS.ProcessEnv = process.env): FyersApp | null {
    const appId = env.FYERS_APP_ID?.trim();
    const secretKey = env.FYERS_SECRET_KEY?.trim();
    const redirectUri = env.FYERS_REDIRECT_URI?.trim();
    return appId && secretKey && redirectUri ? { appId, secretKey, redirectUri } : null;
}

/** Fyers' login page for the app. */
export function fyersLoginUrl(app: FyersApp): string {
    const qs = new URLSearchParams({ client_id: app.appId, redirect_uri: app.redirectUri, response_type: "code", state: FYERS_STATE });
    return `${apiUrl()}/api/v3/generate-authcode?${qs.toString()}`;
}

/** SHA-256 of "app_id:secret", which Fyers takes in place of the secret itself. */
export const fyersAppIdHash = (app: Pick<FyersApp, "appId" | "secretKey">) => createHash("sha256").update(`${app.appId}:${app.secretKey}`).digest("hex");

/** One row of GET /api/v3/tradebook. Fyers' docs show both camelCase and snake_case names. */
export interface FyersFill {
    /** e.g. "NSE:SBIN-EQ", "NSE:NIFTY26DEC24500CE", "MCX:GOLDM26DECFUT". */
    symbol: string;
    /** 1 = buy, -1 = sell. */
    side: number | string;
    /** 10 = NSE, 11 = MCX, 12 = BSE. */
    exchange?: number;
    /** 10 = cash, 11 = equity derivatives, 12 = currency, 20 = commodity. */
    segment?: number;
    productType?: string;
    product_type?: string;
    tradedQty?: number;
    traded_qty?: number;
    tradePrice?: number;
    trade_price?: number;
    /** "07-Dec-2026 10:15:30", or epoch seconds. */
    orderDateTime?: string | number;
    tradeNumber?: string;
    orderNumber?: string;
}

export class FyersError extends Error {
    code?: number | string;
    loginFailed: boolean;
    constructor(message: string, opts: { code?: number | string; loginFailed?: boolean } = {}) {
        super(message);
        this.code = opts.code;
        this.loginFailed = opts.loginFailed ?? false;
    }
}

type FetchLike = typeof fetch;
type FyersReply = { s?: string; code?: number; message?: string; access_token?: string; tradeBook?: unknown; data?: unknown };

async function call(fetchImpl: FetchLike, path: string, init: RequestInit): Promise<FyersReply> {
    let res: Response;
    try {
        res = await fetchImpl(`${apiUrl()}${path}`, {
            ...init,
            headers: { Accept: "application/json", ...(init.headers as Record<string, string>) },
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
    } catch {
        throw new FyersError("Couldn't reach Fyers. Try again in a minute.");
    }
    const body = (await res.json().catch(() => null)) as FyersReply | null;
    if (!body) throw new FyersError(`Fyers sent an unexpected reply (HTTP ${res.status}).`);
    return body;
}

/** Exchanges the login's auth_code for an access token, reads today's trades, then logs out. */
export async function fetchTodaysFyersFills(app: FyersApp, authCode: string, fetchImpl: FetchLike = fetch): Promise<FyersFill[]> {
    const token = await call(fetchImpl, "/api/v3/validate-authcode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ grant_type: "authorization_code", appIdHash: fyersAppIdHash(app), code: authCode }),
    });
    if (token.s !== "ok" || !token.access_token) {
        throw new FyersError(token.message || "Fyers refused the login. Log in again.", { code: token.code, loginFailed: true });
    }

    const auth = { Authorization: `${app.appId}:${token.access_token}` };
    try {
        const book = await call(fetchImpl, "/api/v3/tradebook", { method: "GET", headers: auth });
        if (book.s !== "ok") throw new FyersError(book.message || "Fyers couldn't return your trades.", { code: book.code });
        const rows = book.tradeBook ?? book.data;
        return Array.isArray(rows) ? (rows as FyersFill[]) : [];
    } finally {
        await call(fetchImpl, "/api/v3/logout", { method: "POST", headers: auth }).catch(() => undefined);
    }
}

const EXCHANGES: Record<number, string> = { 10: "NSE", 11: "MCX", 12: "BSE" };
// Compact: NIFTY26DEC24500CE (monthly) or NIFTY26D0824500CE (weekly).
const OPTION = /^(.+?)(\d{2})([A-Z]{3}|[1-9OND]\d{2})(\d+(?:\.\d+)?)(CE|PE)$/;

/** Fill time, HH:MM:SS India time, from "07-Dec-2026 10:15:30" or epoch seconds. */
export function fyersFillTime(value: FyersFill["orderDateTime"]): string {
    if (typeof value === "number" || /^\d{9,13}$/.test(String(value ?? ""))) {
        const n = Number(value);
        const date = new Date(n > 1e11 ? n : n * 1000);
        return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(date);
    }
    return String(value ?? "").match(/\d{2}:\d{2}:\d{2}/)?.[0] ?? "";
}

/** One Fyers trade as a broker-neutral fill. */
export function toBrokerFill(fill: FyersFill): BrokerFill {
    const [prefix, rest] = fill.symbol.includes(":") ? fill.symbol.split(":", 2) : ["", fill.symbol];
    const symbol = (rest || "").trim();
    const exchange = (prefix || EXCHANGES[Number(fill.exchange)] || "").toUpperCase();
    const segment = Number(fill.segment);
    const option = symbol.match(OPTION);
    const derivative = segment === 11 || segment === 12 || segment === 20 || /FUT$/.test(symbol) || Boolean(option);
    const kind = option ? "option" : derivative && /FUT$/.test(symbol) ? "future" : "cash";
    const venue = segment === 20 || exchange === "MCX" ? "MCX" : segment === 12 ? "CDS" : exchange;
    const product = fill.productType ?? fill.product_type ?? "";
    return {
        positionKey: `${exchange}|${symbol}|${product}`,
        // "SBIN-EQ" style suffixes are dropped for cash equity.
        asset: kind === "cash" ? symbol.replace(/-(EQ|BE)$/i, "") : symbol,
        market: marketFor(venue, kind),
        contract: kind === "cash" ? null : symbol,
        type: /^INTRADAY$/i.test(product) ? "Intraday" : null,
        side: Number(fill.side) === -1 || /^s/i.test(String(fill.side)) ? "sell" : "buy",
        price: Number(fill.tradePrice ?? fill.trade_price) || 0,
        quantity: Number(fill.tradedQty ?? fill.traded_qty) || 0,
        time: fyersFillTime(fill.orderDateTime),
        seq: String(fill.tradeNumber ?? fill.orderNumber ?? ""),
        strike_price: option ? Number(option[4]) : null,
        option_type: option?.[5] === "CE" ? "call" : option?.[5] === "PE" ? "put" : null,
    };
}

/** Pairs Fyers' trades into round-trip journal trades. */
export function pairFyersFills(fills: FyersFill[], date: string): { trades: BrokerTrade[]; open: OpenPosition[] } {
    return pairFills(fills.filter((f) => f?.symbol).map(toBrokerFill), date, "fyers");
}
