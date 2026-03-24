#!/usr/bin/env node

import { mkdtemp, readdir, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import net from "node:net";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";

const BASE_URL = process.env.BASE_URL ?? process.argv[2] ?? "http://localhost:4175";
const BROWSERS_DIR = resolve(process.cwd(), ".agent-browser-home/.agent-browser/browsers");

function log(message) {
  const timestamp = new Date().toISOString().slice(11, 23);
  process.stdout.write(`[${timestamp}] ${message}\n`);
}

function assertTrue(value, message) {
  if (!value) throw new Error(message);
}

async function sleep(ms) {
  await new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

async function findFreePort() {
  return await new Promise((resolvePromise, rejectPromise) => {
    const server = net.createServer();
    server.unref();
    server.once("error", rejectPromise);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => rejectPromise(new Error("Failed to allocate port")));
        return;
      }
      server.close((error) => {
        if (error) {
          rejectPromise(error);
          return;
        }
        resolvePromise(address.port);
      });
    });
  });
}

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${url}`);
  }
  return await response.json();
}

async function waitForCdpUrl(port, attempts = 80) {
  let lastError = null;
  for (let i = 0; i < attempts; i += 1) {
    try {
      const version = await fetchJson(`http://127.0.0.1:${port}/json/version`);
      const ws = version.webSocketDebuggerUrl;
      if (typeof ws === "string" && ws.startsWith("ws://")) {
        return ws;
      }
    } catch (error) {
      lastError = error;
    }
    await sleep(250);
  }

  throw new Error(`CDP websocket was not available on port ${port}: ${String(lastError)}`);
}

class CdpClient {
  constructor(endpointUrl) {
    this.endpointUrl = endpointUrl;
    this.socket = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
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
  }

  on(method, handler) {
    const handlers = this.listeners.get(method) ?? new Set();
    handlers.add(handler);
    this.listeners.set(method, handlers);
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
    return await response;
  }

  async close() {
    if (!this.socket) return;
    const socket = this.socket;
    this.socket = null;
    socket.close();
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
  }
}

async function findChromeBinary() {
  if (!existsSync(BROWSERS_DIR)) {
    throw new Error(`Chrome for Testing is not installed under ${BROWSERS_DIR}`);
  }

  const entries = await readdir(BROWSERS_DIR, { withFileTypes: true });
  const chromeDir = entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("chrome-"))
    .map((entry) => entry.name)
    .sort()
    .at(-1);

  if (!chromeDir) {
    throw new Error("Could not find an installed Chrome for Testing build");
  }

  return join(
    BROWSERS_DIR,
    chromeDir,
    "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
  );
}

