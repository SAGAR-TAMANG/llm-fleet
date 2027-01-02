# Settings

`~/.config/llm-fleet/config.json` can be edited by hand. Keys for other people's addresses are kept separately in `secrets.json`.

```json
{
  "default": "local",
  "computers": {
    "local": {},
    "desktop": { "ssh": "HOST", "os": "windows" }
  },
  "models": {
    "big": {
      "on": {
        "desktop": {
          "port": 8094,
          "command": "D:\\llama.cpp\\llama-server.exe -m D:\\models\\big.gguf -c {context} --reasoning-effort {thinking} --port {port}",
          "settings": {
            "context": { "default": "65536" },
            "thinking": { "default": "medium", "values": ["low", "medium", "high"] }
          }
        }
      }
    }
  }
}
```

Each entry under `settings` becomes a flag: `llm-fleet start big --desktop --thinking high`. `values` can also be an object that maps a friendly name to the text put into the command.

| Model option | Meaning |
|---|---|
| `cwd`, `env` | Folder and environment variables for the command |
| `background: true` | The command returns while the engine keeps running |
| `stop` | Command that stops such an engine |
| `timeout` | Seconds to wait for it to be ready (300) |

`"updates": false` at the top level stops the daily look for a new version. Setting `NO_UPDATE_NOTIFIER=1` does the same.

`"intro": false` at the top level leaves out the large name on the interactive screen.

A model can also have `code`, next to `on`: a command that `llm-fleet code` and the screen run instead of plain Claude Code. Use it for a model that should only be opened with stricter rules. It gets the address and name in `LLM_FLEET_URL` and `LLM_FLEET_MODEL`.

```json
"big": { "code": "~/bin/claude-strict.sh", "on": { } }
```

`code` only changes how this computer opens the model. Someone you share it with is not bound by it.

| Computer option | Meaning |
|---|---|
| `dir` | Where the key checker and keys are kept |
| `python` | Which Python to use |
| `sharePort` | Port for the key checker (8099) |
