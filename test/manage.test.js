// What the key "a" opens, in a real terminal.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { WINDOWS, gguf, python } from './system.js'
import { hosts } from '../src/manage.js'

const here = path.dirname(fileURLToPath(import.meta.url)), bin = path.join(here, '..', 'bin', 'llm-fleet.js')
const freePort = () => new Promise(ok => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)) }) })
const ENTER = '\r', ESC = '\x1b', UP = '\x1b[A', DOWN = '\x1b[B'
function setup(config = {}) {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'llm add ')))
  const env = Object.fromEntries(Object.entries({ ...process.env, LLM_FLEET_HOME: home, HOME: home, USERPROFILE: home, LOCALAPPDATA: home }).filter(([k]) => !/^(CI|CONTINUOUS_INTEGRATION|BUILD_|RUN_ID|CI_)/.test(k)))
  const settings = () => JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')), file = n => path.join(home, 'models', n)
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ intro: false, ...(typeof config === 'function' ? config(home) : config) }))
  const model = (name, facts) => { fs.mkdirSync(path.join(home, 'models'), { recursive: true }); fs.writeFileSync(file(name), gguf(facts)); fs.truncateSync(file(name), 30e6) }
  const screen = steps => new Promise(ok => {
    const p = spawn(python, [path.join(here, WINDOWS ? 'terminal_windows.py' : 'terminal.py'), JSON.stringify(steps), process.execPath, bin], { env }); let out = ''
    p.stdout.on('data', d => { out += d }); p.stderr.on('data', d => { out += d }); p.on('close', code => ok({ code, out }))
  })
  return { home, settings, file, model, screen }
}
const TALKS = { 'general.architecture': 'x', 'x.block_count': 2, 'x.embedding_length': 64, 'x.attention.head_count': 2, 'x.context_length': 65536 }

test('with nothing yet, it explains what is needed, and adds a model from its file', async () => {
  const { home, settings, file, model, screen } = setup(); const server = path.join(home, WINDOWS ? 'llama-server.exe' : 'llama-server'); fs.writeFileSync(server, '', { mode: 0o755 })
  let r = await screen([['Welcome.>>enter add a model', ENTER], ['There is no model file on>>Where do I get one?', ENTER], ['ends in .gguf>>esc back', ESC], ['There is no model file on>>esc back', ESC], ['enter add a model', 'q']])
  assert.equal(r.code, 0, r.out)
  model('Tiny-Model-1B.Q4_K_M.gguf', TALKS); model('pictures.gguf', { 'general.architecture': 'y' })
  r = await screen([['enter add a model', ENTER], ['Which model file>>esc back', ENTER], ['Which model file>>not a language model>>esc back', DOWN], ['❯ Tiny', ENTER], ['How much should>>❯ 32K>>esc back', ENTER],
    ['llama.cpp is not on>>esc back', DOWN], ['❯ It is in another folder', ENTER], ['Where is llama-server?>>esc back', server + ENTER], ['What should it be called?>>tiny-model-1b>>esc back', '\x15bad name' + ENTER], ['Use letters>>esc back', '\x15tiny' + ENTER], ['tiny is in the list>>enter start', 'q']])
  assert.equal(r.code, 0, r.out)
  const e = settings().models.tiny.on.local; assert.ok(e.command.includes(`"${server}" -m "${file('Tiny-Model-1B.Q4_K_M.gguf')}" --alias tiny`), e.command); assert.equal(e.settings.context.default, '32768')
})
test('removing a model asks first, and keeps its file', async () => {
  const s = setup(home => ({ models: { old: { on: { local: { port: 8080, command: `llama-server -m "${path.join(home, 'models', 'old.gguf')}"` } } }, other: { on: { local: { port: 8080, command: 'x' } } } } })); s.model('old.gguf', TALKS)
  const r = await s.screen([['enter start', 'a'], ['❯ Add a model>>esc back', DOWN], ['❯ Remove old', ENTER], ['not deleted>>esc back', ESC], ['❯ Remove old', ENTER], ['not deleted>>esc back', ENTER], ['Removed old>>enter start', 'q']])
  assert.equal(r.code, 0, r.out); assert.deepEqual(Object.keys(s.settings().models), ['other']); assert.ok(fs.existsSync(s.file('old.gguf')))
})
test('an address with its key, and keys for other people', async () => {
  const s = setup({ models: { one: { on: { local: { port: await freePort(), command: 'x' } } } } }), saved = f => fs.readFileSync(path.join(s.home, f), 'utf8'), url = `http://127.0.0.1:${await freePort()}`
  let r = await s.screen([['enter start', 'a'], ['❯ Add a model>>esc back', DOWN], ['❯ Remove one>>esc back', DOWN], ['❯ Computers', ENTER], ['Your computers>>esc back', UP], ['❯ Cancel>>esc back', UP], ['❯ Add an address', ENTER], ['Which address>>esc back', url + ENTER], ['Paste the key>>esc back', 'sk-secret-word' + ENTER], ['What should it be called?>>esc back', 'friend' + ENTER], ['Added friend>>q quit', 'q']])
  assert.equal(r.code, 0, r.out); assert.equal(s.settings().computers.friend.url, url); assert.match(saved('secrets.json'), /"friend": "sk-secret-word"/); assert.doesNotMatch(r.out, /sk-secret/, 'the key is never shown')
  r = await s.screen([['enter start', 'a'], ['❯ Add a model>>esc back', DOWN], ['❯ Remove one>>esc back', DOWN], ['❯ Computers>>esc back', DOWN], ['❯ Keys for other people', ENTER], ['Nobody has a key yet>>esc back', ENTER], ['Who is it for?>>esc back', 'anna' + ENTER], ['shown only once>>sk-local->>esc back', ESC], ['enter start', 'a'], ['❯ Add a model>>esc back', DOWN], ['❯ Remove one>>esc back', DOWN], ['❯ Computers>>esc back', DOWN], ['❯ Keys for other people', ENTER], ['❯ anna>>esc back', ENTER], ['Remove the key of anna?>>esc back', ENTER], ['Removed anna>>enter start', 'q']])
  assert.equal(r.code, 0, r.out); assert.deepEqual(JSON.parse(saved('keys.json')).keys, {})
})
test('a start with other settings, only this time', async () => {
  const s = setup({ models: { one: { on: { local: { port: await freePort(), command: 'echo got-{size}-{kind}; exit 1', settings: { size: { default: '5' }, kind: { default: 'a', values: ['a', 'b'] } } } } } } })
  const r = await s.screen([['enter start', 'a'], ['❯ Add a model>>esc back', DOWN], ['❯ Start one with other settings', ENTER], ['❯ Start it', DOWN], ['❯ size: 5', ENTER], ['size for one>>esc back', '\x157' + ENTER], ['❯ Start it>>size: 7>>esc back', DOWN], ['❯ size: 7>>esc back', DOWN], ['❯ kind: a', ENTER], ['❯ a', DOWN], ['❯ b', ENTER], ['kind: b>>esc back', ENTER], ['got-7-b>>enter start', 'q']])
  assert.equal(r.code, 0, r.out); assert.equal(s.settings().models.one.on.local.settings.size.default, '5')
})
test('computers are offered from the SSH settings', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'llm ssh ')), 'config'); fs.writeFileSync(f, 'Host desktop big-pc\n  HostName 1.2.3.4\nHost *\n  User me\nHost github.com\nhost other\nHost !no\n')
  assert.deepEqual(hosts(f), ['desktop', 'big-pc', 'other']); assert.deepEqual(hosts(f + 'x'), [])
})
