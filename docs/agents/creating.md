# Creating Agents

## Generate With Poke

```powershell
npx poke-computer agent create --prompt "monitor disk space and alert me above 85 percent"
```

Poke Computer must be running so Poke can save the generated file with `write_file`.

## Write Manually

Create:

```text
~/.config/poke-computer/agents/hello.1h.js
```

Example:

```javascript
/**
 * @agent hello
 * @name Hello World
 * @description Sends a greeting every hour.
 * @interval 1h
 */

import { Poke, getToken } from "poke";

const poke = new Poke({ apiKey: getToken() });
await poke.sendMessage("Hello from my Windows agent.");
console.log("Sent greeting.");
```

Test it:

```powershell
npx poke-computer run-agent hello
```

## Secrets

Create `.env.<name>` next to the agent:

```text
~/.config/poke-computer/agents/.env.hello
```

Then read values from `process.env`.

## Tips

- Keep agents fast; long-running agents are killed.
- Use `console.log` for debugging.
- Rename the file to change the interval.
- Review community agents before running them.
