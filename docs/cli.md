# CLI Reference

## Start

```powershell
npx poke-computer --mode full
```

Starts the MCP server, opens Poke OAuth if needed, connects the tunnel, and starts the agent scheduler.

## Access Mode

```powershell
npx poke-computer --mode full
npx poke-computer --mode limited
```

| Mode | Description |
|------|-------------|
| `full` | All tools are available with the current Windows user's permissions. |
| `limited` | Safe read-only tools and a curated command allowlist only. |

The default is `full`. You can also set:

```powershell
$env:POKE_COMPUTER_PERMISSION_MODE = "limited"
npx poke-computer
```

## Verbose Logs

```powershell
npx poke-computer --mode full --verbose
```

Shows real-time tool calls and command previews.

## Windows GUI

```powershell
npm run gui
```

Opens the Electron setup UI with dependency checks, install actions, gate controls, tray mode, and logs.

## Screenshot

```powershell
npx poke-computer take-screenshot
```

Captures the interactive Windows desktop and sends it to Poke.

## Agents

```powershell
npx poke-computer agent get battery
npx poke-computer run-agent battery
npx poke-computer agent create --prompt "alert me when disk usage is above 85 percent"
```

## Environment Variables

| Variable | Description |
|----------|-------------|
| `POKE_COMPUTER_PERMISSION_MODE` | `full` or `limited` |
| `POKE_COMPUTER_HMAC_SECRET` | Fixed HMAC secret for approval tokens |
| `POKE_COMPUTER_BROWSER` | Preferred detected browser key |
| `POKE_COMPUTER_BROWSER_PATH` | Exact Chromium-family browser executable path |
| `POKE_COMPUTER_FFMPEG_PATH` | Exact `ffmpeg.exe` path |
| `POKE_COMPUTER_CLOUDFLARED_PATH` | Exact `cloudflared.exe` path |
| `POKE_API_KEY` | Override API key and skip OAuth |
| `POKE_API` | Override Poke API base URL |
| `POKE_FRONTEND` | Override Poke frontend URL |
