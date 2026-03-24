// @ts-nocheck
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

type SessionKeyModule = typeof import("./session-key.ts");

async function loadSessionKeyModule(): Promise<SessionKeyModule> {
  const sourcePath = new URL("./session-key.ts", import.meta.url);
  const source = await readFile(sourcePath, "utf8");
  const stripped = source
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("import "))
    .join("\n");

  const tempDir = await mkdtemp(join(tmpdir(), "phantom-session-key-"));
  const tempFile = join(tempDir, "session-key.testable.ts");
  await writeFile(tempFile, stripped, "utf8");

  try {
    return (await import(pathToFileURL(tempFile).href)) as SessionKeyModule;
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

const sessionKey = await loadSessionKeyModule();

type SessionKeyData = {
  secretKey: string;
  publicKey: string;
  rawPublicKey: string;
  contextRuleId: number;
  expiryLedger: number;
  contractId: string;
  phantomSacId: string;
  verifierContractId: string;
  sessionPolicyContractId: string;
  ed25519VerifierAddress: string;
  createdAt: number;
};

const SAMPLE_KEY: SessionKeyData = {
  secretKey: "SXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX",
  publicKey: "GXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX",
  rawPublicKey: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  contextRuleId: 41,
  expiryLedger: 1_000,
  contractId: "CXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX1",
  phantomSacId: "CXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX2",
  verifierContractId: "CXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX3",
  sessionPolicyContractId: "CXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX4",
  ed25519VerifierAddress: "CYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYY",
  createdAt: 123_456_789,
};

function installLocalStorageMock() {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
    removeItem(key: string) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
  };

  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: mockStorage,
  });

  return {
    store,
    restore() {
      if (descriptor) {
        Object.defineProperty(globalThis, "localStorage", descriptor);
      } else {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      }
    },
  };
}

test("session key staleness depends on contract and verifier", () => {
  assert.equal(
    sessionKey.isSessionKeyStale(
      SAMPLE_KEY,
      SAMPLE_KEY.contractId,
      SAMPLE_KEY.phantomSacId,
      SAMPLE_KEY.verifierContractId,
      SAMPLE_KEY.sessionPolicyContractId,
      SAMPLE_KEY.ed25519VerifierAddress,
    ),
    false,
  );
  assert.equal(
    sessionKey.isSessionKeyStale(
      SAMPLE_KEY,
      "CZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ",
      SAMPLE_KEY.phantomSacId,
      SAMPLE_KEY.verifierContractId,
      SAMPLE_KEY.sessionPolicyContractId,
      SAMPLE_KEY.ed25519VerifierAddress,
    ),
    true,
  );
  assert.equal(
    sessionKey.isSessionKeyStale(
      SAMPLE_KEY,
      SAMPLE_KEY.contractId,
      SAMPLE_KEY.phantomSacId,
      SAMPLE_KEY.verifierContractId,
      SAMPLE_KEY.sessionPolicyContractId,
      "CWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW",
    ),
    true,
  );
  assert.equal(
    sessionKey.isSessionKeyStale(
      SAMPLE_KEY,
      SAMPLE_KEY.contractId,
      "CVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV",
      SAMPLE_KEY.verifierContractId,
      SAMPLE_KEY.sessionPolicyContractId,
      SAMPLE_KEY.ed25519VerifierAddress,
    ),
    true,
  );
  assert.equal(
    sessionKey.isSessionKeyStale(
      SAMPLE_KEY,
      SAMPLE_KEY.contractId,
      SAMPLE_KEY.phantomSacId,
      "CUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUU",
      SAMPLE_KEY.sessionPolicyContractId,
      SAMPLE_KEY.ed25519VerifierAddress,
    ),
    true,
  );
  assert.equal(
    sessionKey.isSessionKeyStale(
      SAMPLE_KEY,
      SAMPLE_KEY.contractId,
      SAMPLE_KEY.phantomSacId,
      SAMPLE_KEY.verifierContractId,
      "CTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT",
      SAMPLE_KEY.ed25519VerifierAddress,
    ),
    true,
  );
});

test("session key expiry compares against the current ledger", () => {
  assert.equal(sessionKey.isSessionKeyExpired(SAMPLE_KEY, 999), false);
  assert.equal(sessionKey.isSessionKeyExpired(SAMPLE_KEY, 1_000), true);
  assert.equal(sessionKey.isSessionKeyExpired(SAMPLE_KEY, 1_001), true);
});

test("session key storage helpers round-trip and clear state", () => {
  const storage = installLocalStorageMock();
  try {
    sessionKey.clearSessionKey();
    assert.equal(sessionKey.loadSessionKey(), null);

    sessionKey.saveSessionKey(SAMPLE_KEY);
    assert.deepEqual(sessionKey.loadSessionKey(), SAMPLE_KEY);
    assert.equal(storage.store.size, 1);

    sessionKey.clearSessionKey();
    assert.equal(sessionKey.loadSessionKey(), null);
    assert.equal(storage.store.size, 0);
  } finally {
    storage.restore();
  }
});

test("loadSessionKey returns null on malformed JSON", () => {
  const storage = installLocalStorageMock();
  try {
    storage.store.set("phantom-session-key", "{not-json");
    assert.equal(sessionKey.loadSessionKey(), null);
  } finally {
    storage.restore();
  }
});
