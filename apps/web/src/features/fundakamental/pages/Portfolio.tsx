// Ported from features-incoming/fundakamental/src/pages/Portfolio.tsx.
//
// Adaptations from the original:
//  - `@/components/dashboard/DashboardLayout` -> `../components/dashboard/DashboardLayout`
//    (not yet ported by the parallel shared-components task at the time this
//    page was written — see that task's tracking notes; this import will
//    resolve once it lands).
//  - `@/hooks/use-region` (named `{ useRegion }`) -> the shared
//    `@/hooks/useRegion` (default export, Context-based) — same
//    `{ region, config, symbol, setRegion, formatMoney }` shape, so no other
//    call-site changes needed. See Dashboard.tsx/Settings.tsx for the same
//    precedent already used elsewhere in this port.
//  - `@/lib/region`'s `getRates`/`convert` are still imported from the
//    shared `@/lib/region` (same region service, reused rather than
//    re-ported — see lib/currency.ts's header comment), but that shared file
//    does NOT export a `Currency` *type* (it's intentionally untyped/plain)
//    — `type Currency` now comes from `../lib/currency` instead, which is
//    this port's home for that type alias.
//  - `getRegionConfig(region).market === "india"` (twice, to pick the
//    default gold tracker) doesn't translate: the shared `@/lib/region`'s
//    `REGIONS` entries have no `.market` field (only FundaKaMental's own
//    now-unused region.ts had `market: "india" | "us"`). The same true/false
//    split is `region === "IN"` (only the IN region config used
//    `market: "india"` in the original), so both call sites now check
//    `region === "IN"` directly instead — `getRegionConfig` itself is no
//    longer needed and was dropped from the import.
//  - `@/lib/api` -> `../lib/api`. Calls already match this port's naming
//    (`api.portfolio.*`), and every path used below (`/portfolios`,
//    `/portfolios/:id/holdings`, `/portfolios/:id/summary`, holding delete by
//    ticker) was cross-checked against `services/api/modules/fundakamental/portfolios.controller.ts`
//    — all shapes match what this page already expects (summary is returned
//    as a flat object, not wrapped; `addHolding`/`deleteHolding` take the
//    same fields), so no business-logic changes were needed there.
//  - `useToast` already imported from `@/hooks/use-toast`, which is exactly
//    where this app's shared hook lives — no change needed.
import { localDateString } from "@/lib/localDate";
import { useState, useEffect, useCallback, useMemo } from "react";
import { motion } from "framer-motion";
import DashboardLayout from "../components/dashboard/DashboardLayout";
import ProductBrand from "@/components/ProductBrand";
import { Skeleton } from "@/components/ui/skeleton";
import { ICON_TILE, H2, H2_ICON, BTN } from "../lib/ui";
import { getRates, convert } from "@/lib/region";
import { currencySymbol, type Currency } from "../lib/currency";
import useRegion from "@/hooks/useRegion";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { api } from "../lib/api";
import {
  Plus,
  TrendingUp,
  TrendingDown,
  DollarSign,
  PieChart,
  Activity,
  Trash2,
  RefreshCw,
  Briefcase,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import AmountInput from "@/components/ui/amount-input";
import { Label } from "@/components/ui/label";
import ApproxAmount from "@/components/ApproxAmount";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

interface Portfolio {
  id: string;
  name: string;
  description?: string;
  currency?: string;
  is_default: boolean;
}

type AssetType = "stock" | "gold" | "cash" | "other";

interface Holding {
  id: string;
  ticker: string;
  company_name?: string;
  asset_type?: AssetType;
  quantity: number;
  avg_cost_basis: number;
  total_cost: number;
  current_price?: number;
  current_value?: number;
  gain_loss?: number;
  gain_loss_pct?: number;
  currency?: string;
  live_ticker?: string | null;
  manual_price?: number | null;
}

interface PortfolioSummary {
  portfolio_id: string;
  total_value: number;
  total_cost: number;
  total_gain_loss: number;
  gain_loss_pct: number;
  cagr?: number | null;
  holding_period_years?: number | null;
  num_holdings: number;
  allocation?: { asset_type: string; value: number; pct: number }[];
  best_performer?: { ticker: string; gain_loss_pct: number };
  worst_performer?: { ticker: string; gain_loss_pct: number };
}

const ASSET_META: Record<AssetType, { label: string; emoji: string; badge: string }> = {
  stock: { label: "Stock", emoji: "📈", badge: "bg-brand-soft text-brand" },
  gold: { label: "Gold", emoji: "🪙", badge: "bg-amber-100 text-amber-700" },
  cash: { label: "Cash", emoji: "💵", badge: "bg-brand-soft text-brand" },
  other: { label: "Other", emoji: "📦", badge: "bg-slate-100 text-slate-600" },
};

// Common ways to track gold with a live price (Yahoo Finance symbols).
const GOLD_TRACKERS = [
  { value: "GOLDBEES.NS", label: "Gold ETF — India (GOLDBEES, ≈1 unit)" },
  { value: "GLD", label: "Gold ETF — US (GLD, ≈1/10 oz)" },
  { value: "manual", label: "I'll enter the price myself (per gram/unit)" },
];

// Holdings are keyed by ticker (max 20 chars in the database). Cash/other
// names get a short slug plus a hash so long or similar names neither fail
// to save nor overwrite each other.
const labelTicker = (prefix: string, label: string) => {
  const clean = label.trim().toUpperCase();
  let h = 0;
  for (let i = 0; i < clean.length; i++) h = (h * 31 + clean.charCodeAt(i)) >>> 0;
  const slug = clean.replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 9) || "X";
  return `${prefix}-${slug}-${h.toString(36).slice(-4).toUpperCase()}`.slice(0, 20);
};

