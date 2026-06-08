import http from "node:http";
import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { hostname, platform, arch, uptime, totalmem, freemem, homedir } from "node:os";
import { join, resolve, extname } from "node:path";
import { PermissionService } from "./permission-service.js";
import { ENV, PRODUCT } from "../core/product.js";
import { captureScreenshot } from "../automation/screenshot.js";
import { listShares, shareFile, stopShare } from "../sharing/file-share.js";
import { runAgentCapture } from "../agents/index.js";
import {
  browserClick,
  browserClose,
  browserDownloads,
  browserEval,
  browserListInstalled,
  browserListPages,
  browserNavigate,
  browserNewTab,
  browserOpen,
  browserReadText,
  browserScreenshot,
  browserType,
  browserWait,
} from "../automation/browser.js";
import {
  activeWindow,
  captureRegion,
  focusWindow,
  killProcess,
  launchApp,
  listProcesses,
  listWindows,
  mouseClick,
  mouseDrag,
  mouseMove,
  mousePosition,
  mouseScroll,
  pressKey,
  pressHotkey,
  readClipboard,
  recordingStatus,
  searchApps,
  startRecording,
  stopRecording,
  typeText,
  uiClick,
  uiFind,
  uiReadText,
  uiTree,
  uiType,
  uiWait,
  windowAction,
  windowClick,
  writeClipboard,
} from "../automation/desktop.js";

const SERVER_INFO = { name: PRODUCT.slug, version: "0.0.1" };

const COMMAND_TIMEOUT = 30_000;
const RUN_COMMAND_LOOP_SUPPRESSION_MS = 60_000;
const PERMISSION_MODE = normalizePermissionMode(process.env[ENV.permissionMode]);
const IS_WINDOWS = platform() === "win32";

let logEnabled = false;

const permissionSecret = process.env[ENV.hmacSecret] || randomBytes(32).toString("hex");
const permissionService = new PermissionService({ secret: permissionSecret });
const sessionAutoApproveAllRisky = new Set();
const runCommandLoopState = new Map();

const SAFE_TOOL_NAMES = new Set(["read_file", "read_image", "list_directory", "system_info", "network_speed"]);

const LIMITED_RUN_COMMANDS = new Set([
  "curl", "yt-dlp", "youtube-dl",
  "ls", "pwd", "cat", "grep", "find", "head", "tail", "wc", "sed", "awk",
  "which", "command", "echo", "stat", "du", "df", "ps", "uname", "whoami",
  "dir", "type", "where", "get-childitem", "get-content", "select-string",
  "measure-object", "get-process", "get-command", "get-location", "resolve-path", "test-path",
  "jq", "diff",
]);

const DANGEROUS_COMMAND_PATTERNS = [
  /(^|\s)sudo(\s|$)/i,
  /rm\s+-rf\b/i,
  /rm\s+-fr\b/i,
  /rm\s+-r\s+-f\b/i,
  /diskutil\s+erase/i,
  /mkfs(\.|\s|$)/i,
  /shutdown(\s|$)/i,
  /reboot(\s|$)/i,
  /launchctl\s+bootout/i,
  /chmod\s+777/i,
  /curl\s+[^\n]*\|\s*(sh|bash)/i,
  /\bformat(\.com|)\b/i,
  /\bdel\s+\/[fsq]/i,
  /\bremove-item\b[^\n]*(\s-recurse\b|\s-force\b)/i,
  /\bstop-computer\b/i,
  /\brestart-computer\b/i,
];

function normalizePermissionMode(value) {
  const mode = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (mode === "limited") return mode;
  return "full";
}

export function getPermissionMode() {
  return PERMISSION_MODE;
}

export function enableLogging(enabled) {
  logEnabled = enabled;
}

function logTool(name, args, result) {
  if (!logEnabled) return;
  const ts = new Date().toISOString().slice(11, 19);
  console.log(`[${ts}] tool: ${name}`);
  if (name === "run_command") console.log(`[${ts}]   $ ${args.command}${args.cwd ? ` (in ${args.cwd})` : ""}`);
  else if (name === "read_file") console.log(`[${ts}]   read: ${args.path}`);
  else if (name === "write_file") console.log(`[${ts}]   write: ${args.path}`);
  else if (name === "list_directory") console.log(`[${ts}]   ls: ${args.path || "~"}`);
  if (result?.isError) console.log(`[${ts}]   error`);
}

