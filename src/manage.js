// What the key "a" opens: models, computers and keys can be added, changed and removed without leaving the screen.
// Every change is made by the same command you can type. `ui` is the screen: it asks, shows a page, or runs a command.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { NAME, RESERVED, keys } from './config.js'
import { isWin } from './channel.js'
import { find, fits, look, nameFor, need, room } from './gguf.js'
import { label } from './text.js'

const GB = 2 ** 30, size = b => `${(b / GB).toFixed(1)} GB`, last = f => f.split(/[\\/]/).pop()
const COLOR = { good: 'green', slow: 'yellow', bad: 'red' }
const named = have => v => !NAME.test(v) ? 'Use letters, numbers, - and _.' : have.includes(v) ? `There is already one called ${v}.` : ''

export function manage(cfg, ui, row, run) {
  const own = () => Object.entries(cfg.computers).filter(([, c]) => !c.url).map(([n]) => n), where = row.model && ui.where(row), models = Object.keys(cfg.models).length
  const settings = where && !run && Object.keys(cfg.models[row.model]?.on?.[where]?.settings || {}).length
  ui.choose('What do you want to do?', [
    ['Add a model', () => addModel(cfg, ui)],
    ...(settings ? [[`Start ${row.model} with other settings`, () => startWith(cfg, ui, row.model, where)]] : []),
    ...(row.model && cfg.models[row.model]?.on?.[where] ? [[`Remove ${row.model} from this list`, () => removeModel(cfg, ui, row.model, where, run)]] : []),
    ['Computers', () => computers(cfg, ui)],
    ['Keys for other people', () => people(cfg, ui)],
    ['Who used what you share', () => ui.act('Reading the list', ['who', '-n', '100'], { page: 'Who used what you share' })],
    ...(models || own().length > 1 ? [['Check every computer', () => ui.act('Checking every computer', ['doctor'], { page: 'Every computer' })]] : []),
  ])
}

// ---- models ----
const GUIDE = pc => `A model is one large file whose name ends in .gguf. llm-fleet does not download it for you.

1. Open  https://huggingface.co/models?library=gguf  and pick a model. Names ending in "-it", "-Instruct" or "-Chat" can talk.
2. Open "Files and versions". The same model is there in several sizes. Q4 in the name is a good start: smaller, and nearly as good.
3. Take one of up to about ${room(pc)} GB, which ${pc.unified || pc.gpu ? 'should run fast on that computer' : 'that computer can hold, but slowly, because no NVIDIA card was found'}.
4. Save it on that computer, in Downloads or in a folder called "models" in your home folder. Then come back here.

Larger files can still run when they fit in the graphics card and the normal memory together, only slower.`

