// A model on another computer runs there by itself. "ssh", "scp" and "tailscale" are stand-ins, so the other
// computer is this one, and a file called "offline" cuts the connection.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { execFile, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url)), bin = path.join(here, '..', 'bin', 'llm-fleet.js')
const freePort = () => new Promise(ok => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)) }) })
const wait = async (f, ms = 45000) => { for (const t = Date.now(); Date.now() - t < ms;) { if (await f()) return true; await new Promise(r => setTimeout(r, 200)) } return false }
async function setup(t, more = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-away-')), far = path.join(home, 'far'), fake = path.join(home, 'bin'), offline = path.join(home, 'offline')
  const [port, sharePort] = [await freePort(), await freePort()]
  fs.mkdirSync(fake)
  const tool = (n, text) => fs.writeFileSync(path.join(fake, n), `#!/bin/bash\n${text}\n`, { mode: 0o755 })
  tool('ssh', `[ -e '${offline}' ] && exit 255\nwhile [ "$1" != -- ]; do shift; done; shift 2\necho $$ >> '${home}/ssh.pids'\nexec bash -c "$*"`)
  tool('scp', `[ -e '${offline}' ] && exit 255\ncp "\${@: -2:1}" "$(echo "\${@: -1}" | sed 's/^[^:]*://')"`)
  tool('tailscale', `if [ "$1" = status ]; then echo '{"Self":{"DNSName":"far.test."}}'; exit; fi\necho 'Available on the internet:'; exec sleep 6${port}`)
  const env = { ...process.env, ...more, LLM_FLEET_HOME: path.join(home, 'near'), PATH: `${fake}:${process.env.PATH}` }
  const cli = (...a) => new Promise(ok => { const p = execFile(process.execPath, [bin, ...a], { env, timeout: 90000 }, (e, out, err) => ok({ code: p.exitCode, out: out + err })); p.stdin.end() })
  fs.mkdirSync(env.LLM_FLEET_HOME)
  const entry = mode => ({ on: { far: { port, command: `exec '${process.execPath}' '${path.join(here, 'fake-server.js')}' {port} big ${mode}` } } })
  fs.writeFileSync(path.join(env.LLM_FLEET_HOME, 'config.json'), JSON.stringify({ computers: { far: { ssh: 'x', os: 'linux', dir: far, sharePort } }, models: { big: entry('slow'), bad: entry('crash') } }))
  const screen = steps => new Promise(ok => execFile('python3', [path.join(here, 'terminal.py'), JSON.stringify(steps), process.execPath, bin], { env: Object.fromEntries(Object.entries(env).filter(([k]) => !/^(CI|CONTINUOUS_INTEGRATION|BUILD_|RUN_ID|CI_)/.test(k))), timeout: 90000 }, (e, out, err) => ok({ code: e ? 1 : 0, out: out + err })))
  const ask = (p, k) => fetch(`http://127.0.0.1:${p}/v1/models`, { headers: k ? { authorization: `Bearer ${k}` } : {} }).then(r => r.status, () => 0)
  const state = (model = 'big') => JSON.parse(fs.readFileSync(path.join(far, `host-${model}.state.json`), 'utf8'))
  const near = () => JSON.parse(fs.readFileSync(path.join(env.LLM_FLEET_HOME, 'run', 'far__big__away.json'), 'utf8'))
  near.home = env.LLM_FLEET_HOME
  const past = () => { try { return fs.readFileSync(path.join(env.LLM_FLEET_HOME, 'history', 'far__big.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)) } catch { return [] } }
  // what closing the lid does: nothing of this computer's side is left
  const cut = () => { fs.writeFileSync(offline, ''); for (const p of fs.readFileSync(path.join(home, 'ssh.pids'), 'utf8').trim().split('\n')) try { process.kill(Number(p), 'SIGKILL') } catch {} }
  const key = async n => (await cli('key', 'add', n)).out.match(/sk-local-\S+/)?.[0]
  t.after(async () => { fs.rmSync(offline, { force: true }); await cli('stop'); await wait(async () => await ask(port) === 0); fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 }) })
  return { screen, bin: fake, port, cli, key, cut, offline, far, state, near, past, model: () => ask(port), shared: k => ask(sharePort, k) }
}

describe('a model on another computer', { concurrency: true, skip: process.platform === 'win32' && 'the stand-ins for ssh, scp and tailscale are shell scripts' }, () => {
test('runs until it is stopped, goes online and offline meanwhile, and catches up on keys and stop', async t => {
  const { cli, key, cut, offline, far, state, near, model, shared, port, screen } = await setup(t)
  let r = await cli('start', 'big'); assert.equal(r.code, 0, r.out); assert.match(r.out, /big is running on far with 4,096[^]*until you stop it, so you can close/); assert.equal(await shared(), 0, 'not shared')
  assert.match((await cli('status')).out, /big on far: running, 0 min[^]*not shared/)
  assert.match((await cli('share', 'big')).out, /Nobody has a key yet/)
  const anna = await key('anna'), ben = await key('ben'), engine = () => spawnSync('pgrep', ['-f', `fake-server.js ${port} big`], { encoding: 'utf8' }).stdout.trim(), first = engine()
  r = await cli('share', 'big'); assert.equal(r.code, 0, r.out); assert.match(r.out, /https:\/\/far\.test\/v1[^]*until you stop it, so you can close this computer/); assert.equal(engine(), first, 'the model was not restarted')
  assert.equal(await shared(anna), 200); assert.equal(await shared('sk-wrong'), 401)
  assert.match((await cli('status')).out, /big on far: running, 0 min, 4,096[^\n]*context\n[^]*PUBLIC/)
  assert.match((await cli('who')).out, /  anna +model list +ok +[\d.]+s\n[^\n]*\(no valid key\) +model list +refused: missing or wrong key/)
  assert.match((await cli('start', 'big')).out, /already running/)
  r = await cli('share', 'big', '--for', '1h', '--private'); assert.equal(r.code, 0, r.out); assert.match(r.out, /own Tailscale devices until/); assert.ok(near().until > Date.now() + 35e5); assert.equal(engine(), first)
  r = await cli('share', 'big'); assert.equal(r.code, 0, r.out); assert.equal(near().until, undefined, 'no end again'); assert.equal(await shared(anna), 200)
  r = await screen([['s unshare', 's'], ['Take big offline?', '\r'], ['big is offline. It still runs on far', 'q']]); assert.equal(r.code, 0, r.out); assert.equal(await shared(anna), 0); assert.equal(await model(), 200); assert.equal(engine(), first)
  r = await cli('share'); assert.equal(r.code, 0, r.out); assert.equal(await shared(anna), 200, 'without a name it is the one that runs')
  r = await cli('key', 'remove', 'ben'); assert.equal(r.code, 0, r.out); assert.equal(await shared(ben), 401)

  cut(); process.kill(near().pid, 'SIGKILL')
  await new Promise(ok => setTimeout(ok, 3000)); assert.equal(await shared(anna), 200, 'still online without this computer')
  r = await cli('key', 'remove', 'anna'); assert.equal(r.code, 1); assert.match(r.out, /KEY STILL WORKS on far/); assert.equal(await shared(anna), 200)
  r = await cli('status'); assert.match(r.out, /cannot be reached/); assert.match(r.out, /NOT reached far/)
  fs.rmSync(offline); assert.ok(await wait(async () => await shared(anna) === 401), 'the removal arrives when it can be reached again')
  assert.doesNotMatch((await cli('status')).out, /NOT reached/)

  cut(); assert.ok(await wait(() => !near().connected))
  r = await cli('stop'); assert.equal(r.code, 1); assert.match(r.out, /STILL ONLINE/); assert.equal(await model(), 200)
  fs.rmSync(offline); assert.ok(await wait(async () => await model() === 0 && await shared(anna) === 0), 'the stop arrives too')
  assert.ok(await wait(() => state().phase === 'ended')); assert.equal(state().reason, 'stopped'); assert.ok(!fs.existsSync(path.join(far, 'host-big.keys.json')))
  assert.ok(await wait(async () => /Nothing is running/.test((await cli('status')).out)))
})
test('the other computer counts what its time goes to, and this one collects it, also after the end', async t => {
  const { cli, key, cut, offline, far, near, state, model, past } = await setup(t, { LLM_FLEET_HISTORY_EVERY: '0.2' }); await key('anna')
  const sum = () => past().reduce((a, x) => a + (x.writing || 0), 0), times = () => past().map(x => x.t)
  let r = await cli('share', 'big', '--for', '20s'); assert.equal(r.code, 0, r.out)
  assert.ok(await wait(() => past().length > 1), 'collected while connected'); cut(); await wait(() => !near().connected)
  const before = past().length; assert.ok(await wait(async () => await model() === 0), 'over, and this computer did not see it')
  const there = fs.readFileSync(path.join(far, 'host-big.history.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l))
  assert.ok(there.length > before + 3, `${there.length} there, ${before} here`)
  await wait(() => state().phase === 'ended'); fs.rmSync(offline)
  const all = fs.readFileSync(path.join(far, 'host-big.history.jsonl'), 'utf8').trim().split('\n').length
  assert.ok(await wait(() => past().length >= all), `${past().length} of ${all} arrived`); assert.equal(new Set(times()).size, all, 'each one once'); assert.ok(sum() > 5, String(sum()))
  r = await cli('start', 'big'); assert.equal(r.code, 0, r.out); assert.ok(await wait(() => past().length > all + 1), 'goes on with the next start'); assert.equal(new Set(times()).size, past().length, 'nothing twice'); await cli('stop')
  assert.ok(await wait(async () => /Nothing is running/.test((await cli('status')).out))); assert.doesNotMatch(fs.readFileSync(path.join(near.home, 'logs', 'far__big.log'), 'utf8'), /gateway: history/)
})
test('ends by itself when the time is up, even if this computer never comes back', async t => {
  const { cli, key, cut, state, model, shared } = await setup(t), k = await key('anna')
  let r = await cli('share', 'big', '--for', '15s'); assert.equal(r.code, 0, r.out); cut()
  assert.equal(await shared(k), 200); assert.ok(await wait(async () => await model() === 0 && await shared(k) === 0))
  assert.ok(await wait(() => state().phase === 'ended')); assert.equal(state().reason, 'time'); assert.equal(state().still, false)
})
test('the model ends if the program running it there is killed', async t => {
  const { port, cli, key, far, model } = await setup(t); await key('anna')
  let r = await cli('share', 'big'); assert.equal(r.code, 0, r.out)
  const p = spawnSync('pgrep', ['-f', `${far}/gateway.py host`], { encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean)
  assert.equal(p.length, 1, 'found it'); process.kill(Number(p[0]), 'SIGKILL'); assert.ok(await wait(async () => await model() === 0))
  assert.ok(await wait(() => spawnSync('pgrep', ['-f', `sleep 6${port}`]).status === 1), 'the address goes too')
  r = await cli('stop'); assert.equal(r.code, 0, r.out); assert.match((await cli('status')).out, /Nothing is running/)
})
test('clear errors, and nothing is left after a failed start', async t => {
  const { cli, key, model, state, bin: bin_ } = await setup(t); await key('anna')
  assert.match((await cli('share', 'big', '--for', 'ever')).out, /30m, 8h or 2d/); assert.match((await cli('start', 'big', '--for', '1h')).out, /goes with "share"/)
  let r = await cli('share', 'bad', '--for', '1h'); assert.equal(r.code, 1); assert.match(r.out, /cannot load model/)
  assert.equal(await model(), 0); assert.equal(state('bad').phase, 'ended'); assert.match((await cli('status')).out, /Nothing is running/)
  fs.writeFileSync(path.join(bin_, 'tailscale'), '#!/bin/bash\necho no funnel here; exit 1\n', { mode: 0o755 })
  r = await cli('share', 'big'); assert.equal(r.code, 1); assert.match(r.out, /big runs, but it could not go online: [^]*no funnel here/); assert.equal(await model(), 200)
  r = await cli('stop'); assert.equal(r.code, 0, r.out); assert.match(r.out, /Stopped/); assert.equal(await model(), 0)
})
})
