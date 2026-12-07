// Sahi (Sahi Trade API v1) live sync. Sahi has no login page for other apps:
// each trader creates an API key in their own Sahi account (a key id starting
// pk_ and a secret starting sahi_sk_) and pastes both here, plus the 6-digit
// authenticator code if it's a TOTP key. XTIN uses them once and never stores
// them.
//
//   1. POST {auth}/api/v1/apikeys/token: mint a token narrowed to orders.read,
//      so it can only read, whatever the key itself allows.
//   2. GET {api}/v1/orders: today's order book.
//   3. GET {api}/v1/orders/{id}/trades: the fills of each order that traded.
//
// Sahi doesn't publish its two base URLs; it gives them out on request
// (customercare@sahi.com). They live in the API's environment as SAHI_AUTH_URL
// and SAHI_API_URL. Prices arrive in paise. Fills are paired by brokerFills.ts.
import { istDate, marketFor, pairFills, type BrokerFill, type BrokerTrade, type OpenPosition } from "./brokerFills.js";

const TIMEOUT_MS = 15_000;
/** Trades calls in flight at once. */
const PARALLEL = 5;

export interface SahiHosts {
    authUrl: string;
    apiUrl: string;
}

/** Sahi's two base URLs from the environment, or null when they aren't set. */
export function sahiHosts(env: NodeJS.ProcessEnv = process.env): SahiHosts | null {
    const authUrl = env.SAHI_AUTH_URL?.trim().replace(/\/+$/, "");
    const apiUrl = env.SAHI_API_URL?.trim().replace(/\/+$/, "");
    return authUrl && apiUrl ? { authUrl, apiUrl } : null;
}

export interface SahiCredentials {
    key_id: string;
    secret: string;
    /** Only for a TOTP key. */
    totp?: string;
}

/** One row of GET /v1/orders. Prices in paise, times in epoch ms. */
export interface SahiOrder {
    order_id: string;
    exchange_segment?: string;
    symbol?: string;
    filled_qty?: number;
    status?: string;
}

/** One row of GET /v1/orders/{order_id}/trades. */
export interface SahiFill {
    exchange_trade_id?: string;
    order_id?: string;
    /** NSE, NFO, BSE or BFO. */
    exchange_segment: string;
    /** e.g. RELIANCE, NIFTY27OCT26C25000, RELIANCE23NOV26F, SENSEX26NOVFUT. */
    symbol: string;
    txn_type: string;
    /** C delivery, I intraday, M carry-forward F&O, F MTF. */
    product: string;
    qty: number;
    /** Paise. */
    price: number;
    /** Epoch ms, the exchange's match time. */
    traded_at?: number;
}

export class SahiError extends Error {
    code?: string;
    loginFailed: boolean;
    constructor(message: string, opts: { code?: string; loginFailed?: boolean } = {}) {
        super(message);
        this.code = opts.code;
        this.loginFailed = opts.loginFailed ?? false;
    }
}

type FetchLike = typeof fetch;

async function call(fetchImpl: FetchLike, url: string, init: RequestInit): Promise<{ status: number; body: Record<string, unknown> | null }> {
    let res: Response;
    try {
        res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
        throw new SahiError("Couldn't reach Sahi. Try again in a minute.");
    }
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { status: res.status, body };
}

const errorCode = (body: Record<string, unknown> | null) => (typeof body?.code === "string" ? body.code : undefined);
const errorText = (body: Record<string, unknown> | null) => (typeof body?.message === "string" ? body.message : "");

/** Why the mint was refused, in words a trader can act on. */
function mintRefusal(status: number, body: Record<string, unknown> | null): string {
    const code = errorCode(body);
    if (code === "InvalidTotp") return "Sahi says the authenticator code is wrong. Use the code showing now and try again.";
    if (status === 403) return "Sahi refused the key for today. Approve it in Sahi's API keys section (Regular keys need approving each trading day), then try again.";
    if (status === 400 && /totp/i.test(errorText(body))) return "This key's type and the authenticator code don't match: enter a code only for a TOTP key.";
    if (status === 401) return "Sahi refused the key id or secret. Check them, or make a new key in Sahi.";
    if (status === 429) return "Sahi is limiting logins for this key right now. Wait a minute and try again.";
    return errorText(body) || `Sahi refused the key (HTTP ${status}).`;
}

