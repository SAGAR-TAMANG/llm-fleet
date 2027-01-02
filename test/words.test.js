// The command line itself: flags, help, hints, JSON, completion, and reading what engines report.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { parse } from '../src/cli.js'
import { COMMANDS, helpFor } from '../src/help.js'
import { ART, pieces } from '../src/logo.js'
import { clean, near } from '../src/text.js'
import { fromSlots, fromSplash, fromStrata, machine } from '../src/samples.js'

const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'llm-fleet.js')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'llm words '))
fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ computers: { desktop: { ssh: 'x', os: 'linux' }, friend: { url: 'http://127.0.0.1:9' } },
  models: { big: { on: { local: { port: 8990, command: 'x', settings: { thinking: { default: 'low', values: ['low', 'high'] } } } } } } }))
const env = { ...process.env, LLM_FLEET_HOME: home }
const cli = (...a) => { const r = spawnSync(process.execPath, [bin, ...a], { env, encoding: 'utf8', input: '', timeout: 30000 }); return { code: r.status, out: r.stdout, err: r.stderr } }

test('short flags', () => {
  const bools = ['follow', 'help']
  assert.deepEqual(parse(['big', '-f', '-n', '5'], bools), { words: ['big'], flags: { follow: true, lines: '5' }, rest: [] })
  assert.deepEqual(parse(['-fn50', '--', '-p', 'hi'], bools), { words: [], flags: { follow: true, lines: '50' }, rest: ['-p', 'hi'] })
  assert.throws(() => parse(['-x'], bools), /Unknown option -x/)
})
test('every command has help, with -h, --help and "help NAME", and nothing else happens', () => {
  for (const c of Object.keys(COMMANDS)) assert.match(helpFor(c), /\n\nUse\n  llm-fleet /)
  for (const a of [['stop', '-h'], ['stop', '--help'], ['help', 'stop']]) { const r = cli(...a); assert.equal(r.code, 0); assert.match(r.out, /^llm-fleet stop: /) }
  for (const a of [[], ['help'], ['-h']].slice(1)) assert.match(cli(...a).out, /Commands\n {2}monitor/)
  assert.match(cli('--version').out, /^\d+\.\d+\.\d+\n$/); assert.equal(cli('-v').out, cli('--version').out)
})
test('slips get a hint, on the error output, and never run by themselves', () => {
  const r = cli('stauts'); assert.equal(r.code, 1); assert.equal(r.out, ''); assert.match(r.err, /Did you mean "llm-fleet status"\?/)
  assert.match(cli('start', 'bgi').err, /Did you mean "big"\?/); assert.match(cli('logs', '--folow').err, /needs a value|Did you mean "follow"/)
  assert.match(cli('start', 'big', '--on', 'dekstop').err, /Did you mean "desktop"\?/)
  assert.equal(near('zzzzzz', Object.keys(COMMANDS)), undefined)
})
test('--json is one document, also when something fails', () => {
  assert.deepEqual(JSON.parse(cli('status', '--json').out), { models: [], addresses: [{ name: 'friend', online: false, url: 'http://127.0.0.1:9' }] })
  assert.equal(JSON.parse(cli('model', 'list', '--json').out)[0].name, 'big'); assert.equal(JSON.parse(cli('computer', 'list', '--json').out).length, 3)
  const made = cli('key', 'add', 'anna').out.match(/sk-local-\S+/)[0], keys = cli('key', 'list', '--json').out
  assert.equal(JSON.parse(keys)[0].name, 'anna'); assert.ok(!keys.includes(made) && !/sha256/.test(keys), 'never the key')
  const bad = cli('logs', '--json'); assert.equal(bad.code, 1); assert.equal(JSON.parse(bad.out).ok, false)
})
test('no colours and no screen without a terminal', () => {
  for (const a of [[], ['--no-color'], ['status']]) { const r = cli(...a); assert.equal(r.code, 0, r.err); assert.doesNotMatch(r.out, /\u001b/) }
  assert.match(cli('monitor').err, /needs a terminal/)
})
test('completion knows commands, models, computers, settings and keys', () => {
  const words = (...t) => cli('completion', 'words', '--', ...t).out.trim().split('\n')
  assert.deepEqual(words('st'), ['status', 'start', 'stop']); assert.deepEqual(words('start', ''), ['big']); assert.deepEqual(words('start', 'big', '--de'), ['--desktop'])
  assert.deepEqual(words('start', 'big', '--thinking', ''), ['low', 'high']); assert.deepEqual(words('start', 'big', '--on', 'f'), ['friend']); assert.ok(words('logs', '-').includes('-f'))
  assert.deepEqual(words('key', ''), ['add', 'remove', 'list']); assert.deepEqual(words('code', '--', 'x'), [''])
  if (process.platform === 'win32') return          // these shells belong to the other systems
  for (const sh of ['bash', 'zsh']) if (!spawnSync(sh, ['--version']).error) { const r = spawnSync(sh, ['-n'], { input: cli('completion', sh).out, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr) }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-bin-')); fs.writeFileSync(path.join(dir, 'llm-fleet'), `#!/bin/sh\nexec '${process.execPath}' '${bin}' "$@"\n`, { mode: 0o755 })
  const r = spawnSync('bash', ['-c', 'eval "$(llm-fleet completion bash)"; COMP_WORDS=(llm-fleet start b); COMP_CWORD=2; _llm_fleet; echo "${COMPREPLY[@]}"'], { env: { ...env, PATH: `${dir}:${env.PATH}` }, encoding: 'utf8' })
  assert.equal(r.stdout, 'big\n', r.stderr)
})
test('what the three engines report becomes the same few numbers', () => {
  const slot = n => [{ id: 0, id_task: 7, is_processing: true, n_prompt_tokens: 100 + n, next_token: [{ n_decoded: n }] }, { id: 1, is_processing: false }]
  const a = fromSlots(slot(10), undefined, 1000), b = fromSlots(slot(60), a, 2000)
  assert.equal(a.speed, undefined, 'one look cannot know the speed'); assert.deepEqual([b.speed, b.state, b.used, b.written], [50, 'writing', 160, 60])
  const c = fromSlots([{ id: 0, is_processing: false }], b, 3000); assert.deepEqual([c.state, c.speed, c.lastSpeed], ['idle', 0, 50])
  const next = fromSlots([{ id: 0, id_task: 8, is_processing: true, next_token: { n_decoded: 0 } }], b, 3000); assert.deepEqual([next.state, next.speed], ['reading the prompt', undefined], 'a new request starts again')
  const s = fromStrata({ live: { state: 'generating', phase: 'thinking', prompt_tokens: 1000, generated: 24, tok_s: 96.1, queued: 2 }, requests: [], totals: { requests: 5 } })
  assert.deepEqual([s.state, s.speed, s.used, s.waiting, s.requests], ['thinking', 96.1, 1024, 2, 5])
  assert.deepEqual(fromSplash('# TYPE x gauge\nsplash_frontend_active 1\nsplash_scheduler_queued 3\n'), { state: 'working', busy: 1, speed: undefined, waiting: 3, requests: undefined })
})
test('what a computer says about itself, also when parts are missing', () => {
  const m = machine('cpu=12|mem=50,100|gpu=RTX 3060, 99, 11876, 12288, 66, 149.50|gpu=Apple M6,30|gpu=Old card, [N/A], 1, 2, 40, [N/A]')
  assert.deepEqual([m.cpu, m.memory], [12, { used: 50, total: 100 }]); assert.deepEqual([m.gpus[0].watts, m.gpus[0].total], [149.5, 12288 * 2 ** 20])
  assert.deepEqual(m.gpus[1], { name: 'Apple M6', busy: 30, degrees: undefined, watts: undefined }); assert.equal(m.gpus[2].busy, undefined)
  assert.deepEqual(machine(''), { online: true, gpus: [] })
  assert.equal(clean('a\u001b[2Jb\u0007\u009bc'), 'abc')
})
test('the intro writes the name from left to right and ends complete', () => {
  assert.equal(new Set(ART.map(r => r.length)).size, 1); const text = p => pieces(ART[0], p).map(x => x[0]).join('')
  assert.equal(text(0), ''); assert.ok(text(.5).length > 10 && text(.5).length < ART[0].length); assert.equal(text(1), ART[0])
})
