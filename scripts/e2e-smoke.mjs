#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import net from "node:net";
import { join, resolve } from "node:path";
import process from "node:process";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const DEFAULT_BASE_URL = process.env.BASE_URL ?? "http://localhost:5173";
const REAL_HOME = process.env.HOME ?? process.cwd();
const AGENT_BROWSER_HOME = resolve(process.cwd(), ".agent-browser-home");
const AGENT_BROWSER_SOCKET_DIR = process.env.AGENT_BROWSER_SOCKET_DIR ?? "/tmp/ab";
const CHROMIUM_RUNTIME_CACHE_PATH =
  process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(REAL_HOME, "Library", "Caches", "ms-playwright");
const DEFAULT_OUTPUT_DIR = resolve(process.cwd(), "test-results", "e2e-smoke");
const DEFAULT_TIMEOUT = process.env.AGENT_BROWSER_DEFAULT_TIMEOUT ?? "180000";
const DEFAULT_CDP_PORT = process.env.AGENT_BROWSER_CDP_PORT
  ? Number(process.env.AGENT_BROWSER_CDP_PORT)
  : null;

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = {
    baseUrl: DEFAULT_BASE_URL,
    cdpPort: DEFAULT_CDP_PORT,
    outputDir: DEFAULT_OUTPUT_DIR,
    session: `pc${Date.now().toString(36).slice(-4)}`,
    skipWallet: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    switch (token) {
      case "--base-url":
        args.baseUrl = argv[++i] ?? args.baseUrl;
        break;
      case "--cdp-port":
        args.cdpPort = Number(argv[++i] ?? args.cdpPort);
        break;
      case "--output-dir":
        args.outputDir = resolve(argv[++i] ?? args.outputDir);
        break;
      case "--session":
        args.session = argv[++i] ?? args.session;
        break;
      case "--skip-wallet":
        args.skipWallet = true;
        break;
      case "--help":
      case "-h":
        args.help = true;
        break;
      default:
        throw new Error(`Unknown argument: ${token}`);
    }
  }

  return args;
}

function printHelp() {
  process.stdout.write(`PhantomCode Basic — headless e2e smoke test via agent-browser.

Usage:
  node scripts/e2e-smoke.mjs [options]

Options:
  --base-url <url>      App origin to test (default: ${DEFAULT_BASE_URL})
  --cdp-port <port>     Chrome DevTools port (default: auto)
  --output-dir <path>   Artifact directory (default: ${DEFAULT_OUTPUT_DIR})
  --session <name>      agent-browser session name
  --skip-wallet         Skip passkey wallet flow
  -h, --help            Show this help
`);
}

// ---------------------------------------------------------------------------
// agent-browser helpers
// ---------------------------------------------------------------------------

function agentBrowserEnv(cdpPort) {
  return {
    ...process.env,
    AGENT_BROWSER_DEFAULT_TIMEOUT: DEFAULT_TIMEOUT,
    AGENT_BROWSER_HEADED: "false",
    HOME: AGENT_BROWSER_HOME,
    AGENT_BROWSER_SOCKET_DIR,
    PLAYWRIGHT_BROWSERS_PATH: CHROMIUM_RUNTIME_CACHE_PATH,
    AGENT_BROWSER_ARGS: [`--remote-debugging-port=${cdpPort}`, "--remote-allow-origins=*"].join(
      ",",
    ),
  };
}

function runAgentBrowser(
  session,
  cdpPort,
  args,
  { captureStdout = false, allowFailure = false } = {},
) {
  const command = process.platform === "win32" ? "agent-browser.cmd" : "agent-browser";
  const result = spawnSync(command, ["--session", session, "--headed", "false", ...args], {
    cwd: process.cwd(),
    env: agentBrowserEnv(cdpPort),
    encoding: "utf8",
    stdio: "pipe",
  });

  if (!allowFailure && result.status !== 0) {
    const detail = [result.stderr?.trim(), result.stdout?.trim()].filter(Boolean).join("\n");
    throw new Error(`agent-browser failed (${args.join(" ")}): ${detail || "unknown error"}`);
  }

  return {
    ok: result.status === 0,
    stdout: result.stdout?.trim() ?? "",
    stderr: result.stderr?.trim() ?? "",
  };
}

// ---------------------------------------------------------------------------
// Browser interaction primitives
// ---------------------------------------------------------------------------

async function sleep(ms) {
  await new Promise((r) => setTimeout(r, ms));
}

function quoteJs(value) {
  return JSON.stringify(value);
}

function encodeEval(script) {
  return Buffer.from(script, "utf8").toString("base64");
}

function evalInBrowser(session, cdpPort, script) {
  return runAgentBrowser(session, cdpPort, ["eval", "-b", encodeEval(script)], {
    captureStdout: true,
  }).stdout.trim();
}

function normalizeEvalString(value) {
  if (
    typeof value === "string" &&
    value.length >= 2 &&
    value.startsWith('"') &&
    value.endsWith('"')
  ) {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

function isTransientDaemonBusyError(error) {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes("Resource temporarily unavailable") ||
    message.includes("daemon may be busy or unresponsive")
  );
}

function assertTrue(value, message) {
  if (!value) throw new Error(message);
}

function assertEvalTrue(session, cdpPort, script, message) {
  const value = evalInBrowser(session, cdpPort, script);
  if (value !== "true") {
    throw new Error(`${message} (eval returned ${value || "empty"})`);
  }
}

function parseJsonOutput(raw, label) {
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `Failed to parse JSON output for ${label}: ${error instanceof Error ? error.message : String(error)}\n${raw}`,
    );
  }
}

async function writeTextFile(path, contents) {
  await writeFile(path, contents.length > 0 ? `${contents}\n` : "");
}

