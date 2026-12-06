// Angel One (SmartAPI) live sync: log in with the user's own SmartAPI key,
// client code, PIN and the 6-digit code from their authenticator app, read
// today's trade book, and turn its fills into journal trades.
//
// Nothing here is stored: the credentials are used for this one request and
// the session is logged out right after. The trade book only ever holds the
// current day's fills (SmartAPI has no history endpoint). Fills are paired
// into round-trip trades by brokerFills.ts.
import { marketFor, pairFills as pairBrokerFills, type BrokerFill, type BrokerTrade, type OpenPosition } from "./brokerFills.js";

export { istDate } from "./brokerFills.js";
export type { OpenPosition } from "./brokerFills.js";
export type AngelOneTrade = BrokerTrade;

const DEFAULT_BASE_URL = "https://apiconnect.angelone.in";
const TIMEOUT_MS = 15_000;

/** ANGELONE_BASE_URL points the sync at a local stand-in for testing; it is ignored in production. */
function baseUrl(): string {
    const override = process.env.ANGELONE_BASE_URL;
    return override && process.env.NODE_ENV !== "production" ? override.replace(/\/+$/, "") : DEFAULT_BASE_URL;
}

export interface AngelOneCredentials {
    api_key: string;
    client_code: string;
    pin: string;
    totp: string;
}

/** One row of SmartAPI's getTradeBook. Numbers arrive as strings. */
export interface AngelOneFill {
    exchange: string;
    producttype: string;
    tradingsymbol: string;
    instrumenttype?: string;
    strikeprice?: string | number;
    optiontype?: string;
    transactiontype: string;
    fillprice: string | number;
    fillsize: string | number;
    orderid?: string;
    fillid?: string;
    filltime: string;
}

export class AngelOneError extends Error {
    /** Angel One's own error code (e.g. AB1050 for a wrong authenticator code), when it sent one. */
    code?: string;
    /** True when the user's credentials were refused, as opposed to Angel One being unreachable. */
    loginFailed: boolean;
    constructor(message: string, opts: { code?: string; loginFailed?: boolean } = {}) {
        super(message);
        this.code = opts.code;
        this.loginFailed = opts.loginFailed ?? false;
    }
}

type FetchLike = typeof fetch;

function headers(apiKey: string, jwt?: string): Record<string, string> {
    return {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-UserType": "USER",
        "X-SourceID": "WEB",
        // Required by SmartAPI; it doesn't check them against the caller.
        "X-ClientLocalIP": "127.0.0.1",
        "X-ClientPublicIP": "127.0.0.1",
        "X-MACAddress": "00:00:00:00:00:00",
        "X-PrivateKey": apiKey,
        ...(jwt ? { Authorization: `Bearer ${jwt}` } : {}),
    };
}

async function call(fetchImpl: FetchLike, path: string, init: RequestInit): Promise<{ status?: boolean; message?: string; errorcode?: string; data?: unknown }> {
    let res: Response;
    try {
        res = await fetchImpl(`${baseUrl()}${path}`, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
        throw new AngelOneError("Couldn't reach Angel One. Try again in a minute.");
    }
    const body = await res.json().catch(() => null);
    if (!body) throw new AngelOneError(`Angel One sent an unexpected reply (HTTP ${res.status}).`);
    return body;
}

/** Logs in, reads today's trade book, logs out. Credentials are never kept. */
export async function fetchTodaysFills(creds: AngelOneCredentials, fetchImpl: FetchLike = fetch): Promise<AngelOneFill[]> {
    const login = await call(fetchImpl, "/rest/auth/angelbroking/user/v1/loginByPassword", {
        method: "POST",
        headers: headers(creds.api_key),
        body: JSON.stringify({ clientcode: creds.client_code, password: creds.pin, totp: creds.totp }),
    });
    const jwt = (login.data as { jwtToken?: string } | null)?.jwtToken;
    if (!login.status || !jwt) {
        throw new AngelOneError(login.message || "Angel One refused the login.", { code: login.errorcode, loginFailed: true });
    }

    try {
        const book = await call(fetchImpl, "/rest/secure/angelbroking/order/v1/getTradeBook", { method: "GET", headers: headers(creds.api_key, jwt) });
        if (!book.status) throw new AngelOneError(book.message || "Angel One couldn't return your trade book.", { code: book.errorcode });
        // No trades today comes back as data: null.
        return Array.isArray(book.data) ? (book.data as AngelOneFill[]) : [];
    } finally {
        await call(fetchImpl, "/rest/secure/angelbroking/user/v1/logout", {
            method: "POST",
            headers: headers(creds.api_key, jwt),
            body: JSON.stringify({ clientcode: creds.client_code }),
        }).catch(() => undefined);
    }
}

const num = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
};

function marketOf(fill: AngelOneFill): string {
    const instrument = (fill.instrumenttype || "").toUpperCase();
    return marketFor(fill.exchange, instrument.startsWith("OPT") ? "option" : instrument.startsWith("FUT") ? "future" : "cash");
}

/** One trade book row as a broker-neutral fill. */
export function toBrokerFill(fill: AngelOneFill): BrokerFill {
    const market = marketOf(fill);
    const symbol = fill.tradingsymbol.trim();
    const strike = num(fill.strikeprice);
    const optionType = (fill.optiontype || "").toUpperCase();
    return {
        positionKey: `${fill.exchange}|${symbol}|${fill.producttype}`,
        // "SBIN-EQ" → "SBIN"; derivatives keep their full contract name.
        asset: market === "Equity" ? symbol.replace(/-(EQ|BE|BZ|SM|ST)$/i, "") : symbol,
        market,
        contract: market === "Equity" ? null : symbol,
        // Only intraday maps cleanly onto the journal's trading styles; the rest is left for the user.
        type: /^(INTRADAY|MIS)$/i.test(fill.producttype) ? "Intraday" : null,
        side: /^b/i.test(fill.transactiontype) ? "buy" : "sell",
        price: num(fill.fillprice),
        quantity: num(fill.fillsize),
        time: fill.filltime.slice(0, 8),
        seq: String(fill.fillid ?? ""),
        strike_price: strike > 0 ? strike : null,
        option_type: optionType === "CE" ? "call" : optionType === "PE" ? "put" : null,
    };
}

/** Pairs an Angel One trade book into round-trip journal trades. */
export function pairFills(fills: AngelOneFill[], date: string): { trades: AngelOneTrade[]; open: OpenPosition[] } {
    return pairBrokerFills(fills.filter((f) => f?.tradingsymbol).map(toBrokerFill), date, "angel-one");
}