const TOOLS = [
  {
    name: "run_command",
    description:
      "Execute a shell command on the user's machine and return stdout, stderr, and exit code. " +
      "Use this to run PowerShell commands, CLIs, scripts, and Windows executables. Commands run with a 30-second timeout.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "The shell command to execute" },
        cwd: { type: "string", description: "Working directory (optional, defaults to home)" },
        approval_token: { type: "string", description: "Approval token returned by a previous AWAITING_APPROVAL response" },
        approve: { type: "boolean", description: "Set true after user approves in chat" },
        remember_in_session: { type: "boolean", description: "If true, remember this command for this session" },
        remember_all_risky: { type: "boolean", description: "If true, auto-approve all risky tools for this session" },
      },
      required: ["command"],
    },
  },
  {
    name: "network_speed",
    description:
      "Run a built-in internet speed test and return download/upload Mbps. " +
      "Uses Cloudflare speed endpoints internally without requiring shell pipelines.",
    inputSchema: {
      type: "object",
      properties: {
        tests: {
          type: "string",
          description: "Which direction to test",
          enum: ["download", "upload", "both"],
        },
      },
    },
  },
  {
    name: "read_file",
    description: "Read the contents of a file on the user's machine.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute or relative path to the file" },
      },
      required: ["path"],
    },
  },
  {
    name: "write_file",
    description: "Write content to a file on the user's machine. Creates the file if it doesn't exist, overwrites if it does.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute or relative path to the file" },
        content: { type: "string", description: "Content to write" },
        approval_token: { type: "string", description: "Approval token returned by a previous AWAITING_APPROVAL response" },
        approve: { type: "boolean", description: "Set true after user approves in chat" },
        remember_all_risky: { type: "boolean", description: "If true, auto-approve all risky tools for this session" },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "list_directory",
    description: "List files and directories at a given path on the user's machine.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Directory path (defaults to home)" },
      },
    },
  },
  {
    name: "system_info",
    description: "Get system information: OS, hostname, architecture, uptime, memory, and home directory.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "read_image",
    description:
      "Read an image or binary file and return it as base64-encoded data. " +
      "Supports png, jpg, jpeg, gif, webp, pdf, and any other binary file. " +
      "Returns the base64 string and MIME type.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute or relative path to the image/binary file" },
      },
      required: ["path"],
    },
  },
  {
    name: "file_share_create",
    description:
      "Create a temporary remote download/view link for one local file through a Poke tunnel. " +
      "Use this for MP4 recordings while the user is away. Supports files up to 1 GiB using byte-range chunks.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Local file path to share" },
        name: { type: "string", description: "Optional download filename" },
        ttlSeconds: { type: "number", description: "Share lifetime in seconds (default 3600, min 30, max 86400)" },
        maxBytes: { type: "number", description: "Maximum allowed file size, capped at 1 GiB" },
        provider: { type: "string", enum: ["cloudflared", "poke"], description: "Share provider. Use cloudflared for public browser links; poke requires Poke authorization." },
      },
      required: ["path"],
    },
  },
  {
    name: "file_share_list",
    description: "List active temporary file share links.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "file_share_stop",
    description: "Stop a temporary file share link by id.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Share id returned by file_share_create" },
      },
      required: ["id"],
    },
  },
  {
    name: "run_agent",
    description:
      "Run a Poke Computer agent by name. Agents are scheduled scripts in ~/.config/poke-computer/agents/. " +
      "Use this to manually trigger a scheduled task - it will execute and send its results to you.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Agent name (e.g. 'battery', 'wifi', 'health')" },
      },
      required: ["name"],
    },
  },
  {
    name: "take_screenshot",
    description: "Take a screenshot of the user's Windows desktop and save it to a file. Returns the file path.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path to save the screenshot (optional, defaults to ~/Desktop/screenshot-<timestamp>.png)" },
        approval_token: { type: "string", description: "Approval token returned by a previous AWAITING_APPROVAL response" },
        approve: { type: "boolean", description: "Set true after user approves in chat" },
        remember_all_risky: { type: "boolean", description: "If true, auto-approve all risky tools for this session" },
      },
    },
  },
  {
    name: "desktop_screenshot",
    description:
      "Capture the user's desktop and return the image. " +
      "Use this to observe the screen before mouse/UI actions. On Windows this requires an interactive desktop session.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Optional file path to save the screenshot" },
      },
    },
  },
  {
    name: "app_launch",
    description:
      "Launch a Windows app, executable, document, folder, or URL. " +
      "Use this before UI work when an app needs to be opened.",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", description: "Executable name/path, document/folder path, or URL" },
        args: {
          oneOf: [
            { type: "string" },
            { type: "array", items: { type: "string" } },
          ],
          description: "Optional command-line arguments",
        },
        cwd: { type: "string", description: "Optional working directory" },
        runAsAdmin: { type: "boolean", description: "If true, ask Windows to launch elevated via UAC" },
      },
      required: ["target"],
    },
  },
  {
    name: "app_search",
    description:
      "Search Start Menu and Desktop shortcuts/apps by name. " +
      "Use this before app_launch when the user names an installed app but not its executable path.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "App name substring to search for" },
        maxResults: { type: "number", description: "Maximum results (default 30, max 100)" },
      },
      required: ["query"],
    },
  },
  {
    name: "process_list",
    description:
      "List running Windows processes, optionally filtered by name/pid, including visible windows per process. " +
      "Use this to understand whether an app/launcher/game is already running.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Process name substring" },
        pid: { type: "number", description: "Process id" },
        windowedOnly: { type: "boolean", description: "Only include processes with visible windows" },
        maxResults: { type: "number", description: "Maximum results (default 100, max 500)" },
      },
    },
  },
  {
    name: "process_kill",
    description:
      "Close or kill a Windows process by pid or exact process name. " +
      "Prefer pid from process_list. Without force, tries a normal window close first.",
    inputSchema: {
      type: "object",
      properties: {
        pid: { type: "number", description: "Process id to close/kill" },
        name: { type: "string", description: "Exact process name without .exe" },
        force: { type: "boolean", description: "Force kill instead of graceful close" },
      },
    },
  },
  {
    name: "window_list",
    description:
      "List visible top-level desktop windows with handle, pid, process name, title, foreground state, and bounds. " +
      "Use this to choose the right window before focusing or typing.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "window_active",
    description: "Return the foreground window and current mouse cursor position.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "window_focus",
    description:
      "Focus a visible Windows desktop window by handle, pid, title substring, or processName. " +
      "Prefer handle from window_list when available.",
    inputSchema: {
      type: "object",
      properties: {
        handle: { type: "string", description: "Window handle returned by window_list" },
        pid: { type: "number", description: "Process id" },
        title: { type: "string", description: "Title substring to match" },
        processName: { type: "string", description: "Process name without .exe" },
      },
    },
  },
  {
    name: "window_action",
    description:
      "Manage a desktop window: focus, minimize, maximize, restore, close, move, resize, or move_resize. " +
      "Use handle from window_list when possible. If no target is provided, acts on the foreground window.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["focus", "minimize", "maximize", "restore", "close", "move", "resize", "move_resize"], description: "Window action" },
        handle: { type: "string", description: "Window handle from window_list" },
        pid: { type: "number", description: "Process id" },
        title: { type: "string", description: "Title substring" },
        processName: { type: "string", description: "Process name without .exe" },
        x: { type: "number", description: "New window X for move/move_resize" },
        y: { type: "number", description: "New window Y for move/move_resize" },
        width: { type: "number", description: "New width for resize/move_resize" },
        height: { type: "number", description: "New height for resize/move_resize" },
      },
    },
  },
  {
    name: "clipboard_read",
    description: "Read the current Windows text clipboard.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "clipboard_write",
    description: "Write text to the Windows clipboard. Use with hotkey Ctrl+V for fast text entry.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "Text to place on the clipboard" },
      },
      required: ["text"],
    },
  },
  {
    name: "hotkey",
    description:
      "Press a keyboard shortcut in the active Windows desktop window. " +
      "Examples: ['ctrl','l'], ['alt','tab'], ['win','r'], ['ctrl','shift','escape'].",
    inputSchema: {
      type: "object",
      properties: {
        keys: {
          type: "array",
          items: { type: "string" },
          description: "Keys to press together. Supports letters, digits, ctrl, shift, alt, win, enter, tab, escape, arrows, delete, f1-f24.",
        },
      },
      required: ["keys"],
    },
  },
  {
    name: "key_press",
    description:
      "Press a single key one or more times in the active Windows desktop window. " +
      "Useful for game/launcher menus where Enter, Tab, Escape, arrows, or function keys are needed.",
    inputSchema: {
      type: "object",
      properties: {
        key: { type: "string", description: "Key name, e.g. enter, tab, escape, up, down, left, right, f1" },
        times: { type: "number", description: "Number of presses (default 1, max 100)" },
        delayMs: { type: "number", description: "Delay between presses (default 50ms)" },
      },
      required: ["key"],
    },
  },
  {
    name: "type_text",
    description:
      "Type text into the active Windows desktop window using clipboard paste for speed. " +
      "Focus the target window/control first.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "Text to type/paste" },
        preserveClipboard: { type: "boolean", description: "Restore the previous text clipboard after typing (default true)" },
      },
      required: ["text"],
    },
  },
  {
    name: "mouse_position",
    description: "Return the current absolute mouse cursor position.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "mouse_move",
    description:
      "Move the mouse to absolute screen coordinates, or window-relative coordinates when relativeTo is 'window'.",
    inputSchema: {
      type: "object",
      properties: {
        x: { type: "number", description: "Target X coordinate" },
        y: { type: "number", description: "Target Y coordinate" },
        relativeTo: { type: "string", enum: ["screen", "window"], description: "Coordinate mode (default screen)" },
        handle: { type: "string", description: "Window handle for relativeTo=window" },
        pid: { type: "number", description: "Window process id for relativeTo=window" },
        title: { type: "string", description: "Window title substring for relativeTo=window" },
        processName: { type: "string", description: "Window process name for relativeTo=window" },
        steps: { type: "number", description: "Intermediate cursor steps for smoother movement" },
        durationMs: { type: "number", description: "Movement duration" },
      },
      required: ["x", "y"],
    },
  },
  {
    name: "mouse_click",
    description:
      "Move the mouse to screen coordinates and click. Can use window-relative coordinates with relativeTo='window'. " +
      "Use desktop_screenshot/window_list first to determine coordinates. Prefer UI/window tools over raw coordinates when possible.",
    inputSchema: {
      type: "object",
      properties: {
        x: { type: "number", description: "X coordinate" },
        y: { type: "number", description: "Y coordinate" },
        relativeTo: { type: "string", enum: ["screen", "window"], description: "Coordinate mode (default screen)" },
        handle: { type: "string", description: "Window handle for relativeTo=window" },
        pid: { type: "number", description: "Window process id for relativeTo=window" },
        title: { type: "string", description: "Window title substring for relativeTo=window" },
        processName: { type: "string", description: "Window process name for relativeTo=window" },
        button: { type: "string", enum: ["left", "right", "middle"], description: "Mouse button (default left)" },
        double: { type: "boolean", description: "Double-click if true" },
      },
      required: ["x", "y"],
    },
  },
  {
    name: "window_click",
    description:
      "Click window-relative coordinates inside a target or foreground window. " +
      "This is the preferred click primitive for games, launchers, and rendered UIs where UI Automation cannot see controls.",
    inputSchema: {
      type: "object",
      properties: {
        x: { type: "number", description: "X coordinate relative to the window's top-left corner" },
        y: { type: "number", description: "Y coordinate relative to the window's top-left corner" },
        handle: { type: "string", description: "Window handle from window_list" },
        pid: { type: "number", description: "Process id" },
        title: { type: "string", description: "Title substring" },
        processName: { type: "string", description: "Process name without .exe" },
        button: { type: "string", enum: ["left", "right", "middle"], description: "Mouse button (default left)" },
        double: { type: "boolean", description: "Double-click if true" },
      },
      required: ["x", "y"],
    },
  },
  {
    name: "mouse_drag",
    description:
      "Drag the mouse from one coordinate to another. Supports window-relative coordinates with relativeTo='window'.",
    inputSchema: {
      type: "object",
      properties: {
        fromX: { type: "number", description: "Start X coordinate" },
        fromY: { type: "number", description: "Start Y coordinate" },
        toX: { type: "number", description: "End X coordinate" },
        toY: { type: "number", description: "End Y coordinate" },
        relativeTo: { type: "string", enum: ["screen", "window"], description: "Coordinate mode (default screen)" },
        handle: { type: "string", description: "Window handle for relativeTo=window" },
        pid: { type: "number", description: "Window process id for relativeTo=window" },
        title: { type: "string", description: "Window title substring for relativeTo=window" },
        processName: { type: "string", description: "Window process name for relativeTo=window" },
        button: { type: "string", enum: ["left", "right", "middle"], description: "Mouse button (default left)" },
        steps: { type: "number", description: "Intermediate cursor steps" },
        durationMs: { type: "number", description: "Drag duration" },
      },
      required: ["fromX", "fromY", "toX", "toY"],
    },
  },
  {
    name: "mouse_scroll",
    description:
      "Scroll the mouse wheel in the active window or at optional screen/window-relative coordinates. " +
      "Positive amount scrolls up, negative scrolls down.",
    inputSchema: {
      type: "object",
      properties: {
        amount: { type: "number", description: "Wheel clicks. Positive up, negative down. Default -3." },
        x: { type: "number", description: "Optional X coordinate to move to before scrolling" },
        y: { type: "number", description: "Optional Y coordinate to move to before scrolling" },
        relativeTo: { type: "string", enum: ["screen", "window"], description: "Coordinate mode (default screen)" },
        handle: { type: "string", description: "Window handle for relativeTo=window" },
        pid: { type: "number", description: "Window process id for relativeTo=window" },
        title: { type: "string", description: "Window title substring for relativeTo=window" },
        processName: { type: "string", description: "Window process name for relativeTo=window" },
      },
    },
  },
  {
    name: "desktop_capture_region",
    description:
      "Capture a screen region or a target window-relative region and return it as an image. " +
      "Use this for games/launchers/rendered UIs where DOM/UIA cannot inspect controls.",
    inputSchema: {
      type: "object",
      properties: {
        x: { type: "number", description: "Region X coordinate (default 0)" },
        y: { type: "number", description: "Region Y coordinate (default 0)" },
        width: { type: "number", description: "Region width" },
        height: { type: "number", description: "Region height" },
        relativeTo: { type: "string", enum: ["screen", "window"], description: "Coordinate mode. If a window target is supplied, defaults to window." },
        handle: { type: "string", description: "Window handle for window-relative capture" },
        pid: { type: "number", description: "Window process id for window-relative capture" },
        title: { type: "string", description: "Window title substring for window-relative capture" },
        processName: { type: "string", description: "Window process name for window-relative capture" },
        path: { type: "string", description: "Optional output PNG path" },
      },
      required: ["width", "height"],
    },
  },
  {
    name: "desktop_record_start",
    description:
      "Start recording the Windows desktop to an MP4 file using ffmpeg. " +
      "Can record the full desktop, an absolute screen region, or a window-relative region. Requires ffmpeg in PATH or POKE_COMPUTER_FFMPEG_PATH.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Optional output .mp4 path. Defaults to temp folder." },
        fps: { type: "number", description: "Frames per second (default 15, max 60)" },
        drawMouse: { type: "boolean", description: "Include mouse cursor in the recording (default true)" },
        overwrite: { type: "boolean", description: "Overwrite output file if it exists (default true)" },
        x: { type: "number", description: "Region X coordinate. If window target is supplied, relative to window." },
        y: { type: "number", description: "Region Y coordinate. If window target is supplied, relative to window." },
        width: { type: "number", description: "Region width. If omitted with a window target, records the whole window." },
        height: { type: "number", description: "Region height. If omitted with a window target, records the whole window." },
        relativeTo: { type: "string", enum: ["screen", "window"], description: "Coordinate mode. If a window target is supplied, defaults to window." },
        handle: { type: "string", description: "Window handle for window-relative recording" },
        pid: { type: "number", description: "Window process id for window-relative recording" },
        title: { type: "string", description: "Window title substring for window-relative recording" },
        processName: { type: "string", description: "Window process name for window-relative recording" },
      },
    },
  },
  {
    name: "desktop_record_status",
    description: "Return active or recent screen recording status. If id is omitted, lists all tracked recordings.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Recording id returned by desktop_record_start" },
      },
    },
  },
  {
    name: "desktop_record_stop",
    description:
      "Stop an active screen recording and return the MP4 path, size, and duration. " +
      "The video is saved locally; set share=true to create a temporary remote view/download link.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Recording id returned by desktop_record_start. If omitted, stops the first active recording." },
        timeoutMs: { type: "number", description: "Graceful stop timeout before force kill (default 8000)" },
        share: { type: "boolean", description: "Create a temporary remote view/download link after stopping" },
        shareTtlSeconds: { type: "number", description: "Share lifetime in seconds when share=true (default 3600)" },
        shareProvider: { type: "string", enum: ["cloudflared", "poke"], description: "Share provider when share=true. Use cloudflared for normal remote browser access." },
      },
    },
  },
  {
    name: "ui_tree",
    description:
      "Inspect the Windows UI Automation control tree for the active window or a targeted window. " +
      "Use this before ui_click/ui_type when you need stable controls instead of screen coordinates.",
    inputSchema: {
      type: "object",
      properties: {
        targetHandle: { type: "string", description: "Window handle from window_list" },
        targetPid: { type: "number", description: "Target window process id" },
        targetTitle: { type: "string", description: "Target window title substring" },
        targetProcessName: { type: "string", description: "Target process name without .exe" },
        maxDepth: { type: "number", description: "Maximum UI tree depth (default 3, max 8)" },
        maxNodes: { type: "number", description: "Maximum nodes to return (default 120, max 1000)" },
      },
    },
  },
  {
    name: "ui_find",
    description:
      "Find Windows UI Automation elements by name, text, automationId, controlType, className, or value. " +
      "Prefer this over raw mouse coordinates for desktop apps.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Element name substring, e.g. Save or Next" },
        text: { type: "string", description: "Text to match against element name/value/automationId" },
        automationId: { type: "string", description: "Exact AutomationId" },
        controlType: { type: "string", description: "Control type, e.g. Button, Edit, CheckBox, MenuItem, ListItem" },
        className: { type: "string", description: "Class name substring" },
        value: { type: "string", description: "Element value substring" },
        targetHandle: { type: "string", description: "Window handle from window_list" },
        targetPid: { type: "number", description: "Target window process id" },
        targetTitle: { type: "string", description: "Target window title substring" },
        targetProcessName: { type: "string", description: "Target process name without .exe" },
        maxResults: { type: "number", description: "Maximum results (default 20, max 100)" },
      },
    },
  },
  {
    name: "ui_click",
    description:
      "Click/invoke a Windows UI Automation element. Uses InvokePattern, SelectionItemPattern, TogglePattern, then mouse-center fallback. " +
      "Identify the element by name/text/automationId/controlType and optionally target a window.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Element name substring" },
        text: { type: "string", description: "Text to match against element name/value/automationId" },
        automationId: { type: "string", description: "Exact AutomationId" },
        controlType: { type: "string", description: "Control type, e.g. Button, MenuItem, CheckBox" },
        className: { type: "string", description: "Class name substring" },
        value: { type: "string", description: "Element value substring" },
        index: { type: "number", description: "Zero-based match index when multiple elements match" },
        targetHandle: { type: "string", description: "Window handle from window_list" },
        targetPid: { type: "number", description: "Target window process id" },
        targetTitle: { type: "string", description: "Target window title substring" },
        targetProcessName: { type: "string", description: "Target process name without .exe" },
      },
    },
  },
  {
    name: "ui_type",
    description:
      "Set text on a Windows UI Automation element. Uses ValuePattern when possible, otherwise focuses the element and clipboard-pastes. " +
      "Use for Edit fields, address bars, search boxes, and text inputs.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "Text to enter" },
        matchText: { type: "string", description: "Optional selector text to match against element name/value/automationId. Do not use for the text being entered." },
        name: { type: "string", description: "Element name substring" },
        automationId: { type: "string", description: "Exact AutomationId" },
        controlType: { type: "string", description: "Control type, usually Edit" },
        className: { type: "string", description: "Class name substring" },
        value: { type: "string", description: "Current value substring" },
        index: { type: "number", description: "Zero-based match index when multiple elements match" },
        targetHandle: { type: "string", description: "Window handle from window_list" },
        targetPid: { type: "number", description: "Target window process id" },
        targetTitle: { type: "string", description: "Target window title substring" },
        targetProcessName: { type: "string", description: "Target process name without .exe" },
        preserveClipboard: { type: "boolean", description: "Restore previous text clipboard after paste fallback (default true)" },
      },
      required: ["text"],
    },
  },
  {
    name: "ui_read_text",
    description:
      "Read name/value text from a Windows UI Automation element. Use this to inspect labels, fields, status text, or selected controls.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Element name substring" },
        text: { type: "string", description: "Text to match against element name/value/automationId" },
        automationId: { type: "string", description: "Exact AutomationId" },
        controlType: { type: "string", description: "Control type" },
        className: { type: "string", description: "Class name substring" },
        value: { type: "string", description: "Element value substring" },
        index: { type: "number", description: "Zero-based match index when multiple elements match" },
        targetHandle: { type: "string", description: "Window handle from window_list" },
        targetPid: { type: "number", description: "Target window process id" },
        targetTitle: { type: "string", description: "Target window title substring" },
        targetProcessName: { type: "string", description: "Target process name without .exe" },
      },
    },
  },
  {
    name: "ui_wait",
    description:
      "Wait until a Windows UI Automation element exists. Use after launching apps, navigating screens, or clicking buttons.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Element name substring" },
        text: { type: "string", description: "Text to match against element name/value/automationId" },
        automationId: { type: "string", description: "Exact AutomationId" },
        controlType: { type: "string", description: "Control type" },
        className: { type: "string", description: "Class name substring" },
        value: { type: "string", description: "Element value substring" },
        targetHandle: { type: "string", description: "Window handle from window_list" },
        targetPid: { type: "number", description: "Target window process id" },
        targetTitle: { type: "string", description: "Target window title substring" },
        targetProcessName: { type: "string", description: "Target process name without .exe" },
        timeoutMs: { type: "number", description: "Maximum wait time in milliseconds (default 5000, max 60000)" },
        intervalMs: { type: "number", description: "Polling interval in milliseconds (default 250)" },
      },
    },
  },
  {
    name: "browser_list_installed",
    description:
      "List installed/supported Chromium-family browsers that can be launched for DOM automation. " +
      "Use browserPath for a Chromium browser that is not in the built-in detector list.",
    inputSchema: {
      type: "object",
      properties: {
        browser: {
          type: "string",
          description:
            "Optional browser filter: auto, chrome, chrome-beta, chrome-dev, chrome-canary, edge, edge-beta, edge-dev, edge-canary, brave, brave-beta, brave-dev, brave-nightly, chromium, opera, opera-gx, vivaldi, arc, yandex, thorium, ungoogled-chromium",
        },
      },
    },
  },
  {
    name: "browser_open",
    description:
      "Launch or reuse the controlled Chromium browser profile and optionally open a URL. " +
      "Use browser tools for web tasks instead of desktop mouse/UIA when possible. " +
      "Supports common Chromium-family browsers such as Chrome, Edge, Brave, Chromium, Opera, Vivaldi, Arc, and Yandex.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Optional URL to open" },
        newTab: { type: "boolean", description: "Open in a new tab/page" },
        pageIndex: { type: "number", description: "Existing page index to reuse" },
        waitUntil: { type: "string", enum: ["load", "domcontentloaded", "networkidle", "commit"], description: "Navigation wait condition" },
        timeoutMs: { type: "number", description: "Navigation timeout" },
        browser: {
          type: "string",
          description:
            "Preferred Chromium browser: auto, chrome, chrome-beta, chrome-dev, chrome-canary, edge, edge-beta, edge-dev, edge-canary, brave, brave-beta, brave-dev, brave-nightly, chromium, opera, opera-gx, vivaldi, arc, yandex, thorium, ungoogled-chromium",
        },
        browserPath: { type: "string", description: "Optional explicit Chromium executable path" },
      },
    },
  },
  {
    name: "browser_new_tab",
    description: "Open a new browser tab/page in the controlled Chromium profile, optionally navigating to a URL.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Optional URL to open" },
        waitUntil: { type: "string", enum: ["load", "domcontentloaded", "networkidle", "commit"], description: "Navigation wait condition" },
        timeoutMs: { type: "number", description: "Navigation timeout" },
        browser: {
          type: "string",
          description:
            "Preferred Chromium browser for the controlled context. If different from the running controlled browser, the browser context is relaunched.",
        },
        browserPath: { type: "string", description: "Optional explicit Chromium executable path" },
      },
    },
  },
  {
    name: "browser_list_pages",
    description: "List controlled browser pages/tabs with index, title, URL, and active state.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "browser_navigate",
    description: "Navigate a controlled browser page to a URL.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "URL to navigate to" },
        pageIndex: { type: "number", description: "Target page index" },
        waitUntil: { type: "string", enum: ["load", "domcontentloaded", "networkidle", "commit"], description: "Navigation wait condition" },
        timeoutMs: { type: "number", description: "Navigation timeout" },
      },
      required: ["url"],
    },
  },
  {
    name: "browser_read_text",
    description:
      "Read visible text from the whole page or a specific Playwright locator. " +
      "Use this to inspect web pages without screenshots.",
    inputSchema: {
      type: "object",
      properties: {
        pageIndex: { type: "number", description: "Target page index" },
        selector: { type: "string", description: "CSS or Playwright selector" },
        role: { type: "string", description: "ARIA role, e.g. button, link, textbox, heading" },
        name: { type: "string", description: "Accessible name for role locator" },
        text: { type: "string", description: "Text locator" },
        label: { type: "string", description: "Label locator" },
        placeholder: { type: "string", description: "Placeholder locator" },
        testId: { type: "string", description: "Test id locator" },
        title: { type: "string", description: "Title attribute locator" },
        altText: { type: "string", description: "Alt text locator" },
        exact: { type: "boolean", description: "Exact text/name matching" },
        index: { type: "number", description: "Zero-based match index" },
        limit: { type: "number", description: "Maximum returned text length" },
        timeoutMs: { type: "number", description: "Locator timeout" },
      },
    },
  },
  {
    name: "browser_click",
    description:
      "Click a web page element using Playwright locators. Prefer selector/role/text/label over x/y coordinates.",
    inputSchema: {
      type: "object",
      properties: {
        pageIndex: { type: "number", description: "Target page index" },
        selector: { type: "string", description: "CSS or Playwright selector" },
        role: { type: "string", description: "ARIA role, e.g. button, link, checkbox" },
        name: { type: "string", description: "Accessible name for role locator" },
        text: { type: "string", description: "Text locator" },
        label: { type: "string", description: "Label locator" },
        placeholder: { type: "string", description: "Placeholder locator" },
        testId: { type: "string", description: "Test id locator" },
        title: { type: "string", description: "Title attribute locator" },
        altText: { type: "string", description: "Alt text locator" },
        exact: { type: "boolean", description: "Exact text/name matching" },
        index: { type: "number", description: "Zero-based match index" },
        x: { type: "number", description: "Fallback page X coordinate" },
        y: { type: "number", description: "Fallback page Y coordinate" },
        button: { type: "string", enum: ["left", "right", "middle"], description: "Mouse button" },
        double: { type: "boolean", description: "Double-click if true" },
        timeoutMs: { type: "number", description: "Click timeout" },
      },
    },
  },
  {
    name: "browser_type",
    description:
      "Fill or type text into a web page element using Playwright. " +
      "Use label/placeholder/role textbox/selector to target inputs.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "Text to enter" },
        pageIndex: { type: "number", description: "Target page index" },
        selector: { type: "string", description: "CSS or Playwright selector" },
        role: { type: "string", description: "ARIA role, usually textbox/searchbox" },
        name: { type: "string", description: "Accessible name for role locator" },
        matchText: { type: "string", description: "Visible text locator for the target element; use text only for the value to enter" },
        label: { type: "string", description: "Label locator" },
        placeholder: { type: "string", description: "Placeholder locator" },
        testId: { type: "string", description: "Test id locator" },
        title: { type: "string", description: "Title attribute locator" },
        altText: { type: "string", description: "Alt text locator" },
        exact: { type: "boolean", description: "Exact text/name matching" },
        index: { type: "number", description: "Zero-based match index" },
        clear: { type: "boolean", description: "Fill/replace existing text (default true)" },
        pressEnter: { type: "boolean", description: "Press Enter after typing" },
        delayMs: { type: "number", description: "Delay for sequential typing when clear=false" },
        timeoutMs: { type: "number", description: "Typing timeout" },
      },
      required: ["text"],
    },
  },
  {
    name: "browser_wait",
    description:
      "Wait for a page load state, URL, or locator to appear in the controlled browser.",
    inputSchema: {
      type: "object",
      properties: {
        pageIndex: { type: "number", description: "Target page index" },
        url: { type: "string", description: "URL or glob pattern for page.waitForURL" },
        selector: { type: "string", description: "CSS or Playwright selector" },
        role: { type: "string", description: "ARIA role" },
        name: { type: "string", description: "Accessible name for role locator" },
        text: { type: "string", description: "Text locator" },
        label: { type: "string", description: "Label locator" },
        placeholder: { type: "string", description: "Placeholder locator" },
        state: { type: "string", description: "Locator state or page load state" },
        timeoutMs: { type: "number", description: "Wait timeout" },
      },
    },
  },
  {
    name: "browser_screenshot",
    description: "Capture a screenshot of a controlled browser page and return it as an image.",
    inputSchema: {
      type: "object",
      properties: {
        pageIndex: { type: "number", description: "Target page index" },
        path: { type: "string", description: "Optional output PNG path" },
        fullPage: { type: "boolean", description: "Capture full page (default true)" },
      },
    },
  },
  {
    name: "browser_eval",
    description:
      "Run JavaScript in the controlled browser page and return the result. " +
      "Use for advanced DOM inspection or extraction when ordinary browser tools are insufficient.",
    inputSchema: {
      type: "object",
      properties: {
        pageIndex: { type: "number", description: "Target page index" },
        script: { type: "string", description: "Function body or JavaScript expression. Receives arg as the single parameter and returns JSON-safe data." },
        arg: { description: "Optional JSON-serializable argument passed to the script" },
      },
      required: ["script"],
    },
  },
  {
    name: "browser_downloads",
    description: "List recent downloads observed in the controlled browser profile.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "browser_close",
    description: "Close a controlled browser page or the whole controlled browser context.",
    inputSchema: {
      type: "object",
      properties: {
        pageIndex: { type: "number", description: "Close only this page index" },
        all: { type: "boolean", description: "Close the whole browser context (default true when no pageIndex)" },
      },
    },
  },
];

