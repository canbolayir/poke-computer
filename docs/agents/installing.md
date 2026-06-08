# Installing Agents

Install a community agent:

```powershell
npx poke-computer agent get battery
```

This downloads the agent script and any env template into:

```text
~/.config/poke-computer/agents/
```

If the agent needs secrets, the installer asks for them interactively.

Test after installing:

```powershell
npx poke-computer run-agent battery
```

Existing `.env.<name>` files are not overwritten.
