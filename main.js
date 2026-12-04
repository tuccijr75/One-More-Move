const { app, BrowserWindow, ipcMain, safeStorage, shell, clipboard } = require("electron");
const path = require("path");
const { pathToFileURL } = require("node:url");
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");

const gamePage = path.join(__dirname, "app", "index.html");
const weeklyPath = "/v1/weekly-challenge";
const discordInvite = "https://discord.gg/6VUpJrGMh5";
const discordStatus = "https://discord.com/channels/1465431517420454145/1465651623341723809";
const statusCommand = "/omm-status";

// Fixed, user-initiated destinations only. Renderer cannot supply an external URL.
async function discordAction(action, ...extra) {
  if (extra.length || !["join", "status", "copy"].includes(action)) {
    throw new Error("Unsupported Discord action.");
  }
  if (action === "copy") {
    clipboard.writeText(statusCommand);
  } else {
    await shell.openExternal(action === "join" ? discordInvite : discordStatus);
  }
  return { ok: true };
}
const buildInputs = [
  "index.html", "grid.js", "ai.js", "config.js", "generation.js", "movement.js", "progression.js",
  "state.js", "storage.js", "presentation.js", "game.js", "touch-controls.js", "desktop-weekly.js",
].map(name => "app/" + name).concat("main.js");
let linkedToken;
let activeWeekly;
let buildFingerprint;

function fromGame(handler) {
  return (event, ...args) => {
    const frame = event.senderFrame;
    if (!frame || frame.parent || frame.url !== pathToFileURL(gamePage).href) {
      throw new Error("Weekly Challenge is available only from the game window.");
    }
    return handler(...args);
  };
}

async function weeklyRequest(route, options = {}) {
  const port = Number(process.env.OMM_WEEKLY_TEST_PORT);
  const origin = !app.isPackaged && Number.isInteger(port) && port > 0 && port <= 65535
    ? `http://127.0.0.1:${port}`
    : "https://omm-ch-004.michaelrobertucci.workers.dev";
  const response = await fetch(origin + route, {
    ...options,
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  const body = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, body };
}

function weeklySessionFile() {
  return path.join(app.getPath("userData"), "weekly-session.bin");
}

function canProtectWeeklySession() {
  return safeStorage.isEncryptionAvailable() &&
    (process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text");
}

async function weeklyToken() {
  if (linkedToken) return linkedToken;
  if (!canProtectWeeklySession()) return null;
  try {
    const token = safeStorage.decryptString(await fs.readFile(weeklySessionFile()));
    if (/^[a-f0-9]{64}$/.test(token)) linkedToken = token;
  } catch { /* First link or a session from another Windows profile. */ }
  return linkedToken ?? null;
}

async function loadWeeklyChallenge() {
  const response = await weeklyRequest(weeklyPath);
  if (!response.ok) throw new Error("Weekly Challenge is unavailable.");
  return { ...response.body, linked: Boolean(await weeklyToken()) };
}

async function startWeeklyChallenge() {
  const snapshot = await loadWeeklyChallenge();
  if (!snapshot.challenge) return { message: "There is no active weekly challenge." };
  activeWeekly = { ...snapshot.challenge, runId: randomUUID().replaceAll("-", "") };
  return { challenge: activeWeekly };
}

async function linkWeekly(code) {
  if (typeof code !== "string" || !/^[a-f0-9]{32}$/.test(code)) return { message: "Enter a valid link code." };
  const encrypted = canProtectWeeklySession();
  if (app.isPackaged && !encrypted) return { message: "Secure session storage is unavailable." };
  const response = await weeklyRequest("/v1/weekly-link", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }),
  });
  const { token, message } = response.body;
  if (!response.ok || !/^[a-f0-9]{64}$/.test(token ?? "")) {
    return { message: message ?? "Windows linking is unavailable." };
  }
  if (encrypted) {
    const file = weeklySessionFile();
    const temporaryFile = file + "." + randomUUID();
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(temporaryFile, safeStorage.encryptString(token), { mode: 0o600 });
    try { await fs.rename(temporaryFile, file); }
    finally { await fs.rm(temporaryFile, { force: true }); }
  }
  linkedToken = token;
  return { linked: true };
}

async function weeklyBuild() {
  if (buildFingerprint) return buildFingerprint;
  const hash = createHash("sha256");
  for (const name of buildInputs) {
    hash.update(name + "\0");
    hash.update(await fs.readFile(path.join(__dirname, name)));
    hash.update("\0");
  }
  buildFingerprint = hash.digest("hex");
  return buildFingerprint;
}

async function submitWeekly(proof) {
  if (!activeWeekly || !proof || activeWeekly.runId !== proof.runId || activeWeekly.id !== proof.challenge ||
      activeWeekly.seed !== proof.seed || activeWeekly.difficulty !== proof.difficulty ||
      typeof proof.board !== "string" || !/^[.#EOP]{100}$/.test(proof.board)) {
    return { message: "This result does not belong to the current weekly run." };
  }
  const token = await weeklyToken();
  if (!token) return { needsLink: true };
  const { challenge, runId, seed, difficulty, turns, stage, finish, board } = proof;
  const response = await weeklyRequest("/v1/weekly-submit", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + token },
    body: JSON.stringify({ challenge, runId, seed, difficulty, turns, stage, finish, board,
      defaultTuning: true, version: app.getVersion(), build: await weeklyBuild() }),
  });
  if (response.status === 401) {
    linkedToken = null;
    await fs.rm(weeklySessionFile(), { force: true });
    return { needsLink: true };
  }
  const { receipt, message } = response.body;
  return response.ok && /^[a-f0-9]{32}$/.test(receipt ?? "") ? { receipt } :
    { message: message ?? "Weekly submissions are unavailable." };
}

function createWindow() {
  const win = new BrowserWindow({
    width: 900,
    height: 900,
    resizable: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, "app", "desktop-weekly.js"),
    },
  });

  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", event => event.preventDefault());
  win.loadFile(gamePage);
}

ipcMain.handle("omm:weekly-discord", fromGame(discordAction));
ipcMain.handle("omm:weekly-challenge", fromGame(loadWeeklyChallenge));
ipcMain.handle("omm:weekly-start", fromGame(startWeeklyChallenge));
ipcMain.handle("omm:weekly-link", fromGame(linkWeekly));
ipcMain.handle("omm:weekly-submit", fromGame(submitWeekly));

app.whenReady().then(() => {
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
