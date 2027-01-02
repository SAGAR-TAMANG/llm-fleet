import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { WINDOWS, command, python, quoted } from './system.js'
import { program } from '../src/channel.js'

const here = path.dirname(fileURLToPath(import.meta.url)), bin = path.join(here, '..', 'bin', 'llm-fleet.js')
const freePort = () => new Promise(ok => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)) }) })
const up = async p => { try { return (await fetch(`http://127.0.0.1:${p}/v1/models`)).status } catch { return 0 } }
const wait = async (f, ms = 15000) => { for (const t = Date.now(); Date.now() - t < ms;) { if (await f()) return true; await new Promise(r => setTimeout(r, 200)) } return false }
async function setup() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'llm test ')), env = { ...process.env, LLM_FLEET_HOME: home }
  const cli = (...a) => { const r = spawnSync(process.execPath, [bin, ...a], { env, encoding: 'utf8', input: '', timeout: 60000 }); return { code: r.status, out: r.stdout + r.stderr } }
  const a = await freePort(), b = await freePort()
  const cmd = (name, mode = '') => command('fake-server.js', '{port}', `${name}{suffix}`, mode)
  const entry = (name, port, mode) => ({ command: cmd(name, mode), port, settings: { suffix: { default: '-x', values: { '-x': '-x', big: '-big' } } } })
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ models: {
    one: { on: { local: entry('one', a, 'slow') } }, two: { on: { local: entry('two', b) } }, same: { on: { local: entry('same', a) } }, bad: { on: { local: entry('bad', b, 'crash') } } } }))
  return { home, env, cli, a, b }
}