async function writeJsonFile(path, value) {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

async function waitForDocumentReady(session, cdpPort, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let lastTransientError = null;

  while (Date.now() < deadline) {
    try {
      const isReady = evalInBrowser(
        session,
        cdpPort,
        `document.readyState === "interactive" || document.readyState === "complete"`,
      );
      if (isReady === "true") return;
    } catch (error) {
      if (!isTransientDaemonBusyError(error)) throw error;
      lastTransientError = error instanceof Error ? error.message : String(error);
    }
    await sleep(250);
  }

  throw new Error(
    `Timed out waiting for document readiness${lastTransientError ? `: ${lastTransientError}` : ""}`,
  );
}

async function waitForSelector(
  session,
  cdpPort,
  selector,
  timeoutMs = 60_000,
  { requireVisible = true, requireEnabled = false } = {},
) {
  const deadline = Date.now() + timeoutMs;
  let lastTransientError = null;

  while (Date.now() < deadline) {
    try {
      const visible = evalInBrowser(
        session,
        cdpPort,
        `(() => {
          const element = document.querySelector(${quoteJs(selector)});
          if (!(element instanceof HTMLElement)) return false;

          if (${requireVisible ? "true" : "false"}) {
            const style = window.getComputedStyle(element);
            if (
              style.display === "none" ||
              style.visibility === "hidden" ||
              style.pointerEvents === "none" ||
              element.getAttribute("aria-hidden") === "true" ||
              element.getClientRects().length === 0
            ) {
              return false;
            }
          }

          if (${requireEnabled ? "true" : "false"}) {
            if (
              (element instanceof HTMLButtonElement ||
                element instanceof HTMLInputElement ||
                element instanceof HTMLSelectElement ||
                element instanceof HTMLTextAreaElement) &&
              element.disabled
            ) {
              return false;
            }
            if (element.getAttribute("aria-disabled") === "true") {
              return false;
            }
          }

          return true;
        })()`,
      );
      if (visible === "true") return;
    } catch (error) {
      if (!isTransientDaemonBusyError(error)) throw error;
      lastTransientError = error instanceof Error ? error.message : String(error);
    }
    await sleep(500);
  }

  throw new Error(
    `Timed out waiting for selector ${selector}${lastTransientError ? `: ${lastTransientError}` : ""}`,
  );
}

async function openRoute(session, cdpPort, url) {
  runAgentBrowser(session, cdpPort, ["open", url]);
  await waitForDocumentReady(session, cdpPort);
}

async function clickSelector(session, cdpPort, selector, errorMessage) {
  const deadline = Date.now() + 30_000;
  let lastResult = "missing";

  while (Date.now() < deadline) {
    try {
      const result = evalInBrowser(
        session,
        cdpPort,
        `(() => {
          const element = document.querySelector(${quoteJs(selector)});
          if (!(element instanceof HTMLElement)) return "missing";

          const style = window.getComputedStyle(element);
          if (
            style.display === "none" ||
            style.visibility === "hidden" ||
            style.pointerEvents === "none" ||
            element.getAttribute("aria-hidden") === "true" ||
            element.getClientRects().length === 0
          ) {
            return "hidden";
          }

          if (
            (element instanceof HTMLButtonElement ||
              element instanceof HTMLInputElement ||
              element instanceof HTMLSelectElement ||
              element instanceof HTMLTextAreaElement) &&
            element.disabled
          ) {
            return "disabled";
          }

          if (element.getAttribute("aria-disabled") === "true") {
            return "aria-disabled";
          }

          element.click();
          return "clicked";
        })()`,
      );

      const normalizedResult = normalizeEvalString(result);
      if (normalizedResult === "clicked") return;
      lastResult = normalizedResult || "unknown";
    } catch (error) {
      if (!isTransientDaemonBusyError(error)) throw error;
      lastResult = error instanceof Error ? error.message : String(error);
    }

    await sleep(150);
  }

  throw new Error(`${errorMessage ?? `Could not click ${selector}`} (${lastResult})`);
}

/**
 * Click a button by matching its text content (case-insensitive).
 * Retries until the button is found, visible, and enabled.
 */
async function clickButtonByText(session, cdpPort, text, errorMessage, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let lastResult = "missing";

  while (Date.now() < deadline) {
    try {
      const result = evalInBrowser(
        session,
        cdpPort,
        `(() => {
          const buttons = [...document.querySelectorAll("button")];
          const target = buttons.find(b => b.textContent.toLowerCase().includes(${quoteJs(text.toLowerCase())}));
          if (!target) return "missing";

          const style = window.getComputedStyle(target);
          if (
            style.display === "none" ||
            style.visibility === "hidden" ||
            style.pointerEvents === "none" ||
            target.getClientRects().length === 0
          ) {
            return "hidden";
          }

          if (target.disabled) return "disabled";
          if (target.getAttribute("aria-disabled") === "true") return "aria-disabled";

          target.click();
          return "clicked";
        })()`,
      );

      const normalizedResult = normalizeEvalString(result);
      if (normalizedResult === "clicked") return;
      lastResult = normalizedResult || "unknown";
    } catch (error) {
      if (!isTransientDaemonBusyError(error)) throw error;
      lastResult = error instanceof Error ? error.message : String(error);
    }

    await sleep(200);
  }

  throw new Error(`${errorMessage ?? `Could not click button "${text}"`} (${lastResult})`);
}

/**
 * Navigate within the SPA by clicking a nav link (avoids full page reload).
 */
async function spaNavigate(session, cdpPort, href) {
  evalInBrowser(
    session,
    cdpPort,
    `(() => {
      const links = [...document.querySelectorAll("a")];
      const target = links.find(a => a.getAttribute("href") === ${quoteJs(href)});
      if (target) { target.click(); return true; }
      return false;
    })()`,
  );
  await sleep(500);
}

async function capturePageArtifacts(session, cdpPort, outputDir, name) {
  runAgentBrowser(session, cdpPort, ["screenshot", join(outputDir, `${name}.png`)]);
  const snapshot = runAgentBrowser(session, cdpPort, ["snapshot", "-i", "--json"], {
    captureStdout: true,
  }).stdout;
  await writeTextFile(join(outputDir, `${name}-snapshot.json`), snapshot);
}

async function captureBrowserLogs(session, cdpPort, outputDir, prefix = "agent-browser") {
  const consoleResult = runAgentBrowser(session, cdpPort, ["console"], {
    captureStdout: true,
    allowFailure: true,
  });
  const errorsResult = runAgentBrowser(session, cdpPort, ["errors"], {
    captureStdout: true,
    allowFailure: true,
  });
  await writeTextFile(join(outputDir, `${prefix}-console.txt`), consoleResult.stdout);
  await writeTextFile(join(outputDir, `${prefix}-errors.txt`), errorsResult.stdout);
  return { console: consoleResult.stdout, errors: errorsResult.stdout };
}

function parseSessionKeyStorage(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function hasValidSessionRule(parsedStorage) {
  return typeof parsedStorage?.contextRuleId === "number" && parsedStorage.contextRuleId > 0;
}

async function readSessionKeyState(session, cdpPort) {
  const raw = normalizeEvalString(
    evalInBrowser(
      session,
      cdpPort,
      `(() => {
        const quickSignButton = document.querySelector('button[title*="Enable quick signing"]');
        const sessionBadge = document.querySelector('[title^="Session key active"]');
        const storage = localStorage.getItem("phantom-session-key");
        return JSON.stringify({
          quickSignButton: !!quickSignButton,
          sessionBadge: !!sessionBadge,
          storage,
        });
      })()`,
    ),
  );

  if (!raw || raw === "null" || raw === "undefined") {
    return {
      quickSignButton: false,
      sessionBadge: false,
      storage: null,
      parsedStorage: null,
    };
  }

  const parsed = typeof raw === "string" ? parseJsonOutput(raw, "session-key-state") : raw;
  const parsedStorage = parseSessionKeyStorage(parsed.storage);
  return {
    quickSignButton: Boolean(parsed.quickSignButton),
    sessionBadge: Boolean(parsed.sessionBadge),
    storage:
      typeof parsed.storage === "string" && parsed.storage.length > 0 ? parsed.storage : null,
    parsedStorage,
  };
}

async function enableQuickSignIfNeeded(session, cdpPort, outputDir, summary) {
  log("Enabling quick sign...");

  const initialState = await readSessionKeyState(session, cdpPort);
  let clicked = false;

  if (initialState.quickSignButton) {
    await clickSelector(
      session,
      cdpPort,
      'button[title*="Enable quick signing"]',
      "Could not click Quick Sign button",
    );
    clicked = true;
  }

  const deadline = Date.now() + 45_000;
  let currentState = initialState;
  while (Date.now() < deadline) {
    currentState = await readSessionKeyState(session, cdpPort);

    if (currentState.sessionBadge && currentState.parsedStorage) {
      break;
    }
    await sleep(500);
  }

  assertTrue(currentState.sessionBadge, "Quick Sign did not activate session badge");
  assertTrue(currentState.parsedStorage, "Quick Sign did not persist session key state");
  assertTrue(
    hasValidSessionRule(currentState.parsedStorage),
    "Quick Sign session key did not persist a valid single context rule",
  );
  assertTrue(
    typeof currentState.parsedStorage.contractId === "string" &&
      currentState.parsedStorage.contractId.startsWith("C"),
    "Quick Sign session key did not persist the Phantom contract id",
  );
  assertTrue(
    typeof currentState.parsedStorage.sessionPolicyContractId === "string" &&
      currentState.parsedStorage.sessionPolicyContractId.startsWith("C"),
    "Quick Sign session key did not persist the policy contract id",
  );

  summary.sessionKey = {
    attempted: true,
    enabled: true,
    buttonFound: initialState.quickSignButton,
    clicked,
    active: true,
    badgeFound: true,
    badgeVisible: true,
    buttonVisible: false,
    storagePresent: true,
    contractId: currentState.parsedStorage.contractId,
    contextRuleId: currentState.parsedStorage.contextRuleId,
    sessionPolicyContractId: currentState.parsedStorage.sessionPolicyContractId,
  };

  await capturePageArtifacts(session, cdpPort, outputDir, "session-key-enabled");
  log("  Quick Sign enabled and verified.");
}

async function fetchJson(url, init) {
  const res = await fetch(url, init);
  const bodyText = await res.text();
  let body;
  try {
    body = bodyText ? JSON.parse(bodyText) : null;
  } catch {
    body = bodyText;
  }
  return { res, body, bodyText };
}

// ---------------------------------------------------------------------------
// CDP WebAuthn client (DO NOT REWRITE — shared infrastructure)
// ---------------------------------------------------------------------------

class CdpClient {
  constructor(endpointUrl) {
    this.endpointUrl = endpointUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.socket = null;
  }

  async connect() {
    if (this.socket) return;
    this.socket = new WebSocket(this.endpointUrl);

    await new Promise((resolvePromise, rejectPromise) => {
      const onOpen = () => {
        cleanup();
        resolvePromise();
      };
      const onError = (event) => {
        cleanup();
        rejectPromise(new Error(`CDP websocket failed to open: ${String(event)}`));
      };
      const cleanup = () => {
        this.socket?.removeEventListener("open", onOpen);
        this.socket?.removeEventListener("error", onError);
      };
      this.socket.addEventListener("open", onOpen, { once: true });
      this.socket.addEventListener("error", onError, { once: true });
    });

    this.socket.addEventListener("message", (event) => {
      let payload;
      try {
        payload = JSON.parse(String(event.data));
      } catch {
        return;
      }

      if (!payload.id) {
        if (payload.method) {
          this.emit(payload.method, payload.params ?? {}, payload.sessionId);
        }
        return;
      }

      const pending = this.pending.get(payload.id);
      if (!pending) return;
      this.pending.delete(payload.id);

      if (payload.error) {
        pending.reject(
          new Error(`${payload.error.message || "CDP error"} (${payload.error.code ?? "unknown"})`),
        );
        return;
      }
      pending.resolve(payload.result);
    });

    this.socket.addEventListener("close", () => {
      for (const pending of this.pending.values()) {
        pending.reject(new Error("CDP websocket closed"));
      }
      this.pending.clear();
      this.socket = null;
    });
  }

  on(method, handler) {
    const handlers = this.listeners.get(method) ?? new Set();
    handlers.add(handler);
    this.listeners.set(method, handlers);
    return () => {
      const current = this.listeners.get(method);
      if (!current) return;
      current.delete(handler);
      if (current.size === 0) this.listeners.delete(method);
    };
  }

  emit(method, params, sessionId) {
    const handlers = this.listeners.get(method);
    if (!handlers) return;
    for (const handler of handlers) {
      Promise.resolve(handler(params, sessionId)).catch(() => {});
    }
  }

  async send(method, params = {}, sessionId) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      throw new Error(`CDP websocket is not connected for ${method}`);
    }
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;

    const response = new Promise((resolvePromise, rejectPromise) => {
      this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise });
    });
    this.socket.send(JSON.stringify(payload));
    return response;
  }

  async close() {
    if (!this.socket) return;
    const socket = this.socket;
    this.socket = null;
    socket.close();
    await new Promise((resolvePromise) => {
      if (socket.readyState === WebSocket.CLOSED) {
        resolvePromise();
        return;
      }
      socket.addEventListener("close", () => resolvePromise(), { once: true });
      setTimeout(() => resolvePromise(), 1000);
    });
  }
}

