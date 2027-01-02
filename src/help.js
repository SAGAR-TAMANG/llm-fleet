// Help for every command, and completion for shells. Both come from the same list.
import { fail } from './config.js'
import { near } from './text.js'

const ON = ['--on NAME, --NAME', 'which computer; without it, your default one']
const JSON_FLAG = ['--json', 'one JSON document, for scripts']
export const COMMANDS = {
  monitor: { about: 'live view: speed, context, graphics cards, who is asking, logs', use: ['monitor'], flags: [['--json', 'one reading as JSON, then end']],
    more: 'Only reads; it never starts or stops anything. Shortcuts: ↑↓ model, tab requests or log, h the last 24 hours, p pause, ? shortcuts, q quit.', examples: ['monitor', 'monitor --json'] },
  status: { about: 'what is running, and where', use: ['status'], flags: [JSON_FLAG], examples: ['status', 'status --json'] },
  start: { about: 'start a model in the background', use: ['start MODEL [-- ENGINE FLAGS]'],
    more: 'A model on another computer runs there until you stop it, also when this computer is closed.',
    flags: [ON, ['--replace', 'first stop what is running there'], ['--alongside', 'run it next to another model'], ['--SETTING VALUE', 'the model\'s own settings, see "model list"']],
    examples: ['start big --desktop', 'start big --desktop --thinking high --replace'] },
  share: { about: 'give it an address; callers need a key', use: ['share [MODEL]'],
    more: 'Without MODEL: the one that is running. It is public (Tailscale Funnel) unless you add --private.',
    flags: [ON, ['--private', 'only for your own Tailscale devices'], ['--for 8h', 'on another computer: stop it after that time (30m, 8h, 2d)'], ['--replace', 'first stop what is running there']],
    examples: ['share', 'share big --private', 'share big --desktop --for 8h'] },
  stop: { about: 'stop a model, or everything', use: ['stop [MODEL]'], flags: [ON], examples: ['stop', 'stop big'] },
  code: { about: 'Claude Code with the running model', use: ['code [MODEL] [CLAUDE OPTIONS]'],
    more: 'It edits files by itself and asks before commands. For another mode, add: --permission-mode MODE. Any option this program does not know goes to Claude Code.',
    flags: [ON, ['--helpers', 'let Claude Code start helper agents; much slower on one model']], examples: ['code', 'code --friend', 'code --continue', 'code big -p "explain this folder"'] },
  logs: { about: 'what the model is doing', use: ['logs [MODEL]'], more: 'Without MODEL: the one that is running.', flags: [['-f, --follow', 'keep showing new lines'], ['-n, --lines N', 'how many lines (60)'], ON], examples: ['logs -f', 'logs big -n 200'] },
  who: { about: 'who used what you share: time, key name, result (never prompts)', use: ['who'], flags: [['-f, --follow', 'keep showing new requests'], ['-n, --lines N', 'how many requests (20)'], ['--json', 'one JSON object per line'], ON], examples: ['who', 'who -f'] },
  key: { about: 'one key per person, for everything you share', use: ['key add NAME', 'key remove NAME', 'key list'], flags: [['--json', 'with list: names and dates, never keys']], examples: ['key add anna', 'key list'] },
  computer: { about: 'your computers, and addresses others share with you', use: ['computer add NAME --ssh HOST', 'computer add NAME --url ADDRESS', 'computer list', 'computer default NAME', 'computer remove NAME'],
    flags: [['--ssh HOST', 'a computer you can reach with "ssh HOST"'], ['--url ADDRESS', 'someone\'s shared address; asks for the key'], ['--json', 'with list']], examples: ['computer add desktop --ssh my-pc', 'computer default desktop'] },
  model: { about: 'the models you can start', use: ['model add NAME --path FILE', 'model add NAME --command "..."', 'model list', 'model remove NAME'],
    flags: [['--path FILE', 'a .gguf for llama.cpp'], ['--command "..."', 'any other engine; {port} is filled in'], ['--context N', 'tokens of context (32768)'], ['--port N', '8080'], ['--bin PROGRAM', 'llama-server'], ['--json', 'with list'], ON],
    examples: ['model add big --desktop --path \'D:\\models\\big.gguf\'', 'model list'] },
  doctor: { about: 'check every computer', use: ['doctor'], flags: [], examples: ['doctor'] },
  update: { about: 'install the newest version', use: ['update'], flags: [['--check', 'only say whether there is one']],
    more: 'The interactive screen looks once a day and tells you; nothing is installed until you ask. To stop looking, put "updates": false in the settings.', examples: ['update', 'update --check'] },
  completion: { about: 'finish words with Tab in your shell', use: ['completion zsh|bash|fish'], flags: [],
    more: 'zsh: add this to ~/.zshrc, below compinit:   eval "$(llm-fleet completion zsh)"\nbash: add this to ~/.bashrc:   eval "$(llm-fleet completion bash)"\nfish: llm-fleet completion fish > ~/.config/fish/completions/llm-fleet.fish', examples: [] },
}
const columns = rows => { const w = Math.max(0, ...rows.map(r => r[0].length)); return rows.map(([a, b]) => `  ${a.padEnd(w)}   ${b}`).join('\n') }

