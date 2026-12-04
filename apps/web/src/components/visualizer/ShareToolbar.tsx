"use client";

import { useEffect, useRef, useState } from "react";
import { downloadPayoffCard, type CardInput } from "./payoffCard";

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path (http origins, older Safari) */
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

const btn =
  "inline-flex items-center gap-1.5 rounded border border-line bg-panel-2 px-2 py-1 text-[11px] font-medium text-fg/90 hover:border-accent hover:text-fg disabled:opacity-40";

export function ShareToolbar({ query, card, fileName, disabled }: { query: () => string; card: () => CardInput; fileName: string; disabled?: boolean }) {
  const [toast, setToast] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const show = (text: string, ok = true) => {
    setToast({ text, ok });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), 2200);
  };

  const onCopy = async () => {
    const url = `${window.location.origin}${window.location.pathname}?${query()}`;
    // Keep the address bar in step with what was shared.
    window.history.replaceState(null, "", url);
    show((await copyText(url)) ? "Link copied!" : "Couldn't copy. The link is in the address bar.", true);
  };

  const onDownload = async () => {
    setBusy(true);
    try {
      await downloadPayoffCard(card(), fileName);
      show("Payoff card downloaded");
    } catch {
      show("Couldn't create the image", false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative flex items-center gap-1.5" role="group" aria-label="Share setup">
      <span className="hidden text-[10px] uppercase tracking-wider text-muted sm:inline">Share</span>
      <button type="button" onClick={onCopy} disabled={disabled} className={btn} title="Copy a link that opens this exact setup">
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-3.5 w-3.5" aria-hidden="true">
          <path d="M8.5 11.5a3 3 0 0 0 4.24 0l2.83-2.83a3 3 0 0 0-4.24-4.24l-.7.7M11.5 8.5a3 3 0 0 0-4.24 0L4.43 11.33a3 3 0 0 0 4.24 4.24l.7-.7" strokeLinecap="round" />
        </svg>
        Copy link
      </button>
      <button type="button" onClick={onDownload} disabled={disabled || busy} className={btn} title="Download a 1200×675 payoff card for X, Telegram or WhatsApp">
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-3.5 w-3.5" aria-hidden="true">
          <path d="M10 3v9m0 0-3.5-3.5M10 12l3.5-3.5M4 14.5V16h12v-1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        {busy ? "Rendering…" : "PNG card"}
      </button>
      <div aria-live="polite" className="pointer-events-none absolute right-0 top-full z-20 mt-1.5">
        {toast && (
          <span
            className={`block whitespace-nowrap rounded-md border px-2.5 py-1 text-xs font-medium shadow-xl ${
              toast.ok ? "border-up/40 bg-panel text-up" : "border-down/40 bg-panel text-down"
            }`}
          >
            {toast.ok ? "✓ " : ""}
            {toast.text}
          </span>
        )}
      </div>
    </div>
  );
}