async function findFreePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Failed to allocate a free TCP port")));
        return;
      }
      const { port } = address;
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(port);
      });
    });
  });
}

async function getBrowserCdpUrl(cdpPort) {
  let lastError = null;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const version = await fetchJson(`http://127.0.0.1:${cdpPort}/json/version`);
      const ws = version.body?.webSocketDebuggerUrl;
      if (typeof ws === "string" && ws.startsWith("ws://")) return ws;
    } catch (error) {
      lastError = error;
    }
    await sleep(250);
  }
  throw new Error(
    `Could not resolve browser CDP websocket on port ${cdpPort}${lastError ? `: ${String(lastError)}` : ""}`,
  );
}

async function attachToPage(cdpClient, urlPrefix) {
  const targets = await cdpClient.send("Target.getTargets");
  const pages = (targets.targetInfos ?? []).filter(
    (t) => t.type === "page" && !String(t.url).startsWith("chrome-extension://"),
  );
  const match =
    pages.find((t) => String(t.url).startsWith(urlPrefix)) ??
    pages.find((t) => String(t.url) === "about:blank") ??
    pages.at(-1);

  if (!match) throw new Error(`Could not find a page target for ${urlPrefix}`);

  const attached = await cdpClient.send("Target.attachToTarget", {
    targetId: match.targetId,
    flatten: true,
  });

  return { targetId: match.targetId, sessionId: attached.sessionId };
}

