# Community Agents

Ready-to-use agents live in `examples/agents`.

## Battery Guardian

Checks Windows battery status and alerts through Poke when the battery drops below the configured threshold.

```powershell
npx poke-computer agent get battery
```

## WiFi Logger

Checks the current Windows WiFi SSID and tells Poke when it changes.

```powershell
npx poke-computer agent get wifi
```
