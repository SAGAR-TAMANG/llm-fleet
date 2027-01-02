import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { WINDOWS, command, python, quoted } from './system.js'
import { inTheWay, rows } from '../src/screen.js'

const here = path.dirname(fileURLToPath(import.meta.url)), bin = path.join(here, '..', 'bin', 'llm-fleet.js')
const freePort = () => new Promise(ok => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)) }) })
const up = async p => { try { return (await fetch(`http://127.0.0.1:${p}/v1/models`)).status } catch { return 0 } }
const TAB = '\t', ENTER = '\r', ESC = '\x1b', DOWN = '\x1b[B', RIGHT = '\x1b[C'
async function setup(models) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'llm screen ')), a = await freePort(), b = await freePort()
  // Ink draws only once on build servers, so the test hides that it runs on one
  const env = Object.fromEntries(Object.entries({ ...process.env, LLM_FLEET_HOME: home }).filter(([k]) => !/^(CI|CONTINUOUS_INTEGRATION|BUILD_|RUN_ID|CI_)/.test(k)))
  const entry = (name, port, mode = '') => ({ port, command: command('fake-server.js', '{port}', name, mode) })
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(models(entry, a, b, home)))
  const cli = (...x) => spawnSync(process.execPath, [bin, ...x], { env, encoding: 'utf8', input: '', timeout: 60000 })
  const screen = (steps, args = []) => new Promise(ok => {
    const p = spawn(python, [path.join(here, WINDOWS ? 'terminal_windows.py' : 'terminal.py'), JSON.stringify(steps), process.execPath, bin, ...args], { env }); let out = ''
    p.stdout.on('data', d => { out += d }); p.stderr.on('data', d => { out += d }); p.on('close', code => ok({ code, out }))
  })
  return { home, a, b, cli, screen }
}
const two = (entry, a, b) => ({ models: { one: { on: { local: entry('one', a) } }, two: { on: { local: entry('two', b) } }, bad: { on: { local: entry('bad', b, 'crash') } } } })