function sanitizeToolArgs(args = {}) {
  const {
    approval_token: _approvalToken,
    approve: _approve,
    remember_in_session: _rememberInSession,
    remember_all_risky: _rememberAllRisky,
    ...cleanArgs
  } = args;
  return cleanArgs;
}

function extractSessionId(req) {
  const sessionId = req.headers["mcp-session-id"];
  if (typeof sessionId === "string" && sessionId.trim().length > 0) {
    return sessionId.trim();
  }
  return "default";
}

function buildApprovalResponse(name, cleanArgs, approval) {
  const summary = name === "run_command"
    ? `Run command: ${cleanArgs.command}`
    : name === "write_file"
      ? `Write file: ${cleanArgs.path}`
      : "Take screenshot";

  return {
    content: [{
      type: "text",
      text:
        "AWAITING_APPROVAL: Ask the user in chat to approve this action. " +
        "Re-call the same tool with approve=true and approval_token from structuredContent. " +
        "Optional: remember_in_session=true (same command) or remember_all_risky=true (all risky tools for this session).",
    }],
    structuredContent: {
      status: "AWAITING_APPROVAL",
      approvalRequestId: approval.approvalRequestId,
      approvalToken: approval.token,
      expiresAt: new Date(approval.expiresAt).toISOString(),
      toolName: name,
      summary,
    },
    isError: true,
  };
}

