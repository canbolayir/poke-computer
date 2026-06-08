import { execFileSync } from "node:child_process";
import { readFileSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { homedir, tmpdir, platform } from "node:os";
import { ENV } from "../core/product.js";

function expandHomePath(pathValue) {
  if (typeof pathValue !== "string" || pathValue.trim().length === 0) return null;
  return pathValue.replace(/^~(?=$|[\\/])/, homedir());
}

function defaultScreenshotPath() {
  return join(tmpdir(), `poke-computer-screenshot-${Date.now()}.png`);
}

function quotePowerShellString(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function runPowerShell(script) {
  const encodedCommand = Buffer.from(script, "utf16le").toString("base64");
  const executable = process.env[ENV.powershellPath] || "powershell.exe";
  execFileSync(executable, [
    "-NoLogo",
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-EncodedCommand",
    encodedCommand,
  ], {
    stdio: "pipe",
    windowsHide: true,
  });
}

function captureWindowsScreenshot(dest) {
  const quotedDest = quotePowerShellString(dest);
  const script = `
$dest = ${quotedDest}
$parent = [System.IO.Path]::GetDirectoryName($dest)
if ($parent) { [System.IO.Directory]::CreateDirectory($parent) | Out-Null }
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
try {
  $graphics.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bounds.Size)
  $bitmap.Save($dest, [System.Drawing.Imaging.ImageFormat]::Png)
} finally {
  $graphics.Dispose()
  $bitmap.Dispose()
}
`;

  try {
    runPowerShell(script);
  } catch {
    throw new Error("Screenshot failed. Make sure Poke Computer is running in an interactive Windows desktop session.");
  }
}

export async function captureScreenshot(path) {
  const dest = resolve(expandHomePath(path) || defaultScreenshotPath());
  const os = platform();

  if (os === "win32") {
    captureWindowsScreenshot(dest);
    return dest;
  }

  throw new Error(`Windows desktop screenshots require win32; current platform is ${os}.`);
}

export async function takeScreenshot() {
  const { isLoggedIn, login } = await import("poke");

  if (!isLoggedIn()) {
    console.log("Signing in to Poke...");
    await login();
  }

  console.log("Capturing screenshot...");
  let dest;
  try {
    dest = await captureScreenshot();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }

  const png = readFileSync(dest);
  const base64 = png.toString("base64");

  console.log(`Screenshot captured (${(png.length / 1024).toFixed(0)} KB). Sending to Poke...`);

  try {
    const { sendToWebhook } = await import("../bridge/webhook.js");
    await sendToWebhook(
      `Here is a screenshot of my screen right now. Reply me with the image.\n\n\`\`\`\ndata:image/png;base64,${base64}\n\`\`\``
    );
    console.log("Screenshot sent to Poke.");
  } finally {
    try { unlinkSync(dest); } catch {}
  }
}
