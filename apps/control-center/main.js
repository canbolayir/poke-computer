import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, shell, Tray } from "electron";
import { spawn, execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ENV, PRODUCT } from "../../src/core/product.js";
import { appDataDir } from "../../src/core/paths.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "../..");
const rendererRoot = join(__dirname, "renderer");
const userDataDir = appDataDir(app.getPath("appData"));
const settingsPath = join(userDataDir, "control-center-settings.json");
const maxLogLines = 800;
const maxToolActivity = 300;

let mainWindow = null;
let tray = null;
let gateProcess = null;
let gateState = {
  running: false,
  status: "stopped",
  mode: "full",
  pid: null,
  mcpPort: null,
  connectionId: null,
};
let logs = [];

function assetPath(name) {
  return join(repoRoot, "assets", name);
}

function themedLogoPath() {
  return assetPath(nativeTheme.shouldUseDarkColors ? "logo-dark.png" : "logo-light.png");
}

function trayIcon() {
  return nativeImage.createFromPath(themedLogoPath()).resize({ width: 16, height: 16 });
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.setSkipTaskbar(false);
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function hideToTray() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.setSkipTaskbar(true);
  mainWindow.hide();
}

function loadSettings() {
  try {
    return JSON.parse(readFileSync(settingsPath, "utf-8"));
  } catch {
    return {
      theme: "system",
      mode: "full",
      minimizeToTray: true,
    };
  }
}

function saveSettings(settings) {
  mkdirSync(userDataDir, { recursive: true });
  writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
}

let settings = loadSettings();
let toolActivity = [];

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
  process.exit(0);
}

function emit(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function isNoisyLogLine(line) {
  const trimmed = String(line || "").trim();
  return (
    trimmed === "#< CLIXML" ||
    trimmed.startsWith("<Objs Version=") ||
    trimmed.includes("Preparing modules for first use.")
  );
}

function normalizeLogLine(source, line) {
  const text = String(line || "").trim();
  if (source === "bridge") {
    return text.replace(/^\[\d{2}:\d{2}:\d{2}\]\s*/, "");
  }
  return text;
}

function displayText(value) {
  return String(value || "").toLowerCase();
}

function pushToolActivity(tool, detail = "", status = "called") {
  const entry = {
    time: new Date().toISOString(),
    tool: displayText(tool),
    detail: displayText(detail),
    status: displayText(status),
  };
  toolActivity.push(entry);
  if (toolActivity.length > maxToolActivity) toolActivity = toolActivity.slice(-maxToolActivity);
  emit("tools:update", toolActivity);
  return entry;
}

function updateLatestToolActivity(detail, status = null) {
  const latest = toolActivity[toolActivity.length - 1];
  if (!latest) return;

  latest.detail = detail ? displayText(detail) : latest.detail;
  if (status) latest.status = displayText(status);
  emit("tools:update", toolActivity);
}

function parseToolActivity(line) {
  const message = normalizeLogLine("bridge", line);
  const toolMatch = message.match(/^tool:\s+([a-z0-9_]+)/i);
  if (toolMatch) {
    pushToolActivity(toolMatch[1]);
    return;
  }

  const commandMatch = message.match(/^\$\s+(.+)/);
  if (commandMatch) {
    updateLatestToolActivity(commandMatch[1], "called");
    return;
  }

  const fileMatch = message.match(/^(read|write|ls):\s+(.+)/i);
  if (fileMatch) {
    updateLatestToolActivity(`${fileMatch[1]}: ${fileMatch[2]}`, "called");
    return;
  }

  if (/^(error|failed)$/i.test(message)) {
    updateLatestToolActivity(message, "error");
  }
}

function pushLog(source, message) {
  const text = String(message || "").trimEnd();
  if (!text) return;

  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || isNoisyLogLine(line)) continue;
    const normalized = normalizeLogLine(source, line);
    if (source === "bridge") parseToolActivity(line);
    logs.push({
      time: new Date().toISOString(),
      source,
      message: displayText(normalized),
    });
  }

  if (logs.length > maxLogLines) logs = logs.slice(-maxLogLines);
  emit("logs:update", logs);
}