export function addModel(cfg, ui) {
  const own = Object.keys(cfg.computers).filter(n => !cfg.computers[n].url)
  if (own.length === 1) return pickFile(cfg, ui, own[0])
  ui.choose('On which computer should it run?', own.map(n => [label(n), () => pickFile(cfg, ui, n)]), { text: 'The model file has to be on that computer.' })
}
const pickFile = (cfg, ui, computer) => ui.work(`Looking for model files on ${label(computer)}`, () => find(cfg, computer), pc => {
  const at = label(computer), has = pc.unified ? `about ${size(pc.unified)} of memory a model can use` : pc.gpu ? `a graphics card with ${size(pc.gpu.total)} (${size(pc.gpu.free)} free now), and ${size(pc.ram)} of normal memory` : `${size(pc.ram)} of memory, and no NVIDIA card`
  const wide = Math.min(56, Math.max(0, ...pc.files.map(f => last(f.path).length)))
  ui.choose(pc.files.length ? `Which model file on ${at}?` : `There is no model file on ${at} yet.`, [
    ...pc.files.map(f => {
      const [kind, text] = f.missing ? ['bad', `${f.missing} of its parts are missing`] : fits(need(f.size), pc), name = last(f.path)
      return [`${(name.length > wide ? `${name.slice(0, wide - 1)}…` : name).padEnd(wide)}  ${size(f.size).padStart(8)}  `, () => f.missing ? ui.note(`${name} is split into parts, and ${f.missing} of them are not there. Download the rest first.`, true) : pickContext(cfg, ui, computer, pc, f), { tail: f.used ? `already in the list as ${f.used}` : text, color: f.used ? undefined : COLOR[kind] }]
    }),
    ['Where do I get one?', () => ui.page('Getting a model', GUIDE(pc))],
    ['I have downloaded one, look again', () => pickFile(cfg, ui, computer)],
    ['It is in another folder', () => ui.ask({ title: `Where is the file on ${at}?`, text: `The full path, such as ${isWin(cfg.computers[computer]) ? 'D:\\models\\name.gguf' : '/home/me/models/name.gguf'}`, check: v => /["$`\r\n]/.test(v) ? 'The path may not contain quotes, $ or backticks.' : /\.gguf$/i.test(v) ? '' : 'The name has to end in .gguf.' },
      file => pickContext(cfg, ui, computer, pc, pc.files.find(f => f.path === file) || { path: computer === 'local' ? path.resolve(file.replace(/^~(?=[\\/])/, os.homedir())) : file }))],
  ], { text: `${at[0].toUpperCase()}${at.slice(1)} has ${has}.` })
})
const pickContext = (cfg, ui, computer, pc, file) => ui.work(`Reading ${last(file.path)}`, () => look(cfg, computer, file.path), s => {
  const bytes = file.size || s.size, all = [8192, 16384, 32768, 65536, 131072, 262144].filter(c => !s.longest || c <= s.longest)
  if (!all.length) all.push(s.longest)
  const options = all.map(c => [c, need(bytes, c, s.perToken) + Math.min(c, s.window) * s.perTokenNear]), same = options.filter(([c, b]) => c <= 32768 && fits(b, pc)[1] === fits(options[0][1], pc)[1])          // more, as long as it costs nothing
  ui.choose(`How much should ${last(file.path)} remember?`, options.map(([c, b]) => {
    const [kind, text] = fits(b, pc)
    return [`${`${Math.round(c / 1024)}K tokens`.padEnd(13)} about ${size(b).padStart(7)}  `, () => engine(cfg, ui, computer, pc, file, c), { tail: text, color: COLOR[kind] }]
  }), { at: Math.max(0, options.indexOf(same.at(-1))), text: `This is the longest conversation it can follow, and it costs memory. 32K tokens are about 25,000 words; for Claude Code take 32K or more. Nothing is refused: what does not fit in the graphics card goes to normal memory, and "probably too big" may not start, or be very slow.${s.perToken ? '' : ' This file does not say how much, so it may need more than shown.'}` })
})
const engine = (cfg, ui, computer, pc, file, context) => {
  if (pc.bin) return nameIt(cfg, ui, computer, file, context, pc.bin)
  const c = cfg.computers[computer], os_ = c.ssh ? c.os : process.platform, how = /^win/.test(os_) ? 'winget install llama.cpp' : /^(mac|darwin)/.test(os_) ? 'brew install llama.cpp' : 'see https://github.com/ggml-org/llama.cpp'
  ui.choose(`llama.cpp is not on ${label(computer)} yet, or not where I looked.`, [
    ['I have installed it, look again', () => ui.work('Looking for llama.cpp', () => find(cfg, computer), now => engine(cfg, ui, computer, now, file, context))],
    ['It is in another folder', () => ui.ask({ title: 'Where is llama-server?', text: 'The full path of the program.', check: v => /["$`\r\n]/.test(v) ? 'The path may not contain quotes, $ or backticks.' : '' }, bin => nameIt(cfg, ui, computer, file, context, bin))],
  ], { text: `It is the free program that runs the model. To install it there: ${how}` })
}
const nameIt = (cfg, ui, computer, file, context, bin) => {
  const taken = Object.keys(cfg.models).filter(m => cfg.models[m].on[computer]), ports = Object.values(cfg.models).map(m => m.on[computer]?.port).filter(Boolean)
  ui.ask({ title: 'What should it be called?', text: 'A short name, which you will see in the list and can type.', value: nameFor(file.path, taken), check: named(taken) }, name =>
    ui.act(`Adding ${name}`, ['model', 'add', name, '--path', file.path, '--context', String(context), '--bin', bin, '--port', String(ports[0] || 8080), '--on', computer], { select: `model ${name}`, place: computer, done: `${name} is in the list. Start it with Enter.` }))
}
function removeModel(cfg, ui, model, computer, run) {
  if (run) return ui.note(`${model} is running. Stop it first, with Enter.`, true)
  const also = Object.keys(cfg.models[model].on).filter(c => c !== computer)
  ui.choose(`Remove ${model} on ${label(computer)} from the list?`, [[`Remove it`, () => ui.act(`Removing ${model}`, ['model', 'remove', model, '--on', computer])]],
    { text: `The model file is not deleted, but the command that starts it is forgotten.${also.length ? ` It stays in the list for ${also.map(label).join(', ')}.` : ''}` })
}
function startWith(cfg, ui, model, computer, chosen = {}) {
  const settings = cfg.models[model].on[computer].settings, others = Object.keys(chosen).length
  const set = (k, v) => startWith(cfg, ui, model, computer, { ...chosen, [k]: v })
  ui.choose(`Start ${model} on ${label(computer)} with these settings?`, [
    ['Start it', () => ui.start(Object.entries(chosen).flatMap(([k, v]) => [`--${k}`, v]))],
    ...Object.entries(settings).map(([k, s]) => [`${k}: ${chosen[k] ?? s.default}`, () => {
      const values = s.values && (Array.isArray(s.values) ? s.values : Object.keys(s.values))
      if (values) return ui.choose(`${k} for ${model}`, values.map(v => [String(v), () => set(k, String(v))]), { at: Math.max(0, values.map(String).indexOf(String(chosen[k] ?? s.default))) })
      ui.ask({ title: `${k} for ${model}`, value: String(chosen[k] ?? s.default), check: v => v.startsWith('-') ? 'It cannot start with -.' : '' }, v => set(k, v))
    }]),
  ], { at: 0, text: others ? 'Only for this start. The next one uses the usual settings again.' : 'Choose a setting to change it, only for this start.' })
}

// ---- computers ----
function computers(cfg, ui) {
  ui.choose('Your computers', [
    ...Object.entries(cfg.computers).map(([n, c]) => [`${label(n)}${n === cfg.default ? ' (default)' : ''}  `, () => oneComputer(cfg, ui, n, c), { tail: c.url || (c.ssh ? `${c.os}, over SSH as ${c.ssh}` : '') }]),
    ['Add another computer of mine', () => addOwn(cfg, ui)],
    ['Add an address someone shared with me', () => addAddress(cfg, ui)],
  ], { text: 'The default is where a model starts when it is on several.' })
}
function oneComputer(cfg, ui, name, c) {
  const on = Object.keys(cfg.models).filter(m => cfg.models[m].on[name])
  const options = [...(c.url || name === cfg.default ? [] : [['Make it the default', () => ui.act('Saving', ['computer', 'default', name])]]),
    ...(name === 'local' ? [] : [['Remove it from the list', () => ui.choose(`Remove ${name}?`, [['Remove it', () => ui.act(`Removing ${name}`, ['computer', 'remove', name])]],
      { text: `Nothing on that computer changes.${on.length ? ` These leave the list with it: ${on.join(', ')}.` : ''}${c.url ? ' The saved key is deleted here.' : ''}` })]])]
  if (!options.length) return ui.note('This computer is always in the list, and it is the default.')
  ui.choose(label(name), options)
}
const freeName = cfg => v => named(Object.keys(cfg.computers))(v) || (RESERVED.includes(v) ? 'llm-fleet uses that word itself. Pick another.' : '')
/** Names of computers from the SSH settings, so that nothing has to be typed. */
export function hosts(file = path.join(os.homedir(), '.ssh', 'config')) {
  let text = ''
  try { text = fs.readFileSync(file, 'utf8') } catch {}
  return [...new Set([...text.matchAll(/^[ \t]*Host[ \t=]+(.+)$/gim)].flatMap(m => m[1].trim().split(/\s+/)).filter(h => !/[*?!]/.test(h) && !/^(github|gitlab|bitbucket)\./.test(h)))]
}
function addOwn(cfg, ui) {
  const known = Object.values(cfg.computers).map(c => c.ssh), add = ssh => ui.ask({ title: 'What should it be called?', text: 'A short name, such as desktop.', value: NAME.test(ssh) && !freeName(cfg)(ssh) ? ssh : '', check: freeName(cfg) },
    name => ui.act(`Connecting to ${ssh}`, ['computer', 'add', name, '--ssh', ssh], { done: `${name} is added. Next, add a model on it: press a.` }))
  const type = () => ui.ask({ title: 'How do you reach it over SSH?', text: 'Such as me@192.168.1.20. "ssh" followed by this has to work in a terminal without asking for a password.', check: v => /\s|^-/.test(v) ? 'This cannot contain spaces or start with -.' : '' }, add)
  const found = hosts().filter(h => !known.includes(h))
  if (!found.length) return type()
  ui.choose('Which computer?', [...found.map(h => [h, () => add(h)]), ['Another one', type]], { text: 'These are in your SSH settings. It has to be on, and let you in without a password.' })
}
function addAddress(cfg, ui) {
  ui.ask({ title: 'Which address did they give you?', text: 'It starts with https://', check: v => /^https:\/\/[^\s/]+|^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?/.test(v) ? '' : 'The address has to start with https://' }, url =>
    ui.ask({ title: 'Paste the key they gave you', text: 'Just Enter if there is none. It is saved on this computer only.', secret: true, empty: true }, key =>
      ui.ask({ title: 'What should it be called?', text: 'Such as the name of the person.', check: freeName(cfg) }, name =>
        ui.act('Checking the address', ['computer', 'add', name, '--url', url], { input: key, select: `address ${name}` }))))
}

// ---- keys ----
function people(cfg, ui) {
  const all = Object.entries(keys().keys)
  ui.choose(all.length ? 'Who has a key' : 'Nobody has a key yet.', [
    ...all.map(([n, k]) => [`${n}  `, () => ui.choose(`Remove the key of ${n}?`, [[`Remove it`, () => ui.act(`Removing the key of ${n}`, ['key', 'remove', n])]], { text: 'It stops working for every model you share.' }), { tail: `added ${k.added}` }]),
    ['Make a key for someone', () => ui.ask({ title: 'Who is it for?', text: 'One key per person, so that you can remove one without the others.', check: named(all.map(([n]) => n)) },
      n => ui.act(`Making a key for ${n}`, ['key', 'add', n], { page: `A key for ${n}` }))],
  ], { text: 'Anyone with a key can use every model you share.' })
}
