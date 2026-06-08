import http from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, extname, resolve } from "node:path";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { PokeTunnel, getToken } from "poke";
import { ENV, PRODUCT } from "../core/product.js";

const DEFAULT_TTL_SECONDS = 60 * 60;
const MAX_SHARE_BYTES = 1024 * 1024 * 1024;
const MAX_RESPONSE_CHUNK_BYTES = 32 * 1024 * 1024;
const CLOUDFLARED_URL_PATTERN = /https:\/\/[-a-z0-9]+\.trycloudflare\.com/i;

const shares = new Map();

function expandHomePath(pathValue) {
  if (typeof pathValue !== "string" || pathValue.trim().length === 0) return null;
  return pathValue.replace(/^~(?=$|[\\/])/, homedir());
}

function resolveUserPath(pathValue) {
  return resolve(expandHomePath(pathValue) || pathValue);
}

function contentTypeFor(pathValue) {
  const ext = extname(pathValue).toLowerCase();
  const map = {
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
    ".mkv": "video/x-matroska",
    ".webm": "video/webm",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".txt": "text/plain; charset=utf-8",
    ".json": "application/json",
    ".zip": "application/zip",
  };
  return map[ext] || "application/octet-stream";
}

function safeDownloadName(pathValue, name) {
  return String(name || basename(pathValue) || "download.bin").replace(/[\\/:*?"<>|]+/g, "_");
}

function buildDownloadUrl(tunnelUrl, token, name) {
  const base = tunnelUrl.replace(/\/$/, "");
  return `${base}/download/${encodeURIComponent(token)}/${encodeURIComponent(name)}`;
}

function execFilePromise(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, {
      windowsHide: true,
      timeout: 5000,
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

async function findCloudflaredExecutable() {
  const candidates = [
    process.env[ENV.cloudflaredPath],
    "cloudflared",
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      await execFilePromise(candidate, ["--version"]);
      return candidate;
    } catch {}
  }

  throw new Error("cloudflared was not found. Install it and add it to PATH, or set POKE_COMPUTER_CLOUDFLARED_PATH to cloudflared.exe.");
}

async function closeShareRecord(record) {
  clearTimeout(record.timer);
  shares.delete(record.id);

  if (record.tunnel) {
    try {
      await record.tunnel.stop();
    } catch {}
  }

  if (record.process && record.process.exitCode === null && !record.process.killed) {
    try {
      record.process.kill("SIGTERM");
    } catch {}
  }

  await new Promise((resolve) => {
    try {
      record.server.close(resolve);
    } catch {
      resolve();
    }
  });
}

function parseRange(rangeHeader, size) {
  if (!rangeHeader) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(String(rangeHeader).trim());
  if (!match) return null;

  let start;
  let end;

  if (match[1] === "" && match[2] === "") return null;

  if (match[1] === "") {
    const suffixLength = Number(match[2]);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return null;
    start = Math.max(size - suffixLength, 0);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === "" ? size - 1 : Number(match[2]);
  }

  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || start >= size) {
    return null;
  }

  return {
    start,
    end: Math.min(end, size - 1),
  };
}

function clampRange(range, size) {
  const start = Math.min(Math.max(range?.start ?? 0, 0), Math.max(size - 1, 0));
  const requestedEnd = Math.min(range?.end ?? size - 1, size - 1);
  return {
    start,
    end: Math.min(requestedEnd, start + MAX_RESPONSE_CHUNK_BYTES - 1),
  };
}

function streamRange({ req, res, filePath, name, size, contentType, range }) {
  const chunkSize = range.end - range.start + 1;
  const partial = range.start !== 0 || range.end !== size - 1;
  const headers = {
    "Content-Type": contentType,
    "Content-Length": String(chunkSize),
    "Content-Disposition": `attachment; filename="${name.replace(/"/g, "")}"`,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };

  if (partial) {
    headers["Content-Range"] = `bytes ${range.start}-${range.end}/${size}`;
  }

  res.writeHead(partial ? 206 : 200, headers);

  if (req.method === "HEAD") {
    res.end();
    return;
  }

  createReadStream(filePath, { start: range.start, end: range.end }).pipe(res);
}

function createServerForFile({ filePath, token, name, size, contentType }) {
  return http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://localhost");
    const expectedPath = `/download/${encodeURIComponent(token)}/${encodeURIComponent(name)}`;
    const playerPath = `/view/${encodeURIComponent(token)}`;

    if (url.pathname !== expectedPath && url.pathname !== playerPath) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, {
        "Content-Type": "text/plain; charset=utf-8",
        Allow: "GET, HEAD",
      });
      res.end("Method not allowed");
      return;
    }

    if (url.pathname === playerPath) {
      const downloadPath = expectedPath;
      const html = `<!doctype html>
<meta charset="utf-8">
<title>${name}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<body style="margin:0;background:#111;color:#eee;font-family:system-ui,sans-serif">
<video controls autoplay style="width:100vw;height:100vh;object-fit:contain" src="${downloadPath}"></video>
<a href="${downloadPath}" download="${name}" style="position:fixed;left:12px;bottom:12px;color:#fff;background:#222;padding:8px 10px;border-radius:6px">Download</a>
</body>`;
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": String(Buffer.byteLength(html)),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(html);
      return;
    }

    const parsedRange = parseRange(req.headers.range, size);
    if (req.headers.range && !parsedRange) {
      res.writeHead(416, {
        "Content-Range": `bytes */${size}`,
        "Accept-Ranges": "bytes",
      });
      res.end();
      return;
    }

    const range = clampRange(parsedRange, size);
    streamRange({ req, res, filePath, name, size, contentType, range });
  });
}

