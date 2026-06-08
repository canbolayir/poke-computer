import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir, platform, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ENV } from "../core/product.js";

const POWERSHELL_TIMEOUT = 15_000;
const MAX_ENCODED_COMMAND_LENGTH = 7000;
const recordings = new Map();

function ensureWindows() {
  if (platform() !== "win32") {
    throw new Error(`Desktop control tools are currently implemented for Windows only (current platform: ${platform()}).`);
  }
}

function quotePowerShellString(value) {
  return `'${String(value ?? "").replace(/'/g, "''")}'`;
}

function expandHomePath(pathValue) {
  if (typeof pathValue !== "string" || pathValue.trim().length === 0) return null;
  return pathValue.replace(/^~(?=$|[\\/])/, homedir());
}

function resolveUserPath(pathValue) {
  return resolve(expandHomePath(pathValue) || pathValue);
}

function defaultImagePath(prefix) {
  return join(tmpdir(), `poke-computer-${prefix}-${Date.now()}.png`);
}

function defaultRecordingPath() {
  return join(tmpdir(), `poke-computer-recording-${Date.now()}.mp4`);
}

function buildPowerShellEncodedCommand(script) {
  return Buffer.from(script, "utf16le").toString("base64");
}

async function buildPowerShellInvocation(script) {
  const encodedCommand = buildPowerShellEncodedCommand(script);
  if (encodedCommand.length <= MAX_ENCODED_COMMAND_LENGTH) {
    return {
      args: [
        "-NoLogo",
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        encodedCommand,
      ],
      cleanup: async () => {},
    };
  }

  const dir = await mkdtemp(join(tmpdir(), "poke-computer-ps-"));
  const scriptPath = join(dir, "script.ps1");
  await writeFile(scriptPath, `\uFEFF${script}`, "utf8");

  return {
    args: [
      "-NoLogo",
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      scriptPath,
    ],
    cleanup: async () => {
      await rm(dir, { recursive: true, force: true });
    },
  };
}

async function runPowerShell(script, { timeout = POWERSHELL_TIMEOUT } = {}) {
  ensureWindows();

  const executable = process.env[ENV.powershellPath] || "powershell.exe";
  const invocation = await buildPowerShellInvocation(script);

  return new Promise((resolve, reject) => {
    execFile(executable, invocation.args, {
      timeout,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    }, async (error, stdout, stderr) => {
      await invocation.cleanup();

      if (error) {
        reject(new Error(String(stderr || stdout || error.message).trim() || "PowerShell command failed."));
        return;
      }

      resolve({
        stdout: String(stdout || ""),
        stderr: String(stderr || ""),
      });
    });
  });
}

async function runPowerShellJson(script, options) {
  const result = await runPowerShell(script, options);
  const text = result.stdout.trim();
  if (!text) return null;
  return JSON.parse(text);
}

function execFilePromise(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, {
      windowsHide: true,
      timeout: 10_000,
      ...options,
    }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(String(stderr || stdout || error.message).trim() || `${file} failed.`));
        return;
      }
      resolve({ stdout: String(stdout || ""), stderr: String(stderr || "") });
    });
  });
}

async function findFfmpegExecutable() {
  const candidates = [
    process.env[ENV.ffmpegPath],
    "ffmpeg",
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      await execFilePromise(candidate, ["-version"], { timeout: 5000 });
      return candidate;
    } catch {}
  }

  throw new Error("ffmpeg was not found. Install ffmpeg and add it to PATH, or set POKE_COMPUTER_FFMPEG_PATH to ffmpeg.exe.");
}

function waitForExit(child, timeoutMs = 5000) {
  if (child.exitCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve(null);
    }, timeoutMs);

    function onExit(code, signal) {
      cleanup();
      resolve({ code, signal });
    }

    function cleanup() {
      clearTimeout(timer);
      child.off("exit", onExit);
    }

    child.once("exit", onExit);
  });
}

async function fileSizeOrNull(pathValue) {
  try {
    return (await stat(pathValue)).size;
  } catch {
    return null;
  }
}

const WINDOW_API = `
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class PokeGateWin32 {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern bool IsWindowVisible(IntPtr hWnd);

  [DllImport("user32.dll", SetLastError=true)]
  public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

  [DllImport("user32.dll", SetLastError=true)]
  public static extern int GetWindowTextLength(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();

  [DllImport("user32.dll")]
  public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);

  [DllImport("user32.dll")]
  public static extern bool SetForegroundWindow(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern bool BringWindowToTop(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

  [DllImport("user32.dll")]
  public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);

  [DllImport("user32.dll")]
  public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern bool IsIconic(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern bool IsZoomed(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern bool SetCursorPos(int X, int Y);

  [DllImport("user32.dll")]
  public static extern bool GetCursorPos(out POINT lpPoint);

  [DllImport("user32.dll")]
  public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo);

  [DllImport("user32.dll")]
  public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT {
    public int Left;
    public int Top;
    public int Right;
    public int Bottom;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct POINT {
    public int X;
    public int Y;
  }
}
"@

function Get-PokeWindowSummary([IntPtr]$hWnd, [Int64]$foreground) {
  if ($hWnd -eq [IntPtr]::Zero) { return $null }

  $length = [PokeGateWin32]::GetWindowTextLength($hWnd)
  $builder = New-Object System.Text.StringBuilder ([Math]::Max($length + 1, 1))
  if ($length -gt 0) {
    [void][PokeGateWin32]::GetWindowText($hWnd, $builder, $builder.Capacity)
  }
  $title = $builder.ToString()

  [uint32]$processId = 0
  [void][PokeGateWin32]::GetWindowThreadProcessId($hWnd, [ref]$processId)
  $processName = $null
  try { $processName = (Get-Process -Id $processId -ErrorAction Stop).ProcessName } catch {}

  $rect = New-Object PokeGateWin32+RECT
  [void][PokeGateWin32]::GetWindowRect($hWnd, [ref]$rect)

  $state = "normal"
  if ([PokeGateWin32]::IsIconic($hWnd)) {
    $state = "minimized"
  } elseif ([PokeGateWin32]::IsZoomed($hWnd)) {
    $state = "maximized"
  }

  return [pscustomobject]@{
    handle = $hWnd.ToInt64().ToString()
    pid = [int]$processId
    processName = $processName
    title = $title
    state = $state
    isForeground = ($hWnd.ToInt64() -eq $foreground)
    bounds = [pscustomobject]@{
      x = $rect.Left
      y = $rect.Top
      width = $rect.Right - $rect.Left
      height = $rect.Bottom - $rect.Top
    }
  }
}

function Find-PokeWindow($criteria, [bool]$defaultToForeground) {
  $targetHandle = [string]$criteria.handle
  $targetPid = [int]$criteria.pid
  $targetTitle = [string]$criteria.title
  $targetProcessName = [string]$criteria.processName

  if ($targetHandle) {
    return [IntPtr]([Int64]$targetHandle)
  }

  if (-not $targetPid -and -not $targetTitle -and -not $targetProcessName) {
    if ($defaultToForeground) { return [PokeGateWin32]::GetForegroundWindow() }
    return [IntPtr]::Zero
  }

  $script:pokeWindowMatch = [IntPtr]::Zero

  [PokeGateWin32]::EnumWindows({
    param([IntPtr]$hWnd, [IntPtr]$lParam)

    if ($script:pokeWindowMatch -ne [IntPtr]::Zero) { return $false }
    if (-not [PokeGateWin32]::IsWindowVisible($hWnd)) { return $true }

    $summary = Get-PokeWindowSummary $hWnd 0
    if ($null -eq $summary) { return $true }

    $ok = $true
    if ($targetPid -and [int]$summary.pid -ne $targetPid) { $ok = $false }
    if ($targetTitle -and $summary.title -notlike "*$targetTitle*") { $ok = $false }
    if ($targetProcessName -and (-not $summary.processName -or $summary.processName -ine $targetProcessName)) { $ok = $false }

    if ($ok) {
      $script:pokeWindowMatch = $hWnd
      return $false
    }

    return $true
  }, [IntPtr]::Zero) | Out-Null

  return $script:pokeWindowMatch
}

function Get-PokeCursorPosition {
  $point = New-Object PokeGateWin32+POINT
  [void][PokeGateWin32]::GetCursorPos([ref]$point)
  return [pscustomobject]@{
    x = $point.X
    y = $point.Y
  }
}
`;

