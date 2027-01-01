# llm-fleet

One command to start, share and use local LLMs on any of your computers.

You have a laptop, and a desktop with a better graphics card. `local-llm` starts a model on either one, makes it available on your laptop as if it ran there, and can give it an address that friends or your phone can use with a key.

```text
local-llm start glimmer --desktop     start a model on another computer
local-llm code                        Claude Code using that model
local-llm share glimmer --desktop     public address, one key per person
local-llm status
local-llm stop
```

It does not include an engine or download models. It runs the engine you already use: llama.cpp, or anything else that answers the OpenAI-style `/v1/models` and `/v1/chat/completions` calls.

**Status:** early. Tested from a Mac, running models on that Mac and on a Windows 11 desktop, with llama.cpp, Strata and Splash. Linux should work but has not been tested. Windows works as the computer that runs the model, not as the one you type commands on.

## Install

Needs Node 20 or newer.

```bash
git clone https://github.com/SAGAR-TAMANG/llm-fleet.git
cd llm-fleet
npm install -g .
```

## Set up

Your own computer is there from the start, under the name `local`. Add a model that uses llama.cpp:

```bash
local-llm model add mymodel --path ~/models/model.gguf --context 32768
local-llm start mymodel
```

Add another computer. `ssh HOST` must already work without typing a password:

```bash
local-llm computer add desktop --ssh HOST
local-llm model add big --desktop --path 'D:\models\big.gguf' --bin 'D:\llama.cpp\llama-server.exe'
local-llm start big --desktop
```

For any other engine, give the whole command. `{port}` is filled in:

```bash
local-llm model add other --port 8090 --command "my-engine serve --port {port}"
```

`--desktop` is short for `--on desktop` and works for any computer you add. Without it, the default computer is used (`local-llm computer default NAME`).

## Share

Sharing uses [Tailscale Funnel](https://tailscale.com/kb/1223/funnel). The computer that runs the model needs Tailscale and Python 3.

```bash
local-llm key add anna --desktop      # shown once; give it to Anna
local-llm share big --desktop         # add --private for only your own Tailscale devices
```

Apps need the address it prints, ending in `/v1`, and the key. On another computer with this tool:

```bash
local-llm computer add home --url https://your-address.ts.net
local-llm code --home
```

What protects it:

- The engine listens only on `127.0.0.1`. A small key checker ([gateway.py](gateway/gateway.py), Python standard library only) stands in front of it and lets through the model list, chat, completions and Claude-style messages. Nothing else is reachable, even with a key.
- Only hashes of keys are stored. Removing a key works at once. The log has names, times and results, never prompts.
- Encryption ends on your computer, so Tailscale cannot read prompts. **You can**, as the owner of the computer, and so can whatever your engine logs. Tell the people you share with.
- The address is public and its name can be found in certificate lists. The keys are what keep people out.
- It has not had an outside security review.

One request runs at a time. Others wait, up to 8 in total and 3 per key.

## When things stop

Models run in the background until `local-llm stop`. Your computer sends a signal to the other one every few seconds. If that ends because of a crash, sleep or a lost connection, the other computer stops the model and takes the address down by itself. So the computer you start from has to stay awake.

## Settings

`~/.config/local-llm/config.json` can be edited by hand. Keys for other people's addresses are kept separately in `secrets.json`.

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

Each entry under `settings` becomes a flag: `local-llm start big --desktop --thinking high`. `values` can also be an object that maps a friendly name to the text put into the command.

| Model option | Meaning |
|---|---|
| `cwd`, `env` | Folder and environment variables for the command |
| `background: true` | The command returns while the engine keeps running |
| `stop` | Command that stops such an engine |
| `timeout` | Seconds to wait for it to be ready (300) |

| Computer option | Meaning |
|---|---|
| `dir` | Where the key checker and keys are kept |
| `python` | Which Python to use |
| `sharePort` | Port for the key checker (8099) |

## Tests

```bash
npm test
```

They use a stand-in server, so no model is needed.

## License

MIT
