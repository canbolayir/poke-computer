import { startMcpServer, enableLogging, getPermissionMode } from "../mcp/server.js";
import { startTunnel } from "./tunnel.js";
import { startAgentScheduler, stopAgentScheduler } from "../agents/index.js";
import { sendToWebhook } from "./webhook.js";
import { PRODUCT } from "../core/product.js";
import { createLogger } from "../core/log.js";
import { isLoggedIn, login, getToken } from "poke";
import { execFileSync, execSync } from "node:child_process";
import { platform } from "node:os";

const verbose = process.argv.includes("--verbose") || process.argv.includes("-v");
enableLogging(verbose);
const log = createLogger();

function runWindowsProcessQuery() {
  const script = `
Get-CimInstance Win32_Process |
  Where-Object { $_.CommandLine -match 'node' -and $_.CommandLine -match 'poke-computer' } |
  Select-Object -ExpandProperty ProcessId
`;
  const encodedCommand = Buffer.from(script, "utf16le").toString("base64");
  return execFileSync("powershell.exe", [
    "-NoLogo",
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-EncodedCommand",
    encodedCommand,
  ], {
    encoding: "utf-8",
    windowsHide: true,
  }).trim();
}

function findExistingInstancePids() {
  if (platform() === "win32") return runWindowsProcessQuery();
  return execSync("pgrep -f 'node.*poke-computer.*(app\\.js|bin/poke-computer\\.js)'", { encoding: "utf-8" }).trim();
}

function killExistingInstances() {
  const myPid = process.pid;
  const ppid = process.ppid;
  try {
    const out = findExistingInstancePids();
    const pids = out.split("\n").map(Number).filter((p) => p && p !== myPid && p !== ppid);
    for (const pid of pids) {
      try { process.kill(pid, "SIGTERM"); } catch {}
    }
    if (pids.length > 0) log(`killed ${pids.length} existing ${PRODUCT.cli} process(es).`);
  } catch {}
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function ensureAuthenticated() {
  if (!isLoggedIn()) {
    log("signing in to poke...");
    await login();
  }

  const token = getToken();
  if (!token) {
    throw new Error("authentication failed: no token returned by poke sdk.");
  }

  return token;
}

let currentTunnel = null;
let reconnectWatchdog = null;

async function connectWithRetry(mcpUrl, token) {
  let attempt = 0;
  const maxDelay = 60_000;

  while (true) {
    attempt++;
    const delay = Math.min(2000 * Math.pow(2, attempt - 1), maxDelay);

    try {
      log(attempt > 1 ? `reconnecting tunnel (attempt ${attempt})...` : "connecting tunnel to poke...");

      const { tunnel } = await startTunnel({
        mcpUrl,
        onEvent: (type, data) => {
          switch (type) {
            case "connected":
              attempt = 0;
              clearTimeout(reconnectWatchdog);
              reconnectWatchdog = null;
              log(`tunnel connected (${data.connectionId})`);
              log("ready - poke can now use this windows pc.");
              notifyPoke(data.connectionId);
              startAgentScheduler();
              break;
            case "disconnected":
              log("tunnel disconnected.");
              scheduleReconnect(mcpUrl, token);
              break;
            case "error":
              log(`tunnel error: ${data}`);
              break;
            case "tools-synced":
              log(`tools synced: ${data}`);
              break;
            case "oauth-required":
              log(`oauth required: ${data}`);
              break;
          }
        },
      });

      currentTunnel = tunnel;
      return;
    } catch (err) {
      log(`tunnel failed: ${err.message}`);
      log(`retrying in ${Math.round(delay / 1000)}s...`);
      await sleep(delay);
    }
  }
}

function scheduleReconnect(mcpUrl, token) {
  if (reconnectWatchdog) return;

  log("waiting 15s for automatic reconnect...");
  reconnectWatchdog = setTimeout(async () => {
    reconnectWatchdog = null;
    log("no reconnect after 15s - creating a fresh tunnel.");

    if (currentTunnel) {
      try { await currentTunnel.stop(); } catch {}
      currentTunnel = null;
    }

    stopAgentScheduler();
    await connectWithRetry(mcpUrl, token);
  }, 15_000);
}

async function main() {
  killExistingInstances();
  log("poke computer starting...");
  log(`access mode: ${getPermissionMode()}`);

  const token = await ensureAuthenticated();

  const { port } = await startMcpServer();
  log(`mcp server on port ${port}`);

  const mcpUrl = `http://localhost:${port}${PRODUCT.mcpPath}`;

  await connectWithRetry(mcpUrl, token);
}

function buildAccessModeMessage(mode) {
  switch (mode) {
    case "limited":
      return (
        "access mode: limited. " +
        "you can read files, list directories, and run safe read-only commands (ls, cat, grep, curl, jq...). " +
        "you cannot write files, take screenshots, or run other commands."
      );
    default:
      return (
        "access mode: full. " +
        "you can run any shell command, read and write files, list directories, take screenshots, and check system info with this process user's permissions. " +
        "poke computer does not add tool-level approvals or restrictions in full mode. " +
        "on windows, you can also search and launch apps, list processes, list/focus/move/resize/minimize/maximize/close windows, inspect ui automation trees, find/click/type/read ui elements, use the clipboard, press hotkeys, press individual keys, type text, move/click/drag/scroll the mouse, capture the desktop or a window-relative region, and record the desktop/window/region to mp4 when ffmpeg is available. " +
        "for websites, use the browser tools to list detected chromium-family browsers, launch a controlled chrome/edge/brave/chromium/opera/vivaldi/arc/yandex-style profile, navigate, read dom text, click, type, wait, capture screenshots, and inspect downloads. " +
        "if a chromium browser is not auto-detected, use browserpath or poke_computer_browser_path. internet explorer and non-chromium browsers require desktop/uia fallback control instead of dom automation. " +
        "prefer native powershell/file/process actions first; use browser dom tools for websites; use ui automation plus window, clipboard, and hotkey tools for ordinary desktop apps; use desktop_capture_region plus window-relative click/key/type/drag tools for games, launchers, and rendered surfaces where ui automation cannot see controls; use desktop_record_start/status/stop when the user wants a video record of the flow, and use desktop_record_stop with share=true plus shareprovider=cloudflared or file_share_create provider=cloudflared when the user is remote and needs a temporary public view/download link. " +
        "for ui element names, try automationid/classname/controltype first when available; english and localized common labels are matched with accent-insensitive aliases."
      );
  }
}

async function notifyPoke(connectionId) {
  try {
    const mode = getPermissionMode();
    await sendToWebhook(
      `hey! i've connected my computer to you via poke computer (tunnel: ${connectionId}). ` +
      `${buildAccessModeMessage(mode)} ` +
      `just use the tools whenever i ask you to do something on my computer. ` +
      `now reply me with "now i am connected to your computer" but everytime write those replies in most creative fun way.`
    );
    log("connection notification sent to poke.");
  } catch (err) {
    log(`failed to notify poke: ${err.message}`);
  }
}

async function shutdown() {
  log("shutting down...");
  if (reconnectWatchdog) {
    clearTimeout(reconnectWatchdog);
    reconnectWatchdog = null;
  }
  stopAgentScheduler();
  if (currentTunnel) {
    try { await currentTunnel.stop(); } catch {}
    currentTunnel = null;
  }
  process.exit(0);
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

process.on("uncaughtException", (err) => {
  log(`uncaught exception: ${err.message}`);
});

process.on("unhandledRejection", (err) => {
  log(`unhandled rejection: ${err instanceof Error ? err.message : String(err)}`);
});

main();
