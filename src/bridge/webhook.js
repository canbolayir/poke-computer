import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { Poke, getToken } from "poke";
import { PRODUCT } from "../core/product.js";
import { productConfigDir, statePath } from "../core/paths.js";

const STATE_PATH = statePath();

export function loadState() {
  try {
    return JSON.parse(readFileSync(STATE_PATH, "utf-8"));
  } catch {
    return {};
  }
}

export function saveState(state) {
  mkdirSync(productConfigDir(), { recursive: true });
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

export async function getWebhook() {
  const state = loadState();
  if (state.webhookUrl && state.webhookToken) {
    return { webhookUrl: state.webhookUrl, webhookToken: state.webhookToken };
  }

  const token = getToken();
  if (!token) throw new Error("No Poke auth token available.");

  const poke = new Poke({ token });
  const result = await poke.createWebhook({
    condition: PRODUCT.webhookCondition,
    action: PRODUCT.webhookAction,
  });

  const webhook = { webhookUrl: result.webhookUrl, webhookToken: result.webhookToken };
  saveState({ ...state, ...webhook });
  return webhook;
}

export async function sendToWebhook(message) {
  const { webhookUrl, webhookToken } = await getWebhook();
  const poke = new Poke({ token: getToken() });
  return poke.sendWebhook({ webhookUrl, webhookToken, data: { message } });
}
