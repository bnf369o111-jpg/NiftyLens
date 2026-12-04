"use client";

import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { useBrokerHub } from "@/store/broker";
import { useTier } from "@/lib/use-tier";
import { upstoxRedirectUri } from "@/lib/brokers/client";
import { formatCountdown, formatIstTime, nextIstCutoff, sessionProgress } from "@/lib/brokers/session-clock";
import type { BrokerId, BrokerInfo, SessionStatus } from "@/lib/brokers/types";
import { getBrowserVault } from "@/lib/brokers/vault";

const BROKER_NAMES: Record<BrokerId, string> = {
  upstox: "Upstox",
  angelone: "Angel One",
  breeze: "ICICI Breeze",
  bhavcopy: "NSE Bhavcopy (EOD)",
};

export function ReadOnlyBadge({ compact = false }: { compact?: boolean }) {
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full border border-up/40 bg-up/10 px-2.5 py-1 text-[11px] font-semibold text-up"
      title="NiftyLens has no order placement, modification or cancellation endpoints."
    >
      <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true" className="h-3.5 w-3.5">
        <path fillRule="evenodd" d="M10 1.5 3 4.3v5.2c0 4.3 2.9 8 7 9 4.1-1 7-4.7 7-9V4.3L10 1.5Zm3.2 6.3a.8.8 0 0 0-1.2-1L9 9.9 7.9 8.8a.8.8 0 1 0-1.1 1.1l1.7 1.7a.8.8 0 0 0 1.1 0l3.6-3.8Z" clipRule="evenodd" />
      </svg>
      {compact ? "Read-only" : "Zero-Execution · Read-Only Safe"}
    </span>
  );
}

function useNow(ms = 1000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

function latencyTone(ms: number) {
  if (ms < 150) return "text-up";
  if (ms < 400) return "text-amber-400";
  return "text-down";
}

function StatusPanel({ status }: { status: SessionStatus | null }) {
  const now = useNow();
  const live = status?.state === "CONNECTED";
  const expires = status?.expires_at ? new Date(status.expires_at) : nextIstCutoff(now);
  const connected = status?.connected_at ? new Date(status.connected_at) : null;
  const left = expires.getTime() - now.getTime();
  const progress = connected ? sessionProgress(connected, expires, now) : 0;

  const pill = live
    ? { dot: "bg-up", text: "Connected", cls: "border-up/40 bg-up/10 text-up" }
    : status?.state === "EXPIRED" || status?.state === "ERROR"
      ? { dot: "bg-down", text: "Session ended", cls: "border-down/40 bg-down/10 text-down" }
      : { dot: "bg-amber-400", text: "No broker connected", cls: "border-amber-400/40 bg-amber-400/10 text-amber-300" };

  return (
    <section aria-label="Connection status" className="rounded-xl border border-line bg-panel-2/60 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${pill.cls}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${pill.dot} ${live ? "animate-pulse" : ""}`} />
          {pill.text}
        </span>
        <span className="text-sm font-medium text-fg">
          {status ? BROKER_NAMES[status.broker] : "Checking…"}
        </span>
        {status?.account_hint && <span className="num text-xs text-muted">{status.account_hint}</span>}
      </div>

      <dl className="mt-3 grid grid-cols-3 gap-3 text-xs">
        <div>
          <dt className="text-muted">Feed</dt>
          <dd className="mt-0.5 font-medium text-fg">
            {status?.feed === "LIVE" ? "Live ticks" : status?.feed === "EOD" ? "End of day" : status ? "Simulated" : "—"}
          </dd>
        </div>
        <div>
          <dt className="text-muted">Latency</dt>
          <dd className={`num mt-0.5 font-medium ${status?.latency_ms != null ? latencyTone(status.latency_ms) : "text-muted"}`}>
            {status?.latency_ms != null ? `${Math.round(status.latency_ms)} ms` : "—"}
          </dd>
        </div>
        <div>
          <dt className="text-muted">{live ? "Session ends" : "Data"}</dt>
          <dd className="mt-0.5 font-medium text-fg">
            {live
              ? `${formatIstTime(expires)} IST`
              : status?.data_as_of
                ? new Date(status.data_as_of).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" })
                : "Simulator"}
          </dd>
        </div>
      </dl>

      {live ? (
        <div className="mt-3">
          <div className="flex items-baseline justify-between text-xs">
            <span className="text-muted">Daily 2FA session</span>
            <span className="num font-semibold text-fg" aria-live="off">{formatCountdown(left)} left</span>
          </div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-line" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)} aria-label="Session time used">
            <div className={`h-full rounded-full ${left < 30 * 60_000 ? "bg-amber-400" : "bg-accent"}`} style={{ width: `${Math.max(2, progress * 100)}%` }} />
          </div>
        </div>
      ) : (
        <p className="mt-3 text-xs leading-relaxed text-muted">
          {status?.message ?? "Every page still works without a broker: chains come from NSE end-of-day bhavcopy with editable BSM inputs."}
        </p>
      )}
    </section>
  );
}

function Field({
  label, hint, secret, value, onChange, autoComplete, inputMode, maxLength, placeholder,
}: {
  label: string; hint?: string | null; secret?: boolean; value: string; onChange: (v: string) => void;
  autoComplete?: string; inputMode?: "numeric" | "text"; maxLength?: number; placeholder?: string;
}) {
  const id = useId();
  const [reveal, setReveal] = useState(false);
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-fg/85">{label}</label>
      <div className="flex rounded-md border border-line bg-bg focus-within:border-accent">
        <input
          id={id}
          type={secret && !reveal ? "password" : "text"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete ?? "off"}
          spellCheck={false}
          inputMode={inputMode}
          maxLength={maxLength}
          placeholder={placeholder}
          className="num min-w-0 flex-1 bg-transparent px-3 py-2 text-sm text-fg outline-none placeholder:text-muted/60"
        />
        {secret && (
          <button type="button" onClick={() => setReveal((r) => !r)} className="px-2.5 text-[11px] font-medium text-muted hover:text-fg" aria-label={reveal ? `Hide ${label}` : `Show ${label}`}>
            {reveal ? "Hide" : "Show"}
          </button>
        )}
      </div>
      {hint && <p className="mt-1 text-[11px] text-muted">{hint}</p>}
    </div>
  );
}

function RememberToggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-2 text-xs text-fg/85">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 accent-[var(--color-accent)]" />
      <span>{label}</span>
    </label>
  );
}

function useSavedKeys(broker: BrokerId) {
  const [saved, setSaved] = useState<Record<string, string> | null>(null);
  useEffect(() => {
    let alive = true;
    getBrowserVault().load(broker).then((v) => alive && setSaved(v)).catch(() => {});
    return () => {
      alive = false;
    };
  }, [broker]);
  return saved;
}

function UpstoxForm({ info }: { info: BrokerInfo }) {
  const { busy, startUpstoxLogin, forgetKeys } = useBrokerHub();
  const saved = useSavedKeys("upstox");
  const [apiKey, setApiKey] = useState("");
  const [secret, setSecret] = useState("");
  const [remember, setRemember] = useState(true);
  const [prefilled, setPrefilled] = useState(false);
  if (saved && !prefilled) {
    setPrefilled(true);
    setApiKey(saved.api_key ?? "");
    setSecret(saved.api_secret ?? "");
  }
  const redirect = typeof window === "undefined" ? "" : upstoxRedirectUri();
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        void startUpstoxLogin({ api_key: apiKey.trim(), api_secret: secret.trim() }, remember);
      }}
    >
      <Field label="API key" value={apiKey} onChange={setApiKey} placeholder="From developer.upstox.com" />
      <Field label="API secret" secret value={secret} onChange={setSecret} hint={info.fields.find((f) => f.name === "api_secret")?.hint} />
      <p className="rounded-md border border-line bg-bg/60 px-3 py-2 text-[11px] text-muted">
        Register this redirect URL in your Upstox app: <span className="num break-all text-fg/85">{redirect}</span>
      </p>
      <RememberToggle checked={remember} onChange={setRemember} label="Remember my API key and secret on this device (AES-256 encrypted in this browser)" />
      <div className="flex items-center gap-3">
        <button disabled={busy || !apiKey || !secret} className="flex-1 rounded-md bg-accent px-3 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-40">
          {busy ? "Opening Upstox…" : "Continue to Upstox login"}
        </button>
        {saved && (
          <button type="button" onClick={() => { forgetKeys("upstox"); setApiKey(""); setSecret(""); }} className="text-xs text-muted underline hover:text-fg">
            Forget keys
          </button>
        )}
      </div>
    </form>
  );
}

