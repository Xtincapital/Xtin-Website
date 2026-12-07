// Upload a broker statement / spreadsheet (CSV, Excel, PDF), preview the
// trades the server parsed out of it, then save them to the journal.
// Parsing is stateless server-side (POST /journal/import-trades, Pro-only);
// saving goes through the normal `api.trades.createTrade`, so imported trades
// behave exactly like manually entered ones (and work in sample mode too).
//
// The server marks rows already in the journal or repeated in the file; they
// are shown and skipped unless the user ticks "Import them anyway".
//
// The Angel One tab gets the rows from today's Angel One trade book instead of
// a file (POST /journal/angelone/today) and previews them the same way. Only
// the client code and SmartAPI key are remembered (in this browser); the PIN
// and authenticator code are typed each time and never kept.
//
// The Zerodha and Upstox tabs send the user to the broker's own login page.
// The broker sends them back to /journal/trades with a one-time token; the
// Trades page reopens this dialog with it (`brokerLogin`), and the trades are
// fetched and previewed straight away (POST /journal/<broker>/today).
import { useEffect, useRef, useState } from "react";
import { Upload, FileSpreadsheet, Download, Loader2, CopyCheck, RefreshCw, LogIn } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { downloadTextFile, importFileType } from "@/lib/uploadFile";
import { api } from "../lib/api";
import type { BrokerLoginConfig, BrokerSyncResult, ImportedTrade } from "../lib/api";
import { journalSampleMode } from "../lib/sampleData";

const TEMPLATE_CSV = [
  "Date,Asset,Buy/Sell,Quantity,Entry Price,Exit Price,Brokerage,Strategy,Market,Currency,Notes",
  "2025-01-15,RELIANCE,Buy,50,2450.5,2478.25,40,Breakout,Equity,INR,Sample row - replace me",
  "2025-01-16,NIFTY 22500 CE,Sell,75,120,95,60,Iron Condor,Options,INR,",
].join("\n");

const ANGEL_ONE_SAVED = "journal.angelOne.connection";

function savedConnection(): { client_code: string; api_key: string } {
  try {
    const v = JSON.parse(localStorage.getItem(ANGEL_ONE_SAVED) || "{}");
    return { client_code: String(v.client_code || ""), api_key: String(v.api_key || "") };
  } catch {
    return { client_code: "", api_key: "" };
  }
}

/** Brokers whose login happens on their own page and comes back with a one-time token. */
export type LoginBroker = "zerodha" | "upstox" | "dhan" | "fyers";

interface LoginBrokerSetup {
  name: string;
  envHint: string;
  config: () => Promise<BrokerLoginConfig>;
  today: (token: string) => Promise<BrokerSyncResult>;
  /** Brokers whose login page depends on the trader's account (Dhan) start it from their client ID. */
  startLogin?: (clientId: string) => Promise<{ login_url: string }>;
}

const LOGIN_BROKERS: Record<LoginBroker, LoginBrokerSetup> = {
  zerodha: { name: "Zerodha", envHint: "ZERODHA_API_KEY and ZERODHA_API_SECRET", config: () => api.zerodha.config(), today: (t) => api.zerodha.today(t) },
  upstox: { name: "Upstox", envHint: "UPSTOX_API_KEY, UPSTOX_API_SECRET and UPSTOX_REDIRECT_URI", config: () => api.upstox.config(), today: (t) => api.upstox.today(t) },
  dhan: {
    name: "Dhan",
    envHint: "DHAN_API_KEY and DHAN_API_SECRET",
    config: () => api.dhan.config(),
    today: (t) => api.dhan.today(t),
    startLogin: (clientId) => api.dhan.login(clientId),
  },
  fyers: { name: "Fyers", envHint: "FYERS_APP_ID, FYERS_SECRET_KEY and FYERS_REDIRECT_URI", config: () => api.fyers.config(), today: (t) => api.fyers.today(t) },
};

const DHAN_CLIENT_ID_SAVED = "journal.dhan.clientId";

const BROKER_NAMES: Record<Source, string> = { file: "", angelone: "Angel One", zerodha: "Zerodha", upstox: "Upstox", dhan: "Dhan", fyers: "Fyers" };

type Source = "file" | "angelone" | LoginBroker;