/** Mints a read-only token, then reads today's fills. */
export async function fetchTodaysSahiFills(hosts: SahiHosts, creds: SahiCredentials, fetchImpl: FetchLike = fetch): Promise<SahiFill[]> {
    const mint = await call(fetchImpl, `${hosts.authUrl}/api/v1/apikeys/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ key_id: creds.key_id, secret: creds.secret, scopes: ["orders.read"], ...(creds.totp ? { totp: creds.totp } : {}) }),
    });
    const token = typeof mint.body?.access_token === "string" ? mint.body.access_token : "";
    if (mint.status !== 200 || !token) {
        throw new SahiError(mintRefusal(mint.status, mint.body), { code: errorCode(mint.body), loginFailed: mint.status < 500 });
    }

    const get = async (path: string) => {
        const res = await call(fetchImpl, `${hosts.apiUrl}${path}`, { method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
        if (res.status === 401 || res.status === 403) {
            throw new SahiError(errorText(res.body) || "Sahi refused the token. Try again.", { code: errorCode(res.body), loginFailed: true });
        }
        if (res.status !== 200 || !res.body) throw new SahiError(errorText(res.body) || `Sahi couldn't return your trades (HTTP ${res.status}).`, { code: errorCode(res.body) });
        return res.body;
    };

    const book = await get("/v1/orders");
    const orders = (Array.isArray(book.orders) ? book.orders : []) as SahiOrder[];
    const traded = orders.filter((o) => o?.order_id && Number(o.filled_qty) > 0);

    const fills: SahiFill[] = [];
    for (let i = 0; i < traded.length; i += PARALLEL) {
        const batch = await Promise.all(
            traded.slice(i, i + PARALLEL).map(async (o) => {
                const res = await get(`/v1/orders/${encodeURIComponent(o.order_id)}/trades`);
                return (Array.isArray(res.trades) ? res.trades : []) as SahiFill[];
            }),
        );
        fills.push(...batch.flat());
    }
    return fills;
}

const IST_OFFSET_MS = 330 * 60_000;

/** The fill's date and time in India, from Sahi's epoch-ms match time. */
export function sahiFillStamp(tradedAt: number | undefined): { date: string; time: string } | null {
    const ms = Number(tradedAt);
    if (!Number.isFinite(ms) || ms <= 0) return null;
    const iso = new Date(ms + IST_OFFSET_MS).toISOString();
    return { date: iso.slice(0, 10), time: iso.slice(11, 19) };
}

// NSE options NIFTY27OCT26C25000. BSE options end CE/PE after a monthly
// (SENSEX26NOV80000PE) or weekly (SENSEX26N1980000PE: YY, month code, DD)
// expiry. Futures end F (NSE) or FUT (BSE).
const NSE_OPTION = /^(.+?)(\d{2}[A-Z]{3}\d{2})([CP])(\d+(?:\.\d+)?)$/;
const CEPE_MONTHLY = /^([A-Z&-]+)\d{2}[A-Z]{3}(\d+(?:\.\d+)?)(CE|PE)$/;
const CEPE_WEEKLY = /^([A-Z&-]+)\d{2}[1-9OND]\d{2}(\d+(?:\.\d+)?)(CE|PE)$/;
const CEPE_ANY = /(CE|PE)$/;
const FUTURE = /(\d{2}[A-Z]{3}\d{2}F|FUT)$/;

/** One Sahi fill as a broker-neutral fill. */
export function toBrokerFill(fill: SahiFill): BrokerFill {
    const segment = (fill.exchange_segment || "").toUpperCase();
    const symbol = (fill.symbol || "").trim().toUpperCase();
    const derivative = segment === "NFO" || segment === "BFO";
    const nse = derivative ? NSE_OPTION.exec(symbol) : null;
    const cepe = derivative && !nse ? CEPE_MONTHLY.exec(symbol) || CEPE_WEEKLY.exec(symbol) : null;
    // An unrecognised CE/PE symbol is still an option; only its strike is unknown.
    const cepeType = derivative && !nse ? CEPE_ANY.exec(symbol)?.[1] : undefined;
    const optionType = nse ? (nse[3] === "C" ? "call" : "put") : cepeType ? (cepeType === "CE" ? "call" : "put") : null;
    const strike = nse ? Number(nse[4]) : cepe ? Number(cepe[2]) : NaN;
    const kind = optionType ? "option" : derivative || FUTURE.test(symbol) ? "future" : "cash";
    const product = (fill.product || "").toUpperCase();
    const stamp = sahiFillStamp(fill.traded_at);
    return {
        positionKey: `${segment}|${symbol}|${product}`,
        asset: kind === "cash" ? symbol.replace(/-(EQ|BE)$/, "") : symbol,
        market: marketFor(segment, kind),
        contract: kind === "cash" ? null : symbol,
        type: product === "I" ? "Intraday" : null,
        side: /^b/i.test(fill.txn_type) ? "buy" : "sell",
        // Paise to rupees.
        price: Math.round(Number(fill.price) || 0) / 100,
        quantity: Number(fill.qty) || 0,
        time: stamp?.time ?? "",
        seq: String(fill.exchange_trade_id || ""),
        strike_price: optionType && strike > 0 ? strike : null,
        option_type: optionType,
    };
}

/** Pairs Sahi's fills into round-trip journal trades, keeping only today's. */
export function pairSahiFills(fills: SahiFill[], date: string = istDate()): { trades: BrokerTrade[]; open: OpenPosition[] } {
    const today = fills.filter((f) => f?.symbol && (sahiFillStamp(f.traded_at)?.date ?? date) === date);
    return pairFills(today.map(toBrokerFill), date, "sahi");
}
