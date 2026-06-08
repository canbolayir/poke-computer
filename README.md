<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="assets/logo-light.png">
    <img src="assets/logo-light.png" width="128" height="128" alt="Poke Computer icon">
  </picture>
</p>

<h1 align="center">Poke Computer</h1>

<p align="center">
  Windows control bridge for Poke over MCP.
</p>

---

Poke Computer runs on a Windows PC, exposes a local MCP server, and connects it to Poke through an authenticated tunnel. After OAuth sign-in, Poke can run PowerShell commands, read and write files, inspect windows, control desktop apps, automate Chromium-family browsers, capture screenshots, and record the screen.

## Run With npx

Install Node.js 18 or later from [nodejs.org](https://nodejs.org), then run from PowerShell:

```powershell
npx poke-computer --mode full
```

On first run, Poke OAuth opens in your browser. Approve the connection there and wait until the terminal prints `ready`.

For a persistent setup UI that can keep running after the terminal closes:

```powershell
npx poke-computer gui
```

## Install Globally

```powershell
npm install -g poke-computer
poke-computer gui
```

You can also start the bridge directly:

```powershell
poke-computer --mode full
```

## Control Center

The Electron setup UI checks dependencies, installs `ffmpeg` or `cloudflared` with WinGet after confirmation, starts and stops the bridge, shows live logs, supports light/dark theme, and can minimize to the tray.

```powershell
npx poke-computer gui
```

## Project Layout

```text
apps/control-center/      Electron setup and tray UI
bin/                      CLI entrypoint
src/bridge/               App startup, Poke auth, tunnel, webhook
src/mcp/                  MCP server, tools, access policy
src/automation/           Windows desktop, screenshot, and browser control
src/sharing/              Temporary file/video sharing
src/agents/               Scheduled local agent system
examples/agents/          Bundled example agents
docs/                     Documentation site
test/                     Node test suite
```

## Access Modes

| Mode | Description |
|------|-------------|
| `full` | All tools are available with this Windows user's permissions. |
| `limited` | Read-only tools plus a curated allowlist of safe commands. |

## Capabilities

| Area | Tools |
|------|-------|
| Commands | `run_command`, `network_speed` |
| Files | `read_file`, `read_image`, `write_file`, `list_directory` |
| Sharing | `file_share_create`, `file_share_list`, `file_share_stop` |
| Screenshots and video | `take_screenshot`, `desktop_screenshot`, `desktop_capture_region`, `desktop_record_start`, `desktop_record_status`, `desktop_record_stop` |
| Apps and processes | `app_launch`, `app_search`, `process_list`, `process_kill` |
| Windows | `window_list`, `window_active`, `window_focus`, `window_action` |
| Input | `clipboard_read`, `clipboard_write`, `hotkey`, `key_press`, `type_text`, `mouse_position`, `mouse_move`, `mouse_click`, `window_click`, `mouse_drag`, `mouse_scroll` |
| UI Automation | `ui_tree`, `ui_find`, `ui_click`, `ui_type`, `ui_read_text`, `ui_wait` |
| Browser DOM | `browser_list_installed`, `browser_open`, `browser_new_tab`, `browser_list_pages`, `browser_navigate`, `browser_read_text`, `browser_click`, `browser_type`, `browser_wait`, `browser_screenshot`, `browser_eval`, `browser_downloads`, `browser_close` |

## Browser Control

Browser DOM automation uses Playwright with installed Chromium-family browsers. Poke Computer detects Chrome, Edge, Brave, Chromium, Opera, Opera GX, Vivaldi, Arc, Yandex Browser, Thorium, and Ungoogled Chromium.

For any other Chromium executable, pass `browserPath` to the browser tool or set `POKE_COMPUTER_BROWSER_PATH`.

Internet Explorer is not supported for DOM automation. For legacy or non-Chromium apps, use screenshots, window-relative mouse input, keyboard input, and UI Automation tools.

## Rendered Apps and Games

Some launchers and games do not expose controls through browser DOM or UI Automation. For those, Poke should:

1. Use `window_list` and `window_focus`.
2. Use `desktop_capture_region` or `desktop_screenshot` to observe the UI.
3. Use `window_click`, `key_press`, `type_text`, `mouse_drag`, and `mouse_scroll` with window-relative coordinates.
4. Record the flow with `desktop_record_start` and `desktop_record_stop` when you need proof or remote review.

Poke Computer does not bypass anti-cheat systems, kernel protections, or security drivers.

## Video Recording and Remote Links

Install `ffmpeg` and add it to `PATH`, or set:

```powershell
setx POKE_COMPUTER_FFMPEG_PATH "C:\Path\To\ffmpeg.exe"
```

For remote video links, install `cloudflared` and add it to `PATH`, or set:

```powershell
setx POKE_COMPUTER_CLOUDFLARED_PATH "C:\Path\To\cloudflared.exe"
```

Then call `desktop_record_stop` with:

```json
{
  "share": true,
  "shareProvider": "cloudflared",
  "shareTtlSeconds": 3600
}
```

File sharing supports MP4 files up to 1 GiB through byte-range chunks. The `poke` share provider requires Poke authorization and is not suitable for normal browser links.

## Agents

Agents are scheduled Node.js scripts in:

```text
~/.config/poke-computer/agents/
```

Examples:

```powershell
npx poke-computer agent get battery
npx poke-computer run-agent battery
npx poke-computer agent create --prompt "monitor disk usage and alert me above 85 percent"
```

Agents are useful when the PC should push information to Poke without you asking first. For example, an agent can check battery level every 30 minutes or detect WiFi changes. They run locally with Node.js, read their own `.env.<name>` files for secrets, and send messages through the Poke SDK.

## Security

In `full` mode, Poke Computer grants full access to this Windows user account. The agent can run commands, write files, click the desktop, type into apps, and read the screen. Only run it on machines and networks you trust.

Use `--mode limited` when you want a smaller read-only surface. Quit the process when you do not want remote access.

## Credits

* [Poke](https://poke.com) by [The Interaction Company of California](https://interaction.co)
* [Poke SDK](https://www.npmjs.com/package/poke)
* Inspired by fka's macOS-focused [Poke Gate](https://github.com/f/poke-gate)

## License

MIT