function AngelOneForm() {
  const { busy, connectAngelOne, forgetKeys } = useBrokerHub();
  const saved = useSavedKeys("angelone");
  const [f, setF] = useState({ api_key: "", client_code: "", pin: "", totp: "" });
  const [remember, setRemember] = useState(true);
  const [prefilled, setPrefilled] = useState(false);
  if (saved && !prefilled) {
    setPrefilled(true);
    setF((x) => ({ ...x, api_key: saved.api_key ?? "", client_code: saved.client_code ?? "" }));
  }
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: k === "totp" ? v.replace(/\D/g, "") : v }));
  const ready = f.api_key && f.client_code && f.pin.length >= 4 && f.totp.length === 6;
  return (
    <form
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        await connectAngelOne({ ...f, api_key: f.api_key.trim(), client_code: f.client_code.trim() }, remember);
        setF((x) => ({ ...x, pin: "", totp: "" }));
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="SmartAPI key" secret value={f.api_key} onChange={set("api_key")} />
        <Field label="Client code" value={f.client_code} onChange={set("client_code")} placeholder="e.g. A123456" />
        <Field label="MPIN" secret value={f.pin} onChange={set("pin")} inputMode="numeric" maxLength={12} hint="Never stored" />
        <Field label="TOTP" value={f.totp} onChange={set("totp")} inputMode="numeric" maxLength={6} autoComplete="one-time-code" placeholder="6-digit code" hint="Daily 2FA from your authenticator" />
      </div>
      <RememberToggle checked={remember} onChange={setRemember} label="Remember my API key and client code on this device (encrypted). MPIN and TOTP are never saved." />
      <div className="flex items-center gap-3">
        <button disabled={busy || !ready} className="flex-1 rounded-md bg-accent px-3 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-40">
          {busy ? "Connecting…" : "Connect read-only session"}
        </button>
        {saved && (
          <button type="button" onClick={() => { forgetKeys("angelone"); setF({ api_key: "", client_code: "", pin: "", totp: "" }); }} className="text-xs text-muted underline hover:text-fg">
            Forget keys
          </button>
        )}
      </div>
    </form>
  );
}

const SECURITY_POINTS = [
  "No order placement, modification or cancellation exists in NiftyLens. Not in the UI, not in the API.",
  "API keys are encrypted in this browser with Web Crypto (AES-256-GCM, non-extractable key). Our servers never store them.",
  "Your broker's daily token lives only in server memory and is wiped at 11:59 PM IST.",
  "MPIN and TOTP are sent once for login and never saved or logged.",
];

