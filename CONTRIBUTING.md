# Contributing

Bug reports from setups other than mine are the most useful thing right now: Linux, other engines, other Windows versions.

**Reporting a problem.** Include the command, what it printed, the output of `llm-fleet doctor`, and the last lines of `llm-fleet logs MODEL`. Remove addresses and keys first.

**Changing code.**

```bash
git clone https://github.com/SAGAR-TAMANG/llm-fleet.git
cd llm-fleet
npm ci
npm test
node bin/llm-fleet.js help
```

- Few dependencies: only the two screens use packages (Ink and React), and they are loaded only when shown. Everything else uses Node's own modules, and the key checker only Python's standard library.
- On Windows, the tests type into a terminal with two Python packages: `pip install pywinpty pyte`.
- Tests use a stand-in server, so you need no model. Set `LLM_FLEET_HOME` to a temporary folder to try things without touching your own settings.
- Anything that starts a process must also end it, including when the connection is lost. Changes to `src/channel.js` need a real test on the system they affect, because the automated tests do not cover SSH or real models.

| File | What it does |
|---|---|
| `src/cli.js` | Commands |
| `src/screen.js` | The interactive screen; it runs the same commands you can type |
| `src/logo.js` | The name in large letters, and its short intro |
| `src/monitor.js` | The live monitor; it only reads |
| `src/samples.js` | Live numbers from engines and computers, also for `--json` |
| `src/history.js` | Saves what a model spent its time on, for the last 24 hours in the monitor |
| `src/help.js` | Help for every command, and completion |
| `src/update.js` | The daily look for a new version, and `update` |
| `src/supervisor.js` | Background process that keeps one server running |
| `src/manage.js` | What the key `a` opens: models, computers and keys |
| `src/gguf.js` | Finds model files, and works out whether they fit |
| `src/away.js` | Stays in touch with a computer that runs a model by itself |
| `src/channel.js` | Starts and stops commands here, or over SSH on macOS, Linux and Windows |
| `src/config.js` | Settings, keys and the list of running servers |
| `gateway/gateway.py` | Key checker for sharing |
| `docs/` | The website. `figure.js` draws the home in Figure 1 |
| `film/` | Turns that drawing into the film in the README |

**Releasing.** Change the version with `npm version minor --no-git-tag-version`, push it to `main`, and publish a release on GitHub with the same number, such as `v0.4.0`. The tests run again, and if they pass, that version goes to npm. A release marked as a pre-release goes to the `next` channel, which nobody gets by default.

**Security problems.** Please do not open a public issue with details. Contact me through [sagartamang.com](https://sagartamang.com/) first.
