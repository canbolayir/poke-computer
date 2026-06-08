import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { agentsDir } from "../core/paths.js";
import { createLogger } from "../core/log.js";

const log = createLogger("schedule");
const MIN_INTERVAL_MS = 10 * 60 * 1000;

export function parseInterval(token) {
  const match = token.match(/^(\d+)(m|h)$/);
  if (!match) return null;

  const value = parseInt(match[1], 10);
  const unit = match[2];
  const ms = unit === "h" ? value * 60 * 60 * 1000 : value * 60 * 1000;
  return ms < MIN_INTERVAL_MS ? null : ms;
}

export function readAgentFrontmatter(filePath) {
  try {
    const content = readFileSync(filePath, "utf-8");
    const match = content.match(/\/\*\*[\s\S]*?\*\//);
    if (!match) return {};

    const meta = {};
    for (const line of match[0].split("\n")) {
      const entry = line.match(/@(\w+)\s+(.*)/);
      if (!entry) continue;

      const key = entry[1].trim();
      const value = entry[2].replace(/\*\/$/, "").trim();
      if (key === "env") {
        if (!meta.env) meta.env = [];
        meta.env.push(value);
      } else {
        meta[key] = value;
      }
    }

    return meta;
  } catch {
    return {};
  }
}

function listAgentFiles() {
  const root = agentsDir();
  try {
    return readdirSync(root).filter((file) => file.endsWith(".js"));
  } catch {
    return [];
  }
}

function buildAgentRecord(file) {
  const root = agentsDir();
  const parts = file.replace(/\.js$/, "").split(".");
  if (parts.length < 2) return null;

  const intervalToken = parts[parts.length - 1];
  const name = parts.slice(0, -1).join(".");
  const intervalMs = parseInterval(intervalToken);
  if (!intervalMs) {
    log(`Skipping ${file}: invalid or too short interval (min 10m)`);
    return null;
  }

  const agentPath = join(root, file);
  return {
    name,
    file,
    path: agentPath,
    intervalToken,
    intervalMs,
    envFile: join(root, `.env.${name}`),
    meta: readAgentFrontmatter(agentPath),
  };
}

export function discoverAgents() {
  const root = agentsDir();
  if (!existsSync(root)) {
    mkdirSync(root, { recursive: true });
    return [];
  }

  return listAgentFiles().map(buildAgentRecord).filter(Boolean);
}

export function availableAgentNames() {
  return listAgentFiles().map((file) => file.split(".")[0]);
}

export function resolveAgentByName(name) {
  const agents = discoverAgents();
  const directMatch = agents.find((agent) => agent.name === name);
  if (directMatch) return { agent: directMatch, available: availableAgentNames() };

  const root = agentsDir();
  const file = listAgentFiles().find((candidate) => candidate.startsWith(`${name}.`));
  if (!file) return { agent: null, available: availableAgentNames() };

  const parts = file.replace(/\.js$/, "").split(".");
  const intervalToken = parts[parts.length - 1];
  return {
    agent: {
      name,
      file,
      path: join(root, file),
      intervalToken,
      intervalMs: parseInterval(intervalToken) || 0,
      envFile: join(root, `.env.${name}`),
      meta: readAgentFrontmatter(join(root, file)),
    },
    available: availableAgentNames(),
  };
}
