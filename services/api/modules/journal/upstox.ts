// Upstox live sync (API v2). XTIN's Upstox app lives in the API's environment
// (UPSTOX_API_KEY, UPSTOX_API_SECRET, UPSTOX_REDIRECT_URI). The trader signs in
// on Upstox's own login page; Upstox sends them back to the journal with a
// one-time `code`, which this module exchanges for an access token, uses to
// read today's trades, and logs out straight away. No Upstox password, PIN or
// token is ever stored by XTIN.
//
// Today's trades come from get-trades-for-day (with times and products); past
// days from the trade history report (charges/historical-trades: last three
// financial years, dates but no times or products). Fills are paired into
// round-trip trades by brokerFills.ts.
import { marketFor, pairFills, type BrokerFill, type BrokerTrade, type OpenPosition } from "./brokerFills.js";
import { addDays, type TradeRange } from "./brokerSync.js";

const DEFAULT_API_URL = "https://api.upstox.com";
const TIMEOUT_MS = 15_000;
/** Sent as OAuth `state` so the Trades page knows the login came back from Upstox. */
export const UPSTOX_STATE = "upstox";

/** UPSTOX_BASE_URL points the sync (and its login page) at a local stand-in for testing; ignored in production. */
function apiUrl(): string {
    const override = process.env.UPSTOX_BASE_URL;
    return override && process.env.NODE_ENV !== "production" ? override.replace(/\/+$/, "") : DEFAULT_API_URL;
}

export interface UpstoxApp {
    apiKey: string;
    apiSecret: string;
    /** Must match the redirect URL registered on the Upstox app exactly. */
    redirectUri: string;
}

/** XTIN's Upstox app from the environment, or null when it isn't set up. */
export function upstoxApp(env: NodeJS.ProcessEnv = process.env): UpstoxApp | null {
    const apiKey = env.UPSTOX_API_KEY?.trim();
    const apiSecret = env.UPSTOX_API_SECRET?.trim();
    const redirectUri = env.UPSTOX_REDIRECT_URI?.trim();
    return apiKey && apiSecret && redirectUri ? { apiKey, apiSecret, redirectUri } : null;
}

/** Upstox's login page for the app. */
export function upstoxLoginUrl(app: UpstoxApp): string {
    const qs = new URLSearchParams({ response_type: "code", client_id: app.apiKey, redirect_uri: app.redirectUri, state: UPSTOX_STATE });
    return `${apiUrl()}/v2/login/authorization/dialog?${qs.toString()}`;
}

/** One row of GET /v2/order/trades/get-trades-for-day. */
export interface UpstoxFill {
    trade_id: string;
    order_id?: string;
    exchange: string;
    /** e.g. "NSE_EQ|INE002A01018" or "NSE_FO|43919": the part before | is the segment. */
    instrument_token?: string;
    trading_symbol?: string;
    tradingsymbol?: string;
    product: string;
    transaction_type: string;
    quantity: number;
    average_price: number;
    exchange_timestamp?: string | null;
    order_timestamp?: string | null;
}

/** One row of GET /v2/charges/historical-trades. */
export interface UpstoxHistoryFill {
    exchange: string;
    /** EQ, FO, COM, CD or MF. */
    segment: string;
    option_type?: string | null;
    quantity: number;
    price: number;
    trade_id: string;
    /** YYYY-MM-DD. */
    trade_date: string;
    transaction_type: string;
    scrip_name?: string;
    symbol?: string;
    strike_price?: string | number | null;
    /** YYYY-MM-DD, empty for cash. */
    expiry?: string | null;
}

export interface UpstoxBooks {
    /** Today's trades, when the range includes today. */
    day: UpstoxFill[];
    /** Trades of the range's past days. */
    history: UpstoxHistoryFill[];
}

export class UpstoxError extends Error {
    code?: string;
    loginFailed: boolean;
    constructor(message: string, opts: { code?: string; loginFailed?: boolean } = {}) {
        super(message);
        this.code = opts.code;
        this.loginFailed = opts.loginFailed ?? false;
    }
}

type FetchLike = typeof fetch;
type UpstoxReply = {
    status?: string;
    access_token?: string;
    data?: unknown;
    errors?: Array<{ errorCode?: string; error_code?: string; message?: string }>;
};