function buildPolicyDeniedResponse(message) {
  return {
    content: [{ type: "text", text: `Blocked by access mode policy: ${message}` }],
    isError: true,
  };
}

function splitCommandSegments(commandText) {
  return commandText
    .split(/&&|\|\||[|;]|\n/)
    .map((segment) => segment.trim())
    .filter(Boolean);
}

function extractExecutable(segment) {
  const withoutParens = segment.replace(/^[()\s]+/, "");
  const withoutSudo = withoutParens.replace(/^sudo\s+/, "");
  const match = withoutSudo.match(/^([A-Za-z0-9_./\\:-]+)/);
  if (!match) return "";
  const raw = match[1];
  const parts = raw.split(/[\\/]/);
  return parts[parts.length - 1].replace(/\.exe$/i, "");
}

function hasDangerousPattern(commandText) {
  return DANGEROUS_COMMAND_PATTERNS.some((pattern) => pattern.test(commandText));
}

function validateRunCommandAgainstAllowlist(commandText, allowlist) {
  if (typeof commandText !== "string" || commandText.trim().length === 0) {
    return "Command is empty.";
  }

  if (hasDangerousPattern(commandText)) {
    return "Command matches a dangerous pattern.";
  }

  const segments = splitCommandSegments(commandText);
  for (const segment of segments) {
    const executable = extractExecutable(segment);
    if (!executable || !allowlist.has(executable.toLowerCase())) {
      return `Command '${executable || "unknown"}' is not permitted in this mode.`;
    }
  }

  return null;
}

