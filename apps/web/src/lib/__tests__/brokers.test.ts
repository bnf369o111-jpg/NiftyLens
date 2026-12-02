import { describe, expect, it } from "vitest";
import { createVault, generateVaultKey, type KeyProvider, type VaultStorage } from "@/lib/brokers/vault";
import { formatCountdown, nextIstCutoff, sessionProgress } from "@/lib/brokers/session-clock";

function memoryStorage(): VaultStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

function memoryKeys(): KeyProvider {
  let key: Promise<CryptoKey> | null = null;
  return {
    getKey: () => (key ??= generateVaultKey()),
    reset: async () => {
      key = null;
    },
  };
}

describe("credential vault", () => {
  it("round-trips and stores only ciphertext", async () => {
    const storage = memoryStorage();
    const vault = createVault(memoryKeys(), storage);
    await vault.save("upstox", { api_key: "key-123", api_secret: "very-secret-456" });
    const raw = [...storage.data.values()].join("");
    expect(raw).not.toContain("key-123");
    expect(raw).not.toContain("very-secret-456");
    expect(await vault.load("upstox")).toEqual({ api_key: "key-123", api_secret: "very-secret-456" });
  });

  it("never stores MPIN, TOTP or OAuth codes", async () => {
    const vault = createVault(memoryKeys(), memoryStorage());
    await vault.save("angelone", { api_key: "k", client_code: "A1", pin: "1234", totp: "123456", auth_code: "c" });
    expect(await vault.load("angelone")).toEqual({ api_key: "k", client_code: "A1" });
  });

  it("uses a non-extractable key", async () => {
    const key = await generateVaultKey();
    expect(key.extractable).toBe(false);
    await expect(crypto.subtle.exportKey("raw", key)).rejects.toThrow();
  });

  it("binds ciphertext to the broker and drops entries it cannot decrypt", async () => {
    const storage = memoryStorage();
    const vault = createVault(memoryKeys(), storage);
    await vault.save("upstox", { api_key: "k" });
    storage.setItem("nl.vault.angelone", storage.getItem("nl.vault.upstox")!); // swapped entry
    expect(await vault.load("angelone")).toBeNull();
    expect(storage.getItem("nl.vault.angelone")).toBeNull();

    const other = createVault(memoryKeys(), storage); // a different device key
    expect(await other.load("upstox")).toBeNull();
  });

  it("tracks ephemeral entries and forgets", async () => {
    const vault = createVault(memoryKeys(), memoryStorage());
    await vault.save("upstox", { api_key: "k" }, { ephemeral: true });
    expect(vault.meta("upstox")?.ephemeral).toBe(true);
    vault.forget("upstox");
    expect(await vault.load("upstox")).toBeNull();
  });
});

describe("session clock", () => {
  it("cuts off at 23:59 IST", () => {
    // 09:15 IST = 03:45 UTC
    expect(nextIstCutoff(new Date("2026-12-02T03:45:00Z")).toISOString()).toBe("2026-12-02T18:29:00.000Z");
    // 23:59:30 IST rolls to the next day
    expect(nextIstCutoff(new Date("2026-12-02T18:29:30Z")).toISOString()).toBe("2026-12-03T18:29:00.000Z");
    // 20:00 UTC is already 01:30 IST on Dec 3
    expect(nextIstCutoff(new Date("2026-12-02T20:00:00Z")).toISOString()).toBe("2026-12-03T18:29:00.000Z");
  });

  it("formats countdowns", () => {
    expect(formatCountdown(5 * 3600_000 + 4 * 60_000 + 9_000)).toBe("5h 04m 09s");
    expect(formatCountdown(249_000)).toBe("4m 09s");
    expect(formatCountdown(-5)).toBe("0s");
  });

  it("computes session progress", () => {
    const a = new Date("2026-12-02T00:00:00Z");
    const b = new Date("2026-12-02T10:00:00Z");
    expect(sessionProgress(a, b, new Date("2026-12-02T05:00:00Z"))).toBe(0.5);
    expect(sessionProgress(a, b, new Date("2026-12-03T00:00:00Z"))).toBe(1);
  });
});