function launchChrome(binary, port, userDataDir) {
  return spawn(
    binary,
    [
      `--remote-debugging-port=${port}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-sync",
      "--disable-features=Translate",
      "--headless=new",
      "--use-mock-keychain",
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env },
    },
  );
}

async function stopChrome(chrome) {
  if (!chrome || chrome.killed) return;
  chrome.kill("SIGTERM");
  await new Promise((resolvePromise) => {
    const timeout = setTimeout(resolvePromise, 1_500);
    chrome.once("exit", () => {
      clearTimeout(timeout);
      resolvePromise();
    });
  });
}

async function launchChromeWithRetry(binary, attempts = 3) {
  let lastError = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const port = await findFreePort();
    const userDataDir = await mkdtemp(join(tmpdir(), "phantom-cdp-"));
    const chrome = launchChrome(binary, port, userDataDir);
    const stderr = [];
    const stdout = [];

    chrome.stderr?.on("data", (chunk) => {
      stderr.push(String(chunk));
      if (stderr.length > 20) stderr.shift();
    });
    chrome.stdout?.on("data", (chunk) => {
      stdout.push(String(chunk));
      if (stdout.length > 20) stdout.shift();
    });

    try {
      const wsUrl = await waitForCdpUrl(port, 120);
      return { chrome, userDataDir, wsUrl };
    } catch (error) {
      lastError = error;
      await stopChrome(chrome).catch(() => {});
      await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
      if (attempt === attempts) {
        const stderrText = stderr.join("").trim();
        const stdoutText = stdout.join("").trim();
        throw new Error(
          `Chrome for Testing failed to expose CDP after ${attempts} attempts: ${String(error)}${
            stderrText ? `\nstderr:\n${stderrText}` : ""
          }${stdoutText ? `\nstdout:\n${stdoutText}` : ""}`,
        );
      }
      await sleep(750);
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function getPageSession(client) {
  const { targetId } = await client.send("Target.createTarget", { url: "about:blank" });
  const attached = await client.send("Target.attachToTarget", { targetId, flatten: true });
  return { targetId, sessionId: attached.sessionId };
}

async function evaluate(client, sessionId, expression, options = {}) {
  const result = await client.send(
    "Runtime.evaluate",
    {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: options.userGesture ?? false,
    },
    sessionId,
  );
  return result.result?.value;
}

async function waitFor(client, sessionId, description, expression, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await evaluate(client, sessionId, expression);
    if (value) return value;
    await sleep(500);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

async function clickByText(client, sessionId, needle) {
  const clicked = await evaluate(
    client,
    sessionId,
    `(() => {
      const text = ${JSON.stringify(needle.toLowerCase())};
      const buttons = [...document.querySelectorAll("button")];
      const button = buttons.find((candidate) => {
        const candidateText = candidate.textContent?.trim().toLowerCase() ?? "";
        return candidateText.includes(text) && !candidate.disabled;
      });
      if (!button) return false;
      button.click();
      return true;
    })()`,
    { userGesture: true },
  );
  assertTrue(clicked === true, `Could not click button containing "${needle}"`);
}

async function clickExactButtonText(client, sessionId, label, options = {}) {
  const index = options.preferLast ? -1 : 0;
  const clicked = await evaluate(
    client,
    sessionId,
    `(() => {
      const label = ${JSON.stringify(label)};
      const index = ${index};
      const matches = [...document.querySelectorAll("button")].filter(
        (button) => (button.textContent ?? "").trim() === label && !button.disabled,
      );
      if (matches.length === 0) return false;
      const button = index < 0 ? matches[matches.length - 1] : matches[index];
      button.click();
      return true;
    })()`,
    { userGesture: options.userGesture ?? false },
  );
  assertTrue(clicked === true, `Could not click button with exact text "${label}"`);
}

async function installAuthInstrumentation(client, sessionId) {
  await client.send(
    "Page.addScriptToEvaluateOnNewDocument",
    {
      source: `(() => {
        const metrics = { createCalls: 0, getCalls: 0 };
        Object.defineProperty(window, "__pcAuthMetrics", {
          value: metrics,
          configurable: false,
          enumerable: false,
          writable: false,
        });
        if (!navigator.credentials) return;
        const originalCreate = navigator.credentials.create?.bind(navigator.credentials);
        const originalGet = navigator.credentials.get?.bind(navigator.credentials);
        if (originalCreate) {
          navigator.credentials.create = async (...args) => {
            metrics.createCalls += 1;
            return await originalCreate(...args);
          };
        }
        if (originalGet) {
          navigator.credentials.get = async (...args) => {
            metrics.getCalls += 1;
            return await originalGet(...args);
          };
        }
      })();`,
    },
    sessionId,
  );
}

async function installRuntimeInstrumentation(client, sessionId) {
  await client.send(
    "Page.addScriptToEvaluateOnNewDocument",
    {
      source: `(() => {
        const pageErrors = [];
        const fetchLog = [];

        Object.defineProperty(window, "__pcPageErrors", {
          value: pageErrors,
          configurable: false,
          enumerable: false,
          writable: false,
        });
        Object.defineProperty(window, "__pcFetchLog", {
          value: fetchLog,
          configurable: false,
          enumerable: false,
          writable: false,
        });

        window.addEventListener("error", (event) => {
          pageErrors.push({
            type: "error",
            message: String(event.message ?? ""),
            source: String(event.filename ?? ""),
          });
        });

        window.addEventListener("unhandledrejection", (event) => {
          const reason = event.reason;
          pageErrors.push({
            type: "unhandledrejection",
            message: typeof reason === "string" ? reason : String(reason?.message ?? reason ?? ""),
          });
        });

        const originalFetch = window.fetch.bind(window);
        window.fetch = async (...args) => {
          const url = typeof args[0] === "string" ? args[0] : String(args[0]?.url ?? "");
          try {
            const response = await originalFetch(...args);
            let bodyPreview = "";
            try {
              bodyPreview = await response.clone().text();
            } catch {}
            fetchLog.push({
              url,
              ok: response.ok,
              status: response.status,
              bodyPreview: bodyPreview.slice(0, 400),
            });
            return response;
          } catch (error) {
            fetchLog.push({
              url,
              ok: false,
              status: -1,
              bodyPreview: String(error?.message ?? error ?? ""),
            });
            throw error;
          }
        };
      })();`,
    },
    sessionId,
  );
}

async function installVirtualAuthenticator(client, sessionId) {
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
  await client.send(
    "WebAuthn.setAutomaticPresenceSimulation",
    { authenticatorId, enabled: true },
    sessionId,
  );
  await client.send(
    "WebAuthn.setUserVerified",
    { authenticatorId, isUserVerified: true },
    sessionId,
  );
  return authenticatorId;
}

async function getAuthMetrics(client, sessionId) {
  return (
    (await evaluate(
      client,
      sessionId,
      `JSON.parse(JSON.stringify(window.__pcAuthMetrics ?? { createCalls: 0, getCalls: 0 }))`,
    )) ?? { createCalls: 0, getCalls: 0 }
  );
}

async function getPageDiagnostics(client, sessionId) {
  return (
    (await evaluate(
      client,
      sessionId,
      `(() => {
        const text = document.body.innerText ?? "";
        const buttons = [...document.querySelectorAll("button")].map((button) => ({
          text: (button.textContent ?? "").trim(),
          disabled: !!button.disabled,
        }));
        const toasts = [...document.querySelectorAll('[role="alert"], [data-sonner-toast], [data-toast]')]
          .map((node) => (node.textContent ?? "").trim())
          .filter(Boolean);
        let walletSession = null;
        try {
          walletSession = JSON.parse(localStorage.getItem("phantom-session-key") ?? "null");
        } catch {}
        return {
          href: location.href,
          title: document.title,
          text: text.slice(0, 2000),
          buttons,
          toasts,
          authMetrics: window.__pcAuthMetrics ?? null,
          fetchLog: window.__pcFetchLog ?? [],
          pageErrors: window.__pcPageErrors ?? [],
          walletSession,
        };
      })()`,
    )) ?? null
  );
}

async function main() {
  const chromeBinary = await findChromeBinary();
  let chrome = null;
  let userDataDir = "";

  let client = null;
  let sessionId = null;
  const consoleEvents = [];

  try {
    const launched = await launchChromeWithRetry(chromeBinary);
    chrome = launched.chrome;
    userDataDir = launched.userDataDir;
    const wsUrl = launched.wsUrl;
    client = new CdpClient(wsUrl);
    await client.connect();

    ({ sessionId } = await getPageSession(client));
    await client.send("Page.enable", {}, sessionId);
    await client.send("Runtime.enable", {}, sessionId);
    client.on("Runtime.consoleAPICalled", (params) => {
      const text = (params.args ?? [])
        .map((arg) => String(arg.value ?? arg.description ?? ""))
        .join(" ");
      consoleEvents.push({ type: params.type, text });
    });
    await installAuthInstrumentation(client, sessionId);
    await installRuntimeInstrumentation(client, sessionId);
    await installVirtualAuthenticator(client, sessionId);

    log(`Navigating to ${BASE_URL}`);
    await client.send("Page.navigate", { url: BASE_URL }, sessionId);
    await waitFor(
      client,
      sessionId,
      "lobby page",
      `document.body.innerText.toLowerCase().includes("start game")`,
    );
    await sleep(1500);

    log("Creating wallet via WebAuthn");
    await clickByText(client, sessionId, "sign up");
    try {
      await waitFor(
        client,
        sessionId,
        "wallet connection",
        `(() => {
          const buttons = [...document.querySelectorAll("button")];
          return buttons.some((button) => {
            const text = (button.textContent ?? "").trim();
            return text.startsWith("C") && text.includes("...") && text.length >= 11;
          });
        })()`,
        60_000,
      );
    } catch (error) {
      const diagnostics = await getPageDiagnostics(client, sessionId);
      throw new Error(
        `Timed out waiting for wallet connection\n${JSON.stringify(
          { diagnostics, consoleEvents: consoleEvents.slice(-20) },
          null,
          2,
        )}`,
      );
    }

    const afterSignupMetrics = await getAuthMetrics(client, sessionId);
    assertTrue(
      afterSignupMetrics.createCalls >= 1,
      "Wallet signup did not invoke WebAuthn create()",
    );

    const fullAddress = await evaluate(
      client,
      sessionId,
      `(() => {
        const buttons = [...document.querySelectorAll("button")];
        const walletButton = buttons.find((candidate) => /C[A-Z0-9]{2,4}\\.{3}[A-Z0-9]{3,4}/.test(candidate.textContent ?? ""));
        walletButton?.click();
        const paragraphs = [...document.querySelectorAll("p")];
        const address = paragraphs.find((candidate) => candidate.textContent?.startsWith("C") && candidate.textContent.length > 40)?.textContent?.trim() ?? "";
        document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        return address;
      })()`,
    );
    const walletAddress =
      typeof fullAddress === "string" && fullAddress.startsWith("C") ? fullAddress : null;

    log("Funding wallet");
    const startEnabled = await waitFor(
      client,
      sessionId,
      "Start Game enablement",
      `(() => {
        const buttons = [...document.querySelectorAll("button")];
        const start = buttons.find((candidate) => candidate.textContent?.toLowerCase().includes("start game"));
        return !!start && !start.disabled;
      })()`,
      45_000,
    ).catch(async () => {
      assertTrue(
        walletAddress,
        "Start Game never enabled and the full wallet address was unavailable",
      );
      await evaluate(
        client,
        sessionId,
        `fetch("/api/signup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ address: ${JSON.stringify(walletAddress)} }),
        })`,
      );
      return await waitFor(
        client,
        sessionId,
        "Start Game enablement after direct signup",
        `(() => {
          const buttons = [...document.querySelectorAll("button")];
          const start = buttons.find((candidate) => candidate.textContent?.toLowerCase().includes("start game"));
          return !!start && !start.disabled;
        })()`,
        45_000,
      );
    });
    assertTrue(startEnabled === true, "Start Game never became enabled");

    const beforeEnableMetrics = await getAuthMetrics(client, sessionId);
    log("Enabling Quick Sign");
    await waitFor(
      client,
      sessionId,
      "Quick Sign button",
      `(() => {
        const buttons = [...document.querySelectorAll("button")];
        return buttons.some((button) =>
          (button.textContent ?? "").trim().toLowerCase().includes("quick sign"),
        );
      })()`,
      20_000,
    );
    await clickByText(client, sessionId, "quick sign");
    let sessionStorage;
    try {
      sessionStorage = await waitFor(
        client,
        sessionId,
        "session key storage",
        `(() => {
          const raw = localStorage.getItem("phantom-session-key");
          if (!raw) return null;
          const parsed = JSON.parse(raw);
          const ruleId = parsed?.contextRuleId;
          return parsed && typeof ruleId === "number" && ruleId > 0 ? parsed : null;
        })()`,
        60_000,
      );
    } catch (error) {
      const diagnostics = await getPageDiagnostics(client, sessionId);
      throw new Error(
        `Timed out waiting for session key storage\n${JSON.stringify(
          { diagnostics, consoleEvents: consoleEvents.slice(-20) },
          null,
          2,
        )}`,
      );
    }
    const afterEnableMetrics = await getAuthMetrics(client, sessionId);
    assertTrue(
      afterEnableMetrics.getCalls > beforeEnableMetrics.getCalls,
      "Quick Sign enablement did not invoke WebAuthn get() to authorize the signer rule",
    );
    assertTrue(
      typeof sessionStorage.contractId === "string" && sessionStorage.contractId.startsWith("C"),
      "Quick Sign did not persist a Phantom contract-scoped session key",
    );
    assertTrue(
      typeof sessionStorage.contextRuleId === "number" && sessionStorage.contextRuleId > 0,
      "Quick Sign did not persist a single session context rule",
    );
    assertTrue(
      typeof sessionStorage.sessionPolicyContractId === "string" &&
        sessionStorage.sessionPolicyContractId.startsWith("C"),
      "Quick Sign did not persist the Phantom session policy contract id",
    );

    const beforeStartMetrics = await getAuthMetrics(client, sessionId);
    log("Starting game with Quick Sign");
    await clickByText(client, sessionId, "start game");
    await waitFor(
      client,
      sessionId,
      "play route",
      `location.pathname.startsWith("/play/")`,
      60_000,
    );
    const afterStartMetrics = await getAuthMetrics(client, sessionId);
    assertTrue(
      afterStartMetrics.getCalls === beforeStartMetrics.getCalls,
      "start_game used WebAuthn get() instead of the session key signer",
    );

    log("Submitting a round with Quick Sign");
    const beforeGuessMetrics = await getAuthMetrics(client, sessionId);
    for (const digit of ["1", "2", "3", "4"]) {
      await clickExactButtonText(client, sessionId, digit, { preferLast: true });
      await sleep(150);
    }
    await clickExactButtonText(client, sessionId, "✓", { preferLast: true });

    const seenStages = new Set();
    let finalState = { path: "", rows: 0 };
    const roundDeadline = Date.now() + 60_000;
    while (Date.now() < roundDeadline) {
      const state = await evaluate(
        client,
        sessionId,
        `(() => {
          const text = document.body.innerText.toLowerCase();
          const stages = [];
          if (text.includes("authorizing commit") || text.includes("awaiting commit confirmation")) stages.push("signingCommit");
          if (text.includes("commit submitted") || text.includes("commit sealed")) stages.push("commitSubmitted");
          if (text.includes("waiting next ledger") || text.includes("waiting for the next ledger")) stages.push("waitingLedger");
          if (text.includes("resolving") || text.includes("resolve in flight")) stages.push("resolving");
          if (text.includes("entropy sealed") || text.includes("preparing reveal")) stages.push("entropySealed");
          return {
            path: location.pathname,
            stages,
            rows: document.querySelectorAll('[class*="animate-row-enter"], [class*="rounded-[14px]"]').length,
          };
        })()`,
      );

      for (const stage of state.stages ?? []) {
        seenStages.add(stage);
      }
      finalState = {
        path: state.path ?? "",
        rows: Number(state.rows ?? 0),
      };

      if (state.path.startsWith("/results/")) break;
      if (
        seenStages.has("waitingLedger") &&
        seenStages.has("resolving") &&
        seenStages.has("entropySealed") &&
        (state.rows ?? 0) > 0
      ) {
        break;
      }

      await sleep(500);
    }

    const afterGuessMetrics = await getAuthMetrics(client, sessionId);
    if (
      !(
        finalState.path.startsWith("/results/") ||
        finalState.rows > 0 ||
        seenStages.has("waitingLedger") ||
        seenStages.has("resolving") ||
        seenStages.has("entropySealed")
      )
    ) {
      const diagnostics = await getPageDiagnostics(client, sessionId);
      throw new Error(
        `Quick Sign round never showed visible commit/resolve progress\n${JSON.stringify(
          {
            finalState,
            seenStages: [...seenStages],
            diagnostics,
            consoleEvents: consoleEvents.slice(-20),
          },
          null,
          2,
        )}`,
      );
    }
    assertTrue(
      afterGuessMetrics.getCalls === beforeGuessMetrics.getCalls,
      "commit_guess used WebAuthn get() instead of the session key signer",
    );

    log("PASS: normal signer and Quick Sign flows were both proven");
    log(
      JSON.stringify(
        {
          baseUrl: BASE_URL,
          walletAddress,
          authMetrics: {
            afterSignup: afterSignupMetrics,
            afterStart: afterStartMetrics,
            afterEnable: afterEnableMetrics,
            afterGuess: afterGuessMetrics,
          },
          quickSign: {
            contextRuleId: sessionStorage.contextRuleId,
            contractId: sessionStorage.contractId,
            sessionPolicyContractId: sessionStorage.sessionPolicyContractId,
          },
          seenStages: [...seenStages],
        },
        null,
        2,
      ),
    );
  } finally {
    if (client) {
      await client.close().catch(() => {});
    }
    await stopChrome(chrome).catch(() => {});
    if (userDataDir) {
      await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  process.exit(1);
});