function execFileText(file, args = [], options = {}) {
  return new Promise((resolvePromise) => {
    execFile(file, args, {
      windowsHide: true,
      timeout: options.timeout ?? 15_000,
      maxBuffer: options.maxBuffer ?? 1024 * 1024,
      env: options.env ?? process.env,
    }, (error, stdout, stderr) => {
      resolvePromise({
        ok: !error,
        exitCode: error ? (error.code ?? 1) : 0,
        stdout: String(stdout || "").trim(),
        stderr: String(stderr || "").trim(),
        error: error?.message || null,
      });
    });
  });
}

async function whereFirst(name) {
  const result = await execFileText("where.exe", [name], { timeout: 5000 });
  if (!result.ok || !result.stdout) return null;
  return result.stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean) || null;
}

async function scanWingetPackage(fileName) {
  const script = [
    "$base = Join-Path $env:LOCALAPPDATA 'Microsoft\\WinGet\\Packages'",
    "if (Test-Path $base) {",
    `  Get-ChildItem -LiteralPath $base -Recurse -Filter '${fileName}' -ErrorAction SilentlyContinue |`,
    "    Select-Object -First 1 -ExpandProperty FullName",
    "}",
  ].join("\n");

  const result = await execFileText("powershell.exe", [
    "-NoLogo",
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-Command",
    script,
  ], { timeout: 20_000 });

  return result.ok && result.stdout ? result.stdout.split(/\r?\n/)[0].trim() : null;
}

async function locateExecutable({ envName, binaryName }) {
  const envPath = process.env[envName];
  if (envPath && existsSync(envPath)) {
    return { ok: true, path: envPath, source: envName };
  }

  const pathHit = await whereFirst(binaryName);
  if (pathHit && existsSync(pathHit)) {
    return { ok: true, path: pathHit, source: "path" };
  }

  const wingetHit = await scanWingetPackage(binaryName);
  if (wingetHit && existsSync(wingetHit)) {
    return { ok: true, path: wingetHit, source: "winget package" };
  }

  return { ok: false, path: null, source: null };
}

async function getVersion(tool, pathValue) {
  if (!pathValue) return null;
  const args = tool === "cloudflared" ? ["version"] : ["-version"];
  const result = await execFileText(pathValue, args, { timeout: 8000 });
  if (!result.ok) return null;
  return result.stdout.split(/\r?\n/)[0] || null;
}

async function detectTools() {
  const wingetPath = await whereFirst("winget.exe");
  const ffmpeg = await locateExecutable({ envName: ENV.ffmpegPath, binaryName: "ffmpeg.exe" });
  const cloudflared = await locateExecutable({ envName: ENV.cloudflaredPath, binaryName: "cloudflared.exe" });

  return {
    node: {
      ok: true,
      version: process.version,
      path: process.execPath,
    },
    winget: {
      ok: Boolean(wingetPath),
      path: wingetPath,
    },
    ffmpeg: {
      ...ffmpeg,
      version: await getVersion("ffmpeg", ffmpeg.path),
    },
    cloudflared: {
      ...cloudflared,
      version: await getVersion("cloudflared", cloudflared.path),
    },
  };
}

async function collectStatus() {
  return {
    platform: process.platform,
    repoRoot,
    settings,
    gate: gateState,
    tools: await detectTools(),
    logs,
    toolActivity,
  };
}

