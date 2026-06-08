import { homedir, platform } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PRODUCT } from "./product.js";

const coreDir = dirname(fileURLToPath(import.meta.url));

export const packageRoot = join(coreDir, "..", "..");
export const bundledAgentsDir = join(packageRoot, "examples", "agents");

export function configRoot({ preferWindowsAppData = false } = {}) {
  if (process.env.XDG_CONFIG_HOME) return process.env.XDG_CONFIG_HOME;
  if (preferWindowsAppData && platform() === "win32" && process.env.APPDATA) return process.env.APPDATA;
  return join(homedir(), ".config");
}

export function productConfigDir(options) {
  return join(configRoot(options), PRODUCT.slug);
}

export function agentsDir() {
  return join(productConfigDir(), "agents");
}

export function browserRoot() {
  return join(productConfigDir({ preferWindowsAppData: true }), "browser");
}

export function statePath() {
  return join(productConfigDir(), "state.json");
}

export function appDataDir(basePath) {
  return join(basePath, PRODUCT.slug);
}
