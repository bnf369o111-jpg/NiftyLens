/**
 * Client-side credential vault (Web Crypto, AES-256-GCM).
 *
 * Broker API keys and secrets never leave the browser at rest and are never stored by
 * NiftyLens servers. The vault key is a *non-extractable* AES-GCM CryptoKey generated in the
 * browser and kept in IndexedDB: page scripts can use it to encrypt/decrypt but cannot read
 * its bytes, so a copied localStorage dump is useless on its own. Ciphertext lives in
 * localStorage, bound to the broker id as additional authenticated data.
 *
 * MPIN and TOTP are never put in the vault: they are typed each day and sent once.
 */

export interface KeyProvider {
  getKey(): Promise<CryptoKey>;
  reset(): Promise<void>;
}

export interface VaultStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface Envelope {
  v: 1;
  iv: string;
  ct: string;
  savedAt: string;
  /** Kept only until the OAuth redirect completes (user unticked "remember"). */
  ephemeral: boolean;
}

const PREFIX = "nl.vault.";
const NEVER_STORE = new Set(["pin", "totp", "password", "auth_code"]);

const b64 = (buf: ArrayBuffer | Uint8Array) => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export function generateVaultKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

/** Non-extractable key persisted in IndexedDB (CryptoKey objects are structured-cloneable). */
export function indexedDbKeyProvider(dbName = "niftylens-vault"): KeyProvider {
  const open = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbName, 1);
      req.onupgradeneeded = () => req.result.createObjectStore("keys");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  const tx = <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>) =>
    open().then(
      (db) =>
        new Promise<T>((resolve, reject) => {
          const req = fn(db.transaction("keys", mode).objectStore("keys"));
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        }),
    );
  let cached: Promise<CryptoKey> | null = null;
  return {
    getKey() {
      cached ??= (async () => {
        const existing = await tx<CryptoKey | undefined>("readonly", (s) => s.get("device-key"));
        if (existing) return existing;
        const key = await generateVaultKey();
        await tx("readwrite", (s) => s.put(key, "device-key"));
        return key;
      })();
      return cached;
    },
    async reset() {
      cached = null;
      await tx("readwrite", (s) => s.delete("device-key"));
    },
  };
}

export function createVault(keys: KeyProvider, storage: VaultStorage) {
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  return {
    async save(broker: string, fields: Record<string, string>, opts: { ephemeral?: boolean } = {}) {
      const clean = Object.fromEntries(Object.entries(fields).filter(([k, v]) => v && !NEVER_STORE.has(k)));
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: enc.encode(broker) },
        await keys.getKey(),
        enc.encode(JSON.stringify(clean)),
      );
      const env: Envelope = { v: 1, iv: b64(iv), ct: b64(ct), savedAt: new Date().toISOString(), ephemeral: !!opts.ephemeral };
      storage.setItem(PREFIX + broker, JSON.stringify(env));
    },

    /** Decrypted fields, or null if nothing is saved or it can't be decrypted (key reset, tampering). */
    async load(broker: string): Promise<Record<string, string> | null> {
      const raw = storage.getItem(PREFIX + broker);
      if (!raw) return null;
      try {
        const env = JSON.parse(raw) as Envelope;
        const pt = await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: unb64(env.iv), additionalData: enc.encode(broker) },
          await keys.getKey(),
          unb64(env.ct),
        );
        return JSON.parse(dec.decode(pt));
      } catch {
        storage.removeItem(PREFIX + broker);
        return null;
      }
    },

    meta(broker: string): { savedAt: string; ephemeral: boolean } | null {
      const raw = storage.getItem(PREFIX + broker);
      if (!raw) return null;
      try {
        const { savedAt, ephemeral } = JSON.parse(raw) as Envelope;
        return { savedAt, ephemeral };
      } catch {
        return null;
      }
    },

    forget(broker: string) {
      storage.removeItem(PREFIX + broker);
    },
  };
}

export type Vault = ReturnType<typeof createVault>;

let browserVault: Vault | null = null;
export function getBrowserVault(): Vault {
  browserVault ??= createVault(indexedDbKeyProvider(), window.localStorage);
  return browserVault;
}
