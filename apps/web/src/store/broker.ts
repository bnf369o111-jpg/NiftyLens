"use client";

import { create } from "zustand";
import { BrokerConnectError, brokerApi, upstoxAuthorizeUrl, upstoxRedirectUri } from "@/lib/brokers/client";
import type { BrokerId, BrokerInfo, SessionStatus } from "@/lib/brokers/types";
import { getBrowserVault } from "@/lib/brokers/vault";

const OAUTH_STATE_KEY = "nl.upstox.state";

interface BrokerHubState {
  open: boolean;
  catalog: BrokerInfo[] | null;
  status: SessionStatus | null;
  busy: boolean;
  error: string | null;
  show: () => void;
  close: () => void;
  refresh: () => Promise<void>;
  connectAngelOne: (f: { api_key: string; client_code: string; pin: string; totp: string }, remember: boolean) => Promise<void>;
  startUpstoxLogin: (f: { api_key: string; api_secret: string }, remember: boolean) => Promise<void>;
  completeUpstoxLogin: (code: string, state: string | null) => Promise<void>;
  disconnect: () => Promise<void>;
  forgetKeys: (broker: BrokerId) => void;
}

const message = (e: unknown) => (e instanceof BrokerConnectError ? e.message : "Could not reach the NiftyLens API. Try again.");

export const useBrokerHub = create<BrokerHubState>((set, get) => ({
  open: false,
  catalog: null,
  status: null,
  busy: false,
  error: null,

  show: () => {
    set({ open: true, error: null });
    void get().refresh();
  },
  close: () => set({ open: false }),

  async refresh() {
    try {
      const [catalog, status] = await Promise.all([get().catalog ?? brokerApi.catalog(), brokerApi.status()]);
      set({ catalog, status });
    } catch {
      set({ error: "Broker service unavailable. Is the API running?" });
    }
  },

  async connectAngelOne(fields, remember) {
    set({ busy: true, error: null });
    try {
      const vault = getBrowserVault();
      if (remember) await vault.save("angelone", fields); // the vault drops pin/totp itself
      else vault.forget("angelone");
      const status = await brokerApi.connect({ broker: "angelone", ...fields });
      set({ status });
    } catch (e) {
      set({ error: message(e) });
    } finally {
      set({ busy: false });
    }
  },

  async startUpstoxLogin(fields, remember) {
    set({ busy: true, error: null });
    try {
      // The secret has to survive the round trip to Upstox's login page, so it is always put in
      // the encrypted vault; without "remember" it is marked ephemeral and wiped after the callback.
      await getBrowserVault().save("upstox", fields, { ephemeral: !remember });
      const state = crypto.randomUUID();
      sessionStorage.setItem(OAUTH_STATE_KEY, state);
      window.location.assign(upstoxAuthorizeUrl(fields.api_key, upstoxRedirectUri(), state));
    } catch {
      set({ busy: false, error: "Could not open the Upstox login page." });
    }
  },

  async completeUpstoxLogin(code, state) {
    set({ busy: true, error: null });
    const vault = getBrowserVault();
    try {
      const expected = sessionStorage.getItem(OAUTH_STATE_KEY);
      sessionStorage.removeItem(OAUTH_STATE_KEY);
      if (!expected || expected !== state) throw new BrokerConnectError("Login link expired or was tampered with. Start again from the Broker Hub.");
      const saved = await vault.load("upstox");
      if (!saved?.api_key || !saved?.api_secret) throw new BrokerConnectError("Your Upstox keys are not on this device any more. Enter them again.");
      const status = await brokerApi.connect({
        broker: "upstox",
        api_key: saved.api_key,
        api_secret: saved.api_secret,
        redirect_uri: upstoxRedirectUri(),
        auth_code: code,
      });
      set({ status });
    } catch (e) {
      set({ error: message(e) });
    } finally {
      if (vault.meta("upstox")?.ephemeral) vault.forget("upstox");
      set({ busy: false });
    }
  },

  async disconnect() {
    set({ busy: true, error: null });
    try {
      set({ status: await brokerApi.disconnect() });
    } catch {
      set({ error: "Could not disconnect. Try again." });
    } finally {
      set({ busy: false });
    }
  },

  forgetKeys(broker) {
    getBrowserVault().forget(broker);
  },
}));
