# How It Works

Poke Computer bridges Poke to your Windows PC through a local MCP server and an outbound tunnel.

```mermaid
flowchart TB
    You["You"] -->|message| Agent["Poke Agent"]
    Agent -->|MCP tool call| Tunnel["Poke Tunnel"]
    Tunnel -->|HTTP JSON-RPC| Gate["Local MCP Server"]
    Gate -->|execute| PC["Windows PC"]
    PC -->|result| Gate
    Gate -->|tool result| Tunnel
    Tunnel -->|response| Agent
    Agent -->|reply| You
```

## Flow

1. You message Poke.
2. Poke decides it needs your PC and calls an MCP tool.
3. The tool call travels through the Poke tunnel to `127.0.0.1`.
4. Poke Computer executes the tool locally.
5. The result returns through the tunnel to Poke.

## Components

| Component | Role |
|-----------|------|
| MCP server | Local JSON-RPC server that exposes tools. |
| Poke tunnel | Authenticated outbound connection to Poke. |
| Desktop tools | Windows automation, input, screenshots, recording, and UI Automation. |
| Browser tools | Playwright control for Chromium-family browsers. |
| File sharing | Temporary file server plus Cloudflare Tunnel or Poke-authorized tunnel. |

## Lifecycle

- Old Poke tunnel connections are cleaned up on startup.
- The local MCP server listens only on `127.0.0.1`.
- The tunnel reconnects if the connection drops.
- Quitting Poke Computer stops the tunnel and scheduler.
