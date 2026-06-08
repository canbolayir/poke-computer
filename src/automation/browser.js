import { existsSync, readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { ENV } from "../core/product.js";
import { browserRoot } from "../core/paths.js";

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_TEXT_LENGTH = 100_000;
const BROWSER_ROOT = browserRoot();
const PROFILE_DIR = join(BROWSER_ROOT, "profile");
const DOWNLOADS_DIR = join(BROWSER_ROOT, "downloads");
const SCREENSHOTS_DIR = join(BROWSER_ROOT, "screenshots");

let context = null;
let activePage = null;
let browserInfo = null;
let launchPromise = null;
const downloads = [];

const BROWSER_ALIASES = new Map([
  ["auto", "auto"],
  ["google-chrome", "chrome"],
  ["chrome-stable", "chrome"],
  ["chrome-beta", "chrome-beta"],
  ["chrome-dev", "chrome-dev"],
  ["chrome-canary", "chrome-canary"],
  ["canary", "chrome-canary"],
  ["msedge", "edge"],
  ["microsoft-edge", "edge"],
  ["edge-stable", "edge"],
  ["edge-beta", "edge-beta"],
  ["edge-dev", "edge-dev"],
  ["edge-canary", "edge-canary"],
  ["brave-browser", "brave"],
  ["brave-beta", "brave-beta"],
  ["brave-dev", "brave-dev"],
  ["brave-nightly", "brave-nightly"],
  ["opera-gx", "opera-gx"],
  ["operagx", "opera-gx"],
  ["vivaldi-stable", "vivaldi"],
  ["arc-browser", "arc"],
  ["yandex-browser", "yandex"],
  ["ungoogled", "ungoogled-chromium"],
  ["ungoogled-chromium", "ungoogled-chromium"],
]);

const SUPPORTED_BROWSER_LABELS = new Map([
  ["chrome", "Google Chrome"],
  ["chrome-beta", "Google Chrome Beta"],
  ["chrome-dev", "Google Chrome Dev"],
  ["chrome-canary", "Google Chrome Canary"],
  ["edge", "Microsoft Edge"],
  ["edge-beta", "Microsoft Edge Beta"],
  ["edge-dev", "Microsoft Edge Dev"],
  ["edge-canary", "Microsoft Edge Canary"],
  ["brave", "Brave"],
  ["brave-beta", "Brave Beta"],
  ["brave-dev", "Brave Dev"],
  ["brave-nightly", "Brave Nightly"],
  ["chromium", "Chromium"],
  ["opera", "Opera"],
  ["opera-gx", "Opera GX"],
  ["vivaldi", "Vivaldi"],
  ["arc", "Arc"],
  ["yandex", "Yandex Browser"],
  ["thorium", "Thorium"],
  ["ungoogled-chromium", "Ungoogled Chromium"],
]);

const SUPPORTED_BROWSER_KEYS = new Set(SUPPORTED_BROWSER_LABELS.keys());

function expandHomePath(pathValue) {
  if (typeof pathValue !== "string" || pathValue.trim().length === 0) return null;
  return pathValue.replace(/^~(?=$|[\\/])/, homedir());
}

function resolveUserPath(pathValue) {
  return resolve(expandHomePath(pathValue) || pathValue);
}

function normalizeBrowserName(value) {
  if (typeof value !== "string" || value.trim().length === 0) return null;

  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");

  return BROWSER_ALIASES.get(normalized) || normalized;
}

function requestedBrowserKey(value) {
  const browser = normalizeBrowserName(value);
  if (!browser || browser === "auto") return null;
  if (!SUPPORTED_BROWSER_KEYS.has(browser)) {
    throw new Error(
      `Unsupported browser "${value}". Use one of: ${["auto", ...SUPPORTED_BROWSER_KEYS].join(", ")}, or pass browserPath.`,
    );
  }
  return browser;
}

function hasPathSeparator(pathValue) {
  return pathValue.includes("/") || pathValue.includes("\\");
}

function executableExtensions(command) {
  if (platform() !== "win32") return [""];
  if (/\.[a-z0-9]+$/i.test(command)) return [""];

  const extensions = (process.env.PATHEXT || ".EXE;.CMD;.BAT;.COM")
    .split(";")
    .filter(Boolean);
  return [...extensions, ""];
}

function resolveExecutableReference(pathValue) {
  const expanded = expandHomePath(pathValue);
  if (!expanded) return null;

  if (isAbsolute(expanded) || hasPathSeparator(expanded)) {
    return resolve(expanded);
  }

  const pathDirs = (process.env.PATH || "")
    .split(delimiter)
    .filter(Boolean);

  for (const pathDir of pathDirs) {
    for (const extension of executableExtensions(expanded)) {
      const candidate = join(pathDir, `${expanded}${extension}`);
      if (existsSync(candidate)) return resolve(candidate);
    }
  }

  return resolve(expanded);
}

function addBrowserCandidate(candidates, browser, paths) {
  const displayName = SUPPORTED_BROWSER_LABELS.get(browser) || browser;
  for (const candidatePath of paths.filter(Boolean)) {
    candidates.push({ browser, displayName, path: candidatePath });
  }
}

function chromiumBrowserCandidates() {
  const os = platform();
  const candidates = [];

  if (os === "win32") {
    const programFiles = process.env.ProgramFiles;
    const programFilesX86 = process.env["ProgramFiles(x86)"];
    const localAppData = process.env.LOCALAPPDATA;

    addBrowserCandidate(candidates, "chrome", [
      programFiles && join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
      programFilesX86 && join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
      localAppData && join(localAppData, "Google", "Chrome", "Application", "chrome.exe"),
      resolveExecutableReference("chrome.exe"),
    ]);
    addBrowserCandidate(candidates, "chrome-beta", [
      programFiles && join(programFiles, "Google", "Chrome Beta", "Application", "chrome.exe"),
      programFilesX86 && join(programFilesX86, "Google", "Chrome Beta", "Application", "chrome.exe"),
      localAppData && join(localAppData, "Google", "Chrome Beta", "Application", "chrome.exe"),
    ]);
    addBrowserCandidate(candidates, "chrome-dev", [
      programFiles && join(programFiles, "Google", "Chrome Dev", "Application", "chrome.exe"),
      programFilesX86 && join(programFilesX86, "Google", "Chrome Dev", "Application", "chrome.exe"),
      localAppData && join(localAppData, "Google", "Chrome Dev", "Application", "chrome.exe"),
    ]);
    addBrowserCandidate(candidates, "chrome-canary", [
      localAppData && join(localAppData, "Google", "Chrome SxS", "Application", "chrome.exe"),
    ]);
    addBrowserCandidate(candidates, "edge", [
      programFiles && join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
      programFilesX86 && join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
      localAppData && join(localAppData, "Microsoft", "Edge", "Application", "msedge.exe"),
      resolveExecutableReference("msedge.exe"),
    ]);
    addBrowserCandidate(candidates, "edge-beta", [
      programFiles && join(programFiles, "Microsoft", "Edge Beta", "Application", "msedge.exe"),
      programFilesX86 && join(programFilesX86, "Microsoft", "Edge Beta", "Application", "msedge.exe"),
      localAppData && join(localAppData, "Microsoft", "Edge Beta", "Application", "msedge.exe"),
    ]);
    addBrowserCandidate(candidates, "edge-dev", [
      programFiles && join(programFiles, "Microsoft", "Edge Dev", "Application", "msedge.exe"),
      programFilesX86 && join(programFilesX86, "Microsoft", "Edge Dev", "Application", "msedge.exe"),
      localAppData && join(localAppData, "Microsoft", "Edge Dev", "Application", "msedge.exe"),
    ]);
    addBrowserCandidate(candidates, "edge-canary", [
      localAppData && join(localAppData, "Microsoft", "Edge SxS", "Application", "msedge.exe"),
    ]);
    addBrowserCandidate(candidates, "brave", [
      programFiles && join(programFiles, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
      programFilesX86 && join(programFilesX86, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
      localAppData && join(localAppData, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
      resolveExecutableReference("brave.exe"),
    ]);
    addBrowserCandidate(candidates, "brave-beta", [
      programFiles && join(programFiles, "BraveSoftware", "Brave-Browser-Beta", "Application", "brave.exe"),
      localAppData && join(localAppData, "BraveSoftware", "Brave-Browser-Beta", "Application", "brave.exe"),
    ]);
    addBrowserCandidate(candidates, "brave-dev", [
      programFiles && join(programFiles, "BraveSoftware", "Brave-Browser-Dev", "Application", "brave.exe"),
      localAppData && join(localAppData, "BraveSoftware", "Brave-Browser-Dev", "Application", "brave.exe"),
    ]);
    addBrowserCandidate(candidates, "brave-nightly", [
      programFiles && join(programFiles, "BraveSoftware", "Brave-Browser-Nightly", "Application", "brave.exe"),
      localAppData && join(localAppData, "BraveSoftware", "Brave-Browser-Nightly", "Application", "brave.exe"),
    ]);
    addBrowserCandidate(candidates, "chromium", [
      programFiles && join(programFiles, "Chromium", "Application", "chrome.exe"),
      programFilesX86 && join(programFilesX86, "Chromium", "Application", "chrome.exe"),
      localAppData && join(localAppData, "Chromium", "Application", "chrome.exe"),
      resolveExecutableReference("chromium.exe"),
      resolveExecutableReference("chromium-browser.exe"),
    ]);
    addBrowserCandidate(candidates, "opera", [
      programFiles && join(programFiles, "Opera", "opera.exe"),
      programFilesX86 && join(programFilesX86, "Opera", "opera.exe"),
      localAppData && join(localAppData, "Programs", "Opera", "opera.exe"),
      resolveExecutableReference("opera.exe"),
    ]);
    addBrowserCandidate(candidates, "opera-gx", [
      programFiles && join(programFiles, "Opera GX", "opera.exe"),
      programFilesX86 && join(programFilesX86, "Opera GX", "opera.exe"),
      localAppData && join(localAppData, "Programs", "Opera GX", "opera.exe"),
    ]);
    addBrowserCandidate(candidates, "vivaldi", [
      programFiles && join(programFiles, "Vivaldi", "Application", "vivaldi.exe"),
      programFilesX86 && join(programFilesX86, "Vivaldi", "Application", "vivaldi.exe"),
      localAppData && join(localAppData, "Vivaldi", "Application", "vivaldi.exe"),
      resolveExecutableReference("vivaldi.exe"),
    ]);
    addBrowserCandidate(candidates, "arc", [
      localAppData && join(localAppData, "Programs", "Arc", "Arc.exe"),
      localAppData && join(localAppData, "Microsoft", "WindowsApps", "Arc.exe"),
      resolveExecutableReference("Arc.exe"),
    ]);
    addBrowserCandidate(candidates, "yandex", [
      programFiles && join(programFiles, "Yandex", "YandexBrowser", "Application", "browser.exe"),
      programFilesX86 && join(programFilesX86, "Yandex", "YandexBrowser", "Application", "browser.exe"),
      localAppData && join(localAppData, "Yandex", "YandexBrowser", "Application", "browser.exe"),
    ]);
    addBrowserCandidate(candidates, "thorium", [
      programFiles && join(programFiles, "Thorium", "Application", "thorium.exe"),
      localAppData && join(localAppData, "Thorium", "Application", "thorium.exe"),
      resolveExecutableReference("thorium.exe"),
    ]);
    addBrowserCandidate(candidates, "ungoogled-chromium", [
      programFiles && join(programFiles, "Ungoogled Chromium", "chrome.exe"),
      localAppData && join(localAppData, "Ungoogled Chromium", "chrome.exe"),
    ]);
  } else {
    addBrowserCandidate(candidates, "chrome", [
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      resolveExecutableReference("google-chrome"),
      resolveExecutableReference("google-chrome-stable"),
    ]);
    addBrowserCandidate(candidates, "chrome-beta", [
      resolveExecutableReference("google-chrome-beta"),
    ]);
    addBrowserCandidate(candidates, "chrome-dev", [
      resolveExecutableReference("google-chrome-unstable"),
    ]);
    addBrowserCandidate(candidates, "edge", [
      "/usr/bin/microsoft-edge",
      "/usr/bin/microsoft-edge-stable",
      resolveExecutableReference("microsoft-edge"),
      resolveExecutableReference("microsoft-edge-stable"),
    ]);
    addBrowserCandidate(candidates, "edge-beta", [
      resolveExecutableReference("microsoft-edge-beta"),
    ]);
    addBrowserCandidate(candidates, "edge-dev", [
      resolveExecutableReference("microsoft-edge-dev"),
    ]);
    addBrowserCandidate(candidates, "brave", [
      "/usr/bin/brave-browser",
      resolveExecutableReference("brave-browser"),
    ]);
    addBrowserCandidate(candidates, "brave-beta", [
      resolveExecutableReference("brave-browser-beta"),
    ]);
    addBrowserCandidate(candidates, "brave-nightly", [
      resolveExecutableReference("brave-browser-nightly"),
    ]);
    addBrowserCandidate(candidates, "chromium", [
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      resolveExecutableReference("chromium"),
      resolveExecutableReference("chromium-browser"),
    ]);
    addBrowserCandidate(candidates, "opera", [
      resolveExecutableReference("opera"),
      resolveExecutableReference("opera-stable"),
    ]);
    addBrowserCandidate(candidates, "vivaldi", [
      resolveExecutableReference("vivaldi"),
      resolveExecutableReference("vivaldi-stable"),
    ]);
    addBrowserCandidate(candidates, "yandex", [
      resolveExecutableReference("yandex-browser"),
    ]);
    addBrowserCandidate(candidates, "thorium", [
      resolveExecutableReference("thorium-browser"),
      resolveExecutableReference("thorium"),
    ]);
    addBrowserCandidate(candidates, "ungoogled-chromium", [
      resolveExecutableReference("ungoogled-chromium"),
    ]);
  }

  return uniqueCandidates(candidates);
}

function uniqueCandidates(candidates) {
  const seen = new Set();
  return candidates
    .filter((candidate) => candidate.path)
    .map((candidate) => ({
      ...candidate,
      path: resolveExecutableReference(candidate.path),
    }))
    .filter((candidate) => {
      if (!candidate.path) return false;
      const key = platform() === "win32" ? candidate.path.toLowerCase() : candidate.path;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function browserCandidatesFor(browser) {
  const requestedBrowser = requestedBrowserKey(browser ?? process.env[ENV.browser]);
  const candidates = chromiumBrowserCandidates();

  if (requestedBrowser) {
    return candidates.filter((candidate) => candidate.browser === requestedBrowser);
  }

  return candidates;
}

function detectBrowserFromPath(pathValue) {
  const normalized = pathValue.toLowerCase();
  const matches = [
    ["chrome-canary", "chrome sxs"],
    ["chrome-beta", "chrome beta"],
    ["chrome-dev", "chrome dev"],
    ["chrome", "chrome"],
    ["edge-canary", "edge sxs"],
    ["edge-beta", "edge beta"],
    ["edge-dev", "edge dev"],
    ["edge", "msedge"],
    ["brave-nightly", "brave-browser-nightly"],
    ["brave-beta", "brave-browser-beta"],
    ["brave-dev", "brave-browser-dev"],
    ["brave", "brave"],
    ["opera-gx", "opera gx"],
    ["opera", "opera"],
    ["vivaldi", "vivaldi"],
    ["arc", "arc"],
    ["yandex", "yandex"],
    ["thorium", "thorium"],
    ["ungoogled-chromium", "ungoogled"],
    ["chromium", "chromium"],
  ];

  return matches.find(([, pattern]) => normalized.includes(pattern))?.[0] || "custom-chromium";
}

function browserSelectionFromPath(pathValue, source, browser) {
  const executablePath = resolveExecutableReference(pathValue);
  if (!executablePath || !existsSync(executablePath)) {
    throw new Error(`${source} does not exist or is not executable: ${pathValue}`);
  }

  const browserKey = requestedBrowserKey(browser) || detectBrowserFromPath(executablePath);
  return {
    executablePath,
    browser: browserKey,
    displayName: SUPPORTED_BROWSER_LABELS.get(browserKey) || "Custom Chromium",
    source,
  };
}

function findBrowserExecutable(options = {}) {
  if (options.browserPath) {
    return browserSelectionFromPath(options.browserPath, "browserPath", options.browser);
  }

  if (process.env[ENV.browserPath]) {
    return browserSelectionFromPath(process.env[ENV.browserPath], ENV.browserPath, options.browser);
  }

  const candidates = browserCandidatesFor(options.browser);
  const found = candidates.find((candidate) => existsSync(candidate.path));
  if (!found) {
    const requestedBrowser = requestedBrowserKey(options.browser ?? process.env[ENV.browser]);
    const scope = requestedBrowser
      ? SUPPORTED_BROWSER_LABELS.get(requestedBrowser)
      : "Chromium-based";
    throw new Error(
      `No ${scope} browser executable found. Pass browserPath or set POKE_COMPUTER_BROWSER_PATH to a Chromium-based executable.`,
    );
  }

  return {
    executablePath: found.path,
    browser: found.browser,
    displayName: found.displayName,
    source: options.browser || process.env[ENV.browser] ? "browser" : "auto",
  };
}

function browserRequestIsExplicit(options = {}) {
  return Boolean(options.browserPath || process.env[ENV.browserPath] || options.browser || process.env[ENV.browser]);
}

function sameExecutablePath(a, b) {
  if (!a || !b) return false;
  const left = resolveExecutableReference(a);
  const right = resolveExecutableReference(b);
  return platform() === "win32"
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

async function closeCurrentContext() {
  if (context) await context.close();
  context = null;
  activePage = null;
  browserInfo = null;
}

function attachPage(page) {
  activePage = page;
  page.setDefaultTimeout(DEFAULT_TIMEOUT_MS);
  page.on("download", async (download) => {
    const item = {
      url: download.url(),
      suggestedFilename: download.suggestedFilename(),
      timestamp: new Date().toISOString(),
      path: null,
      failure: null,
    };
    downloads.push(item);

    try {
      item.path = await download.path();
    } catch (err) {
      item.failure = err.message;
    }
  });
}

async function ensureContext(options = {}) {
  if (context && browserRequestIsExplicit(options)) {
    const requested = findBrowserExecutable(options);
    if (!sameExecutablePath(requested.executablePath, browserInfo?.executablePath)) {
      await closeCurrentContext();
    }
  }

  if (context) return context;
  if (launchPromise) return launchPromise;

  launchPromise = (async () => {
    await mkdir(PROFILE_DIR, { recursive: true });
    await mkdir(DOWNLOADS_DIR, { recursive: true });
    await mkdir(SCREENSHOTS_DIR, { recursive: true });

    const browserSelection = findBrowserExecutable(options);
    const { executablePath } = browserSelection;
    context = await chromium.launchPersistentContext(PROFILE_DIR, {
      executablePath,
      headless: false,
      acceptDownloads: true,
      downloadsPath: DOWNLOADS_DIR,
      viewport: null,
      args: [
        "--start-maximized",
        "--disable-features=Translate",
      ],
    });

    browserInfo = {
      browser: browserSelection.browser,
      displayName: browserSelection.displayName,
      executablePath,
      profileDir: PROFILE_DIR,
      downloadsDir: DOWNLOADS_DIR,
      source: browserSelection.source,
    };

    context.setDefaultTimeout(DEFAULT_TIMEOUT_MS);
    context.on("page", attachPage);

    const pages = context.pages();
    for (const page of pages) attachPage(page);
    activePage = pages[0] || await context.newPage();
    attachPage(activePage);

    return context;
  })();

  try {
    return await launchPromise;
  } finally {
    launchPromise = null;
  }
}

export function browserListInstalled(args = {}) {
  const candidates = browserCandidatesFor(args.browser);
  const installed = candidates
    .filter((candidate) => existsSync(candidate.path))
    .map((candidate) => ({
      browser: candidate.browser,
      displayName: candidate.displayName,
      executablePath: candidate.path,
    }));

  return {
    supportedBrowsers: Array.from(SUPPORTED_BROWSER_LABELS, ([browser, displayName]) => ({ browser, displayName })),
    installed,
    defaultBrowser: installed[0] || null,
    env: {
      [ENV.browser]: process.env[ENV.browser] || null,
      [ENV.browserPath]: process.env[ENV.browserPath] || null,
    },
  };
}

async function getPage(pageIndex) {
  const ctx = await ensureContext();
  const pages = ctx.pages().filter((page) => !page.isClosed());

  if (pages.length === 0) {
    activePage = await ctx.newPage();
    attachPage(activePage);
    return activePage;
  }

  if (Number.isFinite(Number(pageIndex))) {
    const page = pages[Number(pageIndex)];
    if (!page) throw new Error(`No browser page at index ${pageIndex}.`);
    activePage = page;
    return page;
  }

  if (activePage && !activePage.isClosed()) return activePage;
  activePage = pages[pages.length - 1];
  return activePage;
}

function summarizePage(page, index) {
  return {
    index,
    url: page.url(),
    title: null,
    isActive: page === activePage,
  };
}

async function summarizePages() {
  const ctx = await ensureContext();
  const pages = ctx.pages().filter((page) => !page.isClosed());
  const summaries = [];

  for (let i = 0; i < pages.length; i++) {
    const summary = summarizePage(pages[i], i);
    try {
      summary.title = await pages[i].title();
    } catch {
      summary.title = null;
    }
    summaries.push(summary);
  }

  return summaries;
}

function buildLocator(page, args = {}) {
  let locator = null;
  const exact = args.exact === true;

  if (args.selector) {
    locator = page.locator(args.selector);
  } else if (args.role) {
    const options = {};
    if (args.name) options.name = args.name;
    if (args.name) options.exact = exact;
    locator = page.getByRole(args.role, options);
  } else if (args.label) {
    locator = page.getByLabel(args.label, { exact });
  } else if (args.placeholder) {
    locator = page.getByPlaceholder(args.placeholder, { exact });
  } else if (args.altText) {
    locator = page.getByAltText(args.altText, { exact });
  } else if (args.title) {
    locator = page.getByTitle(args.title, { exact });
  } else if (args.testId) {
    locator = page.getByTestId(args.testId);
  } else if (args.text) {
    locator = page.getByText(args.text, { exact });
  }

  if (!locator) return null;

  const index = Number.isFinite(Number(args.index)) ? Number(args.index) : 0;
  return locator.nth(index);
}

function buildTypeLocatorArgs(args = {}) {
  const locatorArgs = { ...args };
  if (typeof args.matchText === "string") {
    locatorArgs.text = args.matchText;
  } else {
    delete locatorArgs.text;
  }
  return locatorArgs;
}

async function withPageInfo(page, extra = {}) {
  return {
    ...extra,
    page: {
      index: (await ensureContext()).pages().filter((item) => !item.isClosed()).indexOf(page),
      url: page.url(),
      title: await page.title().catch(() => null),
    },
  };
}

export async function browserOpen(args = {}) {
  await ensureContext(args);
  const page = args.newTab ? await context.newPage() : await getPage(args.pageIndex);
  attachPage(page);

  if (args.url) {
    await page.goto(args.url, {
      waitUntil: args.waitUntil || "domcontentloaded",
      timeout: Number(args.timeoutMs || DEFAULT_TIMEOUT_MS),
    });
  }

  activePage = page;
  return {
    opened: true,
    browser: browserInfo,
    pages: await summarizePages(),
  };
}

export async function browserNewTab(args = {}) {
  return browserOpen({ ...args, newTab: true });
}

export async function browserListPages() {
  await ensureContext();
  return {
    browser: browserInfo,
    pages: await summarizePages(),
  };
}

export async function browserNavigate(args = {}) {
  if (!args.url || typeof args.url !== "string") throw new Error("url is required.");
  const page = await getPage(args.pageIndex);
  await page.goto(args.url, {
    waitUntil: args.waitUntil || "domcontentloaded",
    timeout: Number(args.timeoutMs || DEFAULT_TIMEOUT_MS),
  });
  activePage = page;
  return withPageInfo(page, { navigated: true });
}

export async function browserReadText(args = {}) {
  const page = await getPage(args.pageIndex);
  const locator = buildLocator(page, args);
  const limit = Math.min(Math.max(Number(args.limit || MAX_TEXT_LENGTH), 1), MAX_TEXT_LENGTH);
  let text;

  if (locator) {
    await locator.waitFor({ state: args.state || "visible", timeout: Number(args.timeoutMs || DEFAULT_TIMEOUT_MS) });
    text = await locator.innerText({ timeout: Number(args.timeoutMs || DEFAULT_TIMEOUT_MS) });
  } else {
    text = await page.locator("body").innerText({ timeout: Number(args.timeoutMs || DEFAULT_TIMEOUT_MS) });
  }

  text = String(text || "");
  return withPageInfo(page, {
    text: text.slice(0, limit),
    length: text.length,
    truncated: text.length > limit,
  });
}

export async function browserClick(args = {}) {
  const page = await getPage(args.pageIndex);

  if (Number.isFinite(Number(args.x)) && Number.isFinite(Number(args.y))) {
    await page.mouse.click(Number(args.x), Number(args.y), {
      button: args.button || "left",
      clickCount: args.double ? 2 : 1,
    });
    return withPageInfo(page, { clicked: true, method: "coordinates", x: Number(args.x), y: Number(args.y) });
  }

  const locator = buildLocator(page, args);
  if (!locator) throw new Error("Provide selector, role/name, text, label, placeholder, testId, title, altText, or x/y.");

  await locator.click({
    timeout: Number(args.timeoutMs || DEFAULT_TIMEOUT_MS),
    button: args.button || "left",
    clickCount: args.double ? 2 : 1,
  });
  activePage = page;
  return withPageInfo(page, { clicked: true, method: "locator" });
}

export async function browserType(args = {}) {
  if (typeof args.text !== "string") throw new Error("text is required.");
  const page = await getPage(args.pageIndex);
  const locator = buildLocator(page, buildTypeLocatorArgs(args));

  if (!locator) {
    await page.keyboard.type(args.text, { delay: Number(args.delayMs || 0) });
    if (args.pressEnter) await page.keyboard.press("Enter");
    return withPageInfo(page, { typed: true, method: "keyboard", length: args.text.length });
  }

  await locator.waitFor({ state: args.state || "visible", timeout: Number(args.timeoutMs || DEFAULT_TIMEOUT_MS) });
  if (args.clear !== false) {
    await locator.fill(args.text, { timeout: Number(args.timeoutMs || DEFAULT_TIMEOUT_MS) });
  } else {
    await locator.pressSequentially(args.text, { delay: Number(args.delayMs || 0), timeout: Number(args.timeoutMs || DEFAULT_TIMEOUT_MS) });
  }
  if (args.pressEnter) await locator.press("Enter");

  return withPageInfo(page, { typed: true, method: args.clear === false ? "pressSequentially" : "fill", length: args.text.length });
}

export async function browserWait(args = {}) {
  const page = await getPage(args.pageIndex);
  const timeout = Number(args.timeoutMs || DEFAULT_TIMEOUT_MS);
  const locator = buildLocator(page, args);

  if (locator) {
    await locator.waitFor({ state: args.state || "visible", timeout });
    return withPageInfo(page, { waited: true, target: "locator" });
  }

  if (args.url) {
    await page.waitForURL(args.url, { timeout });
    return withPageInfo(page, { waited: true, target: "url" });
  }

  await page.waitForLoadState(args.state || "domcontentloaded", { timeout });
  return withPageInfo(page, { waited: true, target: "loadState" });
}

export async function browserScreenshot(args = {}) {
  const page = await getPage(args.pageIndex);
  const targetPath = args.path
    ? resolveUserPath(args.path)
    : join(SCREENSHOTS_DIR, `browser-${Date.now()}.png`);

  await mkdir(dirname(targetPath), { recursive: true });
  await page.screenshot({
    path: targetPath,
    fullPage: args.fullPage !== false,
    type: "png",
  });

  const png = readFileSync(targetPath);
  return {
    ...(await withPageInfo(page, { path: targetPath, bytes: png.length })),
    imageBase64: png.toString("base64"),
    mimeType: "image/png",
  };
}

export async function browserEval(args = {}) {
  if (!args.script || typeof args.script !== "string") throw new Error("script is required.");
  const page = await getPage(args.pageIndex);
  const result = await page.evaluate(async ({ script, arg }) => {
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

    function toJsonSafe(value, depth = 0, seen = new WeakSet()) {
      if (value === null || value === undefined) return value;
      const type = typeof value;
      if (type === "string" || type === "number" || type === "boolean") return value;
      if (type === "bigint") return value.toString();
      if (type === "function" || type === "symbol") return String(value);
      if (depth > 5) return "[MaxDepth]";

      if (type === "object") {
        if (seen.has(value)) return "[Circular]";
        seen.add(value);
      }

      if (value instanceof Date) return value.toISOString();
      if (value instanceof Error) {
        return {
          name: value.name,
          message: value.message,
          stack: value.stack,
        };
      }
      if (value instanceof URL) return value.href;
      const LocationCtor = globalThis.Location;
      if (typeof LocationCtor !== "undefined" && value instanceof LocationCtor) {
        return {
          href: value.href,
          protocol: value.protocol,
          host: value.host,
          pathname: value.pathname,
          search: value.search,
          hash: value.hash,
        };
      }
      const ElementCtor = globalThis.Element;
      if (typeof ElementCtor !== "undefined" && value instanceof ElementCtor) {
        return {
          tagName: value.tagName,
          id: value.id || null,
          className: typeof value.className === "string" ? value.className : null,
          text: value.textContent?.trim().slice(0, 500) || "",
        };
      }
      const NodeListCtor = globalThis.NodeList;
      if (typeof NodeListCtor !== "undefined" && value instanceof NodeListCtor) {
        return Array.from(value).slice(0, 100).map((item) => toJsonSafe(item, depth + 1, seen));
      }
      const HTMLCollectionCtor = globalThis.HTMLCollection;
      if (typeof HTMLCollectionCtor !== "undefined" && value instanceof HTMLCollectionCtor) {
        return Array.from(value).slice(0, 100).map((item) => toJsonSafe(item, depth + 1, seen));
      }
      if (Array.isArray(value)) {
        return value.slice(0, 1000).map((item) => toJsonSafe(item, depth + 1, seen));
      }
      if (value instanceof Map) {
        return Object.fromEntries(Array.from(value.entries()).map(([key, item]) => [String(key), toJsonSafe(item, depth + 1, seen)]));
      }
      if (value instanceof Set) {
        return Array.from(value).slice(0, 1000).map((item) => toJsonSafe(item, depth + 1, seen));
      }

      const output = {};
      for (const key of Object.keys(value).slice(0, 200)) {
        output[key] = toJsonSafe(value[key], depth + 1, seen);
      }
      return output;
    }

    async function runAsFunctionBody() {
      const fn = new AsyncFunction("arg", script);
      return fn(arg);
    }

    async function runAsExpression() {
      const fn = new AsyncFunction("arg", `return (${script});`);
      return fn(arg);
    }

    let value = await runAsFunctionBody();
    if (value === undefined && !/\breturn\b/.test(script)) {
      try {
        value = await runAsExpression();
      } catch {
        // Keep the original undefined result for statement-style scripts.
      }
    }

    return toJsonSafe(value);
  }, { script: args.script, arg: args.arg ?? null });

  return withPageInfo(page, { result });
}

export async function browserDownloads() {
  await ensureContext();
  return {
    downloads: downloads.slice(-50),
    downloadsDir: DOWNLOADS_DIR,
  };
}

export async function browserClose(args = {}) {
  if (!context) return { closed: true, alreadyClosed: true };

  if (Number.isFinite(Number(args.pageIndex)) && args.all !== true) {
    const pages = context.pages().filter((page) => !page.isClosed());
    const page = pages[Number(args.pageIndex)];
    if (!page) throw new Error(`No browser page at index ${args.pageIndex}.`);
    await page.close();
    if (activePage === page) activePage = null;
    return { closed: true, scope: "page", pages: await summarizePages() };
  }

  await closeCurrentContext();
  return { closed: true, scope: "browser" };
}