export const overview = settings => `llm-fleet: run, share and use local models on any of your computers

Examples
  llm-fleet                       pick or add a model on an interactive screen
  llm-fleet start big --desktop   start "big" on the computer called "desktop"
  llm-fleet code                  Claude Code with the running model
  llm-fleet monitor               watch everything live

Commands
${columns(Object.entries(COMMANDS).map(([n, c]) => [n, c.about]))}

Options for every command
${columns([['-h, --help', 'help for that command, such as: llm-fleet share -h'], ['-v, --version', 'the version'], ['--no-color', 'no colours; NO_COLOR=1 does the same']])}

Settings: ${settings}
Guide and bug reports: https://github.com/SAGAR-TAMANG/llm-fleet`

export function helpFor(cmd) {
  const c = COMMANDS[cmd]
  return [`llm-fleet ${cmd}: ${c.about}`, `Use\n${c.use.map(u => `  llm-fleet ${u}`).join('\n')}`, c.more, c.flags.length && `Options\n${columns(c.flags)}`,
    c.examples.length && `Examples\n${c.examples.map(u => `  llm-fleet ${u}`).join('\n')}`].filter(Boolean).join('\n\n')
}

/** What could come next. `typed` is every word after "llm-fleet"; the last one may be unfinished. */
export function candidates(cfg, typed, { running, keys }) {
  const word = typed.at(-1) ?? '', [cmd, sub] = typed, n = typed.length, c = COMMANDS[cmd], models = Object.keys(cfg.models), pcs = Object.keys(cfg.computers)
  const pick = list => [...new Set(list)].filter(x => x.startsWith(word))
  if (typed.includes('--')) return []
  if (n <= 1) return pick(word.startsWith('-') ? ['--help', '--version', '--no-color'] : Object.keys(COMMANDS))
  if (!c) return []
  const settings = Object.entries(cfg.models[sub]?.on || {}).flatMap(([, e]) => Object.entries(e.settings || {}))
  const before = typed.at(-2)
  if (before === '--on') return pick(pcs)
  const values = before.startsWith('--') && settings.find(([k]) => k === before.slice(2))?.[1].values
  if (values) return pick(Array.isArray(values) ? values : Object.keys(values))
  if (word.startsWith('-')) {
    const own = c.flags.flatMap(([f]) => f.match(/--?[a-z][\w-]*/g) || [])
    return pick([...own, '--help', ...(c.flags.includes(ON) ? pcs.map(p => `--${p}`) : []), ...(cmd === 'start' || cmd === 'share' ? settings.map(([k]) => `--${k}`) : [])])
  }
  if (n > 3 || (n > 2 && before.startsWith('-'))) return []
  if (n === 2) {
    if (['start', 'share'].includes(cmd)) return pick(models)
    if (['stop', 'code', 'logs'].includes(cmd)) return pick(running.length ? running : models)
    if (cmd === 'completion') return pick(['zsh', 'bash', 'fish'])
    return pick(['key', 'computer', 'model'].includes(cmd) ? c.use.map(u => u.split(' ')[1]) : [])
  }
  if (sub === 'remove') return pick({ key: keys, computer: pcs.filter(p => p !== 'local'), model: models }[cmd] || [])
  return cmd === 'computer' && sub === 'default' ? pick(pcs) : []
}
const SCRIPTS = {
  // the words are read before IFS changes: the bash of macOS would join them otherwise
  bash: `_llm_fleet() { local found; found=$(llm-fleet completion words -- "\${COMP_WORDS[@]:1:COMP_CWORD}" 2>/dev/null); local IFS=$'\\n'; COMPREPLY=($found); }
complete -o default -F _llm_fleet llm-fleet`,
  zsh: `#compdef llm-fleet
_llm_fleet() {
  local -a found
  found=(\${(f)"$(llm-fleet completion words -- "\${(@)words[2,CURRENT]}" 2>/dev/null)"})
  (( $#found )) && compadd -a found || _default
}
compdef _llm_fleet llm-fleet`,
  fish: `complete -c llm-fleet -f -a '(llm-fleet completion words -- (commandline -opc)[2..-1] (commandline -ct))'`,
}
export const completion = shell => SCRIPTS[shell] || fail('Say which shell: llm-fleet completion zsh, bash or fish')
export const suggest = word => near(word, Object.keys(COMMANDS))
