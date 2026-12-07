// Turns a broker's fills (one row per buy or sell execution) into journal
// trades, for every broker sync (Angel One, Zerodha, ...). Each broker module
// maps its own trade book rows to `BrokerFill` and calls `pairFills`.
//
// A journal trade is a round trip, so fills of the same contract and product
// are paired in time order: a position opened from flat and taken back to flat
// becomes one trade, with the average entry and exit prices. A fill larger
// than the open position closes it and opens one the other way. Positions not
// back to flat by the end of the book (opened today and still held, or opened
// on an earlier day and closed today) can't be paired and are reported instead.
import { computeTradePnl } from "./importParsers.js";

export interface BrokerFill {
    /** Groups fills that belong to one position, e.g. "NSE|SBIN-EQ|INTRADAY". */
    positionKey: string;
    asset: string;
    market: string;
    /** Full contract name for derivatives, null for cash equity. */
    contract: string | null;
    /** Journal trading style, or null when the product doesn't map cleanly. */
    type: string | null;
    side: "buy" | "sell";
    price: number;
    quantity: number;
    /** HH:MM:SS, India time ("" when the broker gives only the date). */
    time: string;
    /** YYYY-MM-DD, for books that span several days; the sync's own date when absent. */
    date?: string;
    /** Tie-breaker for fills in the same second (fill or trade id). */
    seq: string;
    strike_price: number | null;
    option_type: "call" | "put" | null;
}

export interface BrokerTrade {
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

const round = (n: number, dp = 4) => Math.round(n * 10 ** dp) / 10 ** dp;

/** Today in India, as YYYY-MM-DD (broker trade books cover the current IST trading day). */
export function istDate(now: Date = new Date()): string {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Market for an Indian exchange segment and contract kind. */
export function marketFor(exchange: string, kind: "option" | "future" | "cash"): string {
    const ex = exchange.toUpperCase();
    if (ex === "MCX" || ex === "NCDEX") return "Commodities";
    if (ex === "CDS" || ex === "BCD") return "Forex";
    if (kind === "option") return "Options";
    if (kind === "future") return "Futures";
    return "Equity";
}

/** Trade ids in number order when both are numbers ("9" before "10"), else as text. */
function seqOrder(a: string, b: string): number {
    if (/^\d+$/.test(a) && /^\d+$/.test(b) && a.length !== b.length) return a.length - b.length;
    return a.localeCompare(b);
}

interface Cycle {
    side: "buy" | "sell";
    entryQty: number;
    entryValue: number;
    exitQty: number;
    exitValue: number;
    entryTime: string;
    exitTime: string;
    entryDate: string;
    exitDate: string;
}

/** Pairs fills into round-trip trades (see the header comment). `tag` marks where they came from.
 * `date` is the day of a one-day book; fills that carry their own date (a past-trades book) use it,
 * so a position opened one day and closed another becomes one trade with both dates. */
export function pairFills(fills: BrokerFill[], date: string, tag: string): { trades: BrokerTrade[]; open: OpenPosition[] } {
    const groups = new Map<string, BrokerFill[]>();
    for (const fill of fills) {
        if (!(fill.quantity > 0)) continue;
        const list = groups.get(fill.positionKey);
        if (list) list.push(fill);
        else groups.set(fill.positionKey, [fill]);
    }

    const trades: BrokerTrade[] = [];
    const open: OpenPosition[] = [];

    for (const group of groups.values()) {
        const day = (f: BrokerFill) => f.date || date;
        group.sort((a, b) => day(a).localeCompare(day(b)) || a.time.localeCompare(b.time) || seqOrder(a.seq, b.seq));
        const first = group[0];

        let position = 0; // signed: + long, - short
        let cycle: Cycle | null = null;

        for (const fill of group) {
            let remaining = fill.quantity;
            while (remaining > 0) {
                if (!cycle)
                    cycle = {
                        side: fill.side,
                        entryQty: 0,
                        entryValue: 0,
                        exitQty: 0,
                        exitValue: 0,
                        entryTime: fill.time,
                        exitTime: fill.time,
                        entryDate: day(fill),
                        exitDate: day(fill),
                    };
                if (fill.side === cycle.side) {
                    cycle.entryQty += remaining;
                    cycle.entryValue += remaining * fill.price;
                    position += fill.side === "buy" ? remaining : -remaining;
                    remaining = 0;
                } else {
                    const closing = Math.min(remaining, Math.abs(position));
                    cycle.exitQty += closing;
                    cycle.exitValue += closing * fill.price;
                    cycle.exitTime = fill.time;
                    cycle.exitDate = day(fill);
                    position += fill.side === "buy" ? closing : -closing;
                    remaining -= closing;
                    if (position === 0) {
                        const entry = round(cycle.entryValue / cycle.entryQty);
                        const exit = round(cycle.exitValue / cycle.exitQty);
                        trades.push({
                            date: cycle.entryDate,
                            exit_date: cycle.exitDate,
                            entry_time: cycle.entryTime,
                            exit_time: cycle.exitTime,
                            time_zone: "Asia/Kolkata",
                            type: first.type,
                            market: first.market,
                            asset: first.asset,
                            contract: first.contract,
                            currency: "INR",
                            quantity: cycle.entryQty,
                            entry_price: entry,
                            exit_price: exit,
                            // Trade books don't carry charges.
                            brokerage: 0,
                            buy_sell: cycle.side,
                            pnl: computeTradePnl({ buy_sell: cycle.side, quantity: cycle.entryQty, entry_price: entry, exit_price: exit, brokerage: 0 })!,
                            strike_price: first.strike_price,
                            option_type: first.option_type,
                            notes: "",
                            tags: [tag],
                        });
                        cycle = null;
                    }
                }
            }
        }

        if (position !== 0) open.push({ asset: first.asset, side: position > 0 ? "long" : "short", quantity: Math.abs(position) });
    }

    trades.sort((a, b) => a.date.localeCompare(b.date) || a.entry_time.localeCompare(b.entry_time));
    return { trades, open };
}
