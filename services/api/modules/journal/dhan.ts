// Dhan (DhanHQ v2) live sync, using Dhan's API-key login. XTIN's Dhan API key
// and secret live in the API's environment (DHAN_API_KEY, DHAN_API_SECRET);
// the redirect URL is set on the key in Dhan's web portal.
//
//   1. generate-consent: with the trader's Dhan Client ID, ask Dhan for a login session.
//   2. The trader signs in on Dhan's own page; Dhan returns them to the journal with ?tokenId=….
//   3. consumeApp-consent: swap the tokenId for an access token, read today's trades.
//
// Dhan has no logout endpoint for these tokens; XTIN uses the token for this one
// request and never stores it (Dhan expires it after 24 hours). Today's trades
// come from the trade book (/v2/trades); past days from the trade history
// (/v2/trades/{from}/{to}/{page}). Fills are paired by brokerFills.ts.
import { marketFor, pairFills, type BrokerFill, type BrokerTrade, type OpenPosition } from "./brokerFills.js";
import { addDays, type TradeRange } from "./brokerSync.js";

const DEFAULT_AUTH_URL = "https://auth.dhan.co";
const DEFAULT_API_URL = "https://api.dhan.co";
const TIMEOUT_MS = 15_000;

/** DHAN_AUTH_URL / DHAN_BASE_URL point the sync at a local stand-in for testing; ignored in production. */
function override(name: "DHAN_AUTH_URL" | "DHAN_BASE_URL", fallback: string): string {
    const value = process.env[name];
    return value && process.env.NODE_ENV !== "production" ? value.replace(/\/+$/, "") : fallback;
}
const authUrl = () => override("DHAN_AUTH_URL", DEFAULT_AUTH_URL);
const apiUrl = () => override("DHAN_BASE_URL", DEFAULT_API_URL);

export interface DhanApp {
    apiKey: string;
    apiSecret: string;
}

/** XTIN's Dhan API key from the environment, or null when it isn't set up. */
export function dhanApp(env: NodeJS.ProcessEnv = process.env): DhanApp | null {
    const apiKey = env.DHAN_API_KEY?.trim();
    const apiSecret = env.DHAN_API_SECRET?.trim();
    return apiKey && apiSecret ? { apiKey, apiSecret } : null;
}

/** One row of GET /v2/trades (today) or /v2/trades/{from}/{to}/{page} (past days). */
export interface DhanFill {
    orderId?: string;
    exchangeTradeId?: string;
    transactionType: string;
    /** NSE_EQ, BSE_EQ, NSE_FNO, BSE_FNO, MCX_COMM, NSE_CURRENCY, BSE_CURRENCY. */
    exchangeSegment: string;
    /** CNC, INTRADAY, MARGIN, MTF. */
    productType: string;
    /** Today's book only; the history has customSymbol instead. */
    tradingSymbol?: string;
    customSymbol?: string;
    securityId?: string;
    tradedQuantity: number;
    tradedPrice: number;
    exchangeTime?: string | null;
    updateTime?: string | null;
    createTime?: string | null;
    drvOptionType?: string | null;
    drvStrikePrice?: number | null;
}

export class DhanError extends Error {
    code?: string;
    loginFailed: boolean;
    constructor(message: string, opts: { code?: string; loginFailed?: boolean } = {}) {
        super(message);
        this.code = opts.code;
        this.loginFailed = opts.loginFailed ?? false;
    }
}

type FetchLike = typeof fetch;
type DhanReply = Record<string, unknown> & { errorCode?: string; errorMessage?: string; message?: string; status?: string };