const KEYBOARD_MAP = {
  backspace: 0x08,
  tab: 0x09,
  enter: 0x0D,
  return: 0x0D,
  shift: 0x10,
  ctrl: 0x11,
  control: 0x11,
  alt: 0x12,
  pause: 0x13,
  capslock: 0x14,
  escape: 0x1B,
  esc: 0x1B,
  space: 0x20,
  pageup: 0x21,
  pagedown: 0x22,
  end: 0x23,
  home: 0x24,
  left: 0x25,
  up: 0x26,
  right: 0x27,
  down: 0x28,
  printscreen: 0x2C,
  insert: 0x2D,
  delete: 0x2E,
  del: 0x2E,
  meta: 0x5B,
  win: 0x5B,
  windows: 0x5B,
  command: 0x5B,
};

for (let i = 0; i <= 9; i++) KEYBOARD_MAP[String(i)] = 0x30 + i;
for (let i = 0; i < 26; i++) KEYBOARD_MAP[String.fromCharCode(97 + i)] = 0x41 + i;
for (let i = 1; i <= 24; i++) KEYBOARD_MAP[`f${i}`] = 0x70 + i - 1;

function normalizeKeyName(key) {
  return String(key || "").trim().toLowerCase().replace(/[\s_-]/g, "");
}

function virtualKeyFor(key) {
  const normalized = normalizeKeyName(key);
  const value = KEYBOARD_MAP[normalized];
  if (typeof value !== "number") {
    throw new Error(`Unsupported key: ${key}`);
  }
  return value;
}

function buildKeyArray(keys) {
  const list = Array.isArray(keys) ? keys : [keys];
  if (list.length === 0) throw new Error("At least one key is required.");
  return list.map(virtualKeyFor);
}

function buildWindowCriteria({ handle, pid, title, processName, targetHandle, targetPid, targetTitle, targetProcessName } = {}) {
  return {
    handle: handle || targetHandle,
    pid: pid ?? targetPid ?? 0,
    title: title || targetTitle,
    processName: processName || targetProcessName,
  };
}

function windowCriteriaToPowerShell(criteria) {
  return quotePowerShellString(JSON.stringify(criteria));
}

function psNumberOrNull(value) {
  return Number.isFinite(Number(value)) ? String(Math.round(Number(value))) : "$null";
}

export async function listWindows() {
  const script = `
${WINDOW_API}
$foreground = [PokeGateWin32]::GetForegroundWindow().ToInt64()
$windows = New-Object System.Collections.Generic.List[object]

[PokeGateWin32]::EnumWindows({
  param([IntPtr]$hWnd, [IntPtr]$lParam)

  if (-not [PokeGateWin32]::IsWindowVisible($hWnd)) { return $true }

  $length = [PokeGateWin32]::GetWindowTextLength($hWnd)
  if ($length -le 0) { return $true }

  $builder = New-Object System.Text.StringBuilder ($length + 1)
  [void][PokeGateWin32]::GetWindowText($hWnd, $builder, $builder.Capacity)
  $title = $builder.ToString()
  if ([string]::IsNullOrWhiteSpace($title)) { return $true }

  $windows.Add((Get-PokeWindowSummary $hWnd $foreground)) | Out-Null

  return $true
}, [IntPtr]::Zero) | Out-Null

$windows | ConvertTo-Json -Depth 5
`;

  const windows = await runPowerShellJson(script);
  if (!windows) return [];
  return Array.isArray(windows) ? windows : [windows];
}

export async function activeWindow() {
  const script = `
${WINDOW_API}
$foreground = [PokeGateWin32]::GetForegroundWindow()
$summary = Get-PokeWindowSummary $foreground $foreground.ToInt64()
$cursor = Get-PokeCursorPosition
[pscustomobject]@{
  window = $summary
  cursor = $cursor
} | ConvertTo-Json -Depth 6
`;

  return runPowerShellJson(script);
}

export async function focusWindow({ handle, pid, title, processName } = {}) {
  if (!handle && !pid && !title && !processName) {
    throw new Error("Provide one of: handle, pid, title, or processName.");
  }

  const script = `
${WINDOW_API}
$targetHandle = ${quotePowerShellString(handle)}
$targetPid = ${pid ? Number(pid) : 0}
$targetTitle = ${quotePowerShellString(title)}
$targetProcessName = ${quotePowerShellString(processName)}
$script:match = [IntPtr]::Zero
$script:matchTitle = $null
$script:matchPid = 0

[PokeGateWin32]::EnumWindows({
  param([IntPtr]$hWnd, [IntPtr]$lParam)

  if ($match -ne [IntPtr]::Zero) { return $false }
  if (-not [PokeGateWin32]::IsWindowVisible($hWnd)) { return $true }

  $length = [PokeGateWin32]::GetWindowTextLength($hWnd)
  if ($length -le 0) { return $true }

  $builder = New-Object System.Text.StringBuilder ($length + 1)
  [void][PokeGateWin32]::GetWindowText($hWnd, $builder, $builder.Capacity)
  $currentTitle = $builder.ToString()

  [uint32]$currentPid = 0
  [void][PokeGateWin32]::GetWindowThreadProcessId($hWnd, [ref]$currentPid)
  $currentProcessName = $null
  try { $currentProcessName = (Get-Process -Id $currentPid -ErrorAction Stop).ProcessName } catch {}

  $ok = $false
  if ($targetHandle -and $hWnd.ToInt64().ToString() -eq $targetHandle) { $ok = $true }
  if ($targetPid -and [int]$currentPid -eq $targetPid) { $ok = $true }
  if ($targetTitle -and $currentTitle -like "*$targetTitle*") { $ok = $true }
  if ($targetProcessName -and $currentProcessName -and $currentProcessName -ieq $targetProcessName) { $ok = $true }

  if ($ok) {
    $script:match = $hWnd
    $script:matchTitle = $currentTitle
    $script:matchPid = [int]$currentPid
    return $false
  }

  return $true
}, [IntPtr]::Zero) | Out-Null

if ($script:match -eq [IntPtr]::Zero) {
  throw "No matching window found."
}

[void][PokeGateWin32]::ShowWindowAsync($script:match, 9)
[void][PokeGateWin32]::BringWindowToTop($script:match)
$focused = [PokeGateWin32]::SetForegroundWindow($script:match)

[pscustomobject]@{
  focused = [bool]$focused
  handle = $script:match.ToInt64().ToString()
  pid = $script:matchPid
  title = $script:matchTitle
} | ConvertTo-Json -Depth 3
`;

  return runPowerShellJson(script);
}

export async function windowAction(args = {}) {
  const action = String(args.action || "focus").toLowerCase().replace(/[\s_-]/g, "");
  const validActions = new Set(["focus", "minimize", "maximize", "restore", "close", "move", "resize", "moveresize"]);
  if (!validActions.has(action)) {
    throw new Error("action must be one of: focus, minimize, maximize, restore, close, move, resize, move_resize.");
  }

  const criteria = buildWindowCriteria(args);
  const x = psNumberOrNull(args.x);
  const y = psNumberOrNull(args.y);
  const width = psNumberOrNull(args.width);
  const height = psNumberOrNull(args.height);
  const criteriaJson = windowCriteriaToPowerShell(criteria);

  const script = `
${WINDOW_API}
$criteria = ${criteriaJson} | ConvertFrom-Json
$action = ${quotePowerShellString(action)}
$hWnd = Find-PokeWindow $criteria $true
if ($hWnd -eq [IntPtr]::Zero) { throw "No matching window found." }

$foregroundBefore = [PokeGateWin32]::GetForegroundWindow().ToInt64()
$before = Get-PokeWindowSummary $hWnd $foregroundBefore
$x = ${x}
$y = ${y}
$width = ${width}
$height = ${height}
$ok = $true

switch ($action) {
  "focus" {
    [void][PokeGateWin32]::ShowWindowAsync($hWnd, 9)
    [void][PokeGateWin32]::BringWindowToTop($hWnd)
    $ok = [PokeGateWin32]::SetForegroundWindow($hWnd)
  }
  "minimize" {
    $ok = [PokeGateWin32]::ShowWindowAsync($hWnd, 6)
  }
  "maximize" {
    $ok = [PokeGateWin32]::ShowWindowAsync($hWnd, 3)
  }
  "restore" {
    $ok = [PokeGateWin32]::ShowWindowAsync($hWnd, 9)
    [void][PokeGateWin32]::BringWindowToTop($hWnd)
  }
  "close" {
    $ok = [PokeGateWin32]::PostMessage($hWnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
  }
  default {
    $rect = New-Object PokeGateWin32+RECT
    [void][PokeGateWin32]::GetWindowRect($hWnd, [ref]$rect)
    if ($null -eq $x) { $x = $rect.Left }
    if ($null -eq $y) { $y = $rect.Top }
    if ($null -eq $width) { $width = $rect.Right - $rect.Left }
    if ($null -eq $height) { $height = $rect.Bottom - $rect.Top }
    if ($width -lt 50 -or $height -lt 50) { throw "width and height must be at least 50." }
    $ok = [PokeGateWin32]::MoveWindow($hWnd, $x, $y, $width, $height, $true)
  }
}

Start-Sleep -Milliseconds 200
$foregroundAfter = [PokeGateWin32]::GetForegroundWindow().ToInt64()
$after = $null
if ($action -ne "close") {
  $after = Get-PokeWindowSummary $hWnd $foregroundAfter
}

[pscustomobject]@{
  action = $action
  ok = [bool]$ok
  before = $before
  after = $after
} | ConvertTo-Json -Depth 8
`;

  return runPowerShellJson(script);
}