async function call(fetchImpl: FetchLike, path: string, init: RequestInit): Promise<UpstoxReply> {
    let res: Response;
    try {
        res = await fetchImpl(`${apiUrl()}${path}`, {
            ...init,
            headers: { Accept: "application/json", ...(init.headers as Record<string, string>) },
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
    } catch {
        throw new UpstoxError("Couldn't reach Upstox. Try again in a minute.");
    }
    const body = (await res.json().catch(() => null)) as UpstoxReply | null;
    if (!body) throw new UpstoxError(`Upstox sent an unexpected reply (HTTP ${res.status}).`);
    return body;
}

const firstError = (reply: UpstoxReply) => reply.errors?.[0];

const HISTORY_PAGE_SIZE = 1000;
const MAX_HISTORY_PAGES = 50;

/** Exchanges the login's code for an access token, reads the range's trades, then logs out. */
export async function fetchUpstoxFills(app: UpstoxApp, code: string, range: TradeRange, today: string, fetchImpl: FetchLike = fetch): Promise<UpstoxBooks> {
    const token = await call(fetchImpl, "/v2/login/authorization/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
            code,
            client_id: app.apiKey,
            client_secret: app.apiSecret,
            redirect_uri: app.redirectUri,
            grant_type: "authorization_code",
        }).toString(),
    });
    if (!token.access_token) {
        const e = firstError(token);
        throw new UpstoxError(e?.message || "Upstox refused the login. Log in again.", { code: e?.errorCode || e?.error_code, loginFailed: true });
    }

    const auth = { Authorization: `Bearer ${token.access_token}` };
    const read = async (path: string) => {
        const reply = await call(fetchImpl, path, { method: "GET", headers: auth });
        if (reply.status !== "success") {
            const e = firstError(reply);
            throw new UpstoxError(e?.message || "Upstox couldn't return your trades.", { code: e?.errorCode || e?.error_code });
        }
        return reply;
    };
    try {
        const books: UpstoxBooks = { day: [], history: [] };
        if (range.to >= today) {
            const book = await read("/v2/order/trades/get-trades-for-day");
            books.day = Array.isArray(book.data) ? (book.data as UpstoxFill[]) : [];
        }
        const pastEnd = range.to >= today ? addDays(today, -1) : range.to;
        if (range.from <= pastEnd) {
            for (let page = 1; page <= MAX_HISTORY_PAGES; page++) {
                const qs = new URLSearchParams({ start_date: range.from, end_date: pastEnd, page_number: String(page), page_size: String(HISTORY_PAGE_SIZE) });
                const reply = (await read(`/v2/charges/historical-trades?${qs.toString()}`)) as UpstoxReply & { meta_data?: { page?: { total_pages?: number } } };
                const rows = Array.isArray(reply.data) ? (reply.data as UpstoxHistoryFill[]) : [];
                books.history.push(...rows);
                const pages = Number(reply.meta_data?.page?.total_pages);
                // total_pages when Upstox sends it, else a short page is the last.
                if (Number.isFinite(pages) && pages > 0 ? page >= pages : rows.length < HISTORY_PAGE_SIZE) break;
            }
        }
        return books;
    } finally {
        await call(fetchImpl, "/v2/logout", { method: "DELETE", headers: auth }).catch(() => undefined);
    }
}

const toSeconds = (hms: string) => {
    const [h, m, s] = hms.split(":").map(Number);
    return h * 3600 + m * 60 + s;
};
const toHms = (secs: number) => [Math.floor(secs / 3600), Math.floor((secs % 3600) / 60), secs % 60].map((n) => String(n).padStart(2, "0")).join(":");
const IST_OFFSET = 5.5 * 3600;

/**
 * Fill time, HH:MM:SS India time. Upstox has been seen sending exchange_timestamp
 * 5½ hours late (UTC read as IST); a fill time that far past its order time is
 * taken to be that and corrected.
 */
export function upstoxFillTime(fill: Pick<UpstoxFill, "exchange_timestamp" | "order_timestamp">): string {
    const hms = (v?: string | null) => v?.match(/\d{2}:\d{2}:\d{2}/)?.[0] ?? "";
    const exchange = hms(fill.exchange_timestamp);
    const order = hms(fill.order_timestamp);
    if (!exchange) return order;
    if (order && toSeconds(exchange) - toSeconds(order) >= IST_OFFSET) return toHms(toSeconds(exchange) - IST_OFFSET);
    return exchange;
}

// Compact: NIFTY26DEC24500CE or NIFTY2612824500CE. Spaced: "NIFTY 24500 CE 31 DEC 26".
const COMPACT_OPTION = /^(.+?)(\d{2})([A-Z]{3}|[1-9OND]\d{2})(\d+(?:\.\d+)?)(CE|PE)$/;
const SPACED_OPTION = /^\S+ (\d+(?:\.\d+)?) (CE|PE)\b/;

