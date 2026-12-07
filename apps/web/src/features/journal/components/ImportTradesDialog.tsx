// The Trades page's two import buttons both open this dialog, in one of two modes.
//
// "file": upload a broker statement / spreadsheet (CSV, Excel, PDF), preview
// the trades the server parsed out of it (POST /journal/import-trades,
// Pro-only), then save them.
//
// "broker": pick a broker from a list, read its step-by-step setup guide
// (shown the first time; the ? button brings it back), then connect and fetch
// trades, previewed the same way as a file. Upstox, Dhan, Fyers and ICICI Direct
// can also fetch past days (a date range, kept in sessionStorage across their
// login page); the others' APIs only give today, and the dialog says why:
//   - Zerodha, Upstox, Dhan, Fyers and ICICI Direct send the user to the broker's own login
//     page. The broker sends them back to /journal/trades with a one-time
//     token; the Trades page reopens this dialog with it (`brokerLogin`) and
//     the trades are fetched straight away (POST /journal/<broker>/today).
//   - Angel One takes the client code, SmartAPI key, PIN and authenticator
//     code. Only the client code and key are remembered (in this browser).
//   - Groww has no login page for other apps, so it takes an access token the
//     trader makes in Groww. It is sent once and never kept.
//   - Sahi takes the trader's own API key (key id, secret, and the
//     authenticator code for a TOTP key), sent once and never kept.
//   - Lemonn has no trading API; its entry explains that and points to a file.
//
// Either way saving goes through the normal `api.trades.createTrade`, so
// imported trades behave exactly like manually entered ones (and work in
// sample mode too). The server marks rows already in the journal or repeated;
// they are shown and skipped unless the user ticks "Import them anyway".
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Upload, FileSpreadsheet, Download, Loader2, CopyCheck, RefreshCw, LogIn, HelpCircle, ArrowRight } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { downloadTextFile, importFileType } from "@/lib/uploadFile";
import { api } from "../lib/api";
import type { BrokerLoginConfig, BrokerSyncResult, ImportedTrade, TradeRange } from "../lib/api";
import { RANGE_PRESETS, indiaToday, resolveRange, type RangeChoice, type RangePreset } from "../lib/brokerRange";
import { journalSampleMode } from "../lib/sampleData";

const TEMPLATE_CSV = [
  "Date,Asset,Buy/Sell,Quantity,Entry Price,Exit Price,Brokerage,Strategy,Market,Currency,Notes",
  "2025-01-15,RELIANCE,Buy,50,2450.5,2478.25,40,Breakout,Equity,INR,Sample row - replace me",
  "2025-01-16,NIFTY 22500 CE,Sell,75,120,95,60,Iron Condor,Options,INR,",
].join("\n");

const ANGEL_ONE_SAVED = "journal.angelOne.connection";
const DHAN_CLIENT_ID_SAVED = "journal.dhan.clientId";
/** Brokers whose setup guide this browser has already been through. */
const GUIDES_SEEN = "journal.brokerGuidesSeen";

function savedConnection(): { client_code: string; api_key: string } {
  try {
    const v = JSON.parse(localStorage.getItem(ANGEL_ONE_SAVED) || "{}");
    return { client_code: String(v.client_code || ""), api_key: String(v.api_key || "") };
  } catch {
    return { client_code: "", api_key: "" };
  }
}

function guidesSeen(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(GUIDES_SEEN) || "[]");
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

function markGuideSeen(broker: Broker) {
  const seen = guidesSeen();
  if (!seen.includes(broker)) localStorage.setItem(GUIDES_SEEN, JSON.stringify([...seen, broker]));
}

/** Brokers whose login happens on their own page and comes back with a one-time token. */
const BROKER_RANGE_SAVED = "journal.brokerRange";

function savedRange(): RangeChoice | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(BROKER_RANGE_SAVED) || "null");
    return v && typeof v.preset === "string" ? { preset: v.preset, from: String(v.from || ""), to: String(v.to || "") } : null;
  } catch {
    return null;
  }
}