test('start, status, settings, replace and stop', async t => {
  const { cli, a, b, home } = await setup(); t.after(() => cli('stop'))
  let r = cli('start', 'one'); assert.equal(r.code, 0, r.out); assert.match(r.out, /4,096 tokens/)
  assert.match(cli('status').out, /one on local: running/)
  assert.match(cli('start', 'one').out, /already running/)
  r = cli('start', 'two'); assert.equal(r.code, 1); assert.match(r.out, /--alongside/)
  r = cli('start', 'same', '--alongside'); assert.equal(r.code, 1); assert.doesNotMatch(r.out, /or --alongside/)
  r = cli('start', 'two', '--alongside', '--suffix', 'big'); assert.equal(r.code, 0, r.out)
  assert.equal((await (await fetch(`http://127.0.0.1:${b}/v1/models`)).json()).data[0].id, 'two-big')
  assert.match(cli('code').out, /Several are running/)
  r = cli('stop', 'two'); assert.equal(await up(b), 0); assert.equal(await up(a), 200)
  r = cli('start', 'two', '--replace'); assert.equal(r.code, 0, r.out); assert.equal(await up(a), 0)
  assert.match(cli('stop').out, /Stopped/); assert.equal(await up(b), 0)
  assert.match(cli('status').out, /Nothing is running/); assert.deepEqual(fs.readdirSync(path.join(home, 'run')), [])
  assert.deepEqual(fs.readdirSync(home).filter(f => f.startsWith('job-')), [])
})
test('the server ends when its supervisor is killed outright', async t => {
  const { cli, a, home } = await setup(); t.after(() => cli('stop'))
  assert.equal(cli('start', 'one').code, 0)
  const { pid } = JSON.parse(fs.readFileSync(path.join(home, 'run', 'local__one.json')))
  process.kill(pid, 'SIGKILL'); assert.ok(await wait(async () => await up(a) === 0)); assert.match(cli('status').out, /Nothing is running/)
})
test('clear errors: crash, busy port, unknown names and values', async t => {
  const { cli, b, env } = await setup(); t.after(() => cli('stop'))
  let r = cli('start', 'bad'); assert.equal(r.code, 1); assert.match(r.out, /cannot load model/); assert.match(cli('status').out, /Nothing/)
  const other = spawn(process.execPath, [path.join(here, 'fake-server.js'), String(b), 'other'], { env }); t.after(() => other.kill())
  assert.ok(await wait(async () => await up(b) === 200))
  r = cli('start', 'two'); assert.equal(r.code, 1); assert.match(r.out, /in use/); assert.equal(await up(b), 200)
  assert.match(cli('start', 'nope').out, /no model called/)
  assert.match(cli('start', 'one', '--on', 'mars').out, /no computer called/)
  assert.match(cli('start', 'one', '--suffix', 'huge').out, /must be one of/)
  assert.match(cli('start', 'one', '--colour', 'red').out, /Unknown option --colour/)
  assert.match(cli('wat').out, /Unknown command/)
})
test('adding and removing models and computers', async t => {
  const { cli, home } = await setup(); t.after(() => cli('stop'))
  const f = path.join(home, 'my model.gguf'); fs.writeFileSync(f, '')
  assert.equal(cli('model', 'add', 'mine', '--path', f, '--context', '8192').code, 0)
  const e = () => JSON.parse(fs.readFileSync(path.join(home, 'config.json'))).models.mine?.on.local
  assert.ok(e().command.includes(`-m "${f}"`)); assert.equal(e().settings.context.default, '8192')
  assert.match(cli('start', 'mine', '--context', '1;reboot').out, /only letters/)
  assert.equal(cli('model', 'add', 'mine', '--path', f).code, 1)
  assert.equal(cli('model', 'remove', 'mine').code, 0); assert.equal(e(), undefined); assert.ok(fs.existsSync(f))
  assert.equal(cli('computer', 'add', 'private', '--ssh', 'x').code, 1)
  assert.equal(cli('computer', 'add', 'x', '--ssh', '-oProxyCommand=x').code, 1)
  assert.equal(cli('computer', 'add', 'pal', '--url', 'http://example.com').code, 1)
  assert.equal(cli('computer', 'remove', 'local').code, 1)
  assert.match(cli('computer', 'default', 'nope').out, /no computer/)
})
test('the key checker lets in only valid keys', async t => {
  const { home, a } = await setup(), dir = path.join(home, 'g'), port = await freePort(); fs.mkdirSync(dir)
  fs.copyFileSync(path.join(here, '..', 'gateway', 'gateway.py'), path.join(dir, 'gateway.py'))
  const py = (...x) => spawnSync(python, [path.join(dir, 'gateway.py'), ...x], { encoding: 'utf8' })
  const key = py('add', 'me').stdout.trim().split('\n').pop()
  assert.ok(key.startsWith('sk-')); assert.ok(!fs.readFileSync(path.join(dir, 'keys.json'), 'utf8').includes(key))
  const m = spawn(process.execPath, [path.join(here, 'fake-server.js'), String(a), 'm']), g = spawn(python, [path.join(dir, 'gateway.py'), 'serve', '--port', String(port), '--model-port', String(a)])
  t.after(() => { m.kill(); g.kill() })
  assert.ok(await wait(async () => await up(port) === 401 && await up(a) === 200))
  const go = (p, k, o = {}) => fetch(`http://127.0.0.1:${port}${p}`, { ...o, headers: { authorization: `Bearer ${k}` } })
  assert.deepEqual((await (await go('/v1/models', key)).json()).data[0].context_length, 4096)
  assert.equal((await go('/v1/chat/completions', key, { method: 'POST', body: '{}' })).status, 200)
  const say = async model => { const r = await go('/v1/chat/completions', key, { method: 'POST', body: JSON.stringify({ model, messages: [{ role: 'user', content: 'é' }] }) }); return [r.status, (await r.json()).model] }
  assert.deepEqual((await (await go('/v1/models', key)).json()).data.map(x => x.id), ['m', 'llm-fleet'])
  assert.deepEqual(await say('llm-fleet'), [200, 'm']); assert.deepEqual(await say('m'), [200, 'm']); assert.equal((await say('other'))[0], 404)
  assert.equal((await go('/props', key)).status, 404); assert.equal((await go('/v1/models', 'sk-wrong')).status, 401)
  py('remove', 'me'); assert.equal((await go('/v1/models', key)).status, 401)
  g.stdin.end(); assert.ok(await wait(async () => await up(port) === 0, 6000), 'goes offline when its starter disappears')
})
test('one key list for every computer, used at once by whatever is shared', async t => {
  const { cli, home, env, a } = await setup(), port = await freePort(), log = path.join(home, 'share.log'), job = path.join(home, 'job')
  const keyOf = r => r.out.match(/sk-local-\S+/)[0], go = async k => (await fetch(`http://127.0.0.1:${port}/v1/models`, { headers: { authorization: `Bearer ${k}` } })).status
  assert.match(cli('share', 'one').out, /Nobody has a key yet/)
  let r = cli('key', 'add', 'anna'); assert.equal(r.code, 0, r.out); const anna = keyOf(r); assert.match(r.out, /any of your computers/)
  assert.ok(!fs.readFileSync(path.join(home, 'keys.json'), 'utf8').includes(anna)); if (!WINDOWS) assert.equal(fs.statSync(path.join(home, 'keys.json')).mode & 0o77, 0)
  assert.equal(cli('key', 'add', 'anna').code, 1); assert.equal(cli('key', 'remove', 'nobody').code, 1); assert.match(cli('key', 'list').out, /^anna /)
  // a share as the program starts it, only without Tailscale
  const m = spawn(process.execPath, [path.join(here, 'fake-server.js'), String(a), 'm']); fs.writeFileSync(log, '')
  fs.writeFileSync(job, JSON.stringify({ kind: 'share', computer: 'local', model: 'm', log, argv: [python, ['-u', path.join(here, '..', 'gateway', 'gateway.py'), 'serve', '--keys-from-stdin', '--port', String(port), '--model-port', String(a)]] }))
  const s = spawn(process.execPath, [path.join(here, '..', 'src', 'supervisor.js'), job], { env }); t.after(() => { m.kill(); s.kill() })
  assert.ok(await wait(async () => await up(a) === 200 && await go(anna).catch(() => 0) === 200), `log: ${fs.readFileSync(log, 'utf8')}, answers: ${await go(anna).catch(e => e.cause?.code)}`)
  r = cli('key', 'add', 'ben'); assert.equal(r.code, 0, r.out); assert.match(r.out, /starting now/); const ben = keyOf(r); assert.equal(await go(ben), 200)
  r = cli('key', 'remove', 'anna'); assert.equal(r.code, 0, r.out); assert.match(r.out, /no longer works anywhere/); assert.equal(await go(anna), 401); assert.equal(await go(ben), 200)
  assert.equal(cli('stop', 'm').code, 0); assert.equal(await up(port), 0); assert.deepEqual(fs.readdirSync(path.join(home, 'run')), [])
  // a share that does not answer must not be reported as done
  fs.writeFileSync(path.join(home, 'run', 'x.json'), JSON.stringify({ kind: 'share', computer: 'far', model: 'm', pid: process.pid, log })); t.after(() => fs.rmSync(path.join(home, 'run', 'x.json'), { force: true }))
  r = cli('key', 'remove', 'ben'); assert.equal(r.code, 1); assert.match(r.out, /MAY STILL WORK/)
})
test('a stop command that does nothing is reported, not called stopped', async t => {
  const { cli, b, home, env } = await setup(), f = path.join(home, 'config.json'), c = JSON.parse(fs.readFileSync(f)), pidFile = path.join(home, 'engine.pid')
  const engine = command('detach.js', 'start', '{port}', quoted(pidFile))
  c.models.bg = { on: { local: { port: b, command: engine, background: true, stop: WINDOWS ? 'ver >nul' : 'true' } } }; fs.writeFileSync(f, JSON.stringify(c))
  t.after(() => { try { process.kill(Number(fs.readFileSync(pidFile))) } catch {} })
  let r = cli('start', 'bg'); assert.equal(r.code, 0, r.out)
  r = cli('stop'); assert.equal(r.code, 1, r.out); assert.match(r.out, /may still be running/); assert.equal(await up(b), 200)
  process.kill(Number(fs.readFileSync(pidFile))); await wait(async () => await up(b) === 0)
  c.models.bg.on.local.stop = command('detach.js', 'stop', quoted(pidFile)); fs.writeFileSync(f, JSON.stringify(c))
  assert.equal(cli('start', 'bg').code, 0); r = cli('stop'); assert.equal(r.code, 0, r.out); assert.equal(await up(b), 0)
})
test('who shows who used a shared model, also live, and strangers cannot control the terminal', async t => {
  const { cli, home, env } = await setup(), log = path.join(home, 'share', 'access.log')
  const line = (n, name, path = "'/v1/chat/completions'", status = 200) => `2027-01-01 10:00:${n} ${name} POST ${path} ${status} 1.5s\n`
  let r = cli('who'); assert.equal(r.code, 0, r.out); assert.match(r.out, /Nobody has used/)
  fs.mkdirSync(path.dirname(log), { recursive: true })
  fs.writeFileSync(log, line(10, 'too-old') + Array.from({ length: 18 }, (_, i) => line(11 + i, 'anna')).join('') + line(40, '-', "'/\u001b[2J'", 401) + line(41, 'ben', "'/v1/messages'", 'client-left'))
  r = cli('who'); assert.equal(r.code, 0, r.out); assert.equal(r.out.trim().split('\n').length, 20); assert.doesNotMatch(r.out, /too-old|\u001b/)
  assert.match(r.out, /10:00:11 +anna +chat +ok +1\.5s/); assert.match(r.out, /\(no valid key\).*refused: missing or wrong key/); assert.match(r.out, /ben +chat +left before the end/)
  assert.equal(cli('who', 'anna').code, 1)
  const p = spawn(process.execPath, [path.join(here, '..', 'bin', 'llm-fleet.js'), 'who', '--follow'], { env }); t.after(() => p.kill())
  let out = ''; p.stdout.on('data', d => { out += d })
  assert.ok(await wait(() => /ben/.test(out))); fs.appendFileSync(log, line(50, 'cleo')); assert.ok(await wait(() => /cleo/.test(out)))
  assert.equal(out.trim().split('\n').length, 21, 'each line once')
  fs.writeFileSync(log, line(51, 'dora')); assert.ok(await wait(() => /dora/.test(out)), 'goes on after the log is emptied')
})
test('logs shows the end, and with -f what is added', async t => {
  const { cli, home, env } = await setup(), log = path.join(home, 'logs', 'local__one.log')
  assert.match(cli('logs', 'one').out, /no log yet/)
  fs.mkdirSync(path.dirname(log)); fs.writeFileSync(log, Array.from({ length: 100 }, (_, i) => `line ${i}\n`).join(''))
  assert.equal(cli('logs', 'one', '-n', '2').out, 'line 98\nline 99\n'); assert.equal(cli('logs', 'one').out.trim().split('\n').length, 60)
  const p = spawn(process.execPath, [bin, 'logs', 'one', '-f', '-n', '1'], { env }); t.after(() => p.kill())
  let out = ''; p.stdout.on('data', d => { out += d })
  assert.ok(await wait(() => out === 'line 99\n'), out); fs.appendFileSync(log, 'h\u00e9 new\n'); assert.ok(await wait(() => out === 'line 99\nh\u00e9 new\n'), out)
  fs.writeFileSync(log, 'again\n'); assert.ok(await wait(() => out.endsWith('new\nagain\n')), 'goes on after a restart')
})
test('a program gets its words exactly as typed, also through a .cmd file', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llm & (x) ')), before = process.env.PATH, show = path.join(dir, 'show.cjs')
  fs.writeFileSync(show, 'console.log(JSON.stringify(process.argv.slice(2)))')
  fs.writeFileSync(path.join(dir, WINDOWS ? 'shown.cmd' : 'shown'), WINDOWS ? `@echo off\r\n"${process.execPath}" "%~dp0show.cjs" %*\r\n` : `#!/bin/sh\nexec '${process.execPath}' '${show}' "$@"\n`, { mode: 0o755 })
  process.env.PATH = `${dir}${path.delimiter}${before}`; t.after(() => { process.env.PATH = before })
  const words = ['--model', 'plain', 'two words', 'say "hi"', 'a&echo no', '%PATH%', '^caret|pipe>x<y', 'C:\\end\\', 'end\\ "q\\"', '(x);,!', ''], [file, args, how] = program('shown', words)
  const r = spawnSync(file, args, { ...how, encoding: 'utf8', cwd: dir }); assert.deepEqual(JSON.parse(r.stdout || '0'), words, r.stderr)
  assert.deepEqual(fs.readdirSync(dir).sort(), ['show.cjs', WINDOWS ? 'shown.cmd' : 'shown'])
})