export function BrokerHubModal() {
  const { open, close, catalog, status, error, busy, disconnect } = useBrokerHub();
  const { signedIn } = useTier();
  const [tab, setTab] = useState<BrokerId>("upstox");

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close]);

  if (!open) return null;
  const brokers = (catalog ?? []).filter((b) => b.id !== "bhavcopy");
  const info = brokers.find((b) => b.id === tab);
  const live = status?.state === "CONNECTED";

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 sm:items-center sm:p-4" onClick={close}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="broker-hub-title"
        className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-t-2xl border border-line bg-panel shadow-2xl sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-line bg-panel px-5 pb-3 pt-4">
          <div className="min-w-0">
            <h2 id="broker-hub-title" className="text-base font-semibold text-fg">Broker Hub <span className="font-normal text-muted">(Read-Only)</span></h2>
            <p className="mt-0.5 text-xs text-muted">Bring your own broker API for free live data. Analysis only.</p>
            <div className="mt-2"><ReadOnlyBadge /></div>
          </div>
          <button onClick={close} aria-label="Close" className="rounded p-1 text-muted hover:bg-panel-2 hover:text-fg">✕</button>
        </header>

        <div className="space-y-4 px-5 py-4">
          <StatusPanel status={status} />

          {error && (
            <p role="alert" className="rounded-md border border-down/40 bg-down/10 px-3 py-2 text-xs text-down">{error}</p>
          )}

          {live ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line p-4 text-sm">
              <p className="text-fg/85">Option chains, ticks, positions and your tradebook now come from {BROKER_NAMES[status!.broker]}.</p>
              <button onClick={() => void disconnect()} disabled={busy} className="rounded-md border border-line px-3 py-1.5 text-xs font-semibold text-fg hover:bg-panel-2 disabled:opacity-40">
                Disconnect
              </button>
            </div>
          ) : !signedIn ? (
            <div className="rounded-xl border border-line p-4 text-sm text-fg/85">
              <p>Sign in to connect your own broker. Until then everything runs on end-of-day NSE data.</p>
              <div className="mt-3 flex gap-2">
                <Link href="/login" onClick={close} className="rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90">Sign in</Link>
                <Link href="/signup" onClick={close} className="rounded-md border border-line px-3 py-1.5 text-xs font-semibold text-fg hover:bg-panel-2">Create free account</Link>
              </div>
            </div>
          ) : (
            <section aria-label="Connect a broker">
              <div role="tablist" className="flex gap-1 rounded-lg border border-line bg-bg p-1">
                {(brokers.length ? brokers : [{ id: "upstox", name: "Upstox", available: true }, { id: "angelone", name: "Angel One", available: true }] as BrokerInfo[]).map((b) => (
                  <button
                    key={b.id}
                    role="tab"
                    aria-selected={tab === b.id}
                    disabled={!b.available}
                    onClick={() => setTab(b.id)}
                    className={`flex-1 rounded-md px-2 py-1.5 text-xs font-semibold transition ${tab === b.id ? "bg-panel-2 text-fg" : "text-muted hover:text-fg"} disabled:cursor-not-allowed disabled:opacity-50`}
                  >
                    {b.name}
                    {!b.available && <span className="ml-1 rounded bg-line px-1 py-px text-[9px] uppercase">Soon</span>}
                  </button>
                ))}
              </div>
              {info && (
                <p className="mt-2 text-[11px] text-muted">
                  Reads: {info.read_scopes.join(" · ")}. Feed: {info.feed}.
                  {info.docs_url && <> <a href={info.docs_url} target="_blank" rel="noreferrer" className="underline hover:text-fg">Get API keys</a></>}
                </p>
              )}
              <div className="mt-3">
                {tab === "upstox" && info && <UpstoxForm info={info} />}
                {tab === "angelone" && <AngelOneForm />}
              </div>
            </section>
          )}

          <section aria-label="Security" className="rounded-xl border border-line p-4">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">How your keys are handled</h3>
            <ul className="mt-2 space-y-1.5 text-xs text-fg/85">
              {SECURITY_POINTS.map((p) => (
                <li key={p} className="flex gap-2"><span className="text-up" aria-hidden="true">✓</span>{p}</li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}

/** Header button: status dot + opens the hub. */
export function BrokerHubButton() {
  const { show, status, refresh } = useBrokerHub();
  useEffect(() => {
    void refresh();
    const id = setInterval(() => void refresh(), 60_000);
    return () => clearInterval(id);
  }, [refresh]);
  const live = status?.state === "CONNECTED";
  return (
    <button
      onClick={show}
      className="flex shrink-0 items-center gap-1.5 rounded-md border border-transparent px-1.5 py-1 text-xs font-normal text-muted hover:border-line hover:text-fg"
      aria-label={live ? `Broker Hub: connected to ${BROKER_NAMES[status!.broker]}` : "Broker Hub: no broker connected"}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${live ? "bg-up" : "bg-muted/60"}`} />
      <span className="hidden sm:inline">{live ? BROKER_NAMES[status!.broker] : "Connect broker"}</span>
      <span className="sm:hidden">Broker</span>
    </button>
  );
}