// The currency a live price comes back in.
const tickerCurrency = (ticker: string): Currency => (/\.(NS|BO)$/i.test(ticker) ? "INR" : "USD");

const KNOWN_CURRENCIES = ["INR", "USD", "GBP", "EUR", "AED", "SGD"];

const EMPTY_FORM = {
  asset_type: "stock" as AssetType,
  ticker: "",
  company_name: "",
  quantity: "",
  buy_price: "",
  purchase_date: localDateString(),
  gold_tracker: "GOLDBEES.NS",
  manual_price: "",
  cash_label: "",
  notes: "",
};

const Portfolio = () => {
  const { toast } = useToast();
  const { region } = useRegion();
  // Default gold tracker by region: India → GOLDBEES (NSE), elsewhere → GLD.
  const goldDefault = region === "IN" ? "GOLDBEES.NS" : "GLD";
  const [, setPortfolios] = useState<Portfolio[]>([]);
  const [selectedPortfolio, setSelectedPortfolio] = useState<Portfolio | null>(null);
  const [holdings, setHoldings] = useState<Holding[]>([]);
  const [holdingToRemove, setHoldingToRemove] = useState<Holding | null>(null);
  const [summary, setSummary] = useState<PortfolioSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [form, setForm] = useState(() => ({
    ...EMPTY_FORM,
    gold_tracker: region === "IN" ? "GOLDBEES.NS" : "GLD",
  }));

  const currency = selectedPortfolio
    ? (selectedPortfolio.currency === "USD" ? "USD" : "INR")
    : (region === "IN" ? "INR" : "USD");
  const displayCurrency = currency as Currency;

  // The currency a price typed into the add-holding form is in: a live-priced
  // stock or gold fund in its own market's currency, anything else in the
  // portfolio's currency. Shown as the symbol inside the price boxes.
  const formCurrency: Currency =
    form.asset_type === "stock" ? tickerCurrency(form.ticker || "")
    : form.asset_type === "gold" && form.gold_tracker !== "manual" ? tickerCurrency(form.gold_tracker)
    : displayCurrency;
  const formSym = currencySymbol(formCurrency);
  const formIndian = formCurrency === "INR";

  // Warm live FX rates once so mixed-currency holdings convert into the
  // portfolio's display currency; bump a tick to re-render when they arrive.
  const [fxTick, setFxTick] = useState(0);
  useEffect(() => {
    getRates().then(() => setFxTick((t) => t + 1));
  }, []);

  // A holding's native currency (falls back to the portfolio currency).
  const holdingCurrency = useCallback(
    (h: Holding): Currency => {
      // Live-priced holdings are in their market's currency, whatever was
      // saved (older rows stored the portfolio's ₹ for US stocks too).
      const atype = h.asset_type || "stock";
      const live = (atype === "stock" || atype === "gold") && (h.manual_price === null || h.manual_price === undefined);
      if (live && (h.live_ticker || atype === "stock")) return tickerCurrency(h.live_ticker || h.ticker);
      const c = (h.currency || displayCurrency).toUpperCase();
      return (KNOWN_CURRENCIES.includes(c) ? c : displayCurrency) as Currency;
    },
    [displayCurrency]
  );

  // Convert a native-currency amount into the portfolio's display currency.
  const toDisplay = useCallback(
    (value: number, from: Currency) =>
      from === displayCurrency ? value : convert(value, from, displayCurrency),
    [displayCurrency]
  );

  // Format an amount in a specific currency (used for native per-row values).
  const fmtIn = useCallback(
    (value: number, cur: string) =>
      new Intl.NumberFormat(cur === "INR" ? "en-IN" : "en-US", {
        style: "currency",
        currency: cur,
        maximumFractionDigits: 2,
      }).format(value),
    []
  );

  const fmt = useCallback(
    (value: number) => fmtIn(value, currency),
    [fmtIn, currency]
  );

  // Client-side totals in the display currency (mirrors the backend rollup but
  // FX-converts each holding first, so mixed-currency portfolios total up
  // correctly). Backend summary still supplies CAGR / allocation / performers.
  const computed = useMemo(() => {
    let value = 0;
    let cost = 0;
    let mixed = false;
    for (const h of holdings) {
      const from = holdingCurrency(h);
      if (from !== displayCurrency) mixed = true;
      const c = Number(h.total_cost || 0);
      const v =
        h.current_value !== undefined && h.current_value !== null
          ? Number(h.current_value)
          : c;
      cost += toDisplay(c, from);
      value += toDisplay(v, from);
    }
    const gain = value - cost;
    const pct = cost > 0 ? (gain / cost) * 100 : 0;
    // Allocation in one currency (the server adds ₹ and $ together as-is).
    const byType: Record<string, number> = {};
    for (const h of holdings) {
      const from = holdingCurrency(h);
      const c = Number(h.total_cost || 0);
      const v = h.current_value !== undefined && h.current_value !== null ? Number(h.current_value) : c;
      const t = h.asset_type || "stock";
      byType[t] = (byType[t] || 0) + toDisplay(v, from);
    }
    const allocation = Object.entries(byType)
      .sort((a, b) => b[1] - a[1])
      .map(([asset_type, v]) => ({ asset_type, pct: value > 0 ? Math.round((v / value) * 1000) / 10 : 0 }));
    return { value, cost, gain, pct, mixed, allocation };
    // fxTick forces recompute once live rates land.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holdings, displayCurrency, holdingCurrency, toDisplay, fxTick]);

  const formatPercent = (value: number) =>
    `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;

  const formatQty = (q: number) =>
    q.toLocaleString(undefined, { maximumFractionDigits: 4 });

  useEffect(() => {
    loadPortfolios();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (selectedPortfolio) loadPortfolioData(selectedPortfolio.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPortfolio]);

  const loadPortfolios = async () => {
    try {
      const data = await api.portfolio.getPortfolios();
      setPortfolios(data);
      const defaultPortfolio = data.find((p: Portfolio) => p.is_default) || data[0];
      if (defaultPortfolio) setSelectedPortfolio(defaultPortfolio);
    } catch (error: any) {
      toast({
        title: "Error",
        description: error.message || "Failed to load portfolios",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  const loadPortfolioData = async (portfolioId: string) => {
    setRefreshing(true);
    try {
      const [holdingsData, summaryData] = await Promise.all([
        api.portfolio.getHoldings(portfolioId, true),
        api.portfolio.getSummary(portfolioId),
      ]);
      setHoldings(holdingsData);
      setSummary(summaryData);
    } catch (error: any) {
      toast({
        title: "Error",
        description: error.message || "Failed to load portfolio data",
        variant: "destructive",
      });
    } finally {
      setRefreshing(false);
    }
  };

  const handleCreatePortfolio = async () => {
    setCreating(true);
    try {
      const created = await api.portfolio.createPortfolio({
        name: "My Portfolio",
        description: "All my investments in one place",
        currency,
        is_default: true,
      });
      setPortfolios([created]);
      setSelectedPortfolio(created);
      toast({
        title: "Portfolio created",
        description: "Now add your first investment — stocks, gold, cash, anything.",
      });
    } catch (error: any) {
      toast({
        title: "Error",
        description: error.message || "Failed to create portfolio",
        variant: "destructive",
      });
    } finally {
      setCreating(false);
    }
  };

  // The holding this form would replace (holdings are one row per ticker).
  const formTicker = (() => {
    const t = form.asset_type;
    if (t === "stock") return form.ticker.trim().toUpperCase();
    if (t === "gold") return `GOLD-${form.gold_tracker === "manual" ? "MANUAL" : form.gold_tracker}`.toUpperCase().slice(0, 20);
    if (!form.cash_label.trim()) return "";
    return labelTicker(t === "cash" ? "CASH" : "OTHER", form.cash_label);
  })();
  const existingHolding = formTicker ? holdings.find((h) => h.ticker.toUpperCase() === formTicker) : undefined;

  const handleAddHolding = async () => {
    if (!selectedPortfolio) return;
    const t = form.asset_type;

    // Per-type validation, friendly messages
    if (t === "stock" && !form.ticker.trim()) {
      toast({ title: "Ticker required", description: "e.g. RELIANCE.NS for NSE, AAPL for US.", variant: "destructive" });
      return;
    }
    if (t === "cash" && !form.cash_label.trim()) {
      toast({ title: "Give this cash a name", description: "e.g. HDFC Savings, Emergency fund.", variant: "destructive" });
      return;
    }
    if (t === "other" && !form.cash_label.trim()) {
      toast({ title: "Name this investment", description: "e.g. Fixed Deposit, Real Estate, Bitcoin.", variant: "destructive" });
      return;
    }
    const qty = parseFloat(form.quantity);
    if (!qty || qty <= 0) {
      toast({ title: "Quantity required", description: t === "cash" ? "Enter the cash amount." : "Enter how many units you hold.", variant: "destructive" });
      return;
    }
    const buyPrice = t === "cash" ? 1 : parseFloat(form.buy_price) || 0;
    if (t !== "cash" && buyPrice <= 0) {
      toast({ title: "Buy price required", description: "What did you pay per unit?", variant: "destructive" });
      return;
    }
    if (form.manual_price && !(parseFloat(form.manual_price) > 0)) {
      toast({ title: "Check the current price", description: "It must be more than 0.", variant: "destructive" });
      return;
    }
    if (t !== "cash" && form.purchase_date && new Date(form.purchase_date) > new Date()) {
      toast({ title: "Check the buy date", description: "It can't be in the future.", variant: "destructive" });
      return;
    }

    // Build the payload per asset type
    const payload: any = {
      asset_type: t,
      quantity: qty,
      avg_cost_basis: buyPrice,
      purchase_date: form.purchase_date ? new Date(form.purchase_date).toISOString() : undefined,
      currency,
      notes: form.notes || undefined,
    };
    payload.ticker = formTicker;
    if (t === "stock") {
      payload.company_name = form.company_name || formTicker;
      payload.live_ticker = formTicker;
      // A live price comes back in the stock's own currency (AAPL in $).
      payload.currency = tickerCurrency(formTicker);
    } else if (t === "gold") {
      payload.company_name = form.gold_tracker === "manual" ? "Gold" : `Gold (${form.gold_tracker.replace(/\.NS$/, "")})`;
      if (form.gold_tracker === "manual") {
        payload.manual_price = parseFloat(form.manual_price) || buyPrice;
      } else {
        payload.live_ticker = form.gold_tracker;
        payload.currency = tickerCurrency(form.gold_tracker);
      }
    } else if (t === "cash") {
      payload.company_name = form.cash_label.trim();
    } else {
      payload.company_name = form.cash_label.trim();
      payload.manual_price = parseFloat(form.manual_price) || buyPrice;
    }

    setSaving(true);
    try {
      const saved: any = await api.portfolio.addHolding(selectedPortfolio.id, payload);
      const livePriced = t === "stock" || (t === "gold" && form.gold_tracker !== "manual");
      if (livePriced && (saved?.current_price === null || saved?.current_price === undefined)) {
        toast({
          title: `Saved, but no live price for ${payload.live_ticker}`,
          description: "Check the ticker — Indian stocks need .NS (e.g. RELIANCE.NS). Until a price is found it is valued at what you paid.",
          variant: "destructive",
        });
      } else {
        toast({
          title: existingHolding ? "Holding updated" : "Added to your portfolio",
          description: existingHolding
            ? `${payload.company_name} now reflects the numbers you just entered.`
            : `${payload.company_name} is now being tracked.`,
        });
      }
      setForm({ ...EMPTY_FORM, gold_tracker: goldDefault });
      setShowAddDialog(false);
      loadPortfolioData(selectedPortfolio.id);
    } catch (error: any) {
      toast({
        title: "Error",
        description: error.message || "Failed to add holding",
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteHolding = async (holding: Holding) => {
    if (!selectedPortfolio) return;
    try {
      await api.portfolio.deleteHolding(selectedPortfolio.id, holding.ticker);
      toast({ title: "Removed", description: `${holding.company_name || holding.ticker} removed.` });
      loadPortfolioData(selectedPortfolio.id);
    } catch (error: any) {
      toast({ title: "Error", description: error.message || "Failed to remove holding", variant: "destructive" });
    }
  };

  // CAGR on the currency-converted totals, over the server's holding period.
  const years = summary?.holding_period_years ?? null;
  const cagr =
    years !== null && years >= 0.08 && computed.cost > 0 && computed.value > 0
      ? (Math.pow(computed.value / computed.cost, 1 / years) - 1) * 100
      : null;

  if (loading) {
    return (
      <DashboardLayout>
        <div className="p-6 md:p-8 max-w-7xl mx-auto space-y-6" aria-busy="true" aria-label="Loading portfolio">
          <Skeleton className="h-4 w-36" />
          <Skeleton className="h-11 w-72 max-w-full" />
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
            {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[124px] rounded-2xl" />)}
          </div>
          <Skeleton className="h-80 rounded-2xl" />
        </div>
      </DashboardLayout>
    );
  }

  if (!selectedPortfolio) {
    return (
      <DashboardLayout>
        <div className="flex flex-col items-center justify-center h-[80vh] gap-4 text-center px-6">
          <div className="w-16 h-16 rounded-2xl bg-brand-soft flex items-center justify-center">
            <Briefcase className="w-8 h-8 text-brand" />
          </div>
          <h2 className="text-2xl font-bold text-foreground">Your whole net worth, one page</h2>
          <p className="text-muted-foreground max-w-md">
            Stocks from any market, gold, cash, FDs — add everything you own and
            watch live value, total return and CAGR in one place.
          </p>
          <Button
            onClick={handleCreatePortfolio}
            disabled={creating}
            className={`${BTN} gap-2 mt-2`}
            size="lg"
          >
            <Plus className="w-4 h-4" />
            {creating ? "Creating..." : "Create My Portfolio"}
          </Button>
        </div>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout>
      <div className="p-6 md:p-8 max-w-7xl mx-auto space-y-6">
        {/* Header */}
        <div className="fk-hello pt-2 flex items-end justify-between flex-wrap gap-4">
          <div>
            <ProductBrand to="/fundakamental" name="FundaKaMental" className="mb-3" />
            <h1 className="xt-title mb-2">
              {selectedPortfolio.name}
            </h1>
            <p className="text-muted-foreground mt-1">
              Every investment you own — live, in one place
            </p>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="icon"
              onClick={() => loadPortfolioData(selectedPortfolio.id)}
              disabled={refreshing}
              title="Refresh live prices"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? "animate-spin" : ""}`} />
            </Button>

            <Dialog open={showAddDialog} onOpenChange={setShowAddDialog}>
              <DialogTrigger asChild>
                <Button className={`${BTN} gap-2`}>
                  <Plus className="w-4 h-4" />
                  Add Investment
                </Button>
              </DialogTrigger>
              <DialogContent className="sm:max-w-[520px] max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                  <DialogTitle>Add an investment</DialogTitle>
                  <DialogDescription>
                    Anything you own — we'll fetch live prices where possible.
                  </DialogDescription>
                </DialogHeader>

                {/* Asset type picker */}
                <div className="grid grid-cols-4 gap-2 mt-2">
                  {(Object.keys(ASSET_META) as AssetType[]).map((t) => (
                    <button
                      key={t}
                      onClick={() => setForm({ ...form, asset_type: t })}
                      className={`p-3 rounded-xl border text-center transition-all ${
                        form.asset_type === t
                          ? "border-primary bg-primary/5 shadow-sm"
                          : "border-border hover:border-brand-line"
                      }`}
                    >
                      <div className="text-xl">{ASSET_META[t].emoji}</div>
                      <div className="text-xs font-semibold text-foreground mt-1">
                        {ASSET_META[t].label}
                      </div>
                    </button>
                  ))}
                </div>

                <div className="space-y-4 mt-2">
                  {/* STOCK */}
                  {form.asset_type === "stock" && (
                    <>
                      <div>
                        <Label htmlFor="ticker">Ticker symbol</Label>
                        <Input
                          id="ticker"
                          placeholder="RELIANCE.NS · TCS.NS · AAPL · MSFT"
                          value={form.ticker}
                          onChange={(e) => setForm({ ...form, ticker: e.target.value })}
                        />
                        <p className="text-xs text-muted-foreground mt-1">
                          Indian stocks need <span className="font-mono">.NS</span> (e.g. RELIANCE.NS). US stocks as-is (AAPL).
                        </p>
                      </div>
                      <div className="grid grid-cols-2 gap-4">
                        <div>
                          <Label htmlFor="qty">Shares</Label>
                          <AmountInput id="qty" decimals={6} indian={formIndian} min={0} placeholder="10"
                            value={form.quantity}
                            onChange={(e) => setForm({ ...form, quantity: e.target.value })} />
                        </div>
                        <div>
                          <Label htmlFor="buy">Buy price / share</Label>
                          <AmountInput id="buy" symbol={formSym} indian={formIndian} min={0} placeholder="2450"
                            value={form.buy_price}
                            onChange={(e) => setForm({ ...form, buy_price: e.target.value })} />
                        </div>
                      </div>
                    </>
                  )}

                  {/* GOLD */}
                  {form.asset_type === "gold" && (
                    <>
                      <div>
                        <Label htmlFor="gold-tracker">How do you hold it?</Label>
                        <Select
                          value={form.gold_tracker}
                          onValueChange={(v) => setForm({ ...form, gold_tracker: v })}
                        >
                          <SelectTrigger id="gold-tracker"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            {GOLD_TRACKERS.map((g) => (
                              <SelectItem key={g.value} value={g.value}>{g.label}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="grid grid-cols-2 gap-4">
                        <div>
                          <Label htmlFor="gqty">{form.gold_tracker === "manual" ? "Grams / units" : "Units"}</Label>
                          <AmountInput id="gqty" decimals={6} indian={formIndian} min={0} placeholder="10"
                            value={form.quantity}
                            onChange={(e) => setForm({ ...form, quantity: e.target.value })} />
                        </div>
                        <div>
                          <Label htmlFor="gbuy">Buy price / unit</Label>
                          <AmountInput id="gbuy" symbol={formSym} indian={formIndian} min={0} placeholder="6500"
                            value={form.buy_price}
                            onChange={(e) => setForm({ ...form, buy_price: e.target.value })} />
                        </div>
                      </div>
                      {form.gold_tracker === "manual" && (
                        <div>
                          <Label htmlFor="gnow">Current price / unit</Label>
                          <AmountInput id="gnow" symbol={formSym} indian={formIndian} min={0} placeholder="7200"
                            value={form.manual_price}
                            onChange={(e) => setForm({ ...form, manual_price: e.target.value })} />
                          <p className="text-xs text-muted-foreground mt-1">Update anytime by re-adding with the latest price.</p>
                        </div>
                      )}
                    </>
                  )}

                  {/* CASH */}
                  {form.asset_type === "cash" && (
                    <>
                      <div>
                        <Label htmlFor="clabel">Where is this cash?</Label>
                        <Input id="clabel" placeholder="HDFC Savings · Emergency fund"
                          value={form.cash_label}
                          onChange={(e) => setForm({ ...form, cash_label: e.target.value })} />
                      </div>
                      <div>
                        <Label htmlFor="camt">Amount</Label>
                        <AmountInput id="camt" symbol={formSym} indian={formIndian} min={0} placeholder="150000"
                          value={form.quantity}
                          onChange={(e) => setForm({ ...form, quantity: e.target.value })} />
                      </div>
                    </>
                  )}

                  {/* OTHER */}
                  {form.asset_type === "other" && (
                    <>
                      <div>
                        <Label htmlFor="olabel">What is it?</Label>
                        <Input id="olabel" placeholder="Fixed Deposit · Real Estate · Bitcoin"
                          value={form.cash_label}
                          onChange={(e) => setForm({ ...form, cash_label: e.target.value })} />
                      </div>
                      <div className="grid grid-cols-2 gap-4">
                        <div>
                          <Label htmlFor="oqty">Units</Label>
                          <AmountInput id="oqty" decimals={6} indian={formIndian} min={0} placeholder="1"
                            value={form.quantity}
                            onChange={(e) => setForm({ ...form, quantity: e.target.value })} />
                        </div>
                        <div>
                          <Label htmlFor="obuy">Buy price / unit</Label>
                          <AmountInput id="obuy" symbol={formSym} indian={formIndian} min={0} placeholder="500000"
                            value={form.buy_price}
                            onChange={(e) => setForm({ ...form, buy_price: e.target.value })} />
                        </div>
                      </div>
                      <div>
                        <Label htmlFor="onow">Current value / unit</Label>
                        <AmountInput id="onow" symbol={formSym} indian={formIndian} min={0} placeholder="560000"
                          value={form.manual_price}
                          onChange={(e) => setForm({ ...form, manual_price: e.target.value })} />
                        <p className="text-xs text-muted-foreground mt-1">No live feed for this one — update it whenever you like.</p>
                      </div>
                    </>
                  )}

                  {/* Purchase date (all except cash) */}
                  {form.asset_type !== "cash" && (
                    <div>
                      <Label htmlFor="pdate">When did you buy it?</Label>
                      <Input id="pdate" type="date" value={form.purchase_date}
                        onChange={(e) => setForm({ ...form, purchase_date: e.target.value })} />
                      <p className="text-xs text-muted-foreground mt-1">Used to calculate your CAGR (annualised return).</p>
                    </div>
                  )}

                  {existingHolding && (
                    <p className="text-xs rounded-lg bg-warning/10 border border-warning/30 text-warning p-2">
                      You already hold {existingHolding.company_name || existingHolding.ticker}. Saving replaces its quantity and
                      buy price with these numbers (it doesn't add to them) — enter your new total holding and average price.
                    </p>
                  )}
                  <Button onClick={handleAddHolding} disabled={saving} className="w-full bg-brand-fill text-white hover:bg-brand-hover">
                    {saving ? "Saving..." : existingHolding ? "Update Holding" : "Add to Portfolio"}
                  </Button>
                </div>
              </DialogContent>
            </Dialog>
          </div>
        </div>

        {/* Summary Cards */}
        {summary && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
            <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.05 }}>
              <Card className="shadow-none p-5">
                <div className="flex items-center justify-between mb-2">
                  <span className="xt-label">Total Value</span>
                  <span className={`${ICON_TILE} !h-8 !w-8 !rounded-lg`}><DollarSign className="w-4 h-4" /></span>
                </div>
                <div className="xt-metric text-foreground">
                  {fmt(computed.value)}
                  <ApproxAmount amount={computed.value} from={displayCurrency} className="text-xs" />
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  Invested: {fmt(computed.cost)}
                </p>
              </Card>
            </motion.div>

            <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 }}>
              <Card className="shadow-none p-5">
                <div className="flex items-center justify-between mb-2">
                  <span className="xt-label">Total Return</span>
                  {computed.gain >= 0 ? (
                    <span className={`${ICON_TILE} !h-8 !w-8 !rounded-lg`}><TrendingUp className="w-4 h-4" /></span>
                  ) : (
                    <span className={`${ICON_TILE} !h-8 !w-8 !rounded-lg !bg-destructive/10 !text-destructive`}><TrendingDown className="w-4 h-4" /></span>
                  )}
                </div>
                <div className={`text-2xl font-bold ${computed.gain >= 0 ? "text-brand" : "text-destructive"}`}>
                  {fmt(computed.gain)}
                </div>
                <p className={`text-xs mt-1 ${computed.pct >= 0 ? "text-brand" : "text-destructive"}`}>
                  {formatPercent(computed.pct)} overall
                </p>
              </Card>
            </motion.div>

            <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.15 }}>
              <Card className="shadow-none p-5">
                <div className="flex items-center justify-between mb-2">
                  <span className="xt-label">CAGR</span>
                  <span className={`${ICON_TILE} !h-8 !w-8 !rounded-lg`}><Activity className="w-4 h-4" /></span>
                </div>
                {cagr !== null ? (
                  <>
                    <div className={`text-2xl font-bold ${cagr >= 0 ? "text-brand" : "text-destructive"}`}>
                      {formatPercent(cagr)}
                    </div>
                    <p className="text-xs text-muted-foreground mt-1">
                      per year over {summary.holding_period_years?.toFixed(1)} yrs
                    </p>
                  </>
                ) : (
                  <>
                    <div className="xt-metric text-muted-foreground">—</div>
                    <p className="text-xs text-muted-foreground mt-1">
                      Add buy dates to unlock CAGR
                    </p>
                  </>
                )}
              </Card>
            </motion.div>

            <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2 }}>
              <Card className="shadow-none p-5">
                <div className="flex items-center justify-between mb-2">
                  <span className="xt-label">Allocation</span>
                  <span className={`${ICON_TILE} !h-8 !w-8 !rounded-lg`}><PieChart className="w-4 h-4" /></span>
                </div>
                {computed.allocation.length > 0 ? (
                  <div className="space-y-2">
                    {computed.allocation.slice(0, 4).map((a) => (
                      <div key={a.asset_type}>
                        <div className="flex items-center justify-between text-sm">
                          <span className="text-foreground capitalize">
                            {ASSET_META[a.asset_type as AssetType]?.emoji} {a.asset_type}
                          </span>
                          <span className="font-bold tabular-nums text-foreground">{a.pct}%</span>
                        </div>
                        <div className="mt-1 h-1 overflow-hidden rounded-full bg-secondary">
                          <motion.div
                            className="h-full rounded-full bg-brand-fill"
                            initial={{ width: 0 }}
                            animate={{ width: `${a.pct}%` }}
                            transition={{ duration: 0.8, ease: [0.2, 0.8, 0.2, 1] }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-sm text-muted-foreground">Add investments to see your mix</div>
                )}
              </Card>
            </motion.div>
          </div>
        )}

        {/* Holdings Table */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.25 }}
          className="rounded-2xl bg-card border border-border overflow-hidden"
        >
          <div className="px-5 py-4 border-b border-border flex flex-wrap items-center justify-between gap-2">
            <h2 className={`${H2} !mb-0`}><Briefcase className={H2_ICON} />Holdings</h2>
            <span className="text-xs text-muted-foreground">
              Prices refresh on load · rows in each asset's native currency
              {computed.mixed && (
                <> · totals converted to {currency === "INR" ? "₹ INR" : "$ USD"} at live rates</>
              )}
            </span>
          </div>

          {holdings.length === 0 ? (
            <div className="p-12 text-center">
              <div className={`${ICON_TILE} !h-12 !w-12 mx-auto mb-4`}><Briefcase className="w-6 h-6" /></div>
              <p className="text-lg font-bold text-foreground mb-1">Nothing here yet</p>
              <p className="text-sm text-muted-foreground mb-4">
                Add your first investment — a stock, your gold, even the cash in your bank.
              </p>
              <Button onClick={() => setShowAddDialog(true)} className={`${BTN} gap-2`}>
                <Plus className="w-4 h-4" /> Add Investment
              </Button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm tabular-nums">
                <thead>
                  <tr className="border-b border-border">
                    <th className="text-left text-xs font-bold uppercase tracking-wide text-muted-foreground py-3 px-4">Asset</th>
                    <th className="text-left text-xs font-bold uppercase tracking-wide text-muted-foreground py-3 px-4">Type</th>
                    <th className="text-right text-xs font-bold uppercase tracking-wide text-muted-foreground py-3 px-4">Quantity</th>
                    <th className="text-right text-xs font-bold uppercase tracking-wide text-muted-foreground py-3 px-4">Avg Cost</th>
                    <th className="text-right text-xs font-bold uppercase tracking-wide text-muted-foreground py-3 px-4">Current Price</th>
                    <th className="text-right text-xs font-bold uppercase tracking-wide text-muted-foreground py-3 px-4">Value</th>
                    <th className="text-right text-xs font-bold uppercase tracking-wide text-muted-foreground py-3 px-4">Gain/Loss</th>
                    <th className="py-3 px-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {holdings.map((holding) => {
                    const atype = (holding.asset_type || "stock") as AssetType;
                    const meta = ASSET_META[atype];
                    const hc = holdingCurrency(holding);
                    return (
                      <tr key={holding.id} className="border-b border-border last:border-0 hover:bg-secondary/60 transition-colors">
                        <td className="py-3.5 px-4">
                          <p className="font-semibold text-foreground">{holding.company_name || holding.ticker}</p>
                          {(atype === "stock" || (atype === "gold" && holding.live_ticker)) && (
                            <p className="text-xs text-muted-foreground">{atype === "stock" ? holding.ticker : holding.live_ticker}</p>
                          )}
                        </td>
                        <td className="py-3.5 px-4">
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold ${meta.badge}`}>
                            {meta.emoji} {meta.label}
                          </span>
                        </td>
                        <td className="py-3.5 px-4 text-right text-foreground">
                          {atype === "cash" ? "—" : formatQty(holding.quantity)}
                        </td>
                        <td className="py-3.5 px-4 text-right text-foreground">
                          {atype === "cash" ? "—" : fmtIn(holding.avg_cost_basis, hc)}
                        </td>
                        <td className="py-3.5 px-4 text-right text-foreground">
                          {atype === "cash" ? "—" : holding.current_price ? fmtIn(holding.current_price, hc) : "–"}
                        </td>
                        <td className="py-3.5 px-4 text-right font-medium text-foreground">
                          {holding.current_value !== undefined && holding.current_value !== null
                            ? fmtIn(holding.current_value, hc)
                            : "–"}
                        </td>
                        <td className="py-3.5 px-4 text-right">
                          {atype !== "cash" && holding.gain_loss !== undefined && holding.gain_loss !== null ? (
                            <div>
                              <div className={`font-medium ${holding.gain_loss >= 0 ? "text-brand" : "text-destructive"}`}>
                                {fmtIn(holding.gain_loss, hc)}
                              </div>
                              {holding.gain_loss_pct !== undefined && (
                                <div className={`text-xs ${(holding.gain_loss_pct || 0) >= 0 ? "text-brand" : "text-destructive"}`}>
                                  {formatPercent(holding.gain_loss_pct || 0)}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>
                        <td className="py-4 px-2 text-right">
                          <button
                            onClick={() => setHoldingToRemove(holding)}
                            aria-label={`Remove ${holding.company_name || holding.ticker}`}
                            className="p-2 rounded-lg text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                            title="Remove holding"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </motion.div>
      </div>
      <AlertDialog open={!!holdingToRemove} onOpenChange={(open) => !open && setHoldingToRemove(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove from portfolio?</AlertDialogTitle>
            <AlertDialogDescription>
              {holdingToRemove?.company_name || holdingToRemove?.ticker} and its transactions will be removed from this portfolio.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const h = holdingToRemove;
                setHoldingToRemove(null);
                if (h) handleDeleteHolding(h);
              }}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </DashboardLayout>
  );
};

export default Portfolio;