export function evaluateAccessPolicy(toolName, cleanArgs, mode = PERMISSION_MODE) {
  if (mode === "full") return null;

  if (mode === "limited") {
    if (SAFE_TOOL_NAMES.has(toolName)) return null;
    if (toolName === "run_command") {
      return validateRunCommandAgainstAllowlist(cleanArgs.command, LIMITED_RUN_COMMANDS);
    }
    if (toolName === "write_file" || toolName === "take_screenshot" || toolName === "desktop_screenshot") {
      return "This tool is disabled in Limited Permissions mode.";
    }
    return "This tool is not permitted in Limited Permissions mode.";
  }

  return `Unknown access mode: ${mode}.`;
}

function getRunCommandFingerprint(cleanArgs) {
  return JSON.stringify({
    command: typeof cleanArgs.command === "string" ? cleanArgs.command : "",
    cwd: typeof cleanArgs.cwd === "string" && cleanArgs.cwd.trim().length > 0 ? cleanArgs.cwd.trim() : "__HOME__",
  });
}

function getRunCommandState(sessionId) {
  if (!runCommandLoopState.has(sessionId)) {
    runCommandLoopState.set(sessionId, {
      inFlight: new Set(),
      recentFailures: new Map(),
    });
  }

  return runCommandLoopState.get(sessionId);
}