async function call(fetchImpl: FetchLike, url: string, init: RequestInit): Promise<{ ok: boolean; body: unknown }> {
    let res: Response;
    try {
        res = await fetchImpl(url, {
            ...init,
            headers: { Accept: "application/json", ...(init.headers as Record<string, string>) },
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
    } catch {
        throw new DhanError("Couldn't reach Dhan. Try again in a minute.");
    }
    const body = await res.json().catch(() => null);
    if (body === null) throw new DhanError(`Dhan sent an unexpected reply (HTTP ${res.status}).`);
    return { ok: res.ok, body };
}

const appHeaders = (app: DhanApp) => ({ app_id: app.apiKey, app_secret: app.apiSecret });
const reason = (body: DhanReply | null) => body?.errorMessage || body?.message;

/** Step 1: starts a login for this Dhan Client ID and returns Dhan's login page for it. */
export async function startDhanLogin(app: DhanApp, clientId: string, fetchImpl: FetchLike = fetch): Promise<string> {
    const { ok, body } = await call(fetchImpl, `${authUrl()}/app/generate-consent?client_id=${encodeURIComponent(clientId)}`, {
        method: "POST",
        headers: appHeaders(app),
    });
    const reply = body as DhanReply;
    const consentAppId = reply?.consentAppId;
    if (!ok || typeof consentAppId !== "string" || !consentAppId) {
        throw new DhanError(reason(reply) || "Dhan wouldn't start a login. Check the Client ID.", { code: reply?.errorCode, loginFailed: true });
    }
    return `${authUrl()}/login/consentApp-login?consentAppId=${encodeURIComponent(consentAppId)}`;
}

const MAX_HISTORY_PAGES = 100;

/** Step 3: swaps the login's tokenId for an access token and reads the range's trades. */
export async function fetchDhanFills(app: DhanApp, tokenId: string, range: TradeRange, today: string, fetchImpl: FetchLike = fetch): Promise<DhanFill[]> {
    const consent = await call(fetchImpl, `${authUrl()}/app/consumeApp-consent?tokenId=${encodeURIComponent(tokenId)}`, {
        method: "GET",
        headers: appHeaders(app),
    });
    const session = consent.body as DhanReply;
    const accessToken = session?.accessToken ?? session?.access_token;
    if (!consent.ok || typeof accessToken !== "string" || !accessToken) {
        throw new DhanError(reason(session) || "Dhan refused the login. Log in again.", { code: session?.errorCode, loginFailed: true });
    }
    const clientId = typeof session.dhanClientId === "string" ? session.dhanClientId : undefined;

    const read = async (path: string) => {
        const book = await call(fetchImpl, `${apiUrl()}${path}`, {
            method: "GET",
            headers: { "access-token": accessToken, ...(clientId ? { "client-id": clientId } : {}) },
        });
        if (!book.ok) {
            const e = book.body as DhanReply;
            throw new DhanError(reason(e) || "Dhan couldn't return your trades.", { code: e?.errorCode });
        }
        return Array.isArray(book.body) ? (book.body as DhanFill[]) : [];
    };

    const fills: DhanFill[] = [];
    const pastEnd = range.to >= today ? addDays(today, -1) : range.to;
    if (range.from <= pastEnd) {
        // Pages start at 0; an empty page is the end.
        for (let page = 0; page < MAX_HISTORY_PAGES; page++) {
            const rows = await read(`/v2/trades/${range.from}/${pastEnd}/${page}`);
            if (!rows.length) break;
            fills.push(...rows);
        }
    }
    if (range.to >= today) {
        const seen = new Set(fills.map((f) => f.exchangeTradeId).filter(Boolean));
        fills.push(...(await read("/v2/trades")).filter((f) => !f.exchangeTradeId || !seen.has(f.exchangeTradeId)));
    }
    return fills;
}

const SEGMENT_EXCHANGE: Record<string, string> = {
    NSE_EQ: "NSE",
    BSE_EQ: "BSE",
    NSE_FNO: "NFO",
    BSE_FNO: "BFO",
    MCX_COMM: "MCX",
    NSE_CURRENCY: "CDS",
    BSE_CURRENCY: "BCD",
};

/** One Dhan trade as a broker-neutral fill. */
export function toBrokerFill(fill: DhanFill): BrokerFill {
    const segment = (fill.exchangeSegment || "").toUpperCase();
    const exchange = SEGMENT_EXCHANGE[segment] ?? segment.split("_")[0];
    const symbol = (fill.tradingSymbol || fill.customSymbol || "").trim();
    const optionType = (fill.drvOptionType || "").toUpperCase();
    const isOption = optionType === "CALL" || optionType === "PUT";
    const derivative = /_(FNO|COMM|CURRENCY)$/.test(segment);
    const kind = isOption ? "option" : derivative && /FUT/.test(symbol) ? "future" : "cash";
    const strike = Number(fill.drvStrikePrice);
    const stamp = fill.exchangeTime || fill.updateTime || fill.createTime || "";
    const day = stamp.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
    return {
        // securityId is the same in both books, where the symbol fields differ.
        positionKey: `${segment}|${fill.securityId || symbol}|${fill.productType}`,
        // Derivatives keep Dhan's full contract name; "-EQ" style suffixes are dropped for stocks.
        asset: kind === "cash" ? symbol.replace(/-(EQ|BE)$/i, "") : symbol,
        market: marketFor(exchange, kind),
        contract: kind === "cash" ? null : symbol,
        type: /^INTRADAY$/i.test(fill.productType) ? "Intraday" : null,
        side: /^b/i.test(fill.transactionType) ? "buy" : "sell",
        price: Number(fill.tradedPrice) || 0,
        quantity: Number(fill.tradedQuantity) || 0,
        time: stamp.match(/\d{2}:\d{2}:\d{2}/)?.[0] ?? "",
        ...(day ? { date: day } : {}),
        seq: String(fill.exchangeTradeId ?? fill.orderId ?? ""),
        strike_price: isOption && strike > 0 ? strike : null,
        option_type: optionType === "CALL" ? "call" : optionType === "PUT" ? "put" : null,
    };
}

/** Pairs Dhan's trades into round-trip journal trades. `date` is the day of fills without a timestamp. */
export function pairDhanFills(fills: DhanFill[], date: string): { trades: BrokerTrade[]; open: OpenPosition[] } {
    return pairFills(fills.filter((f) => f?.tradingSymbol || f?.customSymbol).map(toBrokerFill), date, "dhan");
}
