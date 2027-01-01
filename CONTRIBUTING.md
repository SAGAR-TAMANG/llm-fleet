# Contributing

Bug reports from setups other than mine are the most useful thing right now: Linux, other engines, other Windows versions.

**Reporting a problem.** Include the command, what it printed, the output of `llm-fleet doctor`, and the last lines of `llm-fleet logs MODEL`. Remove addresses and keys first.

**Changing code.**

```bash
git clone https://github.com/SAGAR-TAMANG/llm-fleet.git
cd llm-fleet
npm test
node bin/llm-fleet.js help
```

- No dependencies: Node's own modules for the command, Python's standard library for the key checker.
- Tests use a stand-in server, so you need no model. Set `LLM_FLEET_HOME` to a temporary folder to try things without touching your own settings.
- Anything that starts a process must also end it, including when the connection is lost. Changes to `src/channel.js` need a real test on the system they affect, because the automated tests do not cover SSH or Windows.

| File | What it does |
|---|---|
| `src/cli.js` | Commands |
| `src/supervisor.js` | Background process that keeps one server running |
| `src/away.js` | Stays in touch with a computer that shares by itself (`--for`) |
| `src/channel.js` | Starts and stops commands here, or over SSH on macOS, Linux and Windows |
| `src/config.js` | Settings, keys and the list of running servers |
| `gateway/gateway.py` | Key checker for sharing |
| `docs/` | The website. `figure.js` draws the home in Figure 1 |
| `film/` | Turns that drawing into the film in the README |

**Security problems.** Please do not open a public issue with details. Contact me through [sagartamang.com](https://sagartamang.com/) first.