/** One Upstox trade as a broker-neutral fill. */
export function toBrokerFill(fill: UpstoxFill): BrokerFill {
    const symbol = (fill.trading_symbol || fill.tradingsymbol || "").trim();
    const segment = (fill.instrument_token || "").split("|")[0].toUpperCase();
    const exchange = (fill.exchange || segment.split("_")[0]).toUpperCase();
    const derivative = /_(FO|COM|CD)$/.test(segment) || ["NFO", "BFO", "MCX", "CDS", "BCD"].includes(exchange);
    const compact = derivative ? symbol.match(COMPACT_OPTION) : null;
    const spaced = derivative ? symbol.match(SPACED_OPTION) : null;
    const strike = compact ? Number(compact[4]) : spaced ? Number(spaced[1]) : null;
    const right = compact?.[5] ?? spaced?.[2] ?? null;
    const kind = right ? "option" : derivative && /\bFUT\b|FUT$/.test(symbol) ? "future" : "cash";
    // The segment says commodity or currency even when `exchange` is just NSE/BSE.
    const venue = segment.startsWith("MCX") || segment.endsWith("_COM") ? "MCX" : segment.endsWith("_CD") ? "CDS" : exchange;
    const market = marketFor(venue, kind);
    return {
        positionKey: `${segment || exchange}|${symbol}|${fill.product}`,
        // "RELIANCE-EQ" style suffixes are dropped for cash equity.
        asset: kind === "cash" ? symbol.replace(/-(EQ|BE)$/i, "") : symbol,
        market,
        contract: kind === "cash" ? null : symbol,
        // Upstox products: I = intraday, D = delivery, MTF, CO.
        type: /^I$/i.test(fill.product) ? "Intraday" : null,
        side: /^b/i.test(fill.transaction_type) ? "buy" : "sell",
        price: Number(fill.average_price) || 0,
        quantity: Number(fill.quantity) || 0,
        time: upstoxFillTime(fill),
        seq: String(fill.trade_id ?? ""),
        strike_price: strike,
        option_type: right === "CE" ? "call" : right === "PE" ? "put" : null,
    };
}

/** One trade of the history report as a broker-neutral fill (no time or product: the report has neither). */
export function historyToBrokerFill(fill: UpstoxHistoryFill): BrokerFill {
    const segment = (fill.segment || "").toUpperCase();
    const exchange = (fill.exchange || "").toUpperCase();
    const name = (fill.symbol || fill.scrip_name || "").trim();
    const right = (fill.option_type || "").toUpperCase();
    const isOption = right === "CE" || right === "PE";
    const derivative = segment === "FO" || segment === "COM" || segment === "CD";
    const kind = isOption ? "option" : derivative ? "future" : "cash";
    const strike = Number(fill.strike_price);
    const expiry = (fill.expiry || "").trim();
    const contract = kind === "cash" ? null : [name, expiry, isOption && strike > 0 ? String(strike) : "", isOption ? right : "FUT"].filter(Boolean).join(" ");
    const venue = segment === "COM" ? "MCX" : segment === "CD" ? "CDS" : exchange;
    const asset = kind === "cash" ? name.replace(/-(EQ|BE)$/i, "") : contract!;
    return {
        positionKey: `${venue}|${asset}`,
        asset,
        market: marketFor(venue, kind),
        contract,
        type: null,
        side: /^b/i.test(fill.transaction_type) ? "buy" : "sell",
        price: Number(fill.price) || 0,
        quantity: Number(fill.quantity) || 0,
        time: "",
        date: String(fill.trade_date || "").slice(0, 10),
        seq: String(fill.trade_id ?? ""),
        strike_price: isOption && strike > 0 ? strike : null,
        option_type: right === "CE" ? "call" : right === "PE" ? "put" : null,
    };
}

/**
 * Pairs Upstox's trades into round-trip journal trades. Over several days the
 * history report has no products, so today's trades are grouped without theirs
 * too, letting a position opened on a past day and closed today pair up.
 */
export function pairUpstoxFills(books: UpstoxBooks, range: TradeRange): { trades: BrokerTrade[]; open: OpenPosition[] } {
    const multiDay = range.from !== range.to;
    const day = books.day.filter((f) => f && (f.trading_symbol || f.tradingsymbol)).map((f) => {
        const fill = { ...toBrokerFill(f), date: range.to };
        if (!multiDay) return fill;
        const venue = fill.positionKey.split("|")[0].split("_")[0];
        return { ...fill, positionKey: `${fill.market === "Commodities" ? "MCX" : venue}|${fill.asset}` };
    });
    const seen = new Set(day.map((f) => f.seq).filter(Boolean));
    const past = books.history
        .filter((f) => f && (f.symbol || f.scrip_name) && f.segment?.toUpperCase() !== "MF")
        .map(historyToBrokerFill)
        .filter((f) => !f.seq || !seen.has(f.seq));
    return pairFills([...past, ...day], range.to, "upstox");
}