export type LoginBroker = "zerodha" | "upstox" | "dhan" | "fyers" | "icici";
type Broker = "angelone" | "groww" | "sahi" | "lemonn" | LoginBroker;
export type ImportMode = "file" | "broker";

interface LoginBrokerSetup {
  envHint: string;
  config: () => Promise<BrokerLoginConfig>;
  today: (token: string, range?: TradeRange) => Promise<BrokerSyncResult>;
  /** Brokers whose login page depends on the trader's account (Dhan) start it from their client ID. */
  startLogin?: (clientId: string) => Promise<{ login_url: string }>;
}

const LOGIN_BROKERS: Record<LoginBroker, LoginBrokerSetup> = {
  zerodha: { envHint: "ZERODHA_API_KEY and ZERODHA_API_SECRET", config: () => api.zerodha.config(), today: (t) => api.zerodha.today(t) },
  upstox: { envHint: "UPSTOX_API_KEY, UPSTOX_API_SECRET and UPSTOX_REDIRECT_URI", config: () => api.upstox.config(), today: (t, r) => api.upstox.today(t, r) },
  dhan: {
    envHint: "DHAN_API_KEY and DHAN_API_SECRET",
    config: () => api.dhan.config(),
    today: (t, r) => api.dhan.today(t, r),
    startLogin: (clientId) => api.dhan.login(clientId),
  },
  fyers: { envHint: "FYERS_APP_ID, FYERS_SECRET_KEY and FYERS_REDIRECT_URI", config: () => api.fyers.config(), today: (t, r) => api.fyers.today(t, r) },
  icici: { envHint: "ICICI_API_KEY and ICICI_SECRET_KEY", config: () => api.icici.config(), today: (t, r) => api.icici.today(t, r) },
};

const isLoginBroker = (b: Broker): b is LoginBroker => b in LOGIN_BROKERS;

/** In the order the dropdown lists them. */
const BROKERS: Array<{ id: Broker; name: string }> = [
  { id: "zerodha", name: "Zerodha" },
  { id: "upstox", name: "Upstox" },
  { id: "angelone", name: "Angel One" },
  { id: "groww", name: "Groww" },
  { id: "dhan", name: "Dhan" },
  { id: "fyers", name: "Fyers" },
  { id: "icici", name: "ICICI Direct" },
  { id: "sahi", name: "Sahi" },
  { id: "lemonn", name: "Lemonn" },
];
const brokerName = (b: Broker) => BROKERS.find((x) => x.id === b)?.name ?? b;

/** Brokers whose API gives past days too, and how far back. */
const PAST_TRADES: Partial<Record<Broker, string>> = {
  upstox: "Upstox keeps the last three financial years. Past days come without times or the intraday/delivery split.",
  dhan: "Dhan shares past days' trades along with today's.",
  fyers: "Fyers shares past days' trades along with today's.",
  icici: "ICICI Direct shares past days' NSE trades. Long ranges come without times.",
};

/** Why the rest give today's trades only. */
const TODAY_ONLY_REASON: Partial<Record<Broker, string>> = {
  zerodha:
    "Zerodha's API (Kite Connect) only returns the current day's trades. Older trades live in Zerodha Console (Reports → Tradebook), which Zerodha doesn't open to other apps.",
  angelone:
    "Angel One's SmartAPI only returns the current day's trade book. Older trades are only in Angel One's back-office reports, which it doesn't open to other apps.",
  groww: "Groww's Trade API only lists the current trading day's orders and trades.",
  sahi: "Sahi's API only lists the current day's orders; it has no past-trades call.",
};

const ExternalLink = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} target="_blank" rel="noreferrer" className="font-medium underline underline-offset-2">
    {children}
  </a>
);

/** A login-page broker's steps: the same for each, bar Dhan's Client ID. */
function loginSteps(name: string, clientId?: ReactNode): ReactNode[] {
  return [
    ...(clientId ? [clientId] : []),
    <>
      Click <strong>Log in to {name}</strong> on the next screen.
    </>,
    `Sign in on ${name}'s own page as you normally do. XTIN never sees your password.`,
    `${name} sends you back here and the trades load by themselves.`,
    <>
      Check the preview and click <strong>Import trades</strong>.
    </>,
  ];
}

