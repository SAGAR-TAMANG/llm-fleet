import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { WINDOWS, python } from './system.js'
import { newer, prefix } from '../src/update.js'

const here = path.dirname(fileURLToPath(import.meta.url)), repo = path.join(here, '..')
test('versions compare as numbers, and the folder of this copy is found', () => {
  assert.ok(newer('0.10.0', '0.9.9')); assert.ok(newer('1.0.0', '0.9.9')); assert.ok(!newer('0.3.0', '0.3.0')); assert.ok(!newer('0.2.9', '0.3.0'))
  if (!WINDOWS) assert.equal(prefix('/a b/lib/node_modules/llm-fleet'), '/a b')
  assert.equal(prefix('/x/_npx/1/node_modules/llm-fleet'), undefined)
})
/** An installed copy, version 0.0.1, with a stand-in for npm and one for the npm website. */
async function installed(t, version = '9.9.9') {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'llm update '))), dir = path.join(top, WINDOWS ? '' : 'lib', 'node_modules', 'llm-fleet'), bin = path.join(top, 'bin')
  fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(bin)
  for (const f of ['bin', 'src', 'gateway']) fs.cpSync(path.join(repo, f), path.join(dir, f), { recursive: true })
  fs.symlinkSync(path.join(repo, 'node_modules'), path.join(dir, 'node_modules'), 'junction')
  if (WINDOWS) fs.writeFileSync(path.join(top, 'llm-fleet.cmd'), '')
  const pkg = path.join(dir, 'package.json'), put = v => fs.writeFileSync(pkg, JSON.stringify({ name: 'llm-fleet', type: 'module', version: v })); put('0.0.1')
  const standIn = path.join(bin, 'npm-stand-in.cjs')
  fs.writeFileSync(path.join(bin, WINDOWS ? 'npm.cmd' : 'npm'), WINDOWS ? `@echo off\r\n"${process.execPath}" "${standIn}" %*\r\n` : `#!/bin/sh\nexec '${process.execPath}' '${standIn}' "$@"\n`, { mode: 0o755 })
  const npm = works => fs.writeFileSync(standIn, `const fs = require('fs'); fs.writeFileSync(${JSON.stringify(path.join(top, 'asked'))}, process.argv.slice(2).join('\\n'))\n${works ? `fs.writeFileSync(${JSON.stringify(pkg)}, '{"name":"llm-fleet","type":"module","version":"9.9.9"}')` : 'console.error("EACCES: permission denied"); process.exit(243)'}\n`); npm(true)
  let asked = 0
  const web = http.createServer((q, r) => { asked++; r.writeHead(200, { 'content-type': 'application/json' }); r.end(JSON.stringify({ name: 'llm-fleet', version })) }); await new Promise(ok => web.listen(0, '127.0.0.1', ok)); t.after(() => web.close())
  const env = Object.fromEntries(Object.entries({ ...process.env, LLM_FLEET_HOME: path.join(top, 'home'), LLM_FLEET_RELEASES: `http://127.0.0.1:${web.address().port}/latest`, PATH: `${bin}${path.delimiter}${process.env.PATH}` }).filter(([k]) => !/^(NO_UPDATE_NOTIFIER|CI|CONTINUOUS_INTEGRATION|BUILD_|RUN_ID|CI_)/.test(k)))
  const config = more => { fs.mkdirSync(env.LLM_FLEET_HOME, { recursive: true }); fs.writeFileSync(path.join(env.LLM_FLEET_HOME, 'config.json'), JSON.stringify({ models: { one: { on: { local: { port: 8991, command: 'true' } } } }, ...more })) }; config()
  const run = (cmd, args) => new Promise(ok => { const p = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'] }); let out = ''; p.stdout.on('data', d => { out += d }); p.stderr.on('data', d => { out += d }); p.on('close', code => ok({ code, out })) })
  const main = path.join(dir, 'bin', 'llm-fleet.js')
  return { top, npm, config, asked: () => asked, cli: (...a) => run(process.execPath, [main, ...a]), screen: (steps, ...a) => run(python, [path.join(here, WINDOWS ? 'terminal_windows.py' : 'terminal.py'), JSON.stringify(steps), process.execPath, main, ...a]), npmGot: () => fs.readFileSync(path.join(top, 'asked'), 'utf8').trim().split('\n') }
}
test('update installs the release into the copy that is running', async t => {
  const x = await installed(t)
  let r = await x.cli('update', '--check'); assert.equal(r.code, 0, r.out); assert.match(r.out, /9\.9\.9 is available; you have 0\.0\.1/); assert.ok(!fs.existsSync(path.join(x.top, 'asked')), 'only looked')
  r = await x.cli('update'); assert.equal(r.code, 0, r.out); assert.match(r.out, /Updated to 9\.9\.9/)
  assert.deepEqual(x.npmGot().slice(-3), ['--prefix', x.top, 'llm-fleet@9.9.9'])
  assert.match((await x.cli('update')).out, /You have the newest version, 9\.9\.9/)
})
test('a failed update says so, and strange answers from the web are not used', async t => {
  const x = await installed(t); x.npm(false)
  const r = await x.cli('update'); assert.equal(r.code, 1); assert.match(r.out, /did not work, so you still have 0\.0\.1/); assert.match(r.out, /EACCES/)
  const y = await installed(t, '1.0.0;rm'); const s = await y.cli('update'); assert.equal(s.code, 1); assert.match(s.out, /Could not ask npm/)
})
test('the screen tells about it once a day without waiting, and u installs it', async t => {
  const x = await installed(t)
  let r = await x.screen([['9.9.9 is available', 'q']]); assert.equal(r.code, 0, r.out); assert.equal(x.asked(), 1)
  r = await x.screen([['9.9.9 is available', 'q']]); assert.equal(x.asked(), 1, 'not again on the same day')
  r = await x.screen([['Nothing is running', '']], 'status'); assert.match(r.out, /9\.9\.9 is available. Install it with: llm-fleet update/)
  assert.doesNotMatch((await x.cli('status')).out, /available/, 'scripts never see it'); assert.doesNotMatch((await x.cli('status', '--json')).out, /available/)
  x.config({ updates: false }); r = await x.screen([['enter start', 'q']]); assert.doesNotMatch(r.out, /available/); x.config()
  r = await x.screen([['u update', 'u'], ['Updated to 9.9.9', '']]); assert.equal(r.code, 0, r.out)
  r = await x.screen([['9.9.9', 'q']]); assert.doesNotMatch(r.out, /is available/)
})
