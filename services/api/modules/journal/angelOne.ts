// Angel One (SmartAPI) live sync: log in with the user's own SmartAPI key,
// client code, PIN and the 6-digit code from their authenticator app, read
// today's trade book, and turn its fills into journal trades.
//
// Nothing here is stored: the credentials are used for this one request and
// the session is logged out right after. The trade book only ever holds the
// current day's fills (SmartAPI has no history endpoint).
//
// A trade book has one row per fill (each buy and each sell). A journal trade
// is a round trip, so fills of the same contract and product are paired in
// time order: a position opened from flat and taken back to flat becomes one
// trade, with the average entry and exit prices. Positions not back to flat by
// the end of the book (opened today and still held, or opened on an earlier
// day and closed today) can't be paired and are reported instead of saved.
import { computeTradePnl } from "./importParsers.js";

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

export interface AngelOneTrade {
    date: string;
    exit_date: string;
    entry_time: string;
    exit_time: string;
    time_zone: "Asia/Kolkata";
    type: string | null;
    market: string;
    asset: string;
    contract: string | null;
    currency: "INR";
    quantity: number;
    entry_price: number;
    exit_price: number;
    brokerage: number;
    buy_sell: "buy" | "sell";
    pnl: number;
    strike_price: number | null;
    option_type: "call" | "put" | null;
    notes: string;
    tags: string[];
}

export interface OpenPosition {
    asset: string;
    side: "long" | "short";
    quantity: number;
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
const round = (n: number, dp = 4) => Math.round(n * 10 ** dp) / 10 ** dp;

/** Today in India, as YYYY-MM-DD (the trade book is always the current IST trading day). */
export function istDate(now: Date = new Date()): string {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

function marketOf(fill: AngelOneFill): string {
    const exchange = fill.exchange.toUpperCase();
    const instrument = (fill.instrumenttype || "").toUpperCase();
    if (exchange === "MCX" || exchange === "NCDEX") return "Commodities";
    if (exchange === "CDS") return "Forex";
    if (instrument.startsWith("OPT")) return "Options";
    if (instrument.startsWith("FUT")) return "Futures";
    return "Equity";
}

/** "SBIN-EQ" → "SBIN"; derivatives keep their full contract name. */
function assetOf(fill: AngelOneFill): string {
    const symbol = fill.tradingsymbol.trim();
    return marketOf(fill) === "Equity" ? symbol.replace(/-(EQ|BE|BZ|SM|ST)$/i, "") : symbol;
}

function typeOf(product: string): string | null {
    // Only intraday maps cleanly onto the journal's trading styles; anything
    // else is left for the user to fill in rather than guessed.
    return /^(INTRADAY|MIS)$/i.test(product) ? "Intraday" : null;
}

function optionTypeOf(fill: AngelOneFill): "call" | "put" | null {
    const t = (fill.optiontype || "").toUpperCase();
    return t === "CE" ? "call" : t === "PE" ? "put" : null;
}

interface Cycle {
    side: "buy" | "sell";
    entryQty: number;
    entryValue: number;
    exitQty: number;
    exitValue: number;
    entryTime: string;
    exitTime: string;
}

/** Pairs a trade book's fills into round-trip trades (see the header comment). */
export function pairFills(fills: AngelOneFill[], date: string): { trades: AngelOneTrade[]; open: OpenPosition[] } {
    const groups = new Map<string, AngelOneFill[]>();
    for (const fill of fills) {
        if (!fill?.tradingsymbol || num(fill.fillsize) <= 0) continue;
        const key = `${fill.exchange}|${fill.tradingsymbol}|${fill.producttype}`;
        const list = groups.get(key);
        if (list) list.push(fill);
        else groups.set(key, [fill]);
    }

    const trades: AngelOneTrade[] = [];
    const open: OpenPosition[] = [];

    for (const group of groups.values()) {
        group.sort((a, b) => a.filltime.localeCompare(b.filltime) || String(a.fillid ?? "").localeCompare(String(b.fillid ?? "")));
        const first = group[0];
        const asset = assetOf(first);
        const market = marketOf(first);
        const strike = num(first.strikeprice);

        let position = 0; // signed: + long, - short
        let cycle: Cycle | null = null;

        for (const fill of group) {
            const side: "buy" | "sell" = /^b/i.test(fill.transactiontype) ? "buy" : "sell";
            const price = num(fill.fillprice);
            const time = fill.filltime.slice(0, 8);
            let remaining = num(fill.fillsize);

            while (remaining > 0) {
                if (!cycle) cycle = { side, entryQty: 0, entryValue: 0, exitQty: 0, exitValue: 0, entryTime: time, exitTime: time };
                if (side === cycle.side) {
                    cycle.entryQty += remaining;
                    cycle.entryValue += remaining * price;
                    position += side === "buy" ? remaining : -remaining;
                    remaining = 0;
                } else {
                    // A fill bigger than the position closes it and opens the other way.
                    const closing = Math.min(remaining, Math.abs(position));
                    cycle.exitQty += closing;
                    cycle.exitValue += closing * price;
                    cycle.exitTime = time;
                    position += side === "buy" ? closing : -closing;
                    remaining -= closing;
                    if (position === 0) {
                        const entry = round(cycle.entryValue / cycle.entryQty);
                        const exit = round(cycle.exitValue / cycle.exitQty);
                        trades.push({
                            date,
                            exit_date: date,
                            entry_time: cycle.entryTime,
                            exit_time: cycle.exitTime,
                            time_zone: "Asia/Kolkata",
                            type: typeOf(first.producttype),
                            market,
                            asset,
                            contract: market === "Equity" ? null : first.tradingsymbol,
                            currency: "INR",
                            quantity: cycle.entryQty,
                            entry_price: entry,
                            exit_price: exit,
                            // The trade book doesn't carry charges.
                            brokerage: 0,
                            buy_sell: cycle.side,
                            pnl: computeTradePnl({ buy_sell: cycle.side, quantity: cycle.entryQty, entry_price: entry, exit_price: exit, brokerage: 0 })!,
                            strike_price: strike > 0 ? strike : null,
                            option_type: optionTypeOf(first),
                            notes: "",
                            tags: ["angel-one"],
                        });
                        cycle = null;
                    }
                }
            }
        }

        if (position !== 0) open.push({ asset, side: position > 0 ? "long" : "short", quantity: Math.abs(position) });
    }

    trades.sort((a, b) => a.entry_time.localeCompare(b.entry_time));
    return { trades, open };
}
