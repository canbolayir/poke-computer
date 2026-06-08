# Security

## Full Mode

`full` mode grants Poke the same practical access as the Windows user that launched Poke Computer:

- Run PowerShell commands and executables
- Read and write files
- Launch apps and control windows
- Use keyboard, mouse, and clipboard
- Capture screenshots and screen recordings
- Automate supported browsers

Use this only on a trusted PC and trusted network.

## Limited Mode

`limited` mode allows:

- `read_file`
- `read_image`
- `list_directory`
- `system_info`
- `network_speed`
- `run_command` with a curated allowlist

It blocks writes, screenshots, desktop control, and other higher-impact tools.

```powershell
npx poke-computer --mode limited
```

## What Protects You

- The MCP server listens only on `127.0.0.1`.
- The tunnel requires Poke authentication.
- Old tunnel connections are cleaned up on startup.
- Duplicate failing commands are suppressed briefly to prevent retry loops.
- Quitting Poke Computer closes the tunnel.

## Best Practices

1. Use `limited` mode for read-only tasks.
2. Use `full` mode only when you want active desktop control.
3. Start PowerShell as Administrator only when the task truly needs elevation.
4. Keep secrets in local env files or credential stores, not chat logs.
5. Use `--verbose` while testing new flows.