async function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve(server.address().port);
    });
  });
}

async function startPokeTunnel(port, token, downloadName, id) {
  const authToken = getToken();
  if (!authToken) {
    throw new Error("No Poke auth token available. Log in to Poke before creating a Poke file share.");
  }

  const tunnel = new PokeTunnel({
    url: `http://127.0.0.1:${port}`,
    name: `${PRODUCT.slug}-file-share`,
    token: authToken,
    cleanupOnStop: true,
    syncIntervalMs: 0,
  });

  const infoResult = await tunnel.start();
  const baseUrl = infoResult.tunnelUrl.replace(/\/$/, "");

  return {
    provider: "poke",
    tunnel,
    process: null,
    baseUrl,
    url: buildDownloadUrl(baseUrl, token, downloadName),
    viewUrl: `${baseUrl}/view/${encodeURIComponent(token)}`,
    id,
  };
}

async function startCloudflaredTunnel(port, token, downloadName, id) {
  const executable = await findCloudflaredExecutable();
  const child = spawn(executable, [
    "tunnel",
    "--url",
    `http://127.0.0.1:${port}`,
    "--no-autoupdate",
  ], {
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
  });

  const chunks = [];
  let publicUrl = null;

  try {
    publicUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error("cloudflared did not produce a public URL in time."));
      }, 30_000);

      function cleanup() {
        clearTimeout(timer);
        child.stderr.off("data", onData);
        child.off("error", onError);
        child.off("exit", onExit);
      }

      function onData(chunk) {
        const text = String(chunk);
        chunks.push(text);
        const match = CLOUDFLARED_URL_PATTERN.exec(text);
        if (match) {
          cleanup();
          resolve(match[0]);
        }
      }

      function onError(err) {
        cleanup();
        reject(err);
      }

      function onExit(code) {
        cleanup();
        reject(new Error(chunks.join("").trim() || `cloudflared exited before creating a tunnel (code ${code}).`));
      }

      child.stderr.on("data", onData);
      child.once("error", onError);
      child.once("exit", onExit);
    });
  } catch (err) {
    try {
      child.kill("SIGTERM");
    } catch {}
    throw err;
  }

  const baseUrl = publicUrl.replace(/\/$/, "");
  return {
    provider: "cloudflared",
    tunnel: null,
    process: child,
    baseUrl,
    url: buildDownloadUrl(baseUrl, token, downloadName),
    viewUrl: `${baseUrl}/view/${encodeURIComponent(token)}`,
    id,
  };
}