test('Claude Code starts without requests that make the model forget the conversation', async t => {
  const { home, env, cli } = await setup(); t.after(() => cli('stop'))
  const dir = path.join(home, 'programs'), js = path.join(dir, 'claude.js'); fs.mkdirSync(dir)
  fs.writeFileSync(js, 'console.log("GOT " + JSON.stringify({ args: process.argv.slice(2), title: process.env.CLAUDE_CODE_DISABLE_TERMINAL_TITLE }))')
  if (WINDOWS) fs.writeFileSync(path.join(dir, 'claude.cmd'), `@"${process.execPath}" "%~dp0claude.js" %*\r\n`)
  else fs.writeFileSync(path.join(dir, 'claude'), `#!/bin/sh\nexec '${process.execPath}' '${js}' "$@"\n`, { mode: 0o755 })
  const PATH = Object.keys(env).find(k => k.toUpperCase() === 'PATH'); env[PATH] = dir + path.delimiter + env[PATH]
  const got = (...a) => { const r = cli('code', ...a), m = r.out.match(/GOT (.*)/); assert.ok(m, r.out); return JSON.parse(m[1]) }
  assert.equal(cli('start', 'two').code, 0)
  assert.deepEqual(got(), { args: ['--model', 'two-x', '--permission-mode', 'acceptEdits', '--disallowedTools=Agent,Workflow'], title: '1' })
  assert.deepEqual(got('--', '--permission-mode', 'plan').args, ['--model', 'two-x', '--disallowedTools=Agent,Workflow', '--permission-mode', 'plan'])
  assert.deepEqual(got('--', '--permission-mode=auto').args, ['--model', 'two-x', '--disallowedTools=Agent,Workflow', '--permission-mode=auto'])
  const settings = path.join(home, 'claude', 'settings.json'); fs.writeFileSync(settings, '{"permissions":{"defaultMode":"plan"}}')
  assert.deepEqual(got().args, ['--model', 'two-x', '--disallowedTools=Agent,Workflow'], 'what the settings say is kept')
  const start = ['--model', 'two-x', '--disallowedTools=Agent,Workflow'], id = '3da08e1a-50d1-450e-af9f-80994df8da3d'
  for (const typed of [['--resume'], ['--resume', id], ['-c'], ['-p', 'explain this folder'], ['explain this folder'], ['--add-dir', '../x', '--', '--helpers']]) assert.deepEqual(got(...typed).args, [...start, ...typed.filter(x => x !== '--')])
  assert.deepEqual(got('two', '--resume', id, '--on', 'local').args, [...start, '--resume', id]); assert.deepEqual(got('--local', 'two', '-p', 'hi').args, [...start, '-p', 'hi'])
  assert.deepEqual(got('--helpers').args, ['--model', 'two-x'], 'helpers only when asked for')
})
