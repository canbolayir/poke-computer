import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { PRODUCT } from "../core/product.js";
import { agentsDir, bundledAgentsDir } from "../core/paths.js";
import { parseEnvKeys, promptEnvKeys } from "./env.js";

const KNOWN_INTERVALS = ["10m", "30m", "1h", "2h", "6h", "12h", "24h"];

function readBundledAgent(name) {
  const candidates = [name, `${name}.js`];
  for (const interval of KNOWN_INTERVALS) {
    candidates.push(`${name}.${interval}.js`);
  }

  for (const candidate of candidates) {
    const path = join(bundledAgentsDir, candidate);
    if (existsSync(path)) {
      return {
        fileName: basename(path),
        content: readFileSync(path, "utf-8"),
      };
    }
  }

  return null;
}

function listBundledAgentFiles() {
  try {
    return readdirSync(bundledAgentsDir).filter((file) => file.endsWith(".js"));
  } catch {
    return [];
  }
}

export async function downloadAgent(name) {
  const root = agentsDir();
  mkdirSync(root, { recursive: true });

  console.log(`Installing bundled agent "${name}"...`);

  const bundled = readBundledAgent(name);
  if (!bundled) {
    console.error(`Agent "${name}" not found in bundled examples.`);
    console.error(`Available examples: ${listBundledAgentFiles().join(", ") || "none"}`);
    process.exit(1);
  }

  const dest = join(root, bundled.fileName);
  writeFileSync(dest, bundled.content);
  console.log(`  Saved: ${dest}`);

  const envName = name.split(".")[0];
  const envDest = join(root, `.env.${envName}`);

  if (existsSync(envDest)) {
    console.log(`  .env.${envName} already exists, skipped.`);
    console.log(`\n  Test it: npx ${PRODUCT.cli} run-agent ${envName}`);
    return;
  }

  const envTemplatePath = join(bundledAgentsDir, `.env.${envName}`);
  if (existsSync(envTemplatePath)) {
    const envTemplate = readFileSync(envTemplatePath, "utf-8");
    const keys = parseEnvKeys(envTemplate);

    if (keys.length > 0) {
      console.log(`\n  This agent needs ${keys.length} env variable(s):\n`);
      const values = await promptEnvKeys(keys);
      let content = "";
      for (const { key, comment } of keys) {
        if (comment) content += `# ${comment}\n`;
        content += `${key}=${values[key] || ""}\n`;
      }
      writeFileSync(envDest, content);
      console.log(`\n  Saved: ${envDest}`);
    } else {
      writeFileSync(envDest, envTemplate);
      console.log(`  Saved: ${envDest}`);
    }
  }

  console.log(`\n  Test it: npx ${PRODUCT.cli} run-agent ${envName}`);
}