export async function shareFile({
  path,
  name,
  ttlSeconds = DEFAULT_TTL_SECONDS,
  maxBytes = MAX_SHARE_BYTES,
  provider = "cloudflared",
} = {}) {
  if (!path || typeof path !== "string") throw new Error("path is required.");

  const filePath = resolveUserPath(path);
  const info = await stat(filePath);
  if (!info.isFile()) throw new Error("path must point to a file.");

  const limit = Math.min(Math.max(Number(maxBytes || MAX_SHARE_BYTES), 1), MAX_SHARE_BYTES);
  if (info.size > limit) {
    throw new Error(`File is too large to share through the Poke tunnel (${info.size} bytes > ${limit} bytes). Save it locally or record a shorter/lower-fps clip.`);
  }

  const token = randomBytes(24).toString("base64url");
  const id = `share-${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const downloadName = safeDownloadName(filePath, name);
  const contentType = contentTypeFor(filePath);
  const expiresInSeconds = Math.min(Math.max(Number(ttlSeconds || DEFAULT_TTL_SECONDS), 30), 24 * 60 * 60);
  const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);

  const server = createServerForFile({
    filePath,
    token,
    name: downloadName,
    size: info.size,
    contentType,
  });
  const port = await listen(server);

  const normalizedProvider = String(provider || "cloudflared").toLowerCase();
  if (!["cloudflared", "poke"].includes(normalizedProvider)) {
    server.close();
    throw new Error("provider must be one of: cloudflared, poke.");
  }

  try {
    const tunnelInfo = normalizedProvider === "poke"
      ? await startPokeTunnel(port, token, downloadName, id)
      : await startCloudflaredTunnel(port, token, downloadName, id);

    const record = {
      id,
      filePath,
      name: downloadName,
      size: info.size,
      contentType,
      provider: tunnelInfo.provider,
      url: tunnelInfo.url,
      viewUrl: tunnelInfo.viewUrl,
      baseUrl: tunnelInfo.baseUrl,
      tunnel: tunnelInfo.tunnel,
      process: tunnelInfo.process,
      server,
      port,
      createdAt: new Date(),
      expiresAt,
      timer: null,
    };

    record.timer = setTimeout(() => {
      closeShareRecord(record).catch(() => {});
    }, expiresInSeconds * 1000);
    record.timer.unref?.();
    shares.set(id, record);

    return {
      shared: true,
      id,
      provider: tunnelInfo.provider,
      url: tunnelInfo.url,
      viewUrl: tunnelInfo.viewUrl,
      path: filePath,
      name: downloadName,
      bytes: info.size,
      contentType,
      expiresAt: expiresAt.toISOString(),
      ttlSeconds: expiresInSeconds,
      maxBytes: limit,
      chunkBytes: MAX_RESPONSE_CHUNK_BYTES,
    };
  } catch (err) {
    try {
      server.close();
    } catch {}
    throw err;
  }
}

export function listShares() {
  const items = Array.from(shares.values()).map((record) => ({
    id: record.id,
    provider: record.provider,
    url: record.url,
    viewUrl: record.viewUrl,
    path: record.filePath,
    name: record.name,
    bytes: record.size,
    contentType: record.contentType,
    createdAt: record.createdAt.toISOString(),
    expiresAt: record.expiresAt.toISOString(),
  }));

  return {
    count: items.length,
    shares: items,
  };
}

export async function stopShare({ id } = {}) {
  if (!id) throw new Error("id is required.");
  const record = shares.get(id);
  if (!record) throw new Error(`No active share found for id ${id}.`);

  await closeShareRecord(record);
  return {
    stopped: true,
    id,
  };
}