export async function launchApp({ target, args, cwd, runAsAdmin = false } = {}) {
  if (!target || typeof target !== "string") throw new Error("target is required.");

  const argList = Array.isArray(args)
    ? args.map((item) => String(item))
    : typeof args === "string" && args.length > 0
      ? [args]
      : [];

  const psArgs = argList.map((arg) => quotePowerShellString(arg)).join(", ");
  const script = `
$target = ${quotePowerShellString(target)}
$argList = @(${psArgs})
$params = @{
  FilePath = $target
  PassThru = $true
}

if ($target -like "shell:*") {
  $params.FilePath = "explorer.exe"
  $argList = @($target) + $argList
}

if ($argList.Count -gt 0) { $params.ArgumentList = $argList }
if (${cwd ? "$true" : "$false"}) { $params.WorkingDirectory = ${quotePowerShellString(cwd)} }
if (${runAsAdmin ? "$true" : "$false"}) { $params.Verb = "RunAs" }

$proc = Start-Process @params

if ($proc) {
  [pscustomobject]@{
    started = $true
    pid = $proc.Id
    processName = $proc.ProcessName
  } | ConvertTo-Json -Depth 3
} else {
  [pscustomobject]@{
    started = $true
    pid = $null
    processName = $null
  } | ConvertTo-Json -Depth 3
}
`;

  return runPowerShellJson(script);
}

export async function searchApps({ query, maxResults = 30 } = {}) {
  if (!query || typeof query !== "string") throw new Error("query is required.");
  const limit = Math.min(Math.max(Number(maxResults || 30), 1), 100);
  const script = `
$query = ${quotePowerShellString(query)}
$limit = ${limit}
$roots = @(
  [Environment]::GetFolderPath("StartMenu"),
  [Environment]::GetFolderPath("CommonStartMenu"),
  [Environment]::GetFolderPath("Desktop"),
  [Environment]::GetFolderPath("CommonDesktopDirectory")
) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) -and (Test-Path $_) }

$shell = New-Object -ComObject WScript.Shell
$items = New-Object System.Collections.Generic.List[object]

foreach ($root in $roots) {
  Get-ChildItem -LiteralPath $root -Recurse -File -Include *.lnk,*.appref-ms,*.exe -ErrorAction SilentlyContinue |
    Where-Object { $_.BaseName -like "*$query*" -or $_.Name -like "*$query*" } |
    ForEach-Object {
      if ($items.Count -ge $limit) { return }
      $targetPath = $_.FullName
      $arguments = $null
      if ($_.Extension -ieq ".lnk") {
        try {
          $shortcut = $shell.CreateShortcut($_.FullName)
          if ($shortcut.TargetPath) { $targetPath = $shortcut.TargetPath }
          $arguments = $shortcut.Arguments
        } catch {}
      }

      $items.Add([pscustomobject]@{
        name = $_.BaseName
        path = $_.FullName
        targetPath = $targetPath
        arguments = $arguments
        source = $root
      }) | Out-Null
    }
}

try {
  Get-StartApps |
    Where-Object { $_.Name -like "*$query*" -or $_.AppID -like "*$query*" } |
    ForEach-Object {
      if ($items.Count -ge $limit) { return }
      $targetPath = "shell:AppsFolder\\" + $_.AppID
      $alreadyExists = $false
      foreach ($item in $items) {
        if ($item.targetPath -eq $targetPath) {
          $alreadyExists = $true
          break
        }
      }
      if (-not $alreadyExists) {
        $items.Add([pscustomobject]@{
          name = $_.Name
          path = $targetPath
          targetPath = $targetPath
          arguments = $null
          source = "StartApps"
        }) | Out-Null
      }
    }
} catch {}

$items | ConvertTo-Json -Depth 5
`;

  const results = await runPowerShellJson(script, { timeout: 30_000 });
  if (!results) return { count: 0, apps: [] };
  const apps = Array.isArray(results) ? results : [results];
  return { count: apps.length, apps };
}

export async function listProcesses({ name, pid, windowedOnly = false, maxResults = 100 } = {}) {
  const limit = Math.min(Math.max(Number(maxResults || 100), 1), 500);
  const script = `
${WINDOW_API}
$name = ${quotePowerShellString(name)}
$pidFilter = ${Number.isFinite(Number(pid)) ? Number(pid) : 0}
$windowedOnly = ${windowedOnly ? "$true" : "$false"}
$limit = ${limit}
$foreground = [PokeGateWin32]::GetForegroundWindow().ToInt64()
$windowsByPid = @{}

[PokeGateWin32]::EnumWindows({
  param([IntPtr]$hWnd, [IntPtr]$lParam)
  if (-not [PokeGateWin32]::IsWindowVisible($hWnd)) { return $true }
  $summary = Get-PokeWindowSummary $hWnd $foreground
  if ($null -eq $summary -or [string]::IsNullOrWhiteSpace($summary.title)) { return $true }
  $key = [string]$summary.pid
  if (-not $windowsByPid.ContainsKey($key)) { $windowsByPid[$key] = @() }
  $windowsByPid[$key] += $summary
  return $true
}, [IntPtr]::Zero) | Out-Null

$items = New-Object System.Collections.Generic.List[object]
Get-Process -ErrorAction SilentlyContinue |
  Where-Object {
    (-not $name -or $_.ProcessName -like "*$name*") -and
    (-not $pidFilter -or $_.Id -eq $pidFilter)
  } |
  Sort-Object ProcessName, Id |
  ForEach-Object {
    if ($items.Count -ge $limit) { return }
    $key = [string]$_.Id
    $windows = @()
    if ($windowsByPid.ContainsKey($key)) { $windows = @($windowsByPid[$key]) }
    if ($windowedOnly -and $windows.Count -eq 0) { return }
    $path = $null
    try { $path = $_.Path } catch {}
    $startTime = $null
    try { $startTime = $_.StartTime.ToString("o") } catch {}
    $items.Add([pscustomobject]@{
      pid = $_.Id
      processName = $_.ProcessName
      path = $path
      mainWindowTitle = $_.MainWindowTitle
      startTime = $startTime
      cpu = $_.CPU
      memoryBytes = $_.WorkingSet64
      windows = $windows
    }) | Out-Null
  }

$items | ConvertTo-Json -Depth 8
`;

  const results = await runPowerShellJson(script, { timeout: 30_000 });
  if (!results) return { count: 0, processes: [] };
  const processes = Array.isArray(results) ? results : [results];
  return { count: processes.length, processes };
}

export async function killProcess({ pid, name, force = false } = {}) {
  if (!pid && !name) throw new Error("Provide pid or name.");
  const script = `
$pidFilter = ${Number.isFinite(Number(pid)) ? Number(pid) : 0}
$name = ${quotePowerShellString(name)}
$force = ${force ? "$true" : "$false"}
$targets = Get-Process -ErrorAction SilentlyContinue |
  Where-Object {
    (-not $pidFilter -or $_.Id -eq $pidFilter) -and
    (-not $name -or $_.ProcessName -ieq $name)
  }

$items = @()
foreach ($proc in $targets) {
  $item = [pscustomobject]@{
    pid = $proc.Id
    processName = $proc.ProcessName
    closed = $false
    killed = $false
    error = $null
  }

  try {
    if ($proc.MainWindowHandle -and -not $force) {
      $item.closed = [bool]$proc.CloseMainWindow()
      Start-Sleep -Milliseconds 500
      try { $proc.Refresh() } catch {}
    }
    if ($force -or -not $proc.HasExited) {
      Stop-Process -Id $proc.Id -Force:$force -ErrorAction Stop
      $item.killed = $true
    }
  } catch {
    $item.error = $_.Exception.Message
  }

  $items += $item
}

[pscustomobject]@{
  count = $items.Count
  processes = $items
} | ConvertTo-Json -Depth 5
`;

  return runPowerShellJson(script);
}

