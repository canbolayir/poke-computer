# Getting Started

## Requirements

- Windows 10 or newer
- Node.js 18 or newer
- A Poke account
- Optional: `ffmpeg` for desktop video recording
- Optional: `cloudflared` for temporary public video/download links

## Start Poke Computer

Run from PowerShell:

```powershell
npx poke-computer --mode full
```

On first run, Poke OAuth opens in your browser. Approve the connection and wait for:

```text
Ready
```

## Verify

Message Poke:

```text
What's my hostname?
```

Poke should call `system_info` and answer with details from this Windows PC.

## Windows GUI

From the repository checkout:

```powershell
npm run gui
```

The GUI checks Node.js, WinGet, FFmpeg, and cloudflared, then starts or stops the gate with live logs.

## Safer Mode

For read-only usage:

```powershell
npx poke-computer --mode limited
```

## Next

- [How It Works](/how-it-works)
- [Tools](/tools)
- [Security](/security)
