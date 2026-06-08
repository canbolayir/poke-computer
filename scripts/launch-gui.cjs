const { spawn } = require("node:child_process");
const { resolve } = require("node:path");

const electron = require("electron");
const repoRoot = resolve(__dirname, "..");
const mainScript = resolve(repoRoot, "apps", "control-center", "main.js");

const child = spawn(electron, [mainScript], {
  cwd: repoRoot,
  detached: true,
  stdio: "ignore",
  windowsHide: false,
});

child.unref();
console.log("poke computer gui started. this terminal can be closed.");