export async function readClipboard() {
  const script = `
$text = Get-Clipboard -Raw -Format Text -ErrorAction SilentlyContinue
[pscustomobject]@{
  text = [string]$text
} | ConvertTo-Json -Depth 3
`;

  return runPowerShellJson(script);
}

export async function writeClipboard({ text } = {}) {
  if (typeof text !== "string") throw new Error("text is required.");

  const script = `
Set-Clipboard -Value ${quotePowerShellString(text)}
[pscustomobject]@{
  written = $true
  length = ${text.length}
} | ConvertTo-Json -Depth 3
`;

  return runPowerShellJson(script);
}

export async function pressHotkey({ keys } = {}) {
  const keyCodes = buildKeyArray(keys);
  const psCodes = keyCodes.join(", ");
  const script = `
${WINDOW_API}
$keys = @(${psCodes})
$KEYEVENTF_KEYUP = 0x0002

foreach ($key in $keys) {
  [PokeGateWin32]::keybd_event([byte]$key, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 25
}

for ($i = $keys.Count - 1; $i -ge 0; $i--) {
  [PokeGateWin32]::keybd_event([byte]$keys[$i], 0, $KEYEVENTF_KEYUP, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 25
}

[pscustomobject]@{
  pressed = $true
  keys = @(${(Array.isArray(keys) ? keys : [keys]).map((key) => quotePowerShellString(key)).join(", ")})
} | ConvertTo-Json -Depth 3
`;

  return runPowerShellJson(script);
}

export async function pressKey({ key, times = 1, delayMs = 50 } = {}) {
  const keyCode = virtualKeyFor(key);
  const count = Math.min(Math.max(Number(times || 1), 1), 100);
  const delay = Math.min(Math.max(Number(delayMs || 50), 0), 5000);
  const script = `
${WINDOW_API}
$key = ${keyCode}
$count = ${Math.round(count)}
$delayMs = ${Math.round(delay)}
$KEYEVENTF_KEYUP = 0x0002

for ($i = 0; $i -lt $count; $i++) {
  [PokeGateWin32]::keybd_event([byte]$key, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 25
  [PokeGateWin32]::keybd_event([byte]$key, 0, $KEYEVENTF_KEYUP, [UIntPtr]::Zero)
  if ($delayMs -gt 0) { Start-Sleep -Milliseconds $delayMs }
}

[pscustomobject]@{
  pressed = $true
  key = ${quotePowerShellString(key)}
  times = $count
} | ConvertTo-Json -Depth 3
`;

  return runPowerShellJson(script, { timeout: 10_000 + delay * count });
}

export async function typeText({ text, preserveClipboard = true } = {}) {
  if (typeof text !== "string") throw new Error("text is required.");

  const script = `
${WINDOW_API}
$text = ${quotePowerShellString(text)}
$oldClipboard = $null
$hadClipboard = $false
if (${preserveClipboard ? "$true" : "$false"}) {
  try {
    $oldClipboard = Get-Clipboard -Raw -Format Text -ErrorAction Stop
    $hadClipboard = $true
  } catch {}
}

Set-Clipboard -Value $text
Start-Sleep -Milliseconds 80
[PokeGateWin32]::keybd_event([byte]0x11, 0, 0, [UIntPtr]::Zero)
[PokeGateWin32]::keybd_event([byte]0x56, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 25
[PokeGateWin32]::keybd_event([byte]0x56, 0, 0x0002, [UIntPtr]::Zero)
[PokeGateWin32]::keybd_event([byte]0x11, 0, 0x0002, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 120

if (${preserveClipboard ? "$true" : "$false"} -and $hadClipboard) {
  Set-Clipboard -Value $oldClipboard
}

[pscustomobject]@{
  typed = $true
  method = "clipboard_paste"
  length = $text.Length
} | ConvertTo-Json -Depth 3
`;

  return runPowerShellJson(script);
}

export async function mousePosition() {
  const script = `
${WINDOW_API}
$cursor = Get-PokeCursorPosition
[pscustomobject]@{
  cursor = $cursor
} | ConvertTo-Json -Depth 3
`;

  return runPowerShellJson(script);
}

export async function mouseMove(args = {}) {
  if (!Number.isFinite(Number(args.x)) || !Number.isFinite(Number(args.y))) {
    throw new Error("x and y are required numeric coordinates.");
  }

  const criteria = buildWindowCriteria(args);
  const relativeToWindow = args.relativeTo === "window" || args.relativeToWindow === true;
  const steps = Math.min(Math.max(Number(args.steps || 1), 1), 200);
  const durationMs = Math.min(Math.max(Number(args.durationMs || 0), 0), 60_000);
  const script = `
${WINDOW_API}
$criteria = ${windowCriteriaToPowerShell(criteria)} | ConvertFrom-Json
$relativeToWindow = ${relativeToWindow ? "$true" : "$false"}
$x = ${Math.round(Number(args.x))}
$y = ${Math.round(Number(args.y))}
$steps = ${Math.round(steps)}
$durationMs = ${Math.round(durationMs)}

if ($relativeToWindow) {
  $hWnd = Find-PokeWindow $criteria $true
  if ($hWnd -eq [IntPtr]::Zero) { throw "No matching window found." }
  $rect = New-Object PokeGateWin32+RECT
  [void][PokeGateWin32]::GetWindowRect($hWnd, [ref]$rect)
  $x = $rect.Left + $x
  $y = $rect.Top + $y
}

$start = Get-PokeCursorPosition
for ($i = 1; $i -le $steps; $i++) {
  $nx = [int][Math]::Round($start.x + (($x - $start.x) * $i / $steps))
  $ny = [int][Math]::Round($start.y + (($y - $start.y) * $i / $steps))
  [void][PokeGateWin32]::SetCursorPos($nx, $ny)
  if ($durationMs -gt 0 -and $steps -gt 1) {
    Start-Sleep -Milliseconds ([int][Math]::Max(1, $durationMs / $steps))
  }
}

[pscustomobject]@{
  moved = $true
  x = $x
  y = $y
  relativeToWindow = $relativeToWindow
} | ConvertTo-Json -Depth 4
`;

  return runPowerShellJson(script, { timeout: durationMs + 10_000 });
}

export async function mouseClick(args = {}) {
  const { x, y, button = "left", double = false } = args;
  if (!Number.isFinite(Number(x)) || !Number.isFinite(Number(y))) {
    throw new Error("x and y are required numeric screen coordinates.");
  }

  const normalizedButton = String(button || "left").toLowerCase();
  const flags = {
    left: [0x0002, 0x0004],
    right: [0x0008, 0x0010],
    middle: [0x0020, 0x0040],
  }[normalizedButton];

  if (!flags) throw new Error("button must be one of: left, right, middle.");

  const clickCount = double ? 2 : 1;
  const criteria = buildWindowCriteria(args);
  const relativeToWindow = args.relativeTo === "window" || args.relativeToWindow === true;
  const script = `
${WINDOW_API}
$criteria = ${windowCriteriaToPowerShell(criteria)} | ConvertFrom-Json
$relativeToWindow = ${relativeToWindow ? "$true" : "$false"}
$x = ${Math.round(Number(x))}
$y = ${Math.round(Number(y))}

if ($relativeToWindow) {
  $hWnd = Find-PokeWindow $criteria $true
  if ($hWnd -eq [IntPtr]::Zero) { throw "No matching window found." }
  $rect = New-Object PokeGateWin32+RECT
  [void][PokeGateWin32]::GetWindowRect($hWnd, [ref]$rect)
  $x = $rect.Left + $x
  $y = $rect.Top + $y
}

[void][PokeGateWin32]::SetCursorPos($x, $y)
Start-Sleep -Milliseconds 50
for ($i = 0; $i -lt ${clickCount}; $i++) {
  [PokeGateWin32]::mouse_event(${flags[0]}, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 25
  [PokeGateWin32]::mouse_event(${flags[1]}, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 80
}

[pscustomobject]@{
  clicked = $true
  x = $x
  y = $y
  button = ${quotePowerShellString(normalizedButton)}
  double = ${double ? "$true" : "$false"}
  relativeToWindow = $relativeToWindow
} | ConvertTo-Json -Depth 3
`;

  return runPowerShellJson(script);
}

export async function windowClick(args = {}) {
  if (!Number.isFinite(Number(args.x)) || !Number.isFinite(Number(args.y))) {
    throw new Error("x and y are required window-relative coordinates.");
  }

  const criteria = buildWindowCriteria(args);
  return mouseClick({
    ...args,
    x: Number(args.x),
    y: Number(args.y),
    relativeTo: "window",
    targetHandle: criteria.handle,
    targetPid: criteria.pid,
    targetTitle: criteria.title,
    targetProcessName: criteria.processName,
  });
}