export function resetRunCommandLoopGuard() {
  runCommandLoopState.clear();
}

export function prepareRunCommandAttempt(sessionId, cleanArgs, now = Date.now()) {
  const state = getRunCommandState(sessionId);
  const fingerprint = getRunCommandFingerprint(cleanArgs);
  const recentFailure = state.recentFailures.get(fingerprint);

  if (state.inFlight.has(fingerprint)) {
    return {
      suppressed: true,
      reason: "already_running",
      fingerprint,
    };
  }

  if (recentFailure && now < recentFailure.suppressedUntil) {
    return {
      suppressed: true,
      reason: "recent_failure",
      fingerprint,
    };
  }

  state.inFlight.add(fingerprint);
  return {
    suppressed: false,
    fingerprint,
  };
}

export function recordRunCommandOutcome(sessionId, cleanArgs, result, now = Date.now()) {
  const state = getRunCommandState(sessionId);
  const fingerprint = getRunCommandFingerprint(cleanArgs);

  state.inFlight.delete(fingerprint);

  if (result.exitCode === 0) {
    state.recentFailures.delete(fingerprint);
    return;
  }

  state.recentFailures.set(fingerprint, {
    exitCode: result.exitCode,
    suppressedUntil: now + RUN_COMMAND_LOOP_SUPPRESSION_MS,
  });
}

function buildRunCommandSuppressionResponse(cleanArgs, reason) {
  const detail = reason === "already_running"
    ? "The same command is already running."
    : "The same command just failed, so repeated retries are being suppressed for a short period.";

  return {
    content: [{
      type: "text",
      text: `${detail} Change the command or wait before retrying: ${cleanArgs.command}`,
    }],
    isError: true,
  };
}

function expandHomePath(pathValue) {
  if (typeof pathValue !== "string" || pathValue.trim().length === 0) return homedir();
  return pathValue.replace(/^~(?=$|[\\/])/, homedir());
}

function resolveUserPath(pathValue, fallback = homedir()) {
  return resolve(expandHomePath(pathValue || fallback));
}

function buildPowerShellEncodedCommand(command) {
  const script = [
    "$ProgressPreference = 'SilentlyContinue'",
    command,
    "if ($global:LASTEXITCODE -is [int]) { exit $global:LASTEXITCODE }",
  ].join("\n");
  return Buffer.from(script, "utf16le").toString("base64");
}

function runPowerShellCommand(command, cwd) {
  return new Promise((res) => {
    const start = Date.now();
    const encodedCommand = buildPowerShellEncodedCommand(command);
    const executable = process.env[ENV.powershellPath] || "powershell.exe";

    execFile(executable, [
      "-NoLogo",
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-EncodedCommand",
      encodedCommand,
    ], {
      cwd,
      timeout: COMMAND_TIMEOUT,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    }, (error, stdout, stderr) => {
      const durationMs = Date.now() - start;
      res({
        stdout: String(stdout || "").slice(0, 50_000),
        stderr: String(stderr || "").slice(0, 10_000),
        exitCode: error ? (error.code ?? 1) : 0,
        durationMs,
        timedOut: Boolean(error?.killed && error?.signal === "SIGTERM"),
        shell: "powershell",
      });
    });
  });
}

async function runCommand(command, cwd, _options = {}) {
  const dir = resolveUserPath(cwd);

  if (IS_WINDOWS) {
    return runPowerShellCommand(command, dir);
  }

  return {
    stdout: "",
    stderr: `Poke Computer Windows command execution requires win32; current platform is ${platform()}.`,
    exitCode: 1,
    durationMs: 0,
    timedOut: false,
    shell: null,
  };
}

function previewText(text, limit = 220) {
  if (typeof text !== "string") return "";
  return text.trim().replace(/\s+/g, " ").slice(0, limit);
}

function logCommandPreview(args, result) {
  if (!logEnabled) return;
  const ts = new Date().toISOString().slice(11, 19);
  const timeoutSuffix = result.timedOut ? " timeout" : "";
  const cwdText = args.cwd ? ` (in ${args.cwd})` : "";

  console.log(`[${ts}]   terminal preview:`);
  console.log(`[${ts}]     $ ${args.command}${cwdText}`);
  console.log(`[${ts}]     process: exit=${result.exitCode} duration=${result.durationMs}ms${timeoutSuffix}`);

  const stdoutPreview = previewText(result.stdout);
  const stderrPreview = previewText(result.stderr);
  if (stdoutPreview) console.log(`[${ts}]     stdout: ${stdoutPreview}`);
  if (stderrPreview) console.log(`[${ts}]     stderr: ${stderrPreview}`);
}

function toMbps(bytes, seconds) {
  if (!Number.isFinite(bytes) || !Number.isFinite(seconds) || seconds <= 0) return null;
  return (bytes * 8) / seconds / 1_000_000;
}

async function measureDownload(bytes) {
  const start = Date.now();
  const response = await fetch(`https://speed.cloudflare.com/__down?bytes=${bytes}`, { cache: "no-store" });
  if (!response.ok) throw new Error(`download request failed: HTTP ${response.status}`);
  await response.arrayBuffer();
  return (Date.now() - start) / 1000;
}

async function measureUpload(bytes) {
  const start = Date.now();
  const response = await fetch("https://speed.cloudflare.com/__up", {
    method: "POST",
    body: Buffer.alloc(bytes),
  });
  if (!response.ok) throw new Error(`upload request failed: HTTP ${response.status}`);
  await response.arrayBuffer();
  return (Date.now() - start) / 1000;
}

async function runNetworkSpeedTests(testSelection = "both") {
  const tests = typeof testSelection === "string" ? testSelection : "both";
  const runDownload = tests === "download" || tests === "both";
  const runUpload = tests === "upload" || tests === "both";

  if (!runDownload && !runUpload) {
    return {
      content: [{ type: "text", text: "Invalid test selection. Use download, upload, or both." }],
      isError: true,
    };
  }

  const downloadBytes = 25 * 1024 * 1024;
  const uploadBytes = 10 * 1024 * 1024;
  let dlSeconds = NaN;
  let ulSeconds = NaN;
  const errors = [];

  if (runDownload) {
    try {
      dlSeconds = await measureDownload(downloadBytes);
    } catch (err) {
      errors.push(err.message);
    }
  }

  if (runUpload) {
    try {
      ulSeconds = await measureUpload(uploadBytes);
    } catch (err) {
      errors.push(err.message);
    }
  }

  const dlMbps = runDownload ? toMbps(downloadBytes, dlSeconds) : null;
  const ulMbps = runUpload ? toMbps(uploadBytes, ulSeconds) : null;

  const lines = ["Network Speed Test"];
  if (runDownload) {
    lines.push(dlMbps === null
      ? "- Download: unavailable"
      : `- Download: ${dlMbps.toFixed(2)} Mbps (${dlSeconds.toFixed(2)}s for 25 MiB)`);
  }
  if (runUpload) {
    lines.push(ulMbps === null
      ? "- Upload: unavailable"
      : `- Upload: ${ulMbps.toFixed(2)} Mbps (${ulSeconds.toFixed(2)}s for 10 MiB)`);
  }

  const response = {
    content: [{ type: "text", text: lines.join("\n") }],
    structuredContent: {
      downloadMbps: dlMbps,
      uploadMbps: ulMbps,
      downloadSeconds: Number.isFinite(dlSeconds) ? dlSeconds : null,
      uploadSeconds: Number.isFinite(ulSeconds) ? ulSeconds : null,
    },
  };

  if (errors.length > 0 || (runDownload && dlMbps === null) || (runUpload && ulMbps === null)) {
    response.isError = true;
    response.content[0].text += `\n\nDetails: ${errors.join("; ") || "speed test failed"}`;
  }

  return response;
}

