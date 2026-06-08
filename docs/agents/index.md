# Agents

Agents are scheduled Node.js scripts that push local context to Poke.

Tools let Poke pull from your PC when you ask. Agents push useful information on a schedule.

```mermaid
flowchart TB
    subgraph pc ["Windows PC"]
        Source["Local data source"]
        Script["Agent script"]
        Source --> Script
    end

    Script -->|sendMessage| Poke["Poke Agent"]
    Poke -->|reply| You["You"]
```

## How Agents Work

1. Put a `.js` file in `~/.config/poke-computer/agents/`.
2. Name it `name.interval.js`.
3. Start Poke Computer.
4. The scheduler runs each agent once immediately and then on its interval.

## Naming

```text
<name>.<interval>.js
```

| File | Runs |
|------|------|
| `battery.30m.js` | Every 30 minutes |
| `wifi.30m.js` | Every 30 minutes |
| `backup.2h.js` | Every 2 hours |
| `health.10m.js` | Every 10 minutes |
| `cleanup.30m.js` | Every 30 minutes |

Intervals use `Nm` for minutes or `Nh` for hours. Minimum interval is 10 minutes.

## Env Files

Each agent can use a sibling env file:

```text
~/.config/poke-computer/agents/.env.battery
```

Variables are injected into the process environment when the agent runs.