export async function mouseDrag(args = {}) {
  const fromX = Number(args.fromX ?? args.x1);
  const fromY = Number(args.fromY ?? args.y1);
  const toX = Number(args.toX ?? args.x2);
  const toY = Number(args.toY ?? args.y2);
  if (![fromX, fromY, toX, toY].every(Number.isFinite)) {
    throw new Error("fromX, fromY, toX, and toY are required numeric coordinates.");
  }

  const criteria = buildWindowCriteria(args);
  const relativeToWindow = args.relativeTo === "window" || args.relativeToWindow === true;
  const steps = Math.min(Math.max(Number(args.steps || 20), 1), 200);
  const durationMs = Math.min(Math.max(Number(args.durationMs || 400), 0), 60_000);
  const normalizedButton = String(args.button || "left").toLowerCase();
  const flags = {
    left: [0x0002, 0x0004],
    right: [0x0008, 0x0010],
    middle: [0x0020, 0x0040],
  }[normalizedButton];

  if (!flags) throw new Error("button must be one of: left, right, middle.");

  const script = `
${WINDOW_API}
$criteria = ${windowCriteriaToPowerShell(criteria)} | ConvertFrom-Json
$relativeToWindow = ${relativeToWindow ? "$true" : "$false"}
$fromX = ${Math.round(fromX)}
$fromY = ${Math.round(fromY)}
$toX = ${Math.round(toX)}
$toY = ${Math.round(toY)}
$steps = ${Math.round(steps)}
$durationMs = ${Math.round(durationMs)}

if ($relativeToWindow) {
  $hWnd = Find-PokeWindow $criteria $true
  if ($hWnd -eq [IntPtr]::Zero) { throw "No matching window found." }
  $rect = New-Object PokeGateWin32+RECT
  [void][PokeGateWin32]::GetWindowRect($hWnd, [ref]$rect)
  $fromX = $rect.Left + $fromX
  $fromY = $rect.Top + $fromY
  $toX = $rect.Left + $toX
  $toY = $rect.Top + $toY
}

[void][PokeGateWin32]::SetCursorPos($fromX, $fromY)
Start-Sleep -Milliseconds 50
[PokeGateWin32]::mouse_event(${flags[0]}, 0, 0, 0, [UIntPtr]::Zero)
for ($i = 1; $i -le $steps; $i++) {
  $nx = [int][Math]::Round($fromX + (($toX - $fromX) * $i / $steps))
  $ny = [int][Math]::Round($fromY + (($toY - $fromY) * $i / $steps))
  [void][PokeGateWin32]::SetCursorPos($nx, $ny)
  if ($durationMs -gt 0 -and $steps -gt 1) {
    Start-Sleep -Milliseconds ([int][Math]::Max(1, $durationMs / $steps))
  }
}
[PokeGateWin32]::mouse_event(${flags[1]}, 0, 0, 0, [UIntPtr]::Zero)

[pscustomobject]@{
  dragged = $true
  from = [pscustomobject]@{ x = $fromX; y = $fromY }
  to = [pscustomobject]@{ x = $toX; y = $toY }
  button = ${quotePowerShellString(normalizedButton)}
  relativeToWindow = $relativeToWindow
} | ConvertTo-Json -Depth 5
`;

  return runPowerShellJson(script, { timeout: durationMs + 10_000 });
}

export async function mouseScroll(args = {}) {
  const { amount = -3, x, y } = args;
  const scrollAmount = Number(amount);
  if (!Number.isFinite(scrollAmount) || scrollAmount === 0) {
    throw new Error("amount must be a non-zero number. Positive scrolls up, negative scrolls down.");
  }

  const criteria = buildWindowCriteria(args);
  const relativeToWindow = args.relativeTo === "window" || args.relativeToWindow === true;
  const moveCursor = Number.isFinite(Number(x)) && Number.isFinite(Number(y));
  const delta = Math.round(scrollAmount * 120);
  const script = `
${WINDOW_API}
$criteria = ${windowCriteriaToPowerShell(criteria)} | ConvertFrom-Json
$relativeToWindow = ${relativeToWindow ? "$true" : "$false"}
$x = ${moveCursor ? Math.round(Number(x)) : "$null"}
$y = ${moveCursor ? Math.round(Number(y)) : "$null"}

if (${moveCursor ? "$true" : "$false"}) {
  if ($relativeToWindow) {
    $hWnd = Find-PokeWindow $criteria $true
    if ($hWnd -eq [IntPtr]::Zero) { throw "No matching window found." }
    $rect = New-Object PokeGateWin32+RECT
    [void][PokeGateWin32]::GetWindowRect($hWnd, [ref]$rect)
    $x = $rect.Left + $x
    $y = $rect.Top + $y
  }
  [void][PokeGateWin32]::SetCursorPos($x, $y)
  Start-Sleep -Milliseconds 30
}
[PokeGateWin32]::mouse_event(0x0800, 0, 0, ${delta}, [UIntPtr]::Zero)

[pscustomobject]@{
  scrolled = $true
  amount = ${scrollAmount}
  delta = ${delta}
  x = $x
  y = $y
  relativeToWindow = $relativeToWindow
} | ConvertTo-Json -Depth 3
`;

  return runPowerShellJson(script);
}

export async function captureRegion(args = {}) {
  const width = Number(args.width);
  const height = Number(args.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error("width and height are required positive numbers.");
  }

  const x = Number.isFinite(Number(args.x)) ? Number(args.x) : 0;
  const y = Number.isFinite(Number(args.y)) ? Number(args.y) : 0;
  const criteria = buildWindowCriteria(args);
  const relativeToWindow = args.relativeTo === "window" || args.relativeToWindow === true || Boolean(criteria.handle || criteria.pid || criteria.title || criteria.processName);
  const outputPath = resolveUserPath(args.path || defaultImagePath("region"));
  await mkdir(dirname(outputPath), { recursive: true });

  const script = `
${WINDOW_API}
$criteria = ${windowCriteriaToPowerShell(criteria)} | ConvertFrom-Json
$relativeToWindow = ${relativeToWindow ? "$true" : "$false"}
$x = ${Math.round(x)}
$y = ${Math.round(y)}
$width = ${Math.round(width)}
$height = ${Math.round(height)}
$dest = ${quotePowerShellString(outputPath)}

if ($relativeToWindow) {
  $hWnd = Find-PokeWindow $criteria $true
  if ($hWnd -eq [IntPtr]::Zero) { throw "No matching window found." }
  $rect = New-Object PokeGateWin32+RECT
  [void][PokeGateWin32]::GetWindowRect($hWnd, [ref]$rect)
  $x = $rect.Left + $x
  $y = $rect.Top + $y
}

$parent = [System.IO.Path]::GetDirectoryName($dest)
if ($parent) { [System.IO.Directory]::CreateDirectory($parent) | Out-Null }

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
if ($x -lt $bounds.Left -or $y -lt $bounds.Top -or ($x + $width) -gt ($bounds.Left + $bounds.Width) -or ($y + $height) -gt ($bounds.Top + $bounds.Height)) {
  throw "Requested capture region is outside the virtual desktop bounds."
}

$bitmap = New-Object System.Drawing.Bitmap $width, $height
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
try {
  $size = New-Object System.Drawing.Size -ArgumentList $width, $height
  $graphics.CopyFromScreen($x, $y, 0, 0, $size)
  $bitmap.Save($dest, [System.Drawing.Imaging.ImageFormat]::Png)
} finally {
  $graphics.Dispose()
  $bitmap.Dispose()
}

[pscustomobject]@{
  path = $dest
  x = $x
  y = $y
  width = $width
  height = $height
  relativeToWindow = $relativeToWindow
} | ConvertTo-Json -Depth 5
`;

  const result = await runPowerShellJson(script, { timeout: 30_000 });
  const png = await readFile(outputPath);
  return {
    ...result,
    bytes: png.length,
    imageBase64: png.toString("base64"),
    mimeType: "image/png",
  };
}

