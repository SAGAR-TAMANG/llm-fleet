# llm-fleet

**Your graphics card is in the other room.** llm-fleet starts a local language model on that computer, lets you use it from this one, and lets friends in with a key.

<a href="https://sagar-tamang.github.io/llm-fleet/">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://sagar-tamang.github.io/llm-fleet/img/film-dark.webp">
    <img src="https://sagar-tamang.github.io/llm-fleet/img/film-light.webp" alt="Line drawing of a cut-open home. A command typed on a laptop travels along a red line to a desktop in the next room, where a model starts. It answers on the laptop, then on a friend's phone outside the door.">
  </picture>
</a>

[Website](https://sagar-tamang.github.io/llm-fleet/) · [Install](#install) · [Commands](#commands) · [Settings](CONFIGURATION.md) · [Contributing](CONTRIBUTING.md) · [![Tests](https://github.com/SAGAR-TAMANG/llm-fleet/actions/workflows/test.yml/badge.svg)](https://github.com/SAGAR-TAMANG/llm-fleet/actions/workflows/test.yml)

## One session, start to finish

```console
$ llm-fleet start qwen4 --desktop
qwen4 is running on desktop with 204,800 tokens of context.

$ llm-fleet code
Claude Code with qwen4 at http://127.0.0.1:8080 (204,800 tokens of context)

$ llm-fleet key add anna
Key for anna (shown only once, save it now):
sk-local-…

$ llm-fleet share qwen4 --desktop
Online for anyone with a key: https://desktop.your-network.ts.net/v1

$ llm-fleet stop
Stopped.
```

It replaces a folder of start scripts and the terminal windows you must not close. It does not replace your engine: [llama.cpp](https://github.com/ggml-org/llama.cpp) works out of the box, and anything else with an OpenAI-style API can be added with its own start command.

## Install

You need Node 20 or newer on macOS, Linux or Windows, an engine, and a model file.

```bash
npm install -g llm-fleet
llm-fleet
```

Press `a` there (or Enter, the first time). It finds the model files on your computer, explains where to get one, and says before you add it whether it will fit in the graphics card. The same page adds your other computers, addresses others share with you, and keys. The numbers are estimates.

Everything can also be typed:

```bash
llm-fleet model add mymodel --path ~/models/model.gguf
llm-fleet start mymodel
```

**Add another computer.** `ssh HOST` must already work without a password prompt. It can run Windows, macOS or Linux.

```bash
llm-fleet computer add desktop --ssh HOST
llm-fleet model add big --desktop --path 'D:\models\big.gguf' --bin 'D:\llama.cpp\llama-server.exe'
llm-fleet start big --desktop
```

The name is yours to choose, and it becomes the flag: call it `gaming-pc` and you type `--gaming-pc`.

**Use another engine.** Give the whole command. `{port}` is filled in.

```bash
llm-fleet model add other --port 8090 --command "my-engine serve --port {port}"
```

## Share a model

The computer with the model needs [Tailscale](https://tailscale.com/kb/1223/funnel) and Python 3. You open no port on your router, and your friend installs nothing.

```bash
llm-fleet key add anna            # shown once; give it to Anna
llm-fleet share big --desktop     # add --private for only your own Tailscale devices
```

Any app that accepts an OpenAI-style address can use it:

| Setting | Value |
|---|---|
| Address | what `share` prints, ending in `/v1` |
| Key | the one you made |
| Model | `llm-fleet`, which always means the model you are sharing |

Someone who also has llm-fleet can use it in Claude Code:

```bash
llm-fleet computer add friend --url https://your-address.ts.net
llm-fleet code --friend
```

Claude Code starts in the mode that edits files by itself and asks before running commands. To choose another: `llm-fleet code --friend --permission-mode plan`. Options like `--continue` and `--resume` go to Claude Code too.

> [!TIP]
> **If Claude Code is slow,** look at `llm-fleet monitor`. If it mostly reads, something makes the engine forget the conversation: most engines remember only one, so any other request in between means reading it all again. Two people at once do that. So does Claude Code's auto mode in some setups, which asks the model to judge every command, and so do its helper agents, which take turns. `llm-fleet code` therefore starts without both; `--helpers` allows the helpers again. Friends who set up Claude Code themselves should start it with `claude --permission-mode acceptEdits --disallowedTools=Agent,Workflow`.

**What protects it.** A [key checker](gateway/gateway.py), one Python file with no dependencies, lets through only requests to the model, and only with a key. Each person has their own key, and removing it works at once. Only hashes of keys are stored. The log holds names, times and results, never prompts; `llm-fleet who` shows it. One request runs at a time, with at most 8 open in total and 3 per key.

> [!IMPORTANT]
> The address is public, so the keys are what keep strangers out. Encryption ends on your computer: Tailscale cannot read prompts, but **you can**, so tell the people you share with. This has had no outside security review.

## What happens when you close the laptop

A model on another computer keeps running there, and stays shared, until you stop it or that computer restarts. Yours can sleep, move or be switched off. To have it end by itself, say when:

```bash
llm-fleet share big --desktop --for 8h     # 30m, 8h, 2d
```

When the two are connected again, your computer catches up by itself. Until then you cannot stop the model or take it offline from here, and a key you remove keeps working there; the command tells you so. So do not leave a model public that you may not be able to reach.

| Event | Result | Time |
|---|---|---|
| Start Qwen4 35B on the desktop | Ready to answer | 34 s |
| Key added while sharing | Accepted | 0.6 s |
| Key removed while sharing | Refused | 0.4 s |

Measured from a Mac, with the model on a Windows 11 desktop on the same network. The other computer needs Python 3 for this. Without it, the model still starts, but stops when your computer sleeps or disconnects. A model on your own computer stops when that sleeps, of course.

## Commands

| Command | What it does |
|---|---|
| `llm-fleet` | Interactive screen: pick a model with the arrow keys, then start, stop, share, read its log or open Claude Code. `a` adds and removes models, computers and keys |
| `llm-fleet start MODEL` | Start a model in the background |
| `llm-fleet code [MODEL]` | Claude Code with the running model |
| `llm-fleet share [MODEL] [--private]` | Give it an address, for anyone with a key or only your own devices |
| `llm-fleet share MODEL --for 8h` | The same, and stop it after that time |
| `llm-fleet key add NAME`, `remove`, `list` | One key per person, for everything you share |
| `llm-fleet monitor` | Everything live on one screen: speed, context, graphics cards, memory, requests and the log |
| `llm-fleet status`, `logs [-f]`, `stop` | See what is running, and stop it |
| `llm-fleet who [-f]` | Who used what you share: time, key name and result |
| `llm-fleet computer`, `llm-fleet model` | Add, list and remove |
| `llm-fleet update` | Install the newest version |
| `llm-fleet doctor` | Check every computer |

Without a flag, commands use your default computer. Change it with `llm-fleet computer default NAME`. `share` and `logs` without a name use the model that is running. `llm-fleet COMMAND -h` explains a command with examples.

**For scripts.** `status`, `monitor`, `who` and the lists take `--json`. Errors go to the error output, and a failed command ends with a code other than 0. Colours disappear with `--no-color` or `NO_COLOR=1`.

**Updates.** Once a day, `llm-fleet` asks npm for the newest version number, and the screen tells you if there is one. Nothing is installed until you press `u` or run `llm-fleet update`, and only versions that passed the tests are offered. To turn it off, see [CONFIGURATION.md](CONFIGURATION.md).

**Tab completion** knows your models, computers and their settings. For zsh, add this to `~/.zshrc`, below `compinit`; `llm-fleet completion -h` has bash and fish.

```bash
eval "$(llm-fleet completion zsh)"
```

## Watch it work

```
$ llm-fleet monitor
Models
  ● big     desktop  writing             96 tok/s
    ██░░░░░░░░ 33K of 205K context   413 written   public, 2 keys   up 3 h 52 min
Last minute   ░ reading 40%   █ writing 45%   □ idle 15%   writes 94 tok/s
  ░░░░░░░░░░░░░░▆▇▇█▇▇▆▇▇▇█▇▇□□□□□□□□□░░░░░░░░░░▅▇▇▆▇▇█▇▇▆▇▇▇█
Computers
  ● this Mac  CPU  11%   memory ████░░░░░░ 6.2 of 16.0 GB
  ● desktop   CPU  55%   memory ██████████ 15.2 of 15.9 GB
              GPU  99%   memory ██████████ 11.6 of 12.0 GB   67°C   149 W   NVIDIA GeForce RTX 3060
Requests  |  Log of big
  18:12:40  anna            chat              ok     32.8s
```

It only reads, and it never shows prompts. Tab switches to the model's log, `p` pauses, `q` leaves. The bar called "Last minute" shows when the model was reading, writing or idle. `h` shows the same for the last 24 hours. For that, llm-fleet saves how many seconds went to each, once a minute, and keeps it. The computer that runs the model counts, also while yours is closed, and yours collects it later. Speed comes from the engine, so it needs llama.cpp or Strata; Splash reports only requests. Graphics cards are read from NVIDIA cards and Apple chips.

## Limits

Version 0.6, used from one Mac, with models on that Mac and on a Windows 11 desktop, running llama.cpp, Strata and Splash. The automated tests run on macOS, Linux and Windows, but without a real model or SSH. Models that run on another computer until they are stopped are new, and were tested with a stand-in model on that desktop, but not yet shared from it. Typing the commands on Windows is new: it passed those tests, but nobody has used it there with a real model, over SSH or for sharing yet. Tab completion is not available there.

If apps should switch models by name, use [llama-swap](https://github.com/mostlygeek/llama-swap). If you use LM Studio and only need your own devices, use [LM Link](https://lmstudio.ai/link). If many people need answers at once, use a hosted service.

Reports from other setups help most. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE), by [Sagar Tamang](https://sagartamang.com/). The website and film are set in [STIX Two](https://github.com/stipub/stixfonts) and [Commit Mono](https://github.com/eigilnikolajsen/commit-mono), both under the SIL Open Font License.
