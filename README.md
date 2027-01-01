<p align="center">
  <a href="https://sagar-tamang.github.io/llm-fleet/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/img/banner-dark.png">
      <img src="docs/img/banner.png" width="820" alt="llm-fleet: a laptop, a desktop running a model and a friend's device drawn as ships, under signal flags spelling FLEET">
    </picture>
  </a>
</p>

<h3 align="center">One command to start, share and use local LLMs on any of your computers</h3>

<p align="center">
  <a href="https://github.com/SAGAR-TAMANG/llm-fleet/actions/workflows/test.yml"><img src="https://github.com/SAGAR-TAMANG/llm-fleet/actions/workflows/test.yml/badge.svg" alt="Tests"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0f4c9c" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/node-20%2B-0f4c9c" alt="Node 20 or newer">
  <img src="https://img.shields.io/badge/dependencies-0-0f4c9c" alt="No dependencies">
</p>

<p align="center">
  <a href="https://sagar-tamang.github.io/llm-fleet/"><b>Website</b></a> ·
  <a href="#quick-start"><b>Quick start</b></a> ·
  <a href="#share-a-model"><b>Sharing</b></a> ·
  <a href="CONFIGURATION.md"><b>Settings</b></a> ·
  <a href="CONTRIBUTING.md"><b>Contributing</b></a>
</p>

Your best graphics card is in the desktop, and you work on the laptop. `llm-fleet` starts the model over there, makes it answer on your laptop as if it ran there, and can lend it to friends who have a key.

<p align="center"><img src="docs/img/demo.svg" width="760" alt="Terminal: llm-fleet start, share, status and stop for a model on a desktop computer"></p>

## Highlights

- **Any computer you can reach with `ssh`.** Windows, macOS or Linux can run the model. You type on a Mac or Linux.
- **Any engine.** llama.cpp works out of the box. Anything else with an OpenAI-style API can be added with its start command.
- **Claude Code in one step.** `llm-fleet code` opens it with the running model and the right context size. Your normal login is not touched.
- **Sharing with a key per person.** A public HTTPS address through Tailscale Funnel, with no router changes.
- **Cleans up after itself.** If your laptop crashes, sleeps or loses its connection, the other computer stops the model and takes the address down.
- **Small.** No dependencies.

It does not include an engine or download models.

## Quick start

You need Node 20 or newer, an engine such as [llama.cpp](https://github.com/ggml-org/llama.cpp), and a model file.

```bash
npm install -g github:SAGAR-TAMANG/llm-fleet

llm-fleet model add mymodel --path ~/models/model.gguf --context 32768
llm-fleet start mymodel
llm-fleet code
```

### Add another computer

`ssh HOST` must already work without typing a password.

```bash
llm-fleet computer add desktop --ssh HOST
llm-fleet model add big --desktop --path 'D:\models\big.gguf' --bin 'D:\llama.cpp\llama-server.exe'
llm-fleet start big --desktop
```

`--desktop` is short for `--on desktop` and works with the name of any computer you add. Without it, the default computer is used, which you can change with `llm-fleet computer default NAME`.

### Use another engine

Give the whole command. `{port}` is filled in:

```bash
llm-fleet model add other --port 8090 --command "my-engine serve --port {port}"
```

## Commands

| Command | What it does |
|---|---|
| `llm-fleet` | Menu |
| `llm-fleet start MODEL` | Start a model in the background |
| `llm-fleet code [MODEL]` | Claude Code with the running model |
| `llm-fleet share MODEL [--private]` | Give it an address, for anyone with a key or only your own devices |
| `llm-fleet share MODEL --for 8h` | The same, but the other computer runs it by itself, so you can close yours |
| `llm-fleet key add NAME`, `remove`, `list` | One key per person, for everything you share |
| `llm-fleet status`, `logs MODEL`, `stop` | See what is running, and stop it |
| `llm-fleet computer`, `llm-fleet model` | Add, list and remove |
| `llm-fleet doctor` | Check every computer |

## Share a model

The computer that runs the model needs [Tailscale](https://tailscale.com/kb/1223/funnel) and Python 3.

```bash
llm-fleet key add anna                # shown once; give it to Anna
llm-fleet share big --desktop         # add --private for only your own Tailscale devices
```

A key works for every model you share, from any of your computers. Apps need the address it prints, ending in `/v1`, the key, and the model name `llm-fleet`. That name always means the model you are sharing, so nothing has to change in the app when you share another one from the same computer. The model's real name works too. Someone who also has `llm-fleet` can use it with Claude Code:

```bash
llm-fleet computer add friend --url https://your-address.ts.net
llm-fleet code --friend
```

### Share with your laptop closed

```bash
llm-fleet share big --desktop --for 8h      # 30m, 8h, 2d; at most 7d
```

Normally sharing ends when your laptop sleeps. With `--for`, the other computer runs the model, the address and the key check by itself, and ends all of it when the time is up, even if it never hears from you again. `llm-fleet stop` ends it sooner.

Every request is still checked there. If you add or remove a key while that computer cannot be reached, you are told so, and the change is sent when your laptop can reach it again. Until then a removed key still works, which is why `--for` always needs a time.

```mermaid
flowchart LR
  A[Friend's app<br>with a key] -- HTTPS --> B[Tailscale Funnel]
  B -- still encrypted --> C
  subgraph Your computer
    C[Key checker] --> D[Model<br>127.0.0.1 only]
  end
```

**What protects it.** The [key checker](gateway/gateway.py) lets through the model list, chat, completions and Claude-style messages, and nothing else. The key list stays on the computer you type on, as hashes only, and is sent to whichever computer is sharing. That computer saves it only for `--for`, until the sharing ends. Removing a key works at once, and the command tells you if a computer did not confirm it. The log has names, times and results, never prompts. One request runs at a time; up to 8 can be open in total and 3 per key.

> [!IMPORTANT]
> The address is public, so the keys are what keep strangers out. Encryption ends on your computer: Tailscale cannot read prompts, but **you can**, so tell the people you share with. This has had no outside security review.

## How it stops things

While a model runs on another computer, yours sends it a signal every few seconds. If the signals end, the other computer stops the model by itself. So the computer you start from has to stay awake, unless you share with `--for`.

`llm-fleet stop` checks that the port is really free again, and tells you if it is not.

## Status

Version 0.1, used from a Mac with models on that Mac and on a Windows 11 desktop, running llama.cpp, Strata and Splash. The automated tests also run on Linux, but without a real model or SSH. `--for` is new: it was tested over SSH on Windows 11 with a small stand-in for the model. Windows works as the computer that runs the model, not as the one you type on.

**Looking for something else?** [llama-swap](https://github.com/mostlygeek/llama-swap) switches models automatically when an app asks for one by name. [LM Link](https://lmstudio.ai/link) connects your own devices if you use LM Studio.

## Contributing

Reports from other setups help most. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). Made by [Sagar Tamang](https://sagartamang.com/). The website uses the [Barlow](https://github.com/jpt/barlow) typeface, under the SIL Open Font License.
