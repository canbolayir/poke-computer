/**
 * @agent battery
 * @name Battery Guardian
 * @description Alerts you via Poke when your Windows battery drops below 20%.
 * @interval 30m
 * @author canbolayir
 */

import { Poke, getToken } from "poke";
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const token = getToken();
if (!token) {
  console.error("Not signed in. Run: npx poke login");
  process.exit(1);
}

const THRESHOLD = parseInt(process.env.BATTERY_THRESHOLD || "20", 10);
const STATE_FILE = join(homedir(), ".config", "poke-computer", "agents", ".battery-state.json");

function getBattery() {
  try {
    const output = execSync(
      "powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -Command \"$b=Get-CimInstance Win32_Battery | Select-Object -First 1; if($null -eq $b){'{}'} else {[pscustomobject]@{level=$b.EstimatedChargeRemaining;status=$b.BatteryStatus} | ConvertTo-Json -Compress}\"",
      { encoding: "utf-8", timeout: 5000 },
    );
    const battery = JSON.parse(output || "{}");
    const level = Number.isFinite(battery.level) ? battery.level : null;
    const chargingStatuses = new Set([2, 6, 7, 8, 9, 11]);
    return {
      level,
      charging: chargingStatuses.has(Number(battery.status)),
    };
  } catch {
    return { level: null, charging: false };
  }
}

function loadState() {
  try {
    return JSON.parse(readFileSync(STATE_FILE, "utf-8"));
  } catch {
    return { alerted: false };
  }
}

function saveState(state) {
  writeFileSync(STATE_FILE, JSON.stringify(state));
}

const { level, charging } = getBattery();

if (level === null) {
  console.log("Could not read battery level.");
  process.exit(0);
}

console.log(`Battery: ${level}% ${charging ? "(charging)" : "(on battery)"}`);

const state = loadState();

if (level <= THRESHOLD && !charging && !state.alerted) {
  console.log(`Battery low (${level}%). Alerting Poke...`);

  const poke = new Poke({ apiKey: token });
  await poke.sendMessage(`Battery alert: your Windows PC is at ${level}%. It is not plugged in. Consider charging soon.`);

  saveState({ alerted: true });
  console.log("Alert sent.");
} else if (level > THRESHOLD || charging) {
  if (state.alerted) {
    saveState({ alerted: false });
    console.log("Battery recovered, reset alert state.");
  } else {
    console.log("Battery OK, no alert needed.");
  }
}