const GUIDES: Record<Broker, { steps: ReactNode[]; note: string }> = {
  zerodha: { steps: loginSteps("Zerodha"), note: "Zerodha ends the login each day, so log in again on each day you trade." },
  upstox: { steps: loginSteps("Upstox"), note: "Upstox ends the login each day, so log in again on each day you trade." },
  fyers: { steps: loginSteps("Fyers"), note: "Fyers ends the login each day, so log in again on each day you trade." },
  icici: {
    steps: loginSteps("ICICI Direct"),
    note: "ICICI Direct ends the login each day, so log in again on each day you trade. It shares NSE stock and F&O trades (not BSE).",
  },
  dhan: {
    steps: loginSteps(
      "Dhan",
      <>
        Find your Dhan <strong>Client ID</strong>: in the Dhan app or on{" "}
        <ExternalLink href="https://web.dhan.co">web.dhan.co</ExternalLink>, open your profile. It&apos;s the number under your name. You type it on the
        next screen (this browser remembers it).
      </>,
    ),
    note: "Dhan's login lasts a day, so log in again on each day you trade.",
  },
  angelone: {
    steps: [
      "Install Google Authenticator or Microsoft Authenticator on your phone.",
      <>
        Turn on TOTP at <ExternalLink href="https://smartapi.angelone.in/enable-totp">smartapi.angelone.in/enable-totp</ExternalLink>: sign in with your
        client code and PIN, enter the OTP Angel One sends, then scan the QR code with the authenticator app.
      </>,
      <>
        Create an app at <ExternalLink href="https://smartapi.angelone.in">smartapi.angelone.in</ExternalLink> (any name, Redirect URL{" "}
        <code className="rounded bg-muted px-1">https://www.xtincapital.com</code>) and copy its <strong>API key</strong>.
      </>,
      <>
        On the next screen enter your client code, the API key, your PIN and the 6-digit code from the authenticator, then click{" "}
        <strong>Fetch today&apos;s trades</strong>.
      </>,
    ],
    note: "Steps 1 to 3 are once only. Your PIN and code are used once and never saved; this browser remembers only the client code and API key.",
  },
  sahi: {
    steps: [
      <>
        Sign in at <ExternalLink href="https://web.sahi.com">web.sahi.com</ExternalLink> and open the <strong>API keys</strong> section from your profile
        (bottom left). Sahi asks for two-factor verification first.
      </>,
      <>
        Create a key: any name, type <strong>Regular</strong>, and tick the <strong>orders.read</strong> scope (that is all the journal needs).
      </>,
      <>
        Copy the <strong>key id</strong> (starts with <code className="rounded bg-muted px-1">pk_</code>) and the <strong>secret</strong> (starts
        with <code className="rounded bg-muted px-1">sahi_sk_</code>). Sahi shows the secret only once, so keep it somewhere safe.
      </>,
      <>
        On each day you trade, click <strong>Approve</strong> on the key in Sahi, then paste the key id and secret on the next screen and click{" "}
        <strong>Fetch today&apos;s trades</strong>.
      </>,
    ],
    note: "A TOTP key approves itself: enter the 6-digit authenticator code instead of clicking Approve. XTIN uses the key once, read-only, and never saves it.",
  },
  lemonn: {
    steps: [
      "Lemonn doesn't offer a trading API, so XTIN can't fetch Lemonn trades directly.",
      <>
        Close this and use <strong>Import file</strong> on the Trades page instead, with your trades in our CSV template (download it from the Import
        file box).
      </>,
    ],
    note: "Trades added from a file work exactly like synced ones: same preview, same duplicate check.",
  },
  groww: {
    steps: [
      <>
        In Groww, open <ExternalLink href="https://groww.in/user/profile/trading-apis">Profile → Settings → Trading APIs</ExternalLink>. Groww charges for
        API access; subscribe there if it asks.
      </>,
      <>
        Click <strong>Generate API keys</strong>, choose <strong>Access Token</strong> and copy the token.
      </>,
      <>
        Paste it on the next screen and click <strong>Fetch today&apos;s trades</strong>.
      </>,
    ],
    note: "Groww stops the token at 6 AM the next day, so make a new one on each day you trade. XTIN uses it once and never saves it.",
  },
};

interface Props {
  open: boolean;
  /** Which button opened the dialog: a file upload, or a broker sync. */
  mode: ImportMode;
  onOpenChange: (open: boolean) => void;
  onImported: () => void;
  /** One-time token from a broker's login redirect: opens that broker and fetches today's trades. */
  brokerLogin?: { broker: LoginBroker; token: string } | null;
  /** Called once the token has been sent, so it isn't used twice (brokers accept it only once). */
  onBrokerLoginUsed?: () => void;
}

export default function ImportTradesDialog({ open, mode, onOpenChange, onImported, brokerLogin, onBrokerLoginUsed }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState("");
  const [rows, setRows] = useState<ImportedTrade[]>([]);
  const [includeDuplicates, setIncludeDuplicates] = useState(false);
  const [skipped, setSkipped] = useState(0);
  const [parsing, setParsing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState(0);
  const [broker, setBroker] = useState<Broker | null>(null);
  const [showGuide, setShowGuide] = useState(false);
  const [conn, setConn] = useState(savedConnection);
  const [pin, setPin] = useState("");
  const [totp, setTotp] = useState("");
  const [growwToken, setGrowwToken] = useState("");
  const [sahiKey, setSahiKey] = useState({ key_id: "", secret: "", totp: "" });
  const [sahiConfigured, setSahiConfigured] = useState<boolean | null>(null);
  const [openPositions, setOpenPositions] = useState<BrokerSyncResult["open_positions"]>([]);
  const [loginConfigs, setLoginConfigs] = useState<Partial<Record<LoginBroker, BrokerLoginConfig>>>({});
  const usedLoginToken = useRef<string | null>(null);
  const [dhanClientId, setDhanClientId] = useState(() => localStorage.getItem(DHAN_CLIENT_ID_SAVED) || "");
  const [startingLogin, setStartingLogin] = useState(false);
  const [rangeChoice, setRangeChoice] = useState<RangeChoice>({ preset: "today", from: "", to: "" });
  const busy = parsing || saving || startingLogin;

  function reset() {
    setFileName("");
    setRows([]);
    setSkipped(0);
    setProgress(0);
    setIncludeDuplicates(false);
    setPin("");
    setTotp("");
    setGrowwToken("");
    setSahiKey({ key_id: "", secret: "", totp: "" });
    setOpenPositions([]);
    if (inputRef.current) inputRef.current.value = "";
  }

  function showRows(trades: ImportedTrade[]) {
    // In sample mode the server compared against the real journal, not the
    // sample trades on screen, so "already in your journal" doesn't apply.
    setRows(trades.map((t) => (journalSampleMode.isActive() && t.duplicate === "journal" ? { ...t, duplicate: undefined } : t)));
    setIncludeDuplicates(false);
  }

  function pickBroker(next: Broker) {
    if (busy) return;
    reset();
    setBroker(next);
    // The guide shows the first time; after that, straight to connecting (the ? button brings it back).
    setShowGuide(!guidesSeen().includes(next));
  }

  function finishGuide() {
    if (broker) markGuideSeen(broker);
    setShowGuide(false);
  }

  function showSyncResult(res: BrokerSyncResult, name: string, range?: TradeRange) {
    showRows(res.trades || []);
    setOpenPositions(res.open_positions || []);
    setSkipped(0);
    if (!res.trades?.length) {
      const past = range && range.from !== range.to;
      if (res.fills) toast.info(past ? "No completed round trips in those dates." : "No completed round trips in today's trades yet.");
      else toast.info(past ? `${name} shows no trades between ${range.from} and ${range.to}.` : `${name} shows no trades for today.`);
    }
  }

  async function syncLoginBroker(b: LoginBroker, token: string, range?: TradeRange) {
    setParsing(true);
    setRows([]);
    setOpenPositions([]);
    try {
      showSyncResult(await LOGIN_BROKERS[b].today(token, range), brokerName(b), range);
    } catch (err: any) {
      toast.error(err?.message || `Couldn't sync with ${brokerName(b)}`);
    } finally {
      setParsing(false);
    }
  }

  // Back from a broker's login page: fetch with the token exactly once.
  useEffect(() => {
    if (!open || !brokerLogin || usedLoginToken.current === brokerLogin.token) return;
    usedLoginToken.current = brokerLogin.token;
    setBroker(brokerLogin.broker);
    setShowGuide(false);
    markGuideSeen(brokerLogin.broker);
    onBrokerLoginUsed?.();
    // The dates picked before leaving for the broker's login page.
    const choice = PAST_TRADES[brokerLogin.broker] ? savedRange() : null;
    sessionStorage.removeItem(BROKER_RANGE_SAVED);
    const resolved = choice ? resolveRange(choice) : null;
    if (choice) setRangeChoice(choice);
    syncLoginBroker(brokerLogin.broker, brokerLogin.token, resolved?.range);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, brokerLogin]);

  // Which login brokers this server is set up for, so the list can say so.
  useEffect(() => {
    if (!open || mode !== "broker") return;
    for (const b of Object.keys(LOGIN_BROKERS) as LoginBroker[]) {
      if (loginConfigs[b]) continue;
      LOGIN_BROKERS[b]
        .config()
        .catch(() => ({ configured: false }))
        .then((config) => setLoginConfigs((prev) => ({ ...prev, [b]: config })));
    }
  }, [open, mode, loginConfigs]);

  useEffect(() => {
    if (!open || mode !== "broker" || sahiConfigured !== null) return;
    api.sahi
      .config()
      .then((c) => setSahiConfigured(Boolean(c?.configured)))
      .catch(() => setSahiConfigured(false));
  }, [open, mode, sahiConfigured]);

  async function logInToBroker(b: LoginBroker, config: BrokerLoginConfig) {
    // Past dates ride along in this tab while the broker's login page is open.
    sessionStorage.removeItem(BROKER_RANGE_SAVED);
    if (PAST_TRADES[b]) {
      const { error } = resolveRange(rangeChoice);
      if (error) {
        toast.error(error);
        return;
      }
      sessionStorage.setItem(BROKER_RANGE_SAVED, JSON.stringify(rangeChoice));
    }
    const { startLogin } = LOGIN_BROKERS[b];
    if (!startLogin) {
      if (config.login_url) window.location.href = config.login_url;
      return;
    }
    const clientId = dhanClientId.trim();
    if (!/^\d{4,20}$/.test(clientId)) {
      toast.error(`Enter your ${brokerName(b)} Client ID (digits only)`);
      return;
    }
    setStartingLogin(true);
    try {
      const { login_url } = await startLogin(clientId);
      localStorage.setItem(DHAN_CLIENT_ID_SAVED, clientId);
      window.location.href = login_url;
    } catch (err: any) {
      toast.error(err?.message || `Couldn't start the ${brokerName(b)} login`);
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

  async function syncGroww() {
    const token = growwToken.trim();
    if (!token) {
      toast.error("Paste your Groww access token");
      return;
    }
    setParsing(true);
    setRows([]);
    setOpenPositions([]);
    try {
      showSyncResult(await api.groww.today(token), "Groww");
    } catch (err: any) {
      toast.error(err?.message || "Couldn't sync with Groww");
    } finally {
      setGrowwToken("");
      setParsing(false);
    }
  }

  async function syncSahi() {
    const creds = { key_id: sahiKey.key_id.trim(), secret: sahiKey.secret.trim(), totp: sahiKey.totp.trim() };
    if (!/^pk_\S+$/.test(creds.key_id) || !/^sahi_sk_\S+$/.test(creds.secret)) {
      toast.error("Paste your Sahi key id (starts with pk_) and secret (starts with sahi_sk_)");
      return;
    }
    if (creds.totp && !/^\d{6}$/.test(creds.totp)) {
      toast.error("The authenticator code is 6 digits (leave it empty for a Regular key)");
      return;
    }
    setParsing(true);
    setRows([]);
    setOpenPositions([]);
    try {
      showSyncResult(await api.sahi.today({ key_id: creds.key_id, secret: creds.secret, ...(creds.totp ? { totp: creds.totp } : {}) }), "Sahi");
    } catch (err: any) {
      toast.error(err?.message || "Couldn't sync with Sahi");
    } finally {
      // Nothing of the key stays on screen once it's been used.
      setSahiKey({ key_id: "", secret: "", totp: "" });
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
      close();
    } else if (alreadyThere && !failed) {
      toast.info("These trades are already in your journal. Nothing new to import.");
    } else {
      toast.error("None of the trades could be saved");
    }
  }

  function close() {
    reset();
    setBroker(null);
    setShowGuide(false);
    onOpenChange(false);
  }

  const name = broker ? brokerName(broker) : "";
  const loginConfig = broker && isLoginBroker(broker) ? loginConfigs[broker] : undefined;
  const description =
    mode === "file"
      ? "Upload a CSV, Excel or PDF statement. We read the trades out of it and show a preview before anything is saved."
      : !broker
        ? "Pick your broker. We fetch your trades, pair each buy with its sell and show a preview before anything is saved."
        : showGuide
          ? `How to connect ${name}, step by step.`
          : `Fetch ${PAST_TRADES[broker!] ? "trades" : "today's trades"} from your ${name} account. We pair each buy with its sell and show a preview before anything is saved.`;

  const rangePicker = (b: Broker) => (
    <div className="flex flex-wrap items-end gap-3">
      <div className="space-y-1">
        <Label htmlFor={`${b}-range`}>Trades from</Label>
        <Select value={rangeChoice.preset} onValueChange={(v) => setRangeChoice({ ...rangeChoice, preset: v as RangePreset })} disabled={busy}>
          <SelectTrigger id={`${b}-range`} className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {RANGE_PRESETS.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {rangeChoice.preset === "custom" && (
        <>
          <div className="space-y-1">
            <Label htmlFor={`${b}-from`}>From</Label>
            <Input
              id={`${b}-from`}
              type="date"
              className="w-40"
              max={indiaToday()}
              value={rangeChoice.from}
              onChange={(e) => setRangeChoice({ ...rangeChoice, from: e.target.value })}
              disabled={busy}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${b}-to`}>To</Label>
            <Input
              id={`${b}-to`}
              type="date"
              className="w-40"
              max={indiaToday()}
              value={rangeChoice.to}
              onChange={(e) => setRangeChoice({ ...rangeChoice, to: e.target.value })}
              disabled={busy}
            />
          </div>
        </>
      )}
    </div>
  );

  /** Why a broker can't give past days, under its connect form. */
  const todayOnlyNote = (b: Broker) =>
    TODAY_ONLY_REASON[b] ? (
      <p className="rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">
        <strong className="font-medium text-foreground">Past trades:</strong> {TODAY_ONLY_REASON[b]} For older trades, use <strong>Import file</strong>{" "}
        with your trades in our CSV template.
      </p>
    ) : null;

  function connectForm(b: Broker): ReactNode {
    if (isLoginBroker(b)) {
      const config = loginConfigs[b];
      if (!config) {
        return (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Checking {name} setup…
          </p>
        );
      }
      if (!config.configured) {
        return (
          <p className="text-sm text-muted-foreground">
            {name} sync isn&apos;t set up on this server yet. Add {LOGIN_BROKERS[b].envHint} to the API&apos;s environment.
          </p>
        );
      }
      const past = Boolean(PAST_TRADES[b]);
      const fetchingToday = !past || rangeChoice.preset === "today";
      return (
        <div className="space-y-3">
          {past && rangePicker(b)}
          <div className="flex flex-wrap items-end gap-3">
            {LOGIN_BROKERS[b].startLogin && (
              <div className="space-y-1">
                <Label htmlFor={`${b}-client-id`}>{name} Client ID</Label>
                <Input
                  id={`${b}-client-id`}
                  inputMode="numeric"
                  autoComplete="off"
                  className="w-44"
                  placeholder="e.g. 1100012345"
                  value={dhanClientId}
                  onChange={(e) => setDhanClientId(e.target.value)}
                  disabled={busy}
                />
              </div>
            )}
            <Button type="button" variant="outline" disabled={busy} onClick={() => logInToBroker(b, config)}>
              {parsing || startingLogin ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <LogIn className="mr-2 h-4 w-4" />}
              {parsing ? (fetchingToday ? "Fetching today's trades…" : "Fetching trades…") : `Log in to ${name} and fetch ${fetchingToday ? "today's trades" : "trades"}`}
            </Button>
            <span className="text-xs text-muted-foreground">
              You sign in on {name}&apos;s own page and come back here. XTIN never sees your {name} password and keeps no access. {PAST_TRADES[b]}
            </span>
          </div>
          {todayOnlyNote(b)}
        </div>
      );
    }
    if (b === "angelone") {
      return (
        <div className="space-y-3">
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
              <Button type="submit" variant="outline" disabled={busy}>
                {parsing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
                Fetch today&apos;s trades
              </Button>
              <span className="text-xs text-muted-foreground">
                Your PIN and code are used once to read your trade book and are never saved. Angel One only shares the current day&apos;s trades.
              </span>
            </div>
          </form>
          {todayOnlyNote(b)}
        </div>
      );
    }
    if (b === "lemonn") {
      return (
        <p className="text-sm text-muted-foreground">
          Lemonn doesn&apos;t offer a trading API, so its trades (today&apos;s or past days&apos;) can&apos;t be fetched here. Close this and use{" "}
          <strong>Import file</strong> on the Trades page instead.
        </p>
      );
    }
    if (b === "sahi") {
      if (sahiConfigured === null) {
        return (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Checking Sahi setup…
          </p>
        );
      }
      if (!sahiConfigured) {
        return (
          <p className="text-sm text-muted-foreground">Sahi sync isn&apos;t set up on this server yet. Add SAHI_AUTH_URL and SAHI_API_URL to the API&apos;s environment.</p>
        );
      }
      return (
        <div className="space-y-3">
          <form
            className="grid gap-3 sm:grid-cols-2"
            autoComplete="off"
            onSubmit={(e) => {
              e.preventDefault();
              syncSahi();
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="sahi-key">Key id</Label>
              <Input
                id="sahi-key"
                spellCheck={false}
                value={sahiKey.key_id}
                onChange={(e) => setSahiKey({ ...sahiKey, key_id: e.target.value })}
                placeholder="pk_…"
                disabled={busy}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sahi-secret">Secret</Label>
              <Input
                id="sahi-secret"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={sahiKey.secret}
                onChange={(e) => setSahiKey({ ...sahiKey, secret: e.target.value })}
                placeholder="sahi_sk_…"
                disabled={busy}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sahi-totp">Authenticator code (TOTP keys only)</Label>
              <Input
                id="sahi-totp"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={sahiKey.totp}
                onChange={(e) => setSahiKey({ ...sahiKey, totp: e.target.value.replace(/\D/g, "") })}
                placeholder="Leave empty for a Regular key"
                disabled={busy}
              />
            </div>
            <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
              <Button type="submit" variant="outline" disabled={busy}>
                {parsing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
                Fetch today&apos;s trades
              </Button>
              <span className="text-xs text-muted-foreground">
                The key is used once, read-only, to fetch today&apos;s trades and is never saved. Approve it in Sahi first on each day you trade.
              </span>
            </div>
          </form>
          {todayOnlyNote(b)}
        </div>
      );
    }
    return (
      <div className="space-y-3">
        <form
          className="space-y-3"
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault();
            syncGroww();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="groww-token">Groww access token</Label>
            <Input
              id="groww-token"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={growwToken}
              onChange={(e) => setGrowwToken(e.target.value)}
              placeholder="Paste the token from Groww"
              disabled={busy}
            />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="outline" disabled={busy}>
              {parsing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
              Fetch today&apos;s trades
            </Button>
            <span className="text-xs text-muted-foreground">
              The token is used once to read today&apos;s trades and is never saved. Groww only shares the current day&apos;s trades here.
            </span>
          </div>
        </form>
        {todayOnlyNote(b)}
      </div>
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (saving) return;
        if (!o) close();
        else onOpenChange(o);
      }}
    >
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{mode === "file" ? "Import trades from a file" : "Import trades from your broker"}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {mode === "broker" && (
            <div className="flex items-end gap-2">
              <div className="flex-1 space-y-1.5 sm:max-w-xs">
                <Label htmlFor="import-broker">Broker</Label>
                <Select value={broker ?? ""} onValueChange={(v) => pickBroker(v as Broker)} disabled={busy}>
                  <SelectTrigger id="import-broker">
                    <SelectValue placeholder="Choose your broker" />
                  </SelectTrigger>
                  <SelectContent>
                    {BROKERS.map((b) => {
                      const config = isLoginBroker(b.id) ? loginConfigs[b.id] : undefined;
                      const notSetUp = (config && !config.configured) || (b.id === "sahi" && sahiConfigured === false);
                      return (
                        <SelectItem key={b.id} value={b.id}>
                          {b.name}
                          {b.id === "lemonn" && <span className="ml-2 text-xs text-muted-foreground">(file import only)</span>}
                          {notSetUp && <span className="ml-2 text-xs text-muted-foreground">(not set up yet)</span>}
                        </SelectItem>
                      );
                    })}
                  </SelectContent>
                </Select>
              </div>
              {broker && (
                <Button
                  type="button"
                  variant={showGuide ? "secondary" : "outline"}
                  size="icon"
                  aria-label={showGuide ? `Hide the ${name} setup steps` : `How to connect ${name}`}
                  title={`How to connect ${name}`}
                  aria-pressed={showGuide}
                  disabled={busy}
                  onClick={() => (showGuide ? finishGuide() : setShowGuide(true))}
                >
                  <HelpCircle className="h-4 w-4" />
                </Button>
              )}
            </div>
          )}

          {mode === "broker" && broker && showGuide && (
            <div className="space-y-3 rounded-md border bg-muted/30 p-4">
              <p className="text-sm font-medium">How to connect {name}</p>
              <ol className="space-y-2.5">
                {GUIDES[broker].steps.map((step, i) => (
                  <li key={i} className="flex gap-3 text-sm">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary text-[11px] font-semibold text-primary-foreground">
                      {i + 1}
                    </span>
                    <span className="pt-px">{step}</span>
                  </li>
                ))}
              </ol>
              <p className="text-xs text-muted-foreground">{GUIDES[broker].note}</p>
              {loginConfig && !loginConfig.configured && (
                <p className="text-xs text-amber-700 dark:text-amber-400">{name} sync isn&apos;t set up on this server yet, so the next screen can&apos;t connect.</p>
              )}
              <Button type="button" onClick={finishGuide}>
                Continue
                <ArrowRight className="ml-2 h-4 w-4" />
              </Button>
            </div>
          )}

          {mode === "broker" && broker && !showGuide && connectForm(broker)}

          {mode === "broker" && openPositions.length > 0 && (
            <p className="text-sm text-muted-foreground">
              Left out (not opened and closed within the dates fetched): {openPositions.map((p) => `${p.asset} ${p.side} ${p.quantity}`).join(", ")}.
            </p>
          )}

          {mode === "file" && (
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
          <Button variant="outline" disabled={saving} onClick={close}>
            Cancel
          </Button>
          {(mode === "file" || rows.length > 0) && (
            <Button disabled={!toSave.length || saving} onClick={handleSave}>
              {saving
                ? `Saving ${progress}/${toSave.length}…`
                : rows.length && !toSave.length
                  ? "Nothing new to import"
                  : `Import ${toSave.length || ""} trade${toSave.length === 1 ? "" : "s"}`}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