function parseGateLog(line) {
  const normalized = normalizeLogLine("bridge", line);
  const lower = normalized.toLowerCase();

  if (lower.includes("signing in to poke")) {
    gateState.status = "auth";
  } else if (lower.includes("mcp server on port")) {
    const match = normalized.match(/mcp server on port\s+(\d+)/i);
    gateState.mcpPort = match ? Number(match[1]) : gateState.mcpPort;
    gateState.status = "starting";
  } else if (lower.includes("connecting tunnel")) {
    gateState.status = "connecting";
  } else if (lower.includes("tunnel connected")) {
    const match = normalized.match(/\(([^)]+)\)/);
    gateState.connectionId = match ? match[1] : gateState.connectionId;
    gateState.status = "connected";
  } else if (lower.includes("ready")) {
    gateState.status = "ready";
  } else if (lower.includes("tunnel disconnected")) {
    gateState.status = "reconnecting";
  } else if (lower.includes("error") || lower.includes("failed")) {
    gateState.status = "error";
  }

  emit("gate:update", gateState);
}

async function startGate(mode = "full") {
  if (gateProcess) {
    return gateState;
  }

  toolActivity = [];
  emit("tools:update", toolActivity);

  const tools = await detectTools();
  const env = {
    ...process.env,
    [ENV.permissionMode]: mode,
  };

  if (tools.ffmpeg.path) env[ENV.ffmpegPath] = tools.ffmpeg.path;
  if (tools.cloudflared.path) env[ENV.cloudflaredPath] = tools.cloudflared.path;

  const binPath = join(repoRoot, "bin", `${PRODUCT.cli}.js`);
  gateProcess = spawn(process.execPath, [binPath, "--mode", mode, "--verbose"], {
    cwd: repoRoot,
    env,
    windowsHide: true,
  });

  gateState = {
    running: true,
    status: "starting",
    mode,
    pid: gateProcess.pid,
    mcpPort: null,
    connectionId: null,
  };

  pushLog("control", `started ${PRODUCT.name} in ${mode} mode (pid ${gateProcess.pid}).`);
  emit("gate:update", gateState);

  gateProcess.stdout.on("data", (data) => {
    const text = data.toString();
    pushLog("bridge", text);
    for (const line of text.split(/\r?\n/)) parseGateLog(line);
  });

  gateProcess.stderr.on("data", (data) => {
    const text = data.toString();
    pushLog("bridge", text);
    gateState.status = "error";
    emit("gate:update", gateState);
  });

  gateProcess.on("exit", (code, signal) => {
    pushLog("control", `${PRODUCT.name} stopped (code ${code ?? "none"}, signal ${signal ?? "none"}).`);
    gateProcess = null;
    gateState = {
      ...gateState,
      running: false,
      status: code === 0 || signal ? "stopped" : "error",
      pid: null,
    };
    emit("gate:update", gateState);
  });

  return gateState;
}

function stopGate() {
  if (!gateProcess) return gateState;
  pushLog("control", `stopping ${PRODUCT.name}.`);
  gateProcess.kill("SIGTERM");
  return gateState;
}

async function persistToolPath(toolName, pathValue) {
  if (!pathValue) return;
  const envName = toolName === "ffmpeg" ? ENV.ffmpegPath : ENV.cloudflaredPath;
  const current = process.env[envName];
  if (current === pathValue) return;

  const result = await execFileText("setx.exe", [envName, pathValue], { timeout: 10_000 });
  if (result.ok) {
    process.env[envName] = pathValue;
    pushLog("setup", `saved ${envName}.`);
  } else {
    pushLog("setup", `could not save ${envName}: ${result.stderr || result.error}`);
  }
}

