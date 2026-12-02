"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef } from "react";
import { useBrokerHub } from "@/store/broker";

/** Upstox redirects here with ?code=&state= after the user logs in on Upstox's own page. */
function Callback() {
  const params = useSearchParams();
  const router = useRouter();
  const { completeUpstoxLogin, status, error, show } = useBrokerHub();
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const code = params.get("code");
    // Drop the one-time code from the address bar and history right away.
    window.history.replaceState(null, "", "/brokers/upstox/callback");
    if (code) void completeUpstoxLogin(code, params.get("state"));
    else useBrokerHub.setState({ error: "Upstox did not send a login code. Try again from the Broker Hub." });
  }, [params, completeUpstoxLogin]);

  useEffect(() => {
    if (status?.state === "CONNECTED") {
      router.replace("/chain");
      show();
    }
  }, [status, router, show]);

  return (
    <div className="mx-auto max-w-md px-4 py-16 text-center">
      {error ? (
        <>
          <h1 className="text-lg font-semibold text-fg">Could not connect Upstox</h1>
          <p className="mt-2 text-sm text-down">{error}</p>
          <Link href="/chain" onClick={() => show()} className="mt-6 inline-block rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white">Back to Broker Hub</Link>
        </>
      ) : (
        <>
          <h1 className="text-lg font-semibold text-fg">Connecting Upstox…</h1>
          <p className="mt-2 text-sm text-muted">Exchanging your one-time login code for a read-only session that ends at 11:59 PM IST.</p>
        </>
      )}
    </div>
  );
}

export default function UpstoxCallbackPage() {
  return (
    <Suspense>
      <Callback />
    </Suspense>
  );
}