test('each model is one line, on the computer where it runs, else the default', () => {
  const cfg = { default: 'local', computers: { local: {}, desktop: {}, friend: { url: 'https://x' } }, models: { big: { on: { desktop: { port: 1 }, local: { port: 2 } } }, far: { on: { desktop: { port: 3 } } } } }
  const first = runs => rows(cfg, runs).map(r => [r.model || r.remote, r.first])
  assert.deepEqual(first([]), [['big', 'local'], ['far', 'desktop'], ['friend', 'friend']])
  const run = { kind: 'server', model: 'big', computer: 'desktop', port: 1 }
  assert.deepEqual(first([run])[0], ['big', 'desktop'])
  assert.deepEqual(rows(cfg, [{ ...run, model: 'removed' }]).map(r => r.model || r.remote), ['big', 'far', 'removed', 'friend'], 'a running model stays visible when it left the settings')
  assert.equal(inTheWay([run], 'desktop', 3).length, 1); assert.equal(inTheWay([run], 'local', 2).length, 0); assert.equal(inTheWay([run], 'local', 1).length, 1)
})
test('start, switch to another model, and stop, all after a question', async t => {
  const { a, b, cli, screen } = await setup(two); t.after(() => cli('stop'))
  let r = await screen([['enter start', ENTER], ['enter stop', DOWN], ['❯ ○ two', ENTER], ['one is running on', ESC], ['❯ ○ two', 'q']])
  assert.equal(r.code, 0, r.out); assert.equal(await up(a), 200, 'goes on after the screen is closed'); assert.equal(await up(b), 0, 'esc changes nothing')
  r = await screen([['4K context', DOWN], ['❯ ○ two', ENTER], ['one is running on', ENTER], ['enter stop', 'q']])
  assert.equal(r.code, 0, r.out); assert.equal(await up(a), 0); assert.equal(await up(b), 200)
  r = await screen([['❯ ● two', ENTER], ['Stop two on', ENTER], ['enter start', 'q']])
  assert.equal(r.code, 0, r.out); assert.equal(await up(b), 0)
})
test('errors, the log, and cancelling a start', async t => {
  const { a, cli, screen } = await setup((entry, a, b) => ({ models: { bad: two(entry, a, b).models.bad, never: { on: { local: { port: a, command: WINDOWS ? 'echo loading& ping -n 60 127.0.0.1 >nul' : 'echo loading; exec sleep 60' } } } } })); t.after(() => cli('stop'))
  const r = await screen([['enter start', ENTER], ['cannot load model>>enter start', 'l'], ['Log of bad', ESC], ['enter start', DOWN], ['❯ ○ never', ENTER], ['Starting never on', ESC], ['Cancelled.>>enter start', 'q']])
  assert.equal(r.code, 0, r.out); assert.match(cli('status').stdout, /Nothing is running/)
})
test('sharing asks who may use it, private first, and needs a key', async t => {
  const { cli, screen } = await setup(two); t.after(() => cli('stop'))
  const r = await screen([['enter start', 's'], ['❯ Only my own Tailscale devices', ENTER], ['Nobody has a key yet>>enter start', 'q']])
  assert.equal(r.code, 0, r.out); assert.match(cli('status').stdout, /Nothing is running/)
})
test('the arrow keys choose the computer', async t => {
  const { cli, screen } = await setup((entry, a, b) => ({ computers: { local: {}, second: {} }, models: { one: { on: { local: entry('one', a), second: entry('one', b) } } } })); t.after(() => cli('stop'))
  const r = await screen([['←→ computer', RIGHT], ['one', ENTER], ['enter stop', 'q']])
  assert.equal(r.code, 0, r.out)
  assert.match(cli('status').stdout, /one on second: running/)
})
test('a model can bring its own way to be opened, and gets every key typed', async t => {
  const { home, cli, screen } = await setup((entry, a, b, home) => ({ models: { one: { on: { local: entry('one', a) }, code: command('opener.js', quoted(path.join(home, 'typed'))) } } })); t.after(() => cli('stop'))
  assert.equal(cli('start', 'one').status, 0)
  const r = await screen([['c Claude Code', 'c'], ['opened one', 'hello' + ENTER]])
  assert.equal(r.code, 0, r.out); assert.equal(fs.readFileSync(path.join(home, 'typed'), 'utf8'), 'hello\n')
  assert.match(cli('code', 'one').stdout, /opened one/)
})
test('share without a name means the model that is running', async t => {
  const { cli } = await setup(two); t.after(() => cli('stop'))
  assert.match(cli('share').stderr, /Say which model/)
  cli('start', 'two'); assert.match(cli('share').stderr, /Nobody has a key yet/)
})
test('taking a shared model offline ends the sharing and keeps the model', async t => {
  const { home, a, cli, screen } = await setup(two); t.after(() => cli('stop'))
  cli('start', 'one'); cli('key', 'add', 'anna')
  const port = await freePort(), job = path.join(home, 'job-x')
  fs.writeFileSync(job, JSON.stringify({ kind: 'share', computer: 'local', model: 'one', log: path.join(home, 'logs', 'share.log'),
    argv: [python, [path.join(here, '..', 'gateway', 'gateway.py'), 'serve', '--keys-from-stdin', '--port', String(port), '--model-port', String(a)]] }))
  spawn(process.execPath, [path.join(here, '..', 'src', 'supervisor.js'), job], { env: { ...process.env, LLM_FLEET_HOME: home }, detached: true, stdio: 'ignore' }).unref()
  for (let i = 0; i < 75 && await up(port) !== 401; i++) await new Promise(ok => setTimeout(ok, 200))
  assert.equal(await up(port), 401, 'shared, and asks for a key')
  const r = await screen([['public, 1 key', 's'], ['Take one offline?', ESC], ['public, 1 key', 's'], ['Take one offline?', ENTER], ['one is offline. It still runs>>enter stop', 'q']])
  assert.equal(r.code, 0, r.out); assert.equal(await up(port), 0); assert.equal(await up(a), 200)
})
test('the monitor shows speed, context and computers, and the screen leads there and back', async t => {
  const { cli, screen } = await setup((entry, a) => ({ computers: { friend: { url: 'http://127.0.0.1:9' } }, models: { one: { on: { local: entry('one', a) } } } })); t.after(() => cli('stop'))
  cli('start', 'one')
  const r = await screen([['m monitor', 'm'], [' GB', ''], ['tok/s', 'h'], ['Nothing is recorded yet', 'h'], ['tab log', TAB], ['tab requests', '?'], ['Press any key', ' '], ['tab requests', 'p'], ['PAUSED', 'q'], ['enter stop', 'q']])
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /one +this (Mac|computer) +writing +(4|5)\d tok\/s/); assert.match(r.out, /1K of 4K context/); assert.match(r.out, /Last minute .*writing \d+%/); assert.match(r.out, /friend +not reachable/); assert.match(r.out, /this (Mac|computer) +CPU +\d+% +memory [█░]+ [\d.]+ of [\d.]+ GB/)
  const m = JSON.parse(cli('monitor', '--json').stdout), [one] = m.models
  assert.equal(one.state, 'writing'); assert.ok(one.speed > 35 && one.speed < 65, String(one.speed)); assert.equal(one.context, 4096); assert.equal(one.shared, null)
  assert.deepEqual(m.computers.map(c => [c.name, c.online]).sort(), [['friend', false], ['local', true]])
  const { cpu, memory } = m.computers.find(c => c.name === 'local'); assert.ok(cpu >= 0 && cpu <= 100); assert.ok(memory.used > 1e8 && memory.used < memory.total)
})
test('adding a shared address asks for the key, and never shows it', async t => {
  const { home, cli, screen } = await setup(two)
  const add = ['computer', 'add', 'friend', '--url', 'http://127.0.0.1:9'], saved = () => JSON.parse(fs.readFileSync(path.join(home, 'secrets.json'), 'utf8')).friend
  let r = await screen([['Paste the key', '\x03']], add)
  assert.equal(r.code, 1); assert.match(r.out, /Nothing was added/); assert.doesNotMatch(cli('computer', 'list').stdout, /friend/)
  r = await screen([['Paste the key', 'sk-local-abX'], ['************', '\x7f\x1b[D'], ['', 'c' + ENTER]], add)
  assert.equal(r.code, 0, r.out); assert.equal(saved(), 'sk-local-abc'); assert.doesNotMatch(r.out, /sk-|abX/); assert.match(r.out, /Checking the address[^]*Added friend/)
})
