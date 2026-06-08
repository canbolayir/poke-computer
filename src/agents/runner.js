import { execFile } from "node:child_process";
import { existsSync, lstatSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { createLogger } from "../core/log.js";
import { agentsDir, packageRoot } from "../core/paths.js";
import { parseEnvFile } from "./env.js";
import { resolveAgentByName } from "./manifest.js";

const log = createLogger("task");
const AGENT_TIMEOUT_MS = 5 * 60 * 1000;
const OUTPUT_LIMIT_BYTES = 1024 * 1024;

function ensureNodeModulesLink() {
  const source = join(packageRoot, "node_modules");
  const target = join(agentsDir(), "node_modules");

  if (!existsSync(source)) return;

  try {
    const stat = lstatSync(target);
    if (stat.isSymbolicLink()) return;
  } catch {}

  try {
    const type = process.platform === "win32" ? "junction" : "dir";
    symlinkSync(source, target, type);
  } catch {}
}

export function runAgentProcess(agent) {
  const agentEnv = parseEnvFile(agent.envFile);
  const env = { ...process.env, ...agentEnv };

  ensureNodeModulesLink();
  log(`Running scheduled task: ${agent.name} (${agent.file})`);

  return new Promise((resolve) => {
    execFile(process.execPath, [agent.path], {
      env,
      timeout: AGENT_TIMEOUT_MS,
      maxBuffer: OUTPUT_LIMIT_BYTES,
      cwd: agentsDir(),
      windowsHide: true,
      encoding: "utf-8",
    }, (error, stdout = "", stderr = "") => {
      const result = {
        agent,
        exitCode: error ? (typeof error.code === "number" ? error.code : 1) : 0,
        stdout: String(stdout || ""),
        stderr: String(stderr || ""),
      };

      if (result.stdout.trim()) log(`[${agent.name}] ${result.stdout.trim()}`);
      if (result.stderr.trim()) log(`[${agent.name}] stderr: ${result.stderr.trim()}`);
      if (error) log(`[${agent.name}] exited with code ${result.exitCode}`);
      else log(`[${agent.name}] completed`);

      resolve(result);
    });
  });
}

export async function runAgentCapture(name) {
  const { agent, available } = resolveAgentByName(name);
  if (!agent) {
    const error = new Error(`Scheduled task "${name}" not found in ${agentsDir()}`);
    error.available = available;
    throw error;
  }

  return runAgentProcess(agent);
}

export async function runAgent(name) {
  try {
    await runAgentCapture(name);
  } catch (error) {
    console.error(error.message);
    console.error(`Available tasks: ${error.available?.join(", ") || "none"}`);
    process.exit(1);
  }
}
