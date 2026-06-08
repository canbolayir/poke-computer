import assert from "node:assert/strict";
import test from "node:test";

import { evaluateAccessPolicy } from "../src/mcp/server.js";

test("full mode allows all current tools", () => {
  assert.equal(evaluateAccessPolicy("write_file", { path: "~/a.txt", content: "x" }, "full"), null);
  assert.equal(evaluateAccessPolicy("take_screenshot", {}, "full"), null);
  assert.equal(evaluateAccessPolicy("run_command", { command: "sudo reboot" }, "full"), null);
});

test("limited mode allows curated operational commands", () => {
  assert.equal(evaluateAccessPolicy("run_command", { command: "yt-dlp https://youtu.be/demo" }, "limited"), null);
  assert.equal(evaluateAccessPolicy("run_command", { command: "curl -I https://example.com" }, "limited"), null);
  assert.equal(evaluateAccessPolicy("network_speed", {}, "limited"), null);
});

test("limited mode blocks dangerous or restricted actions", () => {
  const dangerous = evaluateAccessPolicy("run_command", { command: "sudo rm -rf /" }, "limited");
  assert.equal(typeof dangerous, "string");

  const ffmpegDenied = evaluateAccessPolicy("run_command", { command: "ffmpeg -i in.mkv out.mp4" }, "limited");
  assert.equal(typeof ffmpegDenied, "string");

  const ddDenied = evaluateAccessPolicy("run_command", { command: "dd if=/dev/zero of=/tmp/a bs=1m count=1" }, "limited");
  assert.equal(typeof ddDenied, "string");

  const restrictedTool = evaluateAccessPolicy("write_file", { path: "~/a.txt", content: "x" }, "limited");
  assert.equal(restrictedTool, "This tool is disabled in Limited Permissions mode.");
});

test("unknown modes are rejected", () => {
  const denied = evaluateAccessPolicy("run_command", { command: "whoami" }, "unknown");
  assert.equal(denied, "Unknown access mode: unknown.");
});