async function installDependency(name) {
  const packages = {
    ffmpeg: {
      label: "ffmpeg",
      wingetId: "Gyan.FFmpeg.Essentials",
      binaryName: "ffmpeg.exe",
      envName: ENV.ffmpegPath,
    },
    cloudflared: {
      label: "cloudflared",
      wingetId: "Cloudflare.cloudflared",
      binaryName: "cloudflared.exe",
      envName: ENV.cloudflaredPath,
    },
  };

  const target = packages[name];
  if (!target) throw new Error(`unknown dependency: ${name}`);

  const confirm = await dialog.showMessageBox(mainWindow, {
    type: "question",
    buttons: ["install", "cancel"],
    defaultId: 0,
    cancelId: 1,
    title: `install ${target.label}`,
    message: `install ${target.label} with winget?`,
    detail: "this runs winget in the background and may show windows prompts.",
  });

  if (confirm.response !== 0) {
    pushLog("setup", `${target.label} install cancelled.`);
    return collectStatus();
  }

  const wingetPath = await whereFirst("winget.exe");
  if (!wingetPath) throw new Error("winget.exe was not found.");

  pushLog("setup", `installing ${target.label} with winget.`);

  await new Promise((resolvePromise, reject) => {
    const child = spawn(wingetPath, [
      "install",
      "--id",
      target.wingetId,
      "-e",
      "--accept-source-agreements",
      "--accept-package-agreements",
    ], {
      cwd: repoRoot,
      windowsHide: true,
    });

    child.stdout.on("data", (data) => pushLog("installer", data.toString()));
    child.stderr.on("data", (data) => pushLog("installer", data.toString()));
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`${target.label} install failed with exit code ${code}.`));
    });
  });

  const located = await locateExecutable(target);
  if (located.path) await persistToolPath(name, located.path);
  pushLog("setup", `${target.label} is ready.`);
  return collectStatus();
}

function createWindow() {
  Menu.setApplicationMenu(null);

  mainWindow = new BrowserWindow({
    width: 760,
    height: 620,
    minWidth: 640,
    minHeight: 560,
    backgroundColor: "#f7f8fb",
    title: PRODUCT.name,
    icon: themedLogoPath(),
    frame: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);

  mainWindow.loadFile(join(rendererRoot, "index.html"));

  mainWindow.on("close", (event) => {
    if (settings.minimizeToTray && !app.isQuitting) {
      event.preventDefault();
      hideToTray();
    }
  });
}

function createTray() {
  tray = new Tray(trayIcon());
  tray.setToolTip(PRODUCT.name);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `show ${PRODUCT.name}`, click: showMainWindow },
    { label: `start ${PRODUCT.name}`, click: () => startGate(settings.mode) },
    { label: `stop ${PRODUCT.name}`, click: () => stopGate() },
    { type: "separator" },
    {
      label: "quit",
      click: () => {
        app.isQuitting = true;
        stopGate();
        app.quit();
      },
    },
  ]));
  tray.on("double-click", showMainWindow);
}

nativeTheme.on("updated", () => {
  tray?.setImage(trayIcon());
});

app.on("second-instance", showMainWindow);

ipcMain.handle("status:get", () => collectStatus());
ipcMain.handle("settings:update", (_event, patch) => {
  settings = { ...settings, ...patch };
  saveSettings(settings);
  return settings;
});
ipcMain.handle("gate:start", (_event, payload) => startGate(payload?.mode || settings.mode || "full"));
ipcMain.handle("gate:stop", () => stopGate());
ipcMain.handle("dependency:install", (_event, name) => installDependency(name));
ipcMain.handle("external:open", (_event, url) => shell.openExternal(url));
ipcMain.handle("clipboard:write", (_event, text) => clipboard.writeText(String(text || "")));
ipcMain.handle("window:minimize", () => mainWindow?.minimize());
ipcMain.handle("window:close", () => hideToTray());

app.whenReady().then(async () => {
  if (process.platform !== "win32") {
    await dialog.showMessageBox({
      type: "error",
      title: "unsupported platform",
      message: `${PRODUCT.name} windows gui requires windows.`,
    });
    app.quit();
    return;
  }

  createWindow();
  createTray();
  pushLog("control", `${PRODUCT.name} control center started.`);
});

app.on("before-quit", () => {
  app.isQuitting = true;
});

app.on("window-all-closed", () => {
  if (process.platform !== "win32") app.quit();
});