async function resolveRecordingRegion(args = {}) {
  const criteria = buildWindowCriteria(args);
  const hasWindowTarget = Boolean(criteria.handle || criteria.pid || criteria.title || criteria.processName);
  const relativeToWindow = args.relativeTo === "window" || args.relativeToWindow === true || hasWindowTarget;
  const hasSize = Number.isFinite(Number(args.width)) && Number.isFinite(Number(args.height));
  const x = Number.isFinite(Number(args.x)) ? Number(args.x) : 0;
  const y = Number.isFinite(Number(args.y)) ? Number(args.y) : 0;

  if (!relativeToWindow) {
    if (!hasSize) return null;
    const width = Number(args.width);
    const height = Number(args.height);
    if (width <= 0 || height <= 0) throw new Error("width and height must be positive.");
    return {
      x: Math.round(x),
      y: Math.round(y),
      width: Math.round(width),
      height: Math.round(height),
      relativeToWindow: false,
    };
  }

  const script = `
${WINDOW_API}
$criteria = ${windowCriteriaToPowerShell(criteria)} | ConvertFrom-Json
$hWnd = Find-PokeWindow $criteria $true
if ($hWnd -eq [IntPtr]::Zero) { throw "No matching window found." }
$foreground = [PokeGateWin32]::GetForegroundWindow().ToInt64()
$summary = Get-PokeWindowSummary $hWnd $foreground
$x = ${Math.round(x)}
$y = ${Math.round(y)}
$width = ${hasSize ? Math.round(Number(args.width)) : "$summary.bounds.width"}
$height = ${hasSize ? Math.round(Number(args.height)) : "$summary.bounds.height"}
if ($width -le 0 -or $height -le 0) { throw "width and height must be positive." }

[pscustomobject]@{
  x = $summary.bounds.x + $x
  y = $summary.bounds.y + $y
  width = $width
  height = $height
  relativeToWindow = $true
  window = $summary
} | ConvertTo-Json -Depth 7
`;

  return runPowerShellJson(script);
}

