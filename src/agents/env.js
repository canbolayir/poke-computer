import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

export function parseEnvFile(filePath) {
  const env = {};
  if (!existsSync(filePath)) return env;

  const lines = readFileSync(filePath, "utf-8").split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;

    const key = trimmed.slice(0, eqIdx).trim();
    let value = trimmed.slice(eqIdx + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }

  return env;
}

export function parseEnvKeys(template) {
  const keys = [];
  const lines = template.split("\n");
  let lastComment = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("#")) {
      lastComment = trimmed.slice(1).trim();
      continue;
    }

    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) {
      lastComment = null;
      continue;
    }

    const key = trimmed.slice(0, eqIdx).trim();
    const value = trimmed.slice(eqIdx + 1).trim();
    const isPlaceholder = !value || value.includes("your_") || value.includes("_here");
    if (isPlaceholder) keys.push({ key, comment: lastComment });
    lastComment = null;
  }

  return keys;
}

function ask(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

export async function promptEnvKeys(keys) {
  const values = {};
  for (const { key, comment } of keys) {
    const hint = comment ? ` (${comment})` : "";
    values[key] = await ask(`  ${key}${hint}: `);
  }
  return values;
}
