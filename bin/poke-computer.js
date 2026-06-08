#!/usr/bin/env node

import { ENV, PRODUCT } from "../src/core/product.js";

const args = process.argv.slice(2);

const VALID_MODES = ["full", "limited"];

function printHelp() {
  console.log([
    "poke computer",
    "",
    "usage:",
    `  ${PRODUCT.cli} [--mode full|limited]`,
    `  ${PRODUCT.cli} gui`,
    `  ${PRODUCT.cli} take-screenshot`,
    `  ${PRODUCT.cli} agent get <name>`,
    `  ${PRODUCT.cli} agent create --prompt "..."`,
    `  ${PRODUCT.cli} run-agent <name>`,
  ].join("\n"));
}

function parseMode() {
  const idx = args.indexOf("--mode");
  if (idx === -1) return null;
  const value = args[idx + 1];
  if (!value || !VALID_MODES.includes(value)) {
    console.error(`invalid --mode value. must be one of: ${VALID_MODES.join(", ")}`);
    process.exit(1);
  }
  return value;
}

async function main() {
  if (args.includes("--help") || args.includes("-h")) {
    printHelp();
  } else if (args[0] === "gui") {
    await import("../scripts/launch-gui.cjs");
  } else if (args[0] === "run-agent") {
    const name = args[1];
    if (!name) {
      console.error(`usage: ${PRODUCT.cli} run-agent <name>`);
      console.error(`example: ${PRODUCT.cli} run-agent battery`);
      process.exit(1);
    }
    const { runAgent } = await import("../src/agents/index.js");
    await runAgent(name);
  } else if (args[0] === "agent" && args[1] === "get") {
    const name = args[2];
    if (!name) {
      console.error(`usage: ${PRODUCT.cli} agent get <name>`);
      console.error(`example: ${PRODUCT.cli} agent get battery`);
      process.exit(1);
    }
    const { downloadAgent } = await import("../src/agents/index.js");
    await downloadAgent(name);
  } else if (args[0] === "agent" && args[1] === "create") {
    const promptIdx = args.indexOf("--prompt");
    const prompt = promptIdx !== -1 ? args.slice(promptIdx + 1).join(" ") : args.slice(2).join(" ") || null;
    const { createAgent } = await import("../src/agents/create.js");
    await createAgent(prompt);
  } else if (args[0] === "take-screenshot") {
    const { takeScreenshot } = await import("../src/automation/screenshot.js");
    await takeScreenshot();
  } else {
    const mode = parseMode();
    if (mode) {
      process.env[ENV.permissionMode] = mode;
    }
    await import("../src/bridge/app.js");
  }
}

main();