export async function startRecording(args = {}) {
  const ffmpeg = await findFfmpegExecutable();
  const outputPath = resolveUserPath(args.path || defaultRecordingPath());
  await mkdir(dirname(outputPath), { recursive: true });

  const fps = Math.min(Math.max(Number(args.fps || 15), 1), 60);
  const drawMouse = args.drawMouse !== false;
  const overwrite = args.overwrite !== false;
  const region = await resolveRecordingRegion(args);
  const id = `rec-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  const ffmpegArgs = [
    overwrite ? "-y" : "-n",
    "-hide_banner",
    "-loglevel",
    "warning",
    "-f",
    "gdigrab",
    "-framerate",
    String(Math.round(fps)),
    "-draw_mouse",
    drawMouse ? "1" : "0",
  ];

  if (region) {
    ffmpegArgs.push(
      "-offset_x",
      String(region.x),
      "-offset_y",
      String(region.y),
      "-video_size",
      `${region.width}x${region.height}`,
    );
  }

  ffmpegArgs.push(
    "-i",
    "desktop",
    "-c:v",
    "libx264",
    "-preset",
    args.preset || "ultrafast",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    outputPath,
  );

  const child = spawn(ffmpeg, ffmpegArgs, {
    stdio: ["pipe", "ignore", "pipe"],
    windowsHide: true,
  });

  const stderrChunks = [];
  child.stderr.on("data", (chunk) => {
    stderrChunks.push(String(chunk));
    if (stderrChunks.join("").length > 20_000) stderrChunks.shift();
  });

  const startedAt = new Date();
  const record = {
    id,
    child,
    ffmpeg,
    args: ffmpegArgs,
    path: outputPath,
    region,
    fps: Math.round(fps),
    drawMouse,
    startedAt,
    stoppedAt: null,
    error: null,
    stderrChunks,
  };

  child.once("exit", (code, signal) => {
    record.stoppedAt = new Date();
    if (code !== 0 && code !== null) {
      record.error = stderrChunks.join("").trim() || `ffmpeg exited with code ${code}`;
    }
    record.exitCode = code;
    record.signal = signal;
  });

  recordings.set(id, record);

  await new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, 700);
    child.once("error", (err) => {
      clearTimeout(timer);
      recordings.delete(id);
      reject(err);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        recordings.delete(id);
        reject(new Error(stderrChunks.join("").trim() || `ffmpeg exited immediately with code ${code}`));
      } else {
        resolve();
      }
    });
  });

  return {
    started: true,
    id,
    pid: child.pid,
    path: outputPath,
    fps: Math.round(fps),
    drawMouse,
    region,
    startedAt: startedAt.toISOString(),
  };
}

export async function recordingStatus({ id } = {}) {
  const records = id ? [recordings.get(id)].filter(Boolean) : Array.from(recordings.values());
  const items = [];

  for (const record of records) {
    const running = record.child.exitCode === null && !record.child.killed;
    items.push({
      id: record.id,
      pid: record.child.pid,
      running,
      path: record.path,
      bytes: await fileSizeOrNull(record.path),
      fps: record.fps,
      drawMouse: record.drawMouse,
      region: record.region,
      startedAt: record.startedAt.toISOString(),
      stoppedAt: record.stoppedAt ? record.stoppedAt.toISOString() : null,
      exitCode: record.exitCode ?? null,
      signal: record.signal ?? null,
      error: record.error,
    });
  }

  return {
    count: items.length,
    recordings: items,
  };
}

export async function stopRecording({ id, timeoutMs = 8000 } = {}) {
  const record = id
    ? recordings.get(id)
    : Array.from(recordings.values()).find((item) => item.child.exitCode === null && !item.child.killed);

  if (!record) throw new Error(id ? `No recording found for id ${id}.` : "No active recording found.");

  if (record.child.exitCode === null && !record.child.killed) {
    try {
      record.child.stdin.write("q");
      record.child.stdin.end();
    } catch {}

    let result = await waitForExit(record.child, Math.min(Math.max(Number(timeoutMs || 8000), 1000), 60_000));
    if (!result) {
      record.child.kill("SIGTERM");
      result = await waitForExit(record.child, 3000);
    }
    if (!result) {
      record.child.kill("SIGKILL");
      result = await waitForExit(record.child, 3000);
    }
  }

  record.stoppedAt = record.stoppedAt || new Date();
  const bytes = await fileSizeOrNull(record.path);
  const response = {
    stopped: true,
    id: record.id,
    path: record.path,
    bytes,
    startedAt: record.startedAt.toISOString(),
    stoppedAt: record.stoppedAt.toISOString(),
    durationMs: record.stoppedAt.getTime() - record.startedAt.getTime(),
    exitCode: record.child.exitCode,
    signal: record.child.signalCode,
    error: record.error,
    stderr: record.stderrChunks.join("").trim().slice(-4000),
  };

  recordings.delete(record.id);
  return response;
}

const UIA_API = `
${WINDOW_API}
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

function Get-CriteriaValue($criteria, $name) {
  if ($null -eq $criteria) { return $null }
  if ($criteria.PSObject.Properties.Name -contains $name) {
    return $criteria.$name
  }
  return $null
}

function Normalize-UiText($text) {
  if ($null -eq $text) { return "" }

  $normalized = ([string]$text).Normalize([System.Text.NormalizationForm]::FormD)
  $builder = New-Object System.Text.StringBuilder

  foreach ($ch in $normalized.ToCharArray()) {
    $category = [System.Globalization.CharUnicodeInfo]::GetUnicodeCategory($ch)
    if ($category -ne [System.Globalization.UnicodeCategory]::NonSpacingMark) {
      [void]$builder.Append($ch)
    }
  }

  return ($builder.ToString().Normalize([System.Text.NormalizationForm]::FormC).ToLowerInvariant() -replace '[^a-z0-9]+', '')
}

function Get-UiAliasTerms($text) {
  $normalized = Normalize-UiText $text
  $terms = New-Object System.Collections.Generic.List[string]
  if (-not [string]::IsNullOrWhiteSpace($normalized)) {
    $terms.Add($normalized) | Out-Null
  }

  $groups = @(
    @("file", "dosya"),
    @("edit", "duzenle", "duzen", "duzenleme"),
    @("view", "gorunum", "grnm"),
    @("settings", "ayar", "ayarlar"),
    @("help", "yardim"),
    @("save", "kaydet"),
    @("saveas", "farklikaydet"),
    @("open", "ac"),
    @("new", "yeni"),
    @("close", "kapat"),
    @("cancel", "iptal", "vazgec"),
    @("ok", "tamam"),
    @("yes", "evet"),
    @("no", "hayir"),
    @("next", "ileri"),
    @("back", "geri"),
    @("finish", "bitir", "son"),
    @("install", "kur", "yukle"),
    @("search", "ara", "arama"),
    @("address", "adres"),
    @("download", "indir"),
    @("print", "yazdir"),
    @("copy", "kopyala"),
    @("paste", "yapistir"),
    @("cut", "kes"),
    @("delete", "sil"),
    @("selectall", "tumunusec", "hepsinisec"),
    @("refresh", "yenile"),
    @("home", "giris"),
    @("about", "hakkinda"),
    @("preferences", "tercihler"),
    @("tools", "araclar"),
    @("window", "pencere"),
    @("tab", "sekme")
  )

  foreach ($group in $groups) {
    if ($group -contains $normalized) {
      foreach ($term in $group) {
        if (-not $terms.Contains($term)) {
          $terms.Add($term) | Out-Null
        }
      }
    }
  }

  return $terms
}

function Test-Subsequence($actual, $expected) {
  if ([string]::IsNullOrWhiteSpace($expected)) { return $true }
  if ([string]::IsNullOrWhiteSpace($actual)) { return $false }

  $actualIndex = 0
  for ($expectedIndex = 0; $expectedIndex -lt $expected.Length; $expectedIndex++) {
    $needle = $expected[$expectedIndex]
    $found = $false

    while ($actualIndex -lt $actual.Length) {
      if ($actual[$actualIndex] -eq $needle) {
        $found = $true
        $actualIndex++
        break
      }
      $actualIndex++
    }

    if (-not $found) { return $false }
  }

  return $true
}

function Test-TextContains($actual, $expected) {
  if ([string]::IsNullOrWhiteSpace([string]$expected)) { return $true }
  if ($null -eq $actual) { return $false }

  if (([string]$actual).IndexOf([string]$expected, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
    return $true
  }

  $actualNormalized = Normalize-UiText $actual
  $candidateTerms = Get-UiAliasTerms $expected

  foreach ($expectedNormalized in $candidateTerms) {
    if ([string]::IsNullOrWhiteSpace($expectedNormalized)) { return $true }
    if ($actualNormalized.Contains($expectedNormalized)) { return $true }

    if ($expectedNormalized.Length -ge 3 -and (Test-Subsequence $actualNormalized $expectedNormalized)) {
      return $true
    }
  }

  return $false
}

function Test-ControlTypeMatch($summary, $expected) {
  if ([string]::IsNullOrWhiteSpace([string]$expected)) { return $true }

  $expectedNormalized = Normalize-UiText $expected
  $actualControlType = Normalize-UiText $summary.controlType
  $actualClassName = Normalize-UiText $summary.className

  if ($actualControlType -eq $expectedNormalized) { return $true }
  if ($actualClassName.Contains($expectedNormalized)) { return $true }

  switch ($expectedNormalized) {
    "button" {
      return $actualClassName.Contains("button")
    }
    "edit" {
      return $actualClassName.Contains("edit") -or $actualClassName.Contains("richedit")
    }
    "document" {
      return $actualControlType -eq "document" -or $actualClassName.Contains("richedit")
    }
    "menuitem" {
      return $actualControlType -eq "menuitem" -or $actualClassName.Contains("menuitem")
    }
    "checkbox" {
      return $actualControlType -eq "checkbox" -or $actualClassName.Contains("checkbox")
    }
    "combobox" {
      return $actualControlType -eq "combobox" -or $actualClassName.Contains("combobox")
    }
    default {
      return $false
    }
  }
}

function Get-ElementValue($element) {
  try {
    $pattern = $null
    if ($element.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
      return $pattern.Current.Value
    }
  } catch {}
  return $null
}

function Get-ElementBounds($element) {
  try {
    $rect = $element.Current.BoundingRectangle
    if ($rect.IsEmpty) {
      return $null
    }
    return [pscustomobject]@{
      x = [int][Math]::Round($rect.X)
      y = [int][Math]::Round($rect.Y)
      width = [int][Math]::Round($rect.Width)
      height = [int][Math]::Round($rect.Height)
    }
  } catch {
    return $null
  }
}

function Get-ElementSummary($element) {
  $current = $element.Current
  $controlType = $null
  try {
    $controlType = $current.ControlType.ProgrammaticName -replace '^ControlType\\.', ''
  } catch {}

  $runtimeId = $null
  try {
    $runtimeId = ($element.GetRuntimeId() -join ".")
  } catch {}

  return [pscustomobject]@{
    name = $current.Name
    automationId = $current.AutomationId
    controlType = $controlType
    className = $current.ClassName
    value = Get-ElementValue $element
    processId = $current.ProcessId
    isEnabled = $current.IsEnabled
    isOffscreen = $current.IsOffscreen
    hasKeyboardFocus = $current.HasKeyboardFocus
    bounds = Get-ElementBounds $element
    runtimeId = $runtimeId
  }
}

function Find-WindowHandle($criteria) {
  $targetHandle = [string](Get-CriteriaValue $criteria "targetHandle")
  $targetPid = [int](Get-CriteriaValue $criteria "targetPid")
  $targetTitle = [string](Get-CriteriaValue $criteria "targetTitle")
  $targetProcessName = [string](Get-CriteriaValue $criteria "targetProcessName")
  $script:uiaWindowMatch = [IntPtr]::Zero

  if ($targetHandle) {
    return [IntPtr]([Int64]$targetHandle)
  }

  if (-not $targetPid -and -not $targetTitle -and -not $targetProcessName) {
    return [PokeGateWin32]::GetForegroundWindow()
  }

  [PokeGateWin32]::EnumWindows({
    param([IntPtr]$hWnd, [IntPtr]$lParam)

    if ($script:uiaWindowMatch -ne [IntPtr]::Zero) { return $false }
    if (-not [PokeGateWin32]::IsWindowVisible($hWnd)) { return $true }

    $length = [PokeGateWin32]::GetWindowTextLength($hWnd)
    if ($length -le 0) { return $true }

    $builder = New-Object System.Text.StringBuilder ($length + 1)
    [void][PokeGateWin32]::GetWindowText($hWnd, $builder, $builder.Capacity)
    $currentTitle = $builder.ToString()

    [uint32]$currentPid = 0
    [void][PokeGateWin32]::GetWindowThreadProcessId($hWnd, [ref]$currentPid)
    $currentProcessName = $null
    try { $currentProcessName = (Get-Process -Id $currentPid -ErrorAction Stop).ProcessName } catch {}

    $ok = $true
    if ($targetPid -and [int]$currentPid -ne $targetPid) { $ok = $false }
    if ($targetTitle -and -not (Test-TextContains $currentTitle $targetTitle)) { $ok = $false }
    if ($targetProcessName -and (-not $currentProcessName -or $currentProcessName -ine $targetProcessName)) { $ok = $false }

    if ($ok) {
      $script:uiaWindowMatch = $hWnd
      return $false
    }

    return $true
  }, [IntPtr]::Zero) | Out-Null

  return $script:uiaWindowMatch
}

function Get-UiaRoot($criteria) {
  $handle = Find-WindowHandle $criteria
  if ($handle -ne [IntPtr]::Zero) {
    return [System.Windows.Automation.AutomationElement]::FromHandle($handle)
  }
  return [System.Windows.Automation.AutomationElement]::RootElement
}

function Test-ElementMatch($element, $criteria) {
  $summary = Get-ElementSummary $element
  $name = [string](Get-CriteriaValue $criteria "name")
  $automationId = [string](Get-CriteriaValue $criteria "automationId")
  $controlType = [string](Get-CriteriaValue $criteria "controlType")
  $className = [string](Get-CriteriaValue $criteria "className")
  $text = [string](Get-CriteriaValue $criteria "text")
  $value = [string](Get-CriteriaValue $criteria "value")

  if ($name -and -not (Test-TextContains $summary.name $name)) { return $false }
  if ($automationId -and $summary.automationId -ine $automationId) { return $false }
  if ($controlType -and -not (Test-ControlTypeMatch $summary ($controlType -replace '^ControlType\\.', ''))) { return $false }
  if ($className -and -not (Test-TextContains $summary.className $className)) { return $false }
  if ($value -and -not (Test-TextContains $summary.value $value)) { return $false }
  if ($text) {
    $haystack = @($summary.name, $summary.value, $summary.automationId) -join " "
    if (-not (Test-TextContains $haystack $text)) { return $false }
  }

  return $true
}

function Find-UiaElements($root, $criteria, $maxResults) {
  $results = New-Object System.Collections.Generic.List[object]

  if (Test-ElementMatch $root $criteria) {
    $results.Add($root) | Out-Null
  }

  $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  foreach ($element in $all) {
    if ($results.Count -ge $maxResults) { break }
    try {
      if (Test-ElementMatch $element $criteria) {
        $results.Add($element) | Out-Null
      }
    } catch {}
  }

  return $results
}

function Get-FirstUiaElement($criteria) {
  $root = Get-UiaRoot $criteria
  $index = [int](Get-CriteriaValue $criteria "index")
  $elements = Find-UiaElements $root $criteria ([Math]::Max($index + 1, 1))
  if ($elements.Count -le $index) {
    throw "No matching UI Automation element found."
  }
  return $elements[$index]
}

function Invoke-UiaElement($element) {
  try {
    $invokePattern = $null
    if ($element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invokePattern)) {
      $invokePattern.Invoke()
      return "invoke"
    }
  } catch {}

  try {
    $selectionPattern = $null
    if ($element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$selectionPattern)) {
      $selectionPattern.Select()
      return "selection"
    }
  } catch {}

  try {
    $togglePattern = $null
    if ($element.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$togglePattern)) {
      $togglePattern.Toggle()
      return "toggle"
    }
  } catch {}

  $bounds = $element.Current.BoundingRectangle
  if ($bounds.IsEmpty) {
    throw "Element has no invokable pattern and no screen bounds for click fallback."
  }

  $x = [int][Math]::Round($bounds.X + ($bounds.Width / 2))
  $y = [int][Math]::Round($bounds.Y + ($bounds.Height / 2))
  [void][PokeGateWin32]::SetCursorPos($x, $y)
  Start-Sleep -Milliseconds 50
  [PokeGateWin32]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 25
  [PokeGateWin32]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
  return "mouse_fallback"
}