const isLoginBroker = (s: Source): s is LoginBroker => s in LOGIN_BROKERS;

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImported: () => void;
  /** One-time token from a broker's login redirect: opens that broker's tab and fetches today's trades. */
  brokerLogin?: { broker: LoginBroker; token: string } | null;
  /** Called once the token has been sent, so it isn't used twice (brokers accept it only once). */
  onBrokerLoginUsed?: () => void;
}

export default function ImportTradesDialog({ open, onOpenChange, onImported, brokerLogin, onBrokerLoginUsed }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState("");
  const [rows, setRows] = useState<ImportedTrade[]>([]);
  const [includeDuplicates, setIncludeDuplicates] = useState(false);
  const [skipped, setSkipped] = useState(0);
  const [parsing, setParsing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState(0);
  const [source, setSource] = useState<Source>("file");
  const [conn, setConn] = useState(savedConnection);
  const [pin, setPin] = useState("");
  const [totp, setTotp] = useState("");
  const [openPositions, setOpenPositions] = useState<BrokerSyncResult["open_positions"]>([]);
  const [loginConfigs, setLoginConfigs] = useState<Partial<Record<LoginBroker, BrokerLoginConfig>>>({});
  const usedLoginToken = useRef<string | null>(null);
  const [clientIds, setClientIds] = useState<Partial<Record<LoginBroker, string>>>(() => ({ dhan: localStorage.getItem(DHAN_CLIENT_ID_SAVED) || "" }));
  const [startingLogin, setStartingLogin] = useState(false);

  function reset() {
    setFileName("");
    setRows([]);
    setSkipped(0);
    setProgress(0);
    setIncludeDuplicates(false);
    setPin("");
    setTotp("");
    setOpenPositions([]);
    if (inputRef.current) inputRef.current.value = "";
  }

  function showRows(trades: ImportedTrade[]) {
    // In sample mode the server compared against the real journal, not the
    // sample trades on screen, so "already in your journal" doesn't apply.
    setRows(trades.map((t) => (journalSampleMode.isActive() && t.duplicate === "journal" ? { ...t, duplicate: undefined } : t)));
    setIncludeDuplicates(false);
  }

  function switchSource(next: Source) {
    if (parsing || saving) return;
    reset();
    setSource(next);
  }

  function showSyncResult(res: BrokerSyncResult, broker: string) {
    showRows(res.trades || []);
    setOpenPositions(res.open_positions || []);
    setSkipped(0);
    if (!res.trades?.length) {
      toast.info(res.fills ? "No completed round trips in today's trades yet." : `${broker} shows no trades for today.`);
    }
  }

  async function syncLoginBroker(broker: LoginBroker, token: string) {
    const { name, today } = LOGIN_BROKERS[broker];
    setParsing(true);
    setRows([]);
    setOpenPositions([]);
    try {
      showSyncResult(await today(token), name);
    } catch (err: any) {
      toast.error(err?.message || `Couldn't sync with ${name}`);
    } finally {
      setParsing(false);
    }
  }

  // Back from a broker's login page: fetch with the token exactly once.
  useEffect(() => {
    if (!open || !brokerLogin || usedLoginToken.current === brokerLogin.token) return;
    usedLoginToken.current = brokerLogin.token;
    setSource(brokerLogin.broker);
    onBrokerLoginUsed?.();
    syncLoginBroker(brokerLogin.broker, brokerLogin.token);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, brokerLogin]);

  useEffect(() => {
    if (!isLoginBroker(source) || loginConfigs[source]) return;
    const broker = source;
    LOGIN_BROKERS[broker]
      .config()
      .catch(() => ({ configured: false }))
      .then((config) => setLoginConfigs((prev) => ({ ...prev, [broker]: config })));
  }, [source, loginConfigs]);

  async function logInToBroker(broker: LoginBroker, config: BrokerLoginConfig) {
    const { name, startLogin } = LOGIN_BROKERS[broker];
    if (!startLogin) {
      if (config.login_url) window.location.href = config.login_url;
      return;
    }
    const clientId = (clientIds[broker] || "").trim();
    if (!/^\d{4,20}$/.test(clientId)) {
      toast.error(`Enter your ${name} Client ID (digits only)`);
      return;
    }
    setStartingLogin(true);
    try {
      const { login_url } = await startLogin(clientId);
      if (broker === "dhan") localStorage.setItem(DHAN_CLIENT_ID_SAVED, clientId);
      window.location.href = login_url;
    } catch (err: any) {
      toast.error(err?.message || `Couldn't start the ${name} login`);
      setStartingLogin(false);
    }
  }

  async function syncAngelOne() {
    const creds = { client_code: conn.client_code.trim(), api_key: conn.api_key.trim(), pin: pin.trim(), totp: totp.trim() };
    if (!creds.client_code || !creds.api_key || !creds.pin || !/^\d{6}$/.test(creds.totp)) {
      toast.error("Fill in your client code, SmartAPI key, PIN and the 6-digit authenticator code");
      return;
    }
    setParsing(true);
    setRows([]);
    setOpenPositions([]);
    try {
      const res = await api.angelOne.today(creds);
      localStorage.setItem(ANGEL_ONE_SAVED, JSON.stringify({ client_code: creds.client_code, api_key: creds.api_key }));
      showSyncResult(res, "Angel One");
    } catch (err: any) {
      toast.error(err?.message || "Couldn't sync with Angel One");
    } finally {
      // The code is single-use and the PIN shouldn't linger on screen.
      setPin("");
      setTotp("");
      setParsing(false);
    }
  }

  async function handleFile(file: File | undefined) {
    if (!file) return;
    const type = importFileType(file);
    if (!type) {
      toast.error("Upload a CSV, Excel (.xlsx/.xls) or PDF file");
      return;
    }
    setParsing(true);
    setRows([]);
    setFileName(file.name);
    try {
      const res = await api.bulkImport.parse(file, type);
      showRows(res.trades || []);
      setSkipped(res.skipped ?? 0);
      if (!res.trades?.length) {
        toast.error("No trades found. Make sure the file has Date, Asset, Quantity and Entry/Exit price columns.");
      }
    } catch (err: any) {
      toast.error(err?.message || "Could not read that file");
    } finally {
      setParsing(false);
    }
  }

  const inJournal = rows.filter((r) => r.duplicate === "journal").length;
  const inFile = rows.filter((r) => r.duplicate === "file").length;
  const toSave = includeDuplicates ? rows : rows.filter((r) => !r.duplicate);

  async function handleSave() {
    setSaving(true);
    setProgress(0);
    let ok = 0;
    let failed = 0;
    let alreadyThere = 0;
    for (const { duplicate, ...row } of toSave) {
      try {
        // Rows the user chose to import anyway are saved even though they match.
        await api.trades.createTrade(includeDuplicates && duplicate ? { ...row, allow_duplicate: true } : row);
        ok++;
      } catch (err: any) {
        // Added from another tab, or earlier in this same upload.
        if (/already in your journal/i.test(err?.message || "")) alreadyThere++;
        else failed++;
      }
      setProgress(ok + failed + alreadyThere);
    }
    setSaving(false);
    const notes = [alreadyThere && `${alreadyThere} already in your journal`, failed && `${failed} failed`].filter(Boolean).join(", ");
    if (ok) {
      toast.success(`Imported ${ok} trade${ok === 1 ? "" : "s"}${notes ? ` (${notes})` : ""}`);
      onImported();
      reset();
      onOpenChange(false);
    } else if (alreadyThere && !failed) {
      toast.info("These trades are already in your journal. Nothing new to import.");
    } else {
      toast.error("None of the trades could be saved");
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (saving) return;
        if (!o) reset();
        onOpenChange(o);
      }}
    >
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Import trades</DialogTitle>
          <DialogDescription>
            {source === "file"
              ? "Upload a CSV, Excel or PDF statement. We read the trades out of it and show a preview before anything is saved."
              : `Fetch today's trades from your ${BROKER_NAMES[source]} account. We pair each buy with its sell and show a preview before anything is saved.`}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <Tabs value={source} onValueChange={(v) => switchSource(v as Source)}>
            <TabsList className="h-auto flex-wrap justify-start">
              <TabsTrigger value="file" disabled={parsing || saving}>
                From a file
              </TabsTrigger>
              <TabsTrigger value="angelone" disabled={parsing || saving}>
                Angel One (today)
              </TabsTrigger>
              <TabsTrigger value="zerodha" disabled={parsing || saving}>
                Zerodha (today)
              </TabsTrigger>
              <TabsTrigger value="upstox" disabled={parsing || saving}>
                Upstox (today)
              </TabsTrigger>
              <TabsTrigger value="dhan" disabled={parsing || saving}>
                Dhan (today)
              </TabsTrigger>
              <TabsTrigger value="fyers" disabled={parsing || saving}>
                Fyers (today)
              </TabsTrigger>
            </TabsList>
            {(Object.keys(LOGIN_BROKERS) as LoginBroker[]).map((broker) => {
              const { name, envHint, startLogin } = LOGIN_BROKERS[broker];
              const config = loginConfigs[broker];
              return (
                <TabsContent key={broker} value={broker} className="space-y-3">
                  {!config ? (
                    <p className="flex items-center gap-2 text-sm text-muted-foreground">
                      <Loader2 className="h-4 w-4 animate-spin" /> Checking {name} setup…
                    </p>
                  ) : !config.configured ? (
                    <p className="text-sm text-muted-foreground">
                      {name} sync isn&apos;t set up on this server yet. Add {envHint} to the API&apos;s environment.
                    </p>
                  ) : (
                    <div className="flex flex-wrap items-end gap-3">
                      {startLogin && (
                        <div className="space-y-1">
                          <Label htmlFor={`${broker}-client-id`}>{name} Client ID</Label>
                          <Input
                            id={`${broker}-client-id`}
                            inputMode="numeric"
                            autoComplete="off"
                            className="w-44"
                            placeholder="e.g. 1100012345"
                            value={clientIds[broker] || ""}
                            onChange={(e) => setClientIds((prev) => ({ ...prev, [broker]: e.target.value }))}
                            disabled={parsing || saving || startingLogin}
                          />
                        </div>
                      )}
                      <Button
                        type="button"
                        variant="outline"
                        disabled={parsing || saving || startingLogin}
                        onClick={() => logInToBroker(broker, config)}
                      >
                        {parsing || startingLogin ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <LogIn className="mr-2 h-4 w-4" />}
                        {parsing ? "Fetching today's trades…" : `Log in to ${name} and fetch today's trades`}
                      </Button>
                      <span className="text-xs text-muted-foreground">
                        You sign in on {name}&apos;s own page and come back here. XTIN never sees your {name} password and keeps no access. {name} only
                        shares the current day&apos;s trades here.
                      </span>
                    </div>
                  )}
                </TabsContent>
              );
            })}
            <TabsContent value="angelone" className="space-y-3">
              <form
                className="grid gap-3 sm:grid-cols-2"
                autoComplete="off"
                onSubmit={(e) => {
                  e.preventDefault();
                  syncAngelOne();
                }}
              >
                <div className="space-y-1.5">
                  <Label htmlFor="ao-client">Client code</Label>
                  <Input id="ao-client" value={conn.client_code} onChange={(e) => setConn({ ...conn, client_code: e.target.value })} placeholder="e.g. A1234567" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ao-key">SmartAPI key</Label>
                  <Input id="ao-key" value={conn.api_key} onChange={(e) => setConn({ ...conn, api_key: e.target.value })} placeholder="From smartapi.angelone.in" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ao-pin">PIN</Label>
                  <Input id="ao-pin" type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ao-totp">Authenticator code</Label>
                  <Input
                    id="ao-totp"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={totp}
                    onChange={(e) => setTotp(e.target.value.replace(/\D/g, ""))}
                    placeholder="6 digits"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
                  <Button type="submit" variant="outline" disabled={parsing || saving}>
                    {parsing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
                    Fetch today&apos;s trades
                  </Button>
                  <span className="text-xs text-muted-foreground">
                    Your PIN and code are used once to read your trade book and are never saved. Angel One only shares the current day&apos;s trades.
                  </span>
                </div>
              </form>
            </TabsContent>
          </Tabs>
          {source !== "file" && openPositions.length > 0 && (
            <p className="text-sm text-muted-foreground">
              Left out (not opened and closed today): {openPositions.map((p) => `${p.asset} ${p.side} ${p.quantity}`).join(", ")}.
            </p>
          )}
          {source === "file" && (
            <div className="flex flex-wrap items-center gap-3">
            <input
              ref={inputRef}
              type="file"
              accept=".csv,.xlsx,.xls,.pdf"
              className="hidden"
              onChange={(e) => handleFile(e.target.files?.[0])}
            />
            <Button type="button" variant="outline" disabled={parsing || saving} onClick={() => inputRef.current?.click()}>
              {parsing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Upload className="mr-2 h-4 w-4" />}
              {fileName ? "Choose another file" : "Choose file"}
            </Button>
            <Button type="button" variant="ghost" onClick={() => downloadTextFile("journal-import-template.csv", TEMPLATE_CSV)}>
              <Download className="mr-2 h-4 w-4" />
              Download CSV template
            </Button>
            {fileName && (
              <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
                <FileSpreadsheet className="h-4 w-4" />
                {fileName}
              </span>
            )}
            </div>
          )}

          {rows.length > 0 && (
            <>
              <p className="text-sm text-muted-foreground">
                Found <strong>{rows.length}</strong> trade{rows.length === 1 ? "" : "s"}
                {rows.length > 8 ? " — showing the first 8" : ""}.
                {skipped > 0 && (
                  <span className="text-amber-600 dark:text-amber-400">
                    {" "}
                    {skipped} row{skipped === 1 ? " was" : "s were"} skipped (missing a date, asset, quantity or price).
                  </span>
                )}
              </p>
              {inJournal + inFile > 0 && (
                <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
                  <p className="flex items-start gap-2 font-medium">
                    <CopyCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    {inJournal === rows.length
                      ? `All ${rows.length} trade${rows.length === 1 ? " is" : "s are"} already in your journal.`
                      : [
                          inJournal > 0 && `${inJournal} trade${inJournal === 1 ? " is" : "s are"} already in your journal`,
                          inFile > 0 && `${inFile} ${inFile === 1 ? "is a repeat" : "are repeats"} of other rows in this file`,
                        ]
                          .filter(Boolean)
                          .join(" and ") + "."}
                  </p>
                  <p className="mt-1 pl-6">
                    Same date, asset, side, quantity, prices and entry time. {includeDuplicates ? "They will be imported again." : "They will be skipped."}
                  </p>
                  <label className="mt-2 flex items-center gap-2 pl-6">
                    <Checkbox checked={includeDuplicates} onCheckedChange={(v) => setIncludeDuplicates(v === true)} />
                    Import them anyway (they are separate trades)
                  </label>
                </div>
              )}
              <div className="rounded-md border overflow-x-auto max-h-72 overflow-y-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Asset</TableHead>
                      <TableHead>Side</TableHead>
                      <TableHead className="text-right">Qty</TableHead>
                      <TableHead className="text-right">Entry</TableHead>
                      <TableHead className="text-right">Exit</TableHead>
                      <TableHead className="text-right">P&amp;L</TableHead>
                      {inJournal + inFile > 0 && <TableHead>Status</TableHead>}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.slice(0, 8).map((t, i) => (
                      <TableRow key={i} className={t.duplicate && !includeDuplicates ? "text-muted-foreground" : undefined}>
                        <TableCell>{t.date}</TableCell>
                        <TableCell>{t.asset}</TableCell>
                        <TableCell className="capitalize">{t.buy_sell}</TableCell>
                        <TableCell className="text-right">{t.quantity}</TableCell>
                        <TableCell className="text-right">{t.entry_price}</TableCell>
                        <TableCell className="text-right">{t.exit_price}</TableCell>
                        <TableCell className="text-right">{t.pnl != null ? Math.round(t.pnl * 100) / 100 : "-"}</TableCell>
                        {inJournal + inFile > 0 && (
                          <TableCell className="whitespace-nowrap text-xs">
                            {t.duplicate === "journal" ? "Already in journal" : t.duplicate === "file" ? "Repeated in file" : "New"}
                          </TableCell>
                        )}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!toSave.length || saving} onClick={handleSave}>
            {saving
              ? `Saving ${progress}/${toSave.length}…`
              : rows.length && !toSave.length
                ? "Nothing new to import"
                : `Import ${toSave.length || ""} trade${toSave.length === 1 ? "" : "s"}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