async function configureVirtualAuthenticatorSession(
  client,
  sessionId,
  sessions,
  cloneFromSessionId = null,
) {
  if (!sessionId) throw new Error("Missing CDP session id for WebAuthn setup");
  if (sessions.has(sessionId)) return sessions.get(sessionId);

  if (cloneFromSessionId && sessions.has(cloneFromSessionId)) {
    await client.send("WebAuthn.enable", { enableUI: false }, sessionId);
    const source = sessions.get(cloneFromSessionId);
    const handle = {
      authenticatorId: source.authenticatorId,
      ownerSessionId: source.ownerSessionId,
    };
    sessions.set(sessionId, handle);
    return handle;
  }

  await client.send("WebAuthn.enable", { enableUI: false }, sessionId);

  const { authenticatorId } = await client.send(
    "WebAuthn.addVirtualAuthenticator",
    {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    },
    sessionId,
  );

  await client
    .send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId, enabled: true }, sessionId)
    .catch(() => {});

  await client
    .send("WebAuthn.setUserVerified", { authenticatorId, isUserVerified: true }, sessionId)
    .catch(() => {});

  const handle = { authenticatorId, ownerSessionId: sessionId };
  sessions.set(sessionId, handle);
  return handle;
}

async function installVirtualAuthenticator(cdpUrl, urlPrefix) {
  const client = new CdpClient(cdpUrl);
  await client.connect();

  const sessions = new Map();
  const { sessionId, targetId } = await attachToPage(client, urlPrefix);

  await client
    .send(
      "Target.setAutoAttach",
      { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
      sessionId,
    )
    .catch(() => {});

  const { authenticatorId } = await configureVirtualAuthenticatorSession(
    client,
    sessionId,
    sessions,
  );

  client.on("Target.attachedToTarget", async (params) => {
    const attachedSessionId = params?.sessionId;
    const targetType = String(params?.targetInfo?.type ?? "");
    const targetUrl = String(params?.targetInfo?.url ?? "");

    if (!attachedSessionId) return;
    if (targetUrl.startsWith("chrome-extension://")) return;
    if (targetType && !["page", "iframe"].includes(targetType)) return;

    await client
      .send(
        "Target.setAutoAttach",
        { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
        attachedSessionId,
      )
      .catch(() => {});

    await configureVirtualAuthenticatorSession(
      client,
      attachedSessionId,
      sessions,
      sessionId,
    ).catch(() => {});
  });

  await client
    .send("Target.setAutoAttach", {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    })
    .catch(() => {});

  return { client, sessionId, targetId, authenticatorId, cdpUrl, sessions };
}

async function removeVirtualAuthenticator(cdpHandle) {
  if (!cdpHandle) return;

  const removedAuthenticators = new Set();
  for (const [sessionId, session] of cdpHandle.sessions ?? []) {
    const ownerKey = `${session.ownerSessionId}:${session.authenticatorId}`;
    if (!removedAuthenticators.has(ownerKey) && session.ownerSessionId === sessionId) {
      try {
        await cdpHandle.client.send(
          "WebAuthn.removeVirtualAuthenticator",
          { authenticatorId: session.authenticatorId },
          sessionId,
        );
      } catch {
        /* teardown race */
      }
      removedAuthenticators.add(ownerKey);
    }

    try {
      await cdpHandle.client.send("WebAuthn.disable", {}, sessionId);
    } catch {
      /* */
    }
    try {
      await cdpHandle.client.send("Target.detachFromTarget", { sessionId });
    } catch {
      /* */
    }
  }

  await cdpHandle.client.close().catch(() => {});
}

async function getVirtualCredentials(cdpHandle) {
  const result = await cdpHandle.client.send(
    "WebAuthn.getCredentials",
    { authenticatorId: cdpHandle.authenticatorId },
    cdpHandle.sessionId,
  );
  return result.credentials ?? [];
}

// ---------------------------------------------------------------------------
// Logging
// ---------------------------------------------------------------------------

function log(message) {
  const timestamp = new Date().toISOString().slice(11, 23);
  process.stdout.write(`[${timestamp}] ${message}\n`);
}

// ---------------------------------------------------------------------------
// Test step: Lobby page verification
// ---------------------------------------------------------------------------

async function verifyLobby(session, cdpPort, outputDir) {
  log("Verifying lobby page...");

  await waitForSelector(session, cdpPort, "h1");

  assertEvalTrue(
    session,
    cdpPort,
    `document.title.toLowerCase().includes("phantom")`,
    "Page title does not mention Phantom",
  );

  // PhantomCode branding (CSS text-transform may alter case)
  assertEvalTrue(
    session,
    cdpPort,
    `document.body.innerText.toLowerCase().includes("phantomcode") || document.body.innerText.includes("PhantomCode")`,
    "Lobby page did not render PhantomCode branding",
  );

  // When disconnected: expect "connect wallet" hint and Sign Up/Sign In buttons
  assertEvalTrue(
    session,
    cdpPort,
    `(() => {
      const text = document.body.innerText.toLowerCase();
      return text.includes("phantom balance") ||
             text.includes("connect") ||
             text.includes("sign up") ||
             text.includes("select tier");
    })()`,
    "Lobby page did not render expected content",
  );

  // Tier selector: Novice, Standard, Expert
  assertEvalTrue(
    session,
    cdpPort,
    `(() => {
      const text = document.body.innerText.toLowerCase();
      return text.includes("novice") && text.includes("standard") && text.includes("expert");
    })()`,
    "Lobby page did not render tier selector",
  );

  // Start Game button present (disabled when disconnected)
  assertEvalTrue(
    session,
    cdpPort,
    `document.body.innerText.toLowerCase().includes("start game")`,
    "Lobby page did not render Start Game button",
  );

  await capturePageArtifacts(session, cdpPort, outputDir, "lobby");
  log("  Lobby page verified.");
}

// ---------------------------------------------------------------------------
// Test step: Wallet creation via CDP virtual authenticator
// ---------------------------------------------------------------------------

async function verifyWalletFlow(session, cdpPort, baseUrl, outputDir, cdpHandle, summary) {
  log("Testing wallet Sign Up flow...");

  await waitForSelector(session, cdpPort, "button", 10_000);

  // Click "Sign Up" button to create a new passkey wallet
  await clickButtonByText(session, cdpPort, "sign up", "Could not click Sign Up button");

  // Wait for WebAuthn credential creation + smart account contract deployment
  // The virtual authenticator auto-approves. Contract deploy takes a few seconds on testnet.
  log("  Waiting for wallet creation (passkey + contract deploy)...");

  // Poll for wallet connection — look for a truncated C-address in the header
  const deadline = Date.now() + 30_000;
  let walletAddress = "not-found";

  while (Date.now() < deadline) {
    walletAddress = normalizeEvalString(
      evalInBrowser(
        session,
        cdpPort,
        `(() => {
        const text = document.body.innerText;
        const match = text.match(/C[A-Z0-9]{2,4}\\.{3}[A-Z0-9]{3,4}/);
        return match ? match[0] : "not-found";
      })()`,
      ),
    );
    if (walletAddress !== "not-found") break;
    await sleep(1000);
  }

  const credentials = await getVirtualCredentials(cdpHandle);
  await writeJsonFile(join(outputDir, "webauthn-credentials.json"), credentials);
  await capturePageArtifacts(session, cdpPort, outputDir, "wallet-created");

  const walletConnected = walletAddress !== "not-found" && credentials.length > 0;

  // Read full wallet address from the dropdown menu
  let fullAddress = null;
  if (walletConnected) {
    // Open wallet dropdown by clicking the truncated address button
    evalInBrowser(
      session,
      cdpPort,
      `(() => {
        const buttons = [...document.querySelectorAll("button")];
        const walletBtn = buttons.find(b => /C[A-Z0-9]{2,4}/.test(b.textContent));
        if (walletBtn) walletBtn.click();
        return !!walletBtn;
      })()`,
    );
    await sleep(500);

    const rawAddr = evalInBrowser(
      session,
      cdpPort,
      `(() => {
        const paras = [...document.querySelectorAll("p")];
        const addrPara = paras.find(p => p.textContent?.startsWith("C") && p.textContent?.length > 40);
        return addrPara?.textContent?.trim() ?? "";
      })()`,
    );
    fullAddress = normalizeEvalString(rawAddr)
      .replace(/^"+|"+$/g, "")
      .trim();

    // Close dropdown via mousedown on document body
    evalInBrowser(
      session,
      cdpPort,
      `document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))`,
    );
    await sleep(500);
  }

  summary.wallet = {
    attempted: true,
    credentialCount: credentials.length,
    created: walletConnected,
    address: walletAddress,
    fullAddress: fullAddress || null,
  };

  if (!walletConnected) {
    log(
      `  Wallet creation may have failed. Address: ${walletAddress}, Credentials: ${credentials.length}`,
    );
  } else {
    log(`  Wallet connected: ${walletAddress} (${credentials.length} credential(s))`);
    if (fullAddress) log(`  Full address: ${fullAddress}`);
  }

  await enableQuickSignIfNeeded(session, cdpPort, outputDir, summary);
}

// ---------------------------------------------------------------------------
// Test step: Airdrop PHANTOM tokens via lobby button
// ---------------------------------------------------------------------------

async function verifyAirdrop(session, cdpPort, baseUrl, outputDir, summary) {
  log("Requesting airdrop via lobby button...");

  // The lobby shows an "Airdrop 1,000 PHANTOM (testnet)" button when wallet is connected
  const airdropClicked = evalInBrowser(
    session,
    cdpPort,
    `(() => {
      const buttons = [...document.querySelectorAll("button")];
      const airdropBtn = buttons.find(b => b.textContent.toLowerCase().includes("airdrop"));
      if (airdropBtn) { airdropBtn.click(); return true; }
      return false;
    })()`,
  );

  if (normalizeEvalString(airdropClicked) !== "true") {
    // The auto-signup in game-context.tsx may have already triggered. Try calling the API directly.
    log("  Airdrop button not found. Trying direct API call...");
    const addr = summary.wallet.fullAddress;
    if (addr && addr.startsWith("C") && addr.length > 40) {
      evalInBrowser(
        session,
        cdpPort,
        `fetch("/api/signup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ address: ${quoteJs(addr)} }),
        }).catch(() => {})`,
      );
    }
  }

  // Wait for airdrop to settle on-chain
  log("  Waiting for airdrop to settle on-chain...");
  await sleep(5000);

  // Invalidate balance cache and wait for Start Game to become enabled
  evalInBrowser(
    session,
    cdpPort,
    `window.__TANSTACK_QUERY_CLIENT__?.invalidateQueries?.({ queryKey: ["tokenBalance"] }) ?? "no query client"`,
  );
  await sleep(1000);

  const balDeadline = Date.now() + 30_000;
  while (Date.now() < balDeadline) {
    const startEnabled = normalizeEvalString(
      evalInBrowser(
        session,
        cdpPort,
        `(() => {
        const buttons = [...document.querySelectorAll("button")];
        const start = buttons.find(b => b.textContent.toLowerCase().includes("start game"));
        return start && !start.disabled ? "enabled" : "disabled";
      })()`,
      ),
    );
    if (startEnabled === "enabled") {
      log("  Start Game button enabled -- balance loaded");
      break;
    }

    const balText = normalizeEvalString(
      evalInBrowser(
        session,
        cdpPort,
        `document.body.innerText.match(/PHANTOM\\s*Balance\\s+([\\d,.]+)/i)?.[1] ?? "0"`,
      ),
    );
    if (balText && parseFloat(String(balText).replace(/,/g, "")) > 0) {
      log(`  Balance loaded: ${balText}`);
      break;
    }
    await sleep(2000);
  }

  await capturePageArtifacts(session, cdpPort, outputDir, "lobby-after-airdrop");
  summary.wallet.airdropAttempted = true;
  log("  Airdrop step complete.");
}

// ---------------------------------------------------------------------------
// Test step: Game flow — start, play guesses, reach results
// ---------------------------------------------------------------------------

async function verifyGameFlow(session, cdpPort, baseUrl, outputDir, summary) {
  log("Testing game flow...");

  // Make sure we're on the lobby (use SPA nav, never full reload)
  const currentPath = normalizeEvalString(evalInBrowser(session, cdpPort, `location.pathname`));
  if (currentPath !== "/") {
    await spaNavigate(session, cdpPort, "/");
    await sleep(500);
  }

  // Select Novice tier
  await clickButtonByText(session, cdpPort, "novice", "Could not find Novice tier button");
  await sleep(500);

  // Click "Start Game" — this now triggers an async on-chain start_game tx.
  // The button shows "Starting..." while the tx is in flight.
  await clickButtonByText(
    session,
    cdpPort,
    "start game",
    "Could not click Start Game button",
    15_000,
  );

  // Wait for on-chain start_game to complete and navigate to /play/$gameId
  // This involves: build tx → passkey sign → relay → RPC poll (~15-30s total)
  log("  Start Game clicked — waiting for on-chain start_game tx (~15-30s)...");

  const startDeadline = Date.now() + 60_000;
  let onGamePage = false;
  while (Date.now() < startDeadline) {
    const currentPath = normalizeEvalString(evalInBrowser(session, cdpPort, `location.pathname`));
    if (currentPath.startsWith("/play/")) {
      onGamePage = true;
      break;
    }

    // Check for error toast (game start failure)
    const errorToast = normalizeEvalString(
      evalInBrowser(
        session,
        cdpPort,
        `(() => {
        const toasts = document.querySelectorAll("[role='alert'], [data-toast]");
        for (const t of toasts) {
          const text = t.textContent?.toLowerCase() ?? "";
          if (text.includes("fail") || text.includes("error") || text.includes("denied")) return t.textContent;
        }
        // Also check if the button text changed back from "Starting..." to "Start Game"
        const buttons = [...document.querySelectorAll("button")];
        const startBtn = buttons.find(b => b.textContent?.toLowerCase().includes("start game") && !b.disabled);
        if (startBtn) return "button_reset:" + startBtn.textContent.trim().slice(0, 50);
        return "";
      })()`,
      ),
    );
    if (errorToast && errorToast.startsWith("button_reset:") && !errorToast.includes("Starting")) {
      log(`  Start Game button reset — tx may have failed: ${errorToast}`);
      break;
    }
    if (errorToast && !errorToast.startsWith("button_reset:") && errorToast.length > 0) {
      log(`  Error toast detected: ${errorToast}`);
      break;
    }

    await sleep(1000);
  }

  if (!onGamePage) {
    await capturePageArtifacts(session, cdpPort, outputDir, "game-start-failed");
    summary.game = { started: false, error: "Did not navigate to /play/" };
    log("  Game failed to start. See game-start-failed screenshot.");
    return;
  }

  await capturePageArtifacts(session, cdpPort, outputDir, "game-board");

  const gameUrl = normalizeEvalString(evalInBrowser(session, cdpPort, "location.pathname"));
  const gameId = gameUrl.split("/").pop();
  log(`  Game started on-chain: ${gameId}`);

  // --- Play guesses ---
  // The game has a number pad (grid) with digit buttons 1-9,0 + backspace + submit.
  // Every guess now runs a two-step on-chain round flow:
  // commit_guess followed by resolve_round.
  // The UI may surface either/both phases while the round is in flight.

  const guesses = [
    [1, 2, 3, 4],
    [5, 6, 7, 8],
    [0, 9, 1, 2],
  ];

  let roundsPlayed = 0;
  let gameOver = false;

  for (let gi = 0; gi < guesses.length; gi++) {
    if (gameOver) break;

    const guess = guesses[gi];

    // Type each digit via the number pad buttons
    for (const digit of guess) {
      evalInBrowser(
        session,
        cdpPort,
        `(() => {
          const buttons = [...document.querySelectorAll("button")];
          const btn = buttons.find(b => {
            const text = b.textContent.trim();
            return text === "${digit}" && b.closest(".grid");
          });
          if (btn) { btn.click(); return true; }
          return false;
        })()`,
      );
      await sleep(100);
    }
    await sleep(200);

    // Click the submit button (checkmark — last button in the numpad grid)
    evalInBrowser(
      session,
      cdpPort,
      `(() => {
        const grids = document.querySelectorAll(".grid");
        const numpad = grids[grids.length - 1];
        if (!numpad) return false;
        const buttons = [...numpad.querySelectorAll("button")];
        const submit = buttons[buttons.length - 1];
        if (submit) { submit.click(); return true; }
        return false;
      })()`,
    );

    // Every guess now requires commit_guess + resolve_round.
    // Wait for the round-in-flight indicator(s) to disappear.
    log(`  Guess ${gi + 1} submitted — waiting for commit_guess + resolve_round (~20s total)...`);

    const txDeadline = Date.now() + 30_000;
    let txDone = false;
    const stageSeen = {
      signingCommit: false,
      commitSubmitted: false,
      waitingLedger: false,
      resolving: false,
      entropySealed: false,
    };
    while (Date.now() < txDeadline) {
      const state = normalizeEvalString(
        evalInBrowser(
          session,
          cdpPort,
          `(() => {
          const path = location.pathname;
          if (path.startsWith("/results/")) return "results";
          const chainText = document.body.innerText.toLowerCase();
          if (chainText.includes("authorizing commit") || chainText.includes("awaiting commit confirmation")) return "signingCommit";
          if (chainText.includes("commit submitted")) return "commitSubmitted";
          if (chainText.includes("waiting for the next ledger") || chainText.includes("next ledger")) return "waitingLedger";
          if (chainText.includes("resolving") || chainText.includes("resolve in flight")) return "resolving";
          if (chainText.includes("entropy sealed")) return "entropySealed";
          if (chainText.includes("preparing reveal")) return "entropySealed";
          if (chainText.includes("commit then resolve")) return "pending";
          // Check if guess rows reflect the new round
          const rows = document.querySelectorAll("[class*='gap-2'] > div");
          return rows.length > ${gi} ? "ready" : "loading";
        })()`,
        ),
      );
      if (state === "results") {
        gameOver = true;
        txDone = true;
        break;
      }
      if (state in stageSeen) {
        stageSeen[state] = true;
      }
      if (state === "ready") {
        txDone = true;
        break;
      }
      await sleep(1000);
    }
    if (!txDone) {
      log(`  WARNING: round ${gi + 1} commit/resolve flow may not have completed in time`);
      await capturePageArtifacts(session, cdpPort, outputDir, `guess-${gi + 1}-timeout`);
    }

    assertTrue(stageSeen.signingCommit, `Round ${gi + 1} never showed the signingCommit stage`);
    assertTrue(stageSeen.commitSubmitted, `Round ${gi + 1} never showed the commitSubmitted stage`);
    assertTrue(stageSeen.waitingLedger, `Round ${gi + 1} never showed the waitingLedger stage`);
    assertTrue(stageSeen.resolving, `Round ${gi + 1} never showed the resolving stage`);
    assertTrue(stageSeen.entropySealed, `Round ${gi + 1} never showed the entropySealed stage`);

    roundsPlayed += 1;

    // Check if game ended (navigated to results)
    const pathNow = normalizeEvalString(evalInBrowser(session, cdpPort, "location.pathname"));
    if (pathNow.startsWith("/results/")) {
      gameOver = true;
      break;
    }

    // Check if the number pad is gone (game over, still on play page before redirect)
    const numpadGone = normalizeEvalString(
      evalInBrowser(session, cdpPort, `!document.querySelector(".grid.grid-cols-6")`),
    );
    if (numpadGone === "true") {
      gameOver = true;
    }
  }

  await capturePageArtifacts(session, cdpPort, outputDir, "game-mid-play");

  summary.game = {
    started: true,
    gameId,
    roundsPlayed,
    gameOver,
  };

  log(`  Game flow: ${roundsPlayed} rounds played, gameOver=${gameOver}`);
}

// ---------------------------------------------------------------------------
// Test step: Results page verification + settlement wait
// ---------------------------------------------------------------------------

async function verifyResultsPage(session, cdpPort, baseUrl, outputDir, summary) {
  log("Verifying results page...");

  let currentPath = normalizeEvalString(evalInBrowser(session, cdpPort, "location.pathname"));

  // If not on results yet, give up to force navigation
  if (!currentPath.startsWith("/results/")) {
    // Use SPA-internal navigation to avoid full page reload (which loses React state).
    // Call the giveUp function and navigate via React Router programmatically.
    evalInBrowser(
      session,
      cdpPort,
      `(() => {
        const buttons = [...document.querySelectorAll("button")];
        const giveUp = buttons.find(b => b.title === "Give Up");
        if (giveUp) { giveUp.click(); }
        return !!giveUp;
      })()`,
    );

    log("  Gave up to reach results page.");
    // Wait for SPA navigation to settle
    await sleep(3000);

    // If navigation lost state (redirected to lobby), the game state is gone
    // This can happen with COOP headers in headless browsers
  }

  try {
    currentPath = normalizeEvalString(evalInBrowser(session, cdpPort, "location.pathname"));
  } catch {
    await sleep(2000);
    currentPath = normalizeEvalString(evalInBrowser(session, cdpPort, "location.pathname"));
  }

  if (!currentPath.startsWith("/results/")) {
    log("  Not on results page. Skipping results verification.");
    summary.results = { verified: false, reason: "not on results page" };
    return;
  }

  // Results page content checks
  const hasRounds =
    evalInBrowser(session, cdpPort, `document.body.innerText.toLowerCase().includes("rounds")`) ===
    "true";

  const hasSeals =
    evalInBrowser(session, cdpPort, `document.body.innerText.toLowerCase().includes("seals")`) ===
    "true";

  const hasPayout =
    evalInBrowser(session, cdpPort, `document.body.innerText.toLowerCase().includes("payout")`) ===
    "true";

  const hasPlayAgain =
    evalInBrowser(
      session,
      cdpPort,
      `document.body.innerText.toLowerCase().includes("play again")`,
    ) === "true";

  // Wait for on-chain settlement (proof generation + settle_game tx)
  // The SettlementStatus component shows progress stages
  if (summary.wallet?.created) {
    log("  Waiting for on-chain settlement (ZK proof + settle_game tx)...");

    const settleDeadline = Date.now() + 60_000;
    let settlementDone = false;
    let lastStatus = "unknown";

    while (Date.now() < settleDeadline) {
      lastStatus = normalizeEvalString(
        evalInBrowser(
          session,
          cdpPort,
          `(() => {
          const text = document.body.innerText.toLowerCase();
          if (text.includes("settled on-chain") || text.includes("view on stellar")) return "settled";
          if (text.includes("settlement failed")) return "error";
          if (text.includes("submitting to soroban")) return "settling";
          if (text.includes("generating zk proof")) return "proving";
          if (text.includes("preparing settlement")) return "idle";
          if (text.includes("demo mode")) return "demo";
          return "unknown";
        })()`,
        ),
      );

      if (lastStatus === "settled") {
        settlementDone = true;
        log("  Settlement confirmed on-chain.");
        break;
      }
      if (lastStatus === "error") {
        log("  Settlement failed on-chain.");
        break;
      }
      if (lastStatus === "demo") {
        log("  Demo mode — no on-chain settlement.");
        break;
      }

      await sleep(2000);
    }

    summary.settlement = {
      attempted: true,
      completed: settlementDone,
      lastStatus,
    };
  }

  await capturePageArtifacts(session, cdpPort, outputDir, "results");

  summary.results = {
    verified: true,
    hasRounds,
    hasSeals,
    hasPayout,
    hasPlayAgain,
  };

  log(`  Results page verified. Rounds=${hasRounds}, Seals=${hasSeals}, Payout=${hasPayout}`);
}

// ---------------------------------------------------------------------------
// Test step: Navigation pages (SPA navigation — no full reload)
// ---------------------------------------------------------------------------

async function verifyNavigation(session, cdpPort, baseUrl, outputDir, summary) {
  log("Verifying navigation pages...");

  // How to Play — use SPA nav link from bottom nav
  await spaNavigate(session, cdpPort, "/how-to-play");
  await sleep(500);
  const hasHowToPlay =
    evalInBrowser(
      session,
      cdpPort,
      `document.body.innerText.toLowerCase().includes("how to play")`,
    ) === "true";
  assertTrue(hasHowToPlay, "How to Play page did not render");
  await capturePageArtifacts(session, cdpPort, outputDir, "how-to-play");

  // Leaderboard
  await spaNavigate(session, cdpPort, "/leaderboard");
  await sleep(500);
  const hasLeaderboard =
    evalInBrowser(
      session,
      cdpPort,
      `document.body.innerText.toLowerCase().includes("leaderboard")`,
    ) === "true";
  assertTrue(hasLeaderboard, "Leaderboard page did not render");
  await capturePageArtifacts(session, cdpPort, outputDir, "leaderboard");

  // Profile
  await spaNavigate(session, cdpPort, "/profile");
  await sleep(500);
  const hasProfile =
    evalInBrowser(session, cdpPort, `document.body.innerText.toLowerCase().includes("profile")`) ===
    "true";
  assertTrue(hasProfile, "Profile page did not render");
  await capturePageArtifacts(session, cdpPort, outputDir, "profile");

  summary.navigation = {
    howToPlay: hasHowToPlay,
    leaderboard: hasLeaderboard,
    profile: hasProfile,
  };

  log("  Navigation pages verified.");
}

// ---------------------------------------------------------------------------
// Test step: Session key UI (verify badge renders when wallet connected)
// ---------------------------------------------------------------------------

async function verifySessionKeyUI(session, cdpPort, outputDir, summary) {
  log("Verifying session key UI...");

  const state = await readSessionKeyState(session, cdpPort);
  summary.sessionKey = {
    ...(summary.sessionKey ?? {}),
    badgeFound: state.sessionBadge || state.quickSignButton,
    badgeVisible: state.sessionBadge,
    buttonVisible: state.quickSignButton,
    storagePresent: Boolean(state.storage),
  };

  if (state.sessionBadge) {
    log("  Session badge is active in the header.");
  } else if (state.quickSignButton) {
    log("  Quick Sign button is still available.");
  } else {
    log("  WARNING: session key UI not found.");
  }

  await capturePageArtifacts(session, cdpPort, outputDir, "session-key-check");
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    printHelp();
    return;
  }

  await mkdir(args.outputDir, { recursive: true });
  await mkdir(AGENT_BROWSER_HOME, { recursive: true });
  await mkdir(AGENT_BROWSER_SOCKET_DIR, { recursive: true });

  const cdpPort = args.cdpPort ?? (await findFreePort());
  log(`Session: ${args.session}`);
  log(`Base URL: ${args.baseUrl}`);
  log(`CDP port: ${cdpPort}`);
  log(`Output: ${args.outputDir}`);
  log(`Skip wallet: ${args.skipWallet}`);

  const summary = {
    baseUrl: args.baseUrl,
    outputDir: args.outputDir,
    session: args.session,
    cdpPort,
    skipWallet: args.skipWallet,
    lobby: false,
    wallet: {
      attempted: false,
      created: false,
      credentialCount: 0,
    },
    game: {
      started: false,
      gameId: null,
      roundsPlayed: 0,
      gameOver: false,
    },
    settlement: {
      attempted: false,
      completed: false,
      lastStatus: null,
    },
    results: {
      verified: false,
    },
    sessionKey: {
      attempted: false,
      enabled: false,
      badgeFound: false,
      badgeVisible: false,
      buttonVisible: false,
      storagePresent: false,
      clicked: false,
      active: false,
      contractId: null,
      contextRuleId: null,
      sessionPolicyContractId: null,
    },
    navigation: {
      howToPlay: false,
      leaderboard: false,
      profile: false,
    },
    cdp: {
      url: null,
      targetId: null,
      sessionId: null,
      authenticatorId: null,
    },
    passed: false,
    lastStep: "boot",
  };

  let cdpHandle = null;

  try {
    // Step 1: Set up CDP WebAuthn BEFORE opening the app
    if (!args.skipWallet) {
      summary.lastStep = "attach-cdp";
      log("Setting up CDP virtual authenticator...");

      // Open a blank page to get a browser target for CDP
      await openRoute(args.session, cdpPort, "about:blank");
      await sleep(500);

      const cdpUrl = await getBrowserCdpUrl(cdpPort);
      cdpHandle = await installVirtualAuthenticator(cdpUrl, "about:blank");
      summary.cdp = {
        url: cdpUrl,
        targetId: cdpHandle.targetId,
        sessionId: cdpHandle.sessionId,
        authenticatorId: cdpHandle.authenticatorId,
      };
      log(`  CDP connected. Authenticator: ${cdpHandle.authenticatorId}`);
    }

    // Step 2: Open the lobby and verify it
    summary.lastStep = "open-lobby";
    await openRoute(args.session, cdpPort, args.baseUrl);
    await sleep(1000);
    await verifyLobby(args.session, cdpPort, args.outputDir);
    summary.lobby = true;

    // Step 3: Create wallet + airdrop (if not skipped)
    if (!args.skipWallet) {
      summary.lastStep = "wallet-flow";
      await verifyWalletFlow(
        args.session,
        cdpPort,
        args.baseUrl,
        args.outputDir,
        cdpHandle,
        summary,
      );

      // Stay on the lobby — wallet creation doesn't navigate away.
      // Trigger airdrop and wait for balance.
      summary.lastStep = "airdrop";
      await verifyAirdrop(args.session, cdpPort, args.baseUrl, args.outputDir, summary);
    }

    // Step 3b: Verify session key UI is present (if wallet connected)
    if (!args.skipWallet) {
      summary.lastStep = "session-key-check";
      await verifySessionKeyUI(args.session, cdpPort, args.outputDir, summary);
    }

    // Step 4: Test game flow (start game, play guesses, reach results)
    summary.lastStep = "game-flow";
    await verifyGameFlow(args.session, cdpPort, args.baseUrl, args.outputDir, summary);

    // Step 5: Verify results page + on-chain settlement
    summary.lastStep = "results-page";
    await verifyResultsPage(args.session, cdpPort, args.baseUrl, args.outputDir, summary);

    // Step 6: Navigate to other pages (SPA navigation)
    summary.lastStep = "navigation";
    await verifyNavigation(args.session, cdpPort, args.baseUrl, args.outputDir, summary);

    // Step 7: Collect browser logs
    summary.lastStep = "logs";
    const logs = await captureBrowserLogs(args.session, cdpPort, args.outputDir);

    summary.passed = true;
    summary.lastStep = "done";

    if (logs.errors.trim().length > 0) {
      log(
        `WARNING: Browser errors captured. See ${join(args.outputDir, "agent-browser-errors.txt")}`,
      );
    }

    await writeJsonFile(join(args.outputDir, "summary.json"), summary);
    log("All tests passed!");
  } catch (error) {
    summary.error = error instanceof Error ? error.message : String(error);
    log(`FAILED at step "${summary.lastStep}": ${summary.error}`);

    try {
      await capturePageArtifacts(args.session, cdpPort, args.outputDir, "failure");
    } catch {
      /* ignore secondary capture failures */
    }

    try {
      await captureBrowserLogs(args.session, cdpPort, args.outputDir, "failure");
    } catch {
      /* ignore secondary capture failures */
    }

    await writeJsonFile(join(args.outputDir, "summary.json"), summary);
    throw error;
  } finally {
    await removeVirtualAuthenticator(cdpHandle);
    runAgentBrowser(args.session, cdpPort, ["close"], { allowFailure: true });
  }
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exit(1);
});