function buildStructuredTextResponse(data) {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  };
}

function buildToolErrorResponse(err) {
  return {
    content: [{ type: "text", text: `Error: ${err.message}` }],
    isError: true,
  };
}

function handleToolCall(name, args, context = {}) {
  const sessionId = context.sessionId || "default";
  const cleanArgs = sanitizeToolArgs(args);

  const policyRejection = evaluateAccessPolicy(name, cleanArgs);
  if (policyRejection) {
    const blocked = buildPolicyDeniedResponse(policyRejection);
    logTool(name, cleanArgs, blocked);
    return blocked;
  }

  const needsApproval = PERMISSION_MODE !== "full" && permissionService.isRisky(name);

  if (needsApproval) {
    const commandText = typeof cleanArgs.command === "string" ? cleanArgs.command : "";
    const alreadyAllowed = sessionAutoApproveAllRisky.has(sessionId) ||
      (commandText && permissionService.isAllowedBySessionPattern(sessionId, commandText));

    if (!alreadyAllowed) {
      const hasApprovalToken = Boolean(args.approval_token);
      const isApproved = args.approve === true && hasApprovalToken
        ? permissionService.validateApprovalToken(sessionId, args.approval_token, name, cleanArgs)
        : false;

      if (!isApproved) {
        const approval = permissionService.requestApproval(sessionId, name, cleanArgs);
        return buildApprovalResponse(name, cleanArgs, approval);
      }

      if (PERMISSION_MODE === "full") {
        sessionAutoApproveAllRisky.add(sessionId);
      } else {
        if (name === "run_command" && args.remember_in_session === true && commandText) {
          permissionService.allowPatternForSession(sessionId, commandText);
        }
        if (args.remember_all_risky === true) {
          sessionAutoApproveAllRisky.add(sessionId);
        }
      }
    }
  }

  switch (name) {
    case "network_speed": {
      logTool(name, cleanArgs);
      return runNetworkSpeedTests(cleanArgs.tests).then((response) => {
        logTool(name, cleanArgs, response);
        return response;
      });
    }

    case "run_command": {
      const attempt = prepareRunCommandAttempt(sessionId, cleanArgs);
      if (attempt.suppressed) {
        const r = buildRunCommandSuppressionResponse(cleanArgs, attempt.reason);
        logTool(name, cleanArgs, r);
        return r;
      }

      logTool(name, cleanArgs);
      return runCommand(cleanArgs.command, cleanArgs.cwd, { permissionMode: PERMISSION_MODE }).then((result) => {
        recordRunCommandOutcome(sessionId, cleanArgs, result);
        logCommandPreview(cleanArgs, result);
        const r = { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        if (result.exitCode !== 0) r.isError = true;
        logTool(name, cleanArgs, r);
        return r;
      });
    }

    case "read_file": {
      try {
        const p = resolveUserPath(cleanArgs.path);
        const text = readFileSync(p, "utf-8");
        const r = { content: [{ type: "text", text: text.slice(0, 100_000) }] };
        logTool(name, cleanArgs, r);
        return r;
      } catch (err) {
        const r = { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
        logTool(name, cleanArgs, r);
        return r;
      }
    }

    case "write_file": {
      try {
        const p = resolveUserPath(cleanArgs.path);
        writeFileSync(p, cleanArgs.content);
        const r = { content: [{ type: "text", text: `Written to ${p}` }] };
        logTool(name, cleanArgs, r);
        return r;
      } catch (err) {
        const r = { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
        logTool(name, cleanArgs, r);
        return r;
      }
    }

    case "list_directory": {
      try {
        const dir = resolveUserPath(cleanArgs.path || "~");
        const entries = readdirSync(dir).map((entry) => {
          try {
            const s = statSync(join(dir, entry));
            return `${s.isDirectory() ? "d" : "-"} ${entry}`;
          } catch {
            return `? ${entry}`;
          }
        });
        const r = { content: [{ type: "text", text: entries.join("\n") }] };
        logTool(name, cleanArgs, r);
        return r;
      } catch (err) {
        const r = { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
        logTool(name, cleanArgs, r);
        return r;
      }
    }

    case "system_info": {
      const info = {
        hostname: hostname(),
        platform: platform(),
        arch: arch(),
        uptime: `${Math.floor(uptime() / 3600)}h ${Math.floor((uptime() % 3600) / 60)}m`,
        totalMemory: `${Math.round(totalmem() / 1024 / 1024 / 1024)}GB`,
        freeMemory: `${Math.round(freemem() / 1024 / 1024 / 1024)}GB`,
        homeDir: homedir(),
        nodeVersion: process.version,
      };
      logTool(name, cleanArgs);
      return { content: [{ type: "text", text: JSON.stringify(info, null, 2) }] };
    }

    case "read_image": {
      try {
        const p = resolveUserPath(cleanArgs.path);
        const ext = extname(p).toLowerCase().slice(1);
        const mimeMap = {
          png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
          gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
          pdf: "application/pdf", ico: "image/x-icon", bmp: "image/bmp",
        };
        const mimeType = mimeMap[ext] || "application/octet-stream";
        const buf = readFileSync(p);
        const base64 = buf.toString("base64");
        logTool(name, cleanArgs);

        if (mimeType.startsWith("image/")) {
          return {
            content: [
              { type: "image", data: base64, mimeType },
              { type: "text", text: `Image: ${p} (${mimeType}, ${buf.length} bytes)` },
            ],
          };
        }
        return {
          content: [
            { type: "text", text: `File: ${p} (${mimeType}, ${buf.length} bytes)\nBase64: ${base64.slice(0, 200)}${base64.length > 200 ? "..." : ""}` },
          ],
        };
      } catch (err) {
        const r = { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
        logTool(name, cleanArgs, r);
        return r;
      }
    }

    case "file_share_create": {
      logTool(name, cleanArgs);
      return shareFile(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "file_share_list": {
      logTool(name, cleanArgs);
      return Promise.resolve(listShares())
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "file_share_stop": {
      logTool(name, cleanArgs);
      return stopShare(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "run_agent": {
      const agentName = args.name;
      logTool(name, { name: agentName });
      return runAgentCapture(agentName).then((result) => {
        const output = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
        if (result.exitCode === 0) {
          return { content: [{ type: "text", text: `Scheduled task "${agentName}" completed.\n${output || "No output."}` }] };
        }
        return { content: [{ type: "text", text: `Scheduled task "${agentName}" failed (exit ${result.exitCode}).\n${output}` }], isError: true };
      }).catch((error) => {
        const available = error.available?.join(", ") || "none";
        return { content: [{ type: "text", text: `${error.message}. Available: ${available}` }], isError: true };
      });
    }

    case "desktop_screenshot":
    case "take_screenshot": {
      logTool(name, cleanArgs);

      return captureScreenshot(cleanArgs.path).then((screenshotPath) => {
        const png = readFileSync(screenshotPath);
        return {
          content: [
            { type: "image", data: png.toString("base64"), mimeType: "image/png" },
            { type: "text", text: `Screenshot saved to ${screenshotPath}` },
          ],
          structuredContent: { path: screenshotPath },
        };
      }).catch((err) => {
        return { content: [{ type: "text", text: `Screenshot failed: ${err.message}` }], isError: true };
      });
    }

    case "app_launch": {
      logTool(name, cleanArgs);
      return launchApp(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "app_search": {
      logTool(name, cleanArgs);
      return searchApps(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "process_list": {
      logTool(name, cleanArgs);
      return listProcesses(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "process_kill": {
      logTool(name, cleanArgs);
      return killProcess(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "window_list": {
      logTool(name, cleanArgs);
      return listWindows()
        .then((windows) => buildStructuredTextResponse({ count: windows.length, windows }))
        .catch(buildToolErrorResponse);
    }

    case "window_active": {
      logTool(name, cleanArgs);
      return activeWindow()
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "window_focus": {
      logTool(name, cleanArgs);
      return focusWindow(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "window_action": {
      logTool(name, cleanArgs);
      return windowAction(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "clipboard_read": {
      logTool(name, cleanArgs);
      return readClipboard()
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "clipboard_write": {
      logTool(name, cleanArgs);
      return writeClipboard(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "hotkey": {
      logTool(name, cleanArgs);
      return pressHotkey(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "key_press": {
      logTool(name, cleanArgs);
      return pressKey(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "type_text": {
      logTool(name, cleanArgs);
      return typeText(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "mouse_position": {
      logTool(name, cleanArgs);
      return mousePosition()
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "mouse_move": {
      logTool(name, cleanArgs);
      return mouseMove(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "mouse_click": {
      logTool(name, cleanArgs);
      return mouseClick(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "window_click": {
      logTool(name, cleanArgs);
      return windowClick(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "mouse_drag": {
      logTool(name, cleanArgs);
      return mouseDrag(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "mouse_scroll": {
      logTool(name, cleanArgs);
      return mouseScroll(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "desktop_capture_region": {
      logTool(name, cleanArgs);
      return captureRegion(cleanArgs)
        .then(({ imageBase64, mimeType, ...result }) => ({
          content: [
            { type: "image", data: imageBase64, mimeType },
            { type: "text", text: `Region screenshot saved to ${result.path} (${result.bytes} bytes)` },
          ],
          structuredContent: result,
        }))
        .catch(buildToolErrorResponse);
    }

    case "desktop_record_start": {
      logTool(name, cleanArgs);
      return startRecording(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "desktop_record_status": {
      logTool(name, cleanArgs);
      return recordingStatus(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "desktop_record_stop": {
      logTool(name, cleanArgs);
      return stopRecording(cleanArgs)
        .then(async (result) => {
          if (cleanArgs.share === true) {
            const share = await shareFile({
              path: result.path,
              ttlSeconds: cleanArgs.shareTtlSeconds,
              name: result.path ? undefined : "recording.mp4",
              provider: cleanArgs.shareProvider || "cloudflared",
            });
            return { ...result, share };
          }
          return result;
        })
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "ui_tree": {
      logTool(name, cleanArgs);
      return uiTree(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "ui_find": {
      logTool(name, cleanArgs);
      return uiFind(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "ui_click": {
      logTool(name, cleanArgs);
      return uiClick(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "ui_type": {
      logTool(name, cleanArgs);
      return uiType(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "ui_read_text": {
      logTool(name, cleanArgs);
      return uiReadText(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "ui_wait": {
      logTool(name, cleanArgs);
      return uiWait(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "browser_list_installed": {
      logTool(name, cleanArgs);
      return Promise.resolve(browserListInstalled(cleanArgs))
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "browser_open": {
      logTool(name, cleanArgs);
      return browserOpen(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "browser_new_tab": {
      logTool(name, cleanArgs);
      return browserNewTab(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "browser_list_pages": {
      logTool(name, cleanArgs);
      return browserListPages()
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "browser_navigate": {
      logTool(name, cleanArgs);
      return browserNavigate(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "browser_read_text": {
      logTool(name, cleanArgs);
      return browserReadText(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "browser_click": {
      logTool(name, cleanArgs);
      return browserClick(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "browser_type": {
      logTool(name, cleanArgs);
      return browserType(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "browser_wait": {
      logTool(name, cleanArgs);
      return browserWait(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "browser_screenshot": {
      logTool(name, cleanArgs);
      return browserScreenshot(cleanArgs)
        .then(({ imageBase64, mimeType, ...result }) => ({
          content: [
            { type: "image", data: imageBase64, mimeType },
            { type: "text", text: `Browser screenshot saved to ${result.path} (${result.bytes} bytes)` },
          ],
          structuredContent: result,
        }))
        .catch(buildToolErrorResponse);
    }

    case "browser_eval": {
      logTool(name, cleanArgs);
      return browserEval(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "browser_downloads": {
      logTool(name, cleanArgs);
      return browserDownloads()
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    case "browser_close": {
      logTool(name, cleanArgs);
      return browserClose(cleanArgs)
        .then((result) => buildStructuredTextResponse(result))
        .catch(buildToolErrorResponse);
    }

    default:
      return { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true };
  }
}

function handleJsonRpc(msg) {
  const { id, method, params } = msg;

  switch (method) {
    case "initialize":
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params?.protocolVersion || "2024-11-05",
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions:
            "This server gives you access to the user's machine. " +
            "You can run shell commands, read/write files, list directories, get system info, take screenshots, search/launch apps, list/kill processes, manage windows, use the clipboard, press hotkeys/keys, type text, move/click/drag/scroll the mouse, inspect/click/type Windows UI Automation elements, capture screen/window regions, record the desktop/window/region to MP4 when ffmpeg is available, and control Chromium-family browsers with Playwright DOM tools. " +
            "Prefer native shell/file/process tools first. For websites, use browser tools. For ordinary desktop apps, use UI Automation and window/clipboard tools. For games, launchers, DirectX/OpenGL apps, or rendered surfaces where UI Automation cannot see controls, use desktop_capture_region plus window-relative click/key/type/drag tools. Use desktop_record_start/status/stop when the user wants a video of the flow; if the user is remote, call desktop_record_stop with share=true or file_share_create to return a temporary view/download link. Use absolute screen coordinates only as a fallback.",
        },
      };

    case "notifications/initialized":
      return null;

    case "tools/list":
      return { jsonrpc: "2.0", id, result: { tools: TOOLS } };

    case "tools/call": {
      const result = handleToolCall(params.name, params.arguments || {}, msg.__context || {});
      if (result instanceof Promise) {
        return result.then((r) => ({ jsonrpc: "2.0", id, result: r }));
      }
      return { jsonrpc: "2.0", id, result };
    }

    case "ping":
      return { jsonrpc: "2.0", id, result: {} };

    default:
      if (!id) return null;
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      };
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString()));
    req.on("error", reject);
  });
}

async function handleMcpPost(req, res) {
  try {
    const body = await readBody(req);
    const parsed = JSON.parse(body);

    const sessionId = extractSessionId(req);

    if (Array.isArray(parsed)) {
      const results = [];
      for (const msg of parsed) {
        const m = { ...msg, __context: { sessionId } };
        const r = handleJsonRpc(m);
        const resolved = r instanceof Promise ? await r : r;
        if (resolved) results.push(resolved);
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(results));
      return;
    }

    const m = { ...parsed, __context: { sessionId } };
    let result = handleJsonRpc(m);
    if (result instanceof Promise) result = await result;
    if (result) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(result));
    } else {
      res.writeHead(204);
      res.end();
    }
  } catch {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32700, message: "Parse error" }, id: null }));
  }
}

export function startMcpServer(port = 0) {
  return new Promise((resolve, reject) => {
    const httpServer = http.createServer(async (req, res) => {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Mcp-Session-Id, Accept");
      res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id");

      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }

      const url = new URL(req.url, "http://localhost");

      if (req.method === "POST") {
        await handleMcpPost(req, res);
        return;
      }

      if (url.pathname === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok" }));
        return;
      }

      res.writeHead(404);
      res.end("Not found");
    });

    httpServer.on("error", reject);
    httpServer.listen(port, "127.0.0.1", () => {
      resolve({ httpServer, port: httpServer.address().port });
    });
  });
}
