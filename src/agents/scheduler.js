import { existsSync } from "node:fs";
import { createLogger } from "../core/log.js";
import { discoverAgents } from "./manifest.js";
import { runAgentProcess } from "./runner.js";

const log = createLogger("schedule");
const activeTimers = [];
let schedulerRunning = false;

export function startAgentScheduler() {
  if (schedulerRunning) {
    log("Agent scheduler already running, skipping.");
    return;
  }
  schedulerRunning = true;

  const agents = discoverAgents();
  if (agents.length === 0) {
    return;
  }

  log(`Found ${agents.length} scheduled task(s).`);
  for (const agent of agents) {
    const hasEnv = existsSync(agent.envFile);
    const desc = agent.meta.name || agent.name;
    log(`  ${desc} (every ${agent.intervalToken}${hasEnv ? ", has .env" : ""})`);
  }

  for (const agent of agents) {
    runAgentProcess(agent);
    activeTimers.push(setInterval(() => runAgentProcess(agent), agent.intervalMs));
  }
}

export function stopAgentScheduler() {
  for (const timer of activeTimers) {
    clearInterval(timer);
  }
  activeTimers.length = 0;
  schedulerRunning = false;
  log("Schedule stopped.");
}