function Set-UiaElementText($element, $text, $preserveClipboard) {
  try {
    $valuePattern = $null
    if ($element.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$valuePattern)) {
      if (-not $valuePattern.Current.IsReadOnly) {
        $valuePattern.SetValue($text)
        return "value_pattern"
      }
    }
  } catch {}

  try { $element.SetFocus() } catch {}

  $oldClipboard = $null
  $hadClipboard = $false
  if ($preserveClipboard) {
    try {
      $oldClipboard = Get-Clipboard -Raw -Format Text -ErrorAction Stop
      $hadClipboard = $true
    } catch {}
  }

  Set-Clipboard -Value $text
  Start-Sleep -Milliseconds 80
  [PokeGateWin32]::keybd_event([byte]0x11, 0, 0, [UIntPtr]::Zero)
  [PokeGateWin32]::keybd_event([byte]0x56, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 25
  [PokeGateWin32]::keybd_event([byte]0x56, 0, 0x0002, [UIntPtr]::Zero)
  [PokeGateWin32]::keybd_event([byte]0x11, 0, 0x0002, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 120

  if ($preserveClipboard -and $hadClipboard) {
    Set-Clipboard -Value $oldClipboard
  }

  return "clipboard_paste"
}
`;

function buildCriteria(args = {}, { useInputTextAsCriterion = true } = {}) {
  return {
    name: args.name,
    automationId: args.automationId,
    controlType: args.controlType,
    className: args.className,
    text: args.matchText ?? (useInputTextAsCriterion ? args.text : undefined),
    value: args.value,
    index: Number.isFinite(Number(args.index)) ? Number(args.index) : 0,
    targetHandle: args.targetHandle || args.handle,
    targetPid: args.targetPid ?? args.pid,
    targetTitle: args.targetTitle,
    targetProcessName: args.targetProcessName,
  };
}

function criteriaToPowerShell(criteria) {
  return quotePowerShellString(JSON.stringify(criteria));
}

export async function uiFind(args = {}) {
  const criteria = buildCriteria(args);
  const maxResults = Math.min(Math.max(Number(args.maxResults || 20), 1), 100);
  const script = `
${UIA_API}
$criteria = ${criteriaToPowerShell(criteria)} | ConvertFrom-Json
$root = Get-UiaRoot $criteria
$elements = Find-UiaElements $root $criteria ${maxResults}
$items = @()
foreach ($element in $elements) {
  $items += Get-ElementSummary $element
}
[pscustomobject]@{
  count = $items.Count
  elements = $items
} | ConvertTo-Json -Depth 8
`;

  return runPowerShellJson(script);
}

export async function uiTree(args = {}) {
  const criteria = buildCriteria(args);
  const maxDepth = Math.min(Math.max(Number(args.maxDepth || 3), 0), 8);
  const maxNodes = Math.min(Math.max(Number(args.maxNodes || 120), 1), 1000);
  const script = `
${UIA_API}
$criteria = ${criteriaToPowerShell(criteria)} | ConvertFrom-Json
$maxDepth = ${maxDepth}
$maxNodes = ${maxNodes}
$nodeCount = 0
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker

function Build-Tree($element, $depth) {
  if ($script:nodeCount -ge $maxNodes) { return $null }
  $script:nodeCount++
  $summary = Get-ElementSummary $element
  $children = @()

  if ($depth -lt $maxDepth) {
    $child = $walker.GetFirstChild($element)
    while ($null -ne $child -and $script:nodeCount -lt $maxNodes) {
      $childNode = Build-Tree $child ($depth + 1)
      if ($null -ne $childNode) { $children += $childNode }
      $child = $walker.GetNextSibling($child)
    }
  }

  $summary | Add-Member -NotePropertyName children -NotePropertyValue $children -Force
  return $summary
}

$root = Get-UiaRoot $criteria
$tree = Build-Tree $root 0
[pscustomobject]@{
  nodeCount = $nodeCount
  maxDepth = $maxDepth
  root = $tree
} | ConvertTo-Json -Depth 12
`;

  return runPowerShellJson(script, { timeout: 30_000 });
}

export async function uiClick(args = {}) {
  const criteria = buildCriteria(args);
  const script = `
${UIA_API}
$criteria = ${criteriaToPowerShell(criteria)} | ConvertFrom-Json
$element = Get-FirstUiaElement $criteria
$before = Get-ElementSummary $element
$method = Invoke-UiaElement $element
Start-Sleep -Milliseconds 150
[pscustomobject]@{
  clicked = $true
  method = $method
  element = $before
} | ConvertTo-Json -Depth 8
`;

  return runPowerShellJson(script);
}

export async function uiType(args = {}) {
  if (typeof args.text !== "string") throw new Error("text is required.");

  const criteria = buildCriteria(args, { useInputTextAsCriterion: false });
  const preserveClipboard = args.preserveClipboard !== false;
  const script = `
${UIA_API}
$criteria = ${criteriaToPowerShell(criteria)} | ConvertFrom-Json
$element = Get-FirstUiaElement $criteria
$before = Get-ElementSummary $element
$method = Set-UiaElementText $element ${quotePowerShellString(args.text)} ${preserveClipboard ? "$true" : "$false"}
Start-Sleep -Milliseconds 100
$after = Get-ElementSummary $element
[pscustomobject]@{
  typed = $true
  method = $method
  length = ${args.text.length}
  before = $before
  after = $after
} | ConvertTo-Json -Depth 8
`;

  return runPowerShellJson(script);
}

export async function uiReadText(args = {}) {
  const criteria = buildCriteria(args);
  const script = `
${UIA_API}
$criteria = ${criteriaToPowerShell(criteria)} | ConvertFrom-Json
$element = Get-FirstUiaElement $criteria
$summary = Get-ElementSummary $element
$textParts = @($summary.name, $summary.value) | Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) }
[pscustomobject]@{
  text = $textParts -join [Environment]::NewLine
  element = $summary
} | ConvertTo-Json -Depth 8
`;

  return runPowerShellJson(script);
}

export async function uiWait(args = {}) {
  const criteria = buildCriteria(args);
  const timeoutMs = Math.min(Math.max(Number(args.timeoutMs || 5000), 100), 60_000);
  const intervalMs = Math.min(Math.max(Number(args.intervalMs || 250), 50), 5000);
  const script = `
${UIA_API}
$criteria = ${criteriaToPowerShell(criteria)} | ConvertFrom-Json
$timeoutMs = ${timeoutMs}
$intervalMs = ${intervalMs}
$deadline = [DateTime]::UtcNow.AddMilliseconds($timeoutMs)
$found = $null

while ([DateTime]::UtcNow -lt $deadline) {
  try {
    $root = Get-UiaRoot $criteria
    $elements = Find-UiaElements $root $criteria 1
    if ($elements.Count -gt 0) {
      $found = $elements[0]
      break
    }
  } catch {}
  Start-Sleep -Milliseconds $intervalMs
}

if ($null -eq $found) {
  [pscustomobject]@{
    found = $false
    timeoutMs = $timeoutMs
  } | ConvertTo-Json -Depth 5
} else {
  [pscustomobject]@{
    found = $true
    element = Get-ElementSummary $found
  } | ConvertTo-Json -Depth 8
}
`;

  return runPowerShellJson(script, { timeout: timeoutMs + 5000 });
}
