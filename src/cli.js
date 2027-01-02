import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { AWAY_DIR, CONFIG, DATA_DIR, RUN_DIR, NAME, RESERVED, askToEnd, fail, keys, load, read, save, saveKeys, secrets, saveSecrets, running, shared, write } from './config.js'
import { argv, copyTo, detectOs, isWin, program, run, shell, wrapped } from './channel.js'
import { who } from './who.js'
import { COMMANDS, candidates, completion, helpFor, overview, suggest } from './help.js'
import { interactive, maybe } from './text.js'
import { known, look, update, version } from './update.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const GATEWAY = path.join(HERE, '..', 'gateway', 'gateway.py')
const sleep = ms => new Promise(r => setTimeout(r, ms))

const SHORT = { f: 'follow', h: 'help', n: 'lines' }
/** Splits arguments into words, flags and everything after "--". */
export function parse(args, bools = []) {
  const words = [], flags = {}
  args = args.slice()
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') return { words, flags, rest: args.slice(i + 1) }
    if (/^-[^-]/.test(a)) {          // -f, -n 50, -n50 and -fn50
      const long = SHORT[a[1]] || fail(`Unknown option ${a}.`), more = a.slice(2)
      args.splice(i--, 1, `--${long}`, ...(more ? [bools.includes(long) ? `-${more}` : more] : []))
      continue
    }
    if (!a.startsWith('--')) { words.push(a); continue }
    const [name, ...v] = a.slice(2).split('=')
    if (v.length) flags[name] = v.join('=')
    else if (bools.includes(name)) flags[name] = true
    else if (i + 1 < args.length && !args[i + 1].startsWith('--')) flags[name] = args[++i]
    else fail(`--${name} needs a value.`)
  }
  return { words, flags, rest: [] }
}

/** For "code": only a model, a computer and --helpers are for this program. All the rest goes to Claude Code as it was typed. */
export function forClaude(args, computers) {
  const own = [], rest = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') { rest.push(...args.slice(i + 1)); break }
    if (a === '--on') own.push(a, ...args.slice(++i, i + 1))
    else if (/^--on=/.test(a) || ['-h', '--help', '--helpers'].includes(a) || (a.startsWith('--') && computers.includes(a.slice(2)))) own.push(a)
    else if (!rest.length && !own.some(x => !x.startsWith('-') && x !== own[own.indexOf('--on') + 1]) && NAME.test(a)) own.push(a)
    else rest.push(a)
  }
  return [...own, '--', ...rest]
}
/** Which computer: --on NAME or --NAME, else undefined. Removes the flag. */
function pickComputer(cfg, flags) {
  const named = Object.keys(cfg.computers).filter(n => flags[n] === true)
  const on = flags.on ?? named[0]
  for (const n of [...named, 'on']) delete flags[n]
  if (named.length > 1 || (flags.on && named.length)) fail('Choose one computer.')
  if (on !== undefined && !cfg.computers[on]) fail(`There is no computer called "${on}".${maybe(on, Object.keys(cfg.computers))} You have: ${Object.keys(cfg.computers).join(', ')}.`)
  return on
}

/** Finds a model's entry. Without a chosen computer: the default one, else the only one that has the model. */
export function resolve(cfg, model, on) {
  const m = cfg.models[model]
  if (!m) fail(`There is no model called "${model}".${maybe(model, Object.keys(cfg.models))} You have: ${Object.keys(cfg.models).join(', ') || 'none yet (see "llm-fleet model add")'}.`)
  const places = Object.keys(m.on || {})
  const computer = on ?? (places.includes(cfg.default) ? cfg.default : places.length === 1 ? places[0] : undefined)
  if (!computer) fail(`${model} is set up on: ${places.join(', ')}. Choose one with --on NAME.`)
  if (!places.includes(computer)) fail(`${model} is not set up on ${computer}. It is on: ${places.join(', ')}.`)
  return { computer, entry: m.on[computer] }
}

/** Fills {port} and the model's own settings into its command. */
export function fill(entry, flags) {
  const v = { port: entry.port }, settings = entry.settings || {}
  for (const k of Object.keys(flags)) if (!settings[k]) fail(`Unknown option --${k}.${Object.keys(settings).length ? ` This model has: ${Object.keys(settings).map(s => '--' + s).join(', ')}.` : ''}`)
  for (const [k, s] of Object.entries(settings)) {
    const x = String(flags[k] ?? s.default), many = s.values
    if (many && !(Array.isArray(many) ? many.map(String).includes(x) : Object.hasOwn(many, x))) fail(`--${k} must be one of: ${(Array.isArray(many) ? many : Object.keys(many)).join(', ')}.`)
    if (!many && !/^[\w.:+-]{1,60}$/.test(x)) fail(`--${k}: only letters, numbers and . : + - _ are allowed.`)
    v[k] = many && !Array.isArray(many) ? many[x] : x
  }
  const put = s => s?.replace(/\{(\w+)\}/g, (all, k) => Object.hasOwn(v, k) ? v[k] : all)
  return { command: put(entry.command), stop: put(entry.stop) }
}

const extraArgs = (rest, win) => rest.map(a => {
  if (win && /["&|<>^%\r\n]/.test(a)) fail(`This extra flag has characters that are not safe to send to Windows: ${a}`)
  return win ? (/\s/.test(a) ? `"${a}"` : a) : `'${a.replace(/'/g, `'\\''`)}'`
}).join(' ')

const portBusy = port => new Promise(ok => {
  const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); ok(true) })
  s.on('error', () => ok(false)); s.setTimeout(1500, () => { s.destroy(); ok(true) })
})

async function info(base, key, ms = 4000) {
  const headers = key ? { authorization: `Bearer ${key}` } : {}
  const get = async p => { const r = await fetch(base + p, { headers, signal: AbortSignal.timeout(ms) }); return r.ok ? r.json() : Promise.reject(Object.assign(new Error(String(r.status)), { status: r.status })) }
  const m = (await get('/v1/models')).data[0]
  let ctx = m.context_length
  if (!ctx) try { const p = await get('/props'); ctx = p.default_generation_settings?.n_ctx ?? p.n_ctx } catch {}
  return { id: m.id, ctx: ctx || undefined }
}

const logFile = (computer, name) => path.join(DATA_DIR, 'logs', `${computer}__${name}.log`)
const tail = (file, n = 15) => { try { return fs.readFileSync(file, 'utf8').trimEnd().split(/\r?\n/).slice(-n).join('\n') } catch { return '' } }
const localUrl = r => `http://127.0.0.1:${r.port}`

/** Starts the background supervisor and returns its process. */
function supervise(job) {
  fs.mkdirSync(path.dirname(job.log), { recursive: true }); fs.mkdirSync(RUN_DIR, { recursive: true })
  fs.writeFileSync(job.log, '', { mode: 0o600 })
  const file = path.join(DATA_DIR, `job-${crypto.randomUUID()}`)
  write(file, job)
  const p = spawn(process.execPath, [path.join(HERE, 'supervisor.js'), file], { detached: true, stdio: 'ignore', windowsHide: true })
  p.unref()
  return p
}
async function end(r, quiet) {
  if (r.kind === 'away') return endAway(r, quiet)
  if (!quiet) console.log(r.kind === 'share' ? `Taking ${r.model} offline...` : `Stopping ${r.model} on ${r.computer}...`)
  askToEnd(r)
  for (let i = 0; i < 175; i++) { if (!running().some(x => x.pid === r.pid)) return confirm(r); await sleep(200) }
  fail(`${r.model} on ${r.computer} did not stop within 35 seconds (process ${r.pid}).`)
}
/** The other side reports whether the port was really free again. */
function confirm(r) {
  if (r.kind === 'server' && /LLM_(STILL_RUNNING|NO_ANSWER)/.test(tail(r.log, 5))) fail(`${r.model} may still be running on ${r.computer} (port ${r.port}): it did not confirm that it stopped. Log: ${r.log}`)
}
/** Waits for a check to succeed. Ctrl+C or a failure stops what was being started. */
async function until(p, log, seconds, check, what) {
  let cancelled = false, dead = false
  const onInt = () => { cancelled = true }
  process.on('SIGINT', onInt); process.on('SIGTERM', onInt); process.on('message', onInt); p.on('exit', () => { dead = true })
  const bar = process.stdout.isTTY
  try {
    for (const t0 = Date.now(); ;) {
      const r = await check()
      if (r) return r
      const s = Math.round((Date.now() - t0) / 1000)
      if (bar) process.stdout.write(`\r${what}... ${s}s `)
      if (dead) {
        const t = tail(log)
        if (/LLM_PORT_BUSY/.test(t)) fail('\nThat port is already in use on that computer by something this program did not start.')
        fail(`\n${what} failed. Last lines of its log (${log}):\n${t}`)
      }
      if (cancelled || s > seconds) {
        const r = running().find(x => x.pid === p.pid)
        if (r) await end(r, true); else try { process.kill(p.pid, 'SIGTERM') } catch {}
        fail(cancelled ? '\nCancelled.' : `\n${what} took longer than ${seconds} seconds, so it was stopped. Log: ${log}`)
      }
      await sleep(700)
    }
  } finally { if (bar) process.stdout.write('\r\x1b[K'); process.off('SIGINT', onInt); process.off('SIGTERM', onInt); process.off('message', onInt) }
}

const startFlags = cfg => ['private', 'replace', 'alongside', ...Object.keys(cfg.computers)]
async function start(cfg, model, flags, rest, on) {
  const { computer, entry } = resolve(cfg, model, on)
  const target = cfg.computers[computer]
  const { replace, alongside, private: _p, ...settings } = flags
  const have = running().filter(r => r.kind !== 'share')
  const same = have.find(r => r.computer === computer && r.model === model)
  if (same && !replace) {
    if (Object.keys(settings).length || rest.length) fail(`${model} is already running on ${computer}. Add --replace to restart it with new settings.`)
    console.log(`${model} is already running on ${computer}: ${localUrl(same)}`)
    return same
  }
  const { command, stop } = fill(entry, settings)
  const others = have.filter(r => r.computer === computer || r.port === entry.port)
  if (others.length && replace) for (const r of others) await stopServer(r)
  else if (others.length && !(alongside && others.every(r => r.port !== entry.port))) {
    const r = others[0]
    fail(`${r.model} is running on ${r.computer} (port ${r.port}). Add --replace to stop it first${r.port !== entry.port ? ', or --alongside to run both' : ''}.`)
  }
  if (await portBusy(entry.port)) fail(`Port ${entry.port} on this computer is in use by something this program did not start.`)
  const log = logFile(computer, model)
  const spec = { command: [command, extraArgs(rest, isWin(target))].filter(Boolean).join(' '), stop, port: entry.port, cwd: entry.cwd, env: entry.env, background: entry.background }
  const words = target.ssh && helper(computer, target)
  if (words) return startAway(computer, target, model, entry, spec, log, words)
  const p = supervise({ kind: 'server', computer, model, port: entry.port, target, spec, log })
  let got
  await until(p, log, entry.timeout || 300, async () => {
    // an answer alone proves nothing: it could come from another program already using that port
    if (!fs.readFileSync(log, 'utf8').includes('LLM_STARTED')) return false
    try {
      const h = await fetch(`http://127.0.0.1:${entry.port}/health`, { signal: AbortSignal.timeout(2000) })
      if (h.status === 503) return false
      got = await info(`http://127.0.0.1:${entry.port}`)
      return true
    } catch { return false }
  }, `Starting ${model} on ${computer}`)
  console.log(`${model} is running on ${computer}${got.ctx ? ` with ${got.ctx.toLocaleString('en-US')} tokens of context` : ''}.\n  Address on this computer: ${localUrl(entry)}   (for apps: ${localUrl(entry)}/v1)`)
  return running().find(r => r.pid === p.pid)
}
/** The program that runs a model over there by itself. Without Python there, the model depends on this computer instead. */
function helper(name, c) {
  let words
  try { words = gateway(name, c) } catch (e) { return noHelper(name, e.message) }
  const r = spawnSync(...argv(c, [...words, 'list']), { encoding: 'utf8', input: '', timeout: 40000, windowsHide: true })
  return r.status === 0 ? words : noHelper(name, (r.stderr || r.stdout || '').trim().split('\n').pop())
}
function noHelper(name, why) { console.log(`${name} cannot run it by itself, so it stops when this computer sleeps or disconnects. For that it needs Python 3.${why ? ` (${why})` : ''}`) }
/** The other computer runs the model by itself, until it is told to stop. */
async function startAway(computer, c, model, entry, spec, log, words) {
  const id = crypto.randomUUID(), timeout = entry.timeout || 300
  const job = { id, model, engine: wrapped(c, spec), modelPort: entry.port, sharePort: c.sharePort || 8099, timeout, keys: keys().keys }
  const ascii = JSON.stringify(job).replace(/[\u007f-\uffff]/g, x => `\\u${x.charCodeAt(0).toString(16).padStart(4, '0')}`)
  const r = spawnSync(...argv(c, [...words, 'launch']), { encoding: 'utf8', input: ascii + '\n', timeout: 40000, windowsHide: true })
  if (r.status !== 0) fail(`${computer} could not start it:\n${(r.stderr || r.stdout || '').trim()}`)
  const file = path.join(AWAY_DIR, `${computer}__${model}.json`)
  fs.mkdirSync(path.dirname(log), { recursive: true }); fs.writeFileSync(log, '', { mode: 0o600 })
  for (const old of ['stop', 'share']) fs.rmSync(`${file}.${old}`, { force: true })
  write(file, { kind: 'away', named: true, id, computer, model, port: entry.port, target: c, words, log, started: Date.now() })
  const p = stayInTouch(file)
  let got
  await until(p, log, timeout + 20, async () => {
    if (running().find(x => x.pid === p.pid)?.phase !== 'running') return false
    got = await info(`http://127.0.0.1:${entry.port}`).catch(() => null)
    return !!got
  }, `Starting ${model} on ${computer}`)
  console.log(`${model} is running on ${computer}${got.ctx ? ` with ${got.ctx.toLocaleString('en-US')} tokens of context` : ''}.\n  Address on this computer: ${localUrl(entry)}   (for apps: ${localUrl(entry)}/v1)\n  ${computer} runs it by itself until you stop it, so you can close this computer.`)
  return running().find(r => r.pid === p.pid)
}
async function stopServer(r) {
  for (const s of running()) if (s.kind === 'share' && s.computer === r.computer && s.model === r.model) await end(s)
  await end(r)
}

// ---- sharing ----
function shareDir(c) { return c.dir || (c.ssh ? '.llm-fleet' : path.join(DATA_DIR, 'share')) }
const inDir = (c, f) => shareDir(c) + (isWin(c) && shareDir(c).includes('\\') ? '\\' : '/') + f
/** Words that run the key checker on a computer, after making sure it has the current version. */
function gateway(name, c) {
  const hash = crypto.createHash('sha256').update(fs.readFileSync(GATEWAY)).digest('hex')
  const mark = path.join(DATA_DIR, 'gateway.json')
  let done = {}
  try { done = JSON.parse(fs.readFileSync(mark, 'utf8')) } catch {}
  const id = `${hash} ${c.ssh || ''} ${shareDir(c)}`
  if (done[name] !== id || (!c.ssh && !fs.existsSync(inDir(c, 'gateway.py')))) {
    if (!c.ssh) { fs.mkdirSync(shareDir(c), { recursive: true, mode: 0o700 }); fs.copyFileSync(GATEWAY, inDir(c, 'gateway.py')) }
    else {
      const d = shareDir(c).replace(/'/g, '')
      const r = run(c, { unix: `mkdir -p '${d}' && chmod 700 '${d}'`, windows: `New-Item -ItemType Directory -Force -Path '${d}' | Out-Null` })
      if (!r.ok) fail(`Could not prepare ${name}: ${r.err || r.out}`)
      copyTo(c, GATEWAY, inDir(c, 'gateway.py'))
    }
    write(mark, { ...done, [name]: id })
  }
  return [c.python || (isWin(c) ? 'python' : 'python3'), '-u', inDir(c, 'gateway.py')]
}
const when = t => new Date(t).toLocaleString([], { hour: '2-digit', minute: '2-digit', ...(t - Date.now() > 72e6 ? { weekday: 'short' } : {}) })
const needKey = () => { if (!Object.keys(keys().keys).length) fail('Nobody has a key yet, so nobody could use it. Make one first: llm-fleet key add NAME') }
const stayInTouch = entry => { const p = spawn(process.execPath, [path.join(HERE, 'away.js'), entry], { detached: true, stdio: 'ignore', windowsHide: true }); p.unref(); return p }
/** Gets back in touch with computers that share by themselves, for example after this one restarted. */
async function revive() {
  let files = []
  try { files = fs.readdirSync(AWAY_DIR).filter(f => f.endsWith('.json')).map(f => path.join(AWAY_DIR, f)) } catch { return }
  const have = running(), lost = files.filter(f => !have.some(r => r.entry === f))
  for (const f of lost) stayInTouch(f)
  for (let i = 0; lost.length && i < 40 && !lost.every(f => !fs.existsSync(f) || running().some(r => r.entry === f && r.connected)); i++) await sleep(200)
}
/** Tells the computer that runs a model to share it, to take it offline, or when to end. The model goes on meanwhile. */
async function setShare(r, { mode = '', seconds }) {
  const n = crypto.randomUUID(), file = `${r.entry}.share`, t0 = Date.now(), now = () => running().find(x => x.pid === r.pid)
  let cancelled = false, note = false
  const onInt = () => { cancelled = true }
  write(file, { n, mode, seconds })
  process.on('SIGINT', onInt); process.on('SIGTERM', onInt); process.on('message', onInt)
  try {
    for (;;) {
      const x = now(), s = Math.round((Date.now() - t0) / 1000)
      if (!x) fail(`${r.model} stopped on ${r.computer}. Log: ${r.log}`)
      if (x.share === n && x.done) { if (x.error) fail(`${r.model} runs, but it could not go online: ${x.error}`); return x }
      if (!x.connected && s > 15) {
        if (mode) { fs.rmSync(file, { force: true }); fail(`${r.computer} cannot be reached right now, so nothing was changed.`) }
        fail(`${r.computer} cannot be reached, so ${r.model} is STILL ONLINE there. It goes offline as soon as this computer can reach it.`)
      }
      if (mode && (cancelled || s > 200)) { write(file, { n: crypto.randomUUID(), mode: '' }); fail(cancelled ? 'Cancelled. The model goes on, without being shared.' : `Going online took too long. Log: ${r.log}`) }
      if (!mode && s > 60) fail(`${r.computer} did not confirm that ${r.model} is offline. Log: ${r.log}`)
      const link = mode && tail(r.log, 60).match(/https:\/\/login\.tailscale\.com\/\S+/)
      if (link && !note) { note = true; console.log(`\nTailscale needs your approval once. Open this, approve, and wait here:\n  ${link[0]}`) }
      await sleep(300)
    }
  } finally { process.off('SIGINT', onInt); process.off('SIGTERM', onInt); process.off('message', onInt) }
}
/** Takes a model offline that goes on running. */
const offline = r => r.kind === 'away' ? setShare(r, {}) : end(r, true)
function duration(time) {
  const [, n, unit] = String(time).match(/^(\d{1,4})([smhd])$/) || fail('--for needs a time, such as 30m, 8h or 2d.')
  return n * { s: 1, m: 60, h: 3600, d: 86400 }[unit] || fail('--for needs a time, such as 30m, 8h or 2d.')
}
async function endAway(r, quiet) {
  if (!quiet) console.log(`Stopping ${r.model} on ${r.computer}${r.url ? ' and taking it offline' : ''}...`)
  fs.writeFileSync(`${r.entry}.stop`, '')
  for (let i = 0; i < 250; i++) {
    const now = running().find(x => x.pid === r.pid)
    if (!now) {
      const last = [...fs.readFileSync(r.log, 'utf8').matchAll(/^gateway: state (\{.*\})/gm)].pop()
      if (last && JSON.parse(last[1]).still) fail(`It is offline, but ${r.model} may still be running on ${r.computer}: it did not confirm that it stopped. Log: ${r.log}`)
      return
    }
    if (i > 75 && !now.connected) break
    await sleep(200)
  }
  fail(`${r.computer} cannot be reached, so ${r.model} is ${r.url ? 'STILL ONLINE' : 'still running'} there. It will be stopped as soon as this computer can reach it${r.until ? `, and it ends by itself at ${when(r.until)} in any case` : ''}.`)
}
async function share(cfg, model, flags, rest, on) {
  const { computer } = resolve(cfg, model, on), c = cfg.computers[computer], { for: time, ...others } = flags, seconds = time === undefined ? undefined : duration(time)
  if (time !== undefined && !c.ssh) fail('--for is for a model on another computer. When this computer is closed, its own models stop too.')
  const away = running().find(r => r.kind === 'away' && r.computer === computer && r.model === model)
  if (away && !away.named && !flags.replace) fail(`${model} is already shared from ${computer}, by an older version of llm-fleet. Add --replace to restart it with this one.`)
  const old = running().find(r => r.kind === 'share' && r.computer === computer)
  if (old && old.model === model && !flags.replace) return console.log(`${model} is already shared at ${old.url || 'its address'}`)
  needKey()
  let server
  if (c.ssh) {
    server = await start(cfg, model, others, rest, on)
    if (server.kind === 'away') {
      for (const r of running()) if (shared(r) && r.computer === computer && r.model !== model) await offline(r)
      const r = await setShare(server, { mode: flags.private ? '--tailnet' : '--funnel', seconds })
      return console.log(`${flags.private ? 'Reachable from your own Tailscale devices' : 'Online for anyone with a key'}${r.until ? ` until ${when(r.until)}` : ''}: ${r.url}/v1\nModel name for apps: llm-fleet   (always the model you are sharing, now ${model})\n${computer} runs this by itself${r.until ? '' : ' until you stop it'}, so you can close this computer. Stop it with: llm-fleet stop`)
    }
  }
  if (seconds) fail(`--for needs Python 3 on ${computer}, so that it can run the model by itself.`)
  const words = gateway(computer, c)
  const works = spawnSync(...argv(c, [...words, 'list']), { encoding: 'utf8', input: '', timeout: 40000, windowsHide: true })
  if (works.status !== 0) fail(`The key checker does not run on ${computer} (it needs Python 3):\n${(works.stderr || works.stdout || '').trim()}`)
  server ||= await start(cfg, model, flags, rest, on)
  for (const r of running()) if (r.kind === 'share' && r.computer === computer) await end(r)
  const log = logFile(computer, 'share')
  const p = supervise({ kind: 'share', computer, model, private: !!flags.private, log,
    argv: argv(c, [...words, 'serve', '--keys-from-stdin', flags.private ? '--tailnet' : '--funnel', '--port', String(c.sharePort || 8099), '--model-port', String(server.port)]) })
  let note = false
  await until(p, log, 180, async () => {
    const t = tail(log, 60), link = t.match(/https:\/\/login\.tailscale\.com\/\S+/)
    if (link && !note) { note = true; console.log(`\nTailscale needs your approval once. Open this, approve, and wait here:\n  ${link[0]}`) }
    return /Available (on the internet|within)/.test(t)
  }, 'Going online')
  const url = tail(log, 60).match(/https:\/\/[\w.-]+(?=\/)/)?.[0]
  const r = running().find(x => x.pid === p.pid)
  if (!r) fail(`It went offline again. Log: ${log}`)
  const { file, ...state } = r
  write(file, { ...state, url })
  console.log(`${flags.private ? 'Reachable from your own Tailscale devices' : 'Online for anyone with a key'}: ${url}/v1   \nModel name for apps: llm-fleet   (always the model you are sharing, now ${(await info(localUrl(server))).id})\nTake it offline with: llm-fleet stop`)
}

// ---- commands ----
async function status(cfg) {
  const all = running(), servers = all.filter(r => r.kind === 'server')
  if (!all.length) console.log('Nothing is running.')
  for (const r of servers) {
    const s = all.find(x => x.kind === 'share' && x.computer === r.computer && x.model === r.model)
    const up = await info(localUrl(r)).catch(() => null), min = Math.round((Date.now() - r.started) / 60000)
    console.log(`${r.model} on ${r.computer}: ${up ? `running, ${min} min${up.ctx ? `, ${up.ctx.toLocaleString('en-US')} tokens of context` : ''}` : 'starting or not answering'}\n  this computer: ${localUrl(r)}/v1\n  ${s ? `${s.private ? 'your Tailscale devices' : 'PUBLIC, key needed'}: ${s.url || ''}/v1` : 'not shared'}`)
  }
  for (const s of all) if (s.kind === 'share' && !servers.some(r => r.computer === s.computer && r.model === s.model)) console.log(`${s.computer}: still shared at ${s.url}, but its model has stopped. Run: llm-fleet stop`)
  for (const r of all.filter(r => r.kind === 'away')) {
    const up = r.connected && await info(localUrl(r)).catch(() => null), min = Math.round((Date.now() - r.started) / 60000)
    console.log(`${r.model} on ${r.computer}: ${!r.connected ? 'cannot be reached right now, so this may be out of date' : r.phase === 'starting' || !up ? 'starting or not answering' : `running, ${min} min${up.ctx ? `, ${up.ctx.toLocaleString('en-US')} tokens of context` : ''}`}${r.until ? `, until ${when(r.until)}` : ''}`)
    if (r.connected) console.log(`  this computer: ${localUrl(r)}/v1`)
    console.log(r.url ? `  ${r.private ? 'your Tailscale devices' : 'PUBLIC, key needed'}: ${r.url}/v1` : '  not shared')
    if (r.error) console.log(`  could not go online: ${r.error}`)
    if (r.url && !hasKeys(r, keys().id)) console.log(`  your latest key change has NOT reached ${r.computer} yet`)
    if (fs.existsSync(`${r.entry}.stop`)) console.log('  it will be stopped as soon as it can be reached')
  }
  const remote = Object.entries(cfg.computers).filter(([, c]) => c.url), sec = secrets()
  for (const [n, c] of remote) console.log(`${n}: ${await info(c.url, sec[n]).then(i => `answering with ${i.id}`, e => e.status === 401 ? 'key refused' : 'not reachable')} (${c.url})`)
}
async function stop(cfg, model, on) {
  const all = running().filter(r => (!model || r.model === model) && (!on || r.computer === on))
  if (!all.length) return console.log(model ? `${model} is not running.` : 'Nothing is running.')
  for (const r of all.filter(r => r.kind === 'share')) await end(r)
  for (const r of all.filter(r => r.kind !== 'share')) await end(r)
  console.log('Stopped.')
}
/** Asks for a secret. Shows a * for each character, never the character. */
async function askSecret(q) {
  const { stdin, stdout } = process
  if (!stdin.isTTY) { let t = ''; for await (const d of stdin) t += d; return t.trim() }
  stdin.setRawMode(true); stdin.setEncoding('utf8'); stdout.write(q)
  let text = ''
  try {
    return await new Promise((ok, no) => {
      stdin.on('data', d => {
        for (const ch of d.replace(/\x1b(\[[0-9;?]*[ -/]*[@-~]|O.)?/g, '')) {          // arrow keys and the like
          if (ch === '\r' || ch === '\n') return ok(text.trim())
          if (ch === '\x03' || ch === '\x04') return no(Object.assign(new Error('Cancelled. Nothing was added.'), { expected: true }))
          if (ch === '\x7f' || ch === '\b') { if (text) { text = text.slice(0, -1); stdout.write('\b \b') } }
          else if (ch === '\x15') { stdout.write('\b \b'.repeat(text.length)); text = '' }
          else if (ch >= ' ') { text += ch; stdout.write('*') }
        }
      })
    })
  } finally { stdin.setRawMode(false); stdin.removeAllListeners('data'); stdin.pause(); stdout.write('\n') }
}
/** An engine usually remembers one conversation. Any other request in between makes it read the whole conversation again, which
 *  takes a minute when it is long. In auto mode some versions of Claude Code ask the model to judge every command, so this starts
 *  in the mode that makes edits by itself and asks before commands, unless a mode was chosen. */
function mode(rest, dir) {
  if (rest.some(a => /^--(permission-mode|dangerously-skip-permissions)(=|$)/.test(a))) return []
  const files = [path.join(dir, 'settings.json'), ...['settings.json', 'settings.local.json'].map(f => path.join('.claude', f))]
  const chosen = files.some(f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')).permissions?.defaultMode } catch { return false } })
  return chosen ? [] : ['--permission-mode', 'acceptEdits']
}
async function code(cfg, words, rest, on, helpers) {
  let model = words[0], url, key = 'local', own
  if (on && cfg.computers[on].url) { url = cfg.computers[on].url; key = secrets()[on] }
  else {
    const all = running().filter(r => r.kind !== 'share' && (!model || r.model === model) && (!on || r.computer === on))
    if (!all.length) fail(`${model || 'No model'} is ${model ? 'not ' : ''}running. Start one with: llm-fleet start MODEL`)
    if (all.length > 1) fail(`Several are running (${all.map(r => `${r.model} on ${r.computer}`).join(', ')}). Say which one.`)
    url = localUrl(all[0]); own = cfg.models[all[0].model]?.code
  }
  const m = await info(url, key, 15000).catch(e => fail(e.status === 401 ? 'The key was refused.' : `No answer from ${url}.`))
  if (own) {          // a model can bring its own way to open it, for example one with stricter rules
    console.log(`Opening ${m.id} with its own command: ${own}`)
    return launch(shell([own, extraArgs(rest, process.platform === 'win32')].filter(Boolean).join(' ')), { ...process.env, LLM_FLEET_URL: url, LLM_FLEET_MODEL: m.id })
  }
  const ctx = m.ctx || 32768, dir = cfg.claudeDir || path.join(DATA_DIR, 'claude')
  console.log(`Claude Code with ${m.id} at ${url} (${ctx.toLocaleString('en-US')} tokens of context)`)
  const first = path.join(dir, '.claude.json')     // its own settings folder, without the first-run login screen
  if (!fs.existsSync(first)) write(first, { hasCompletedOnboarding: true, theme: 'dark' })
  const env = { ...process.env, CLAUDE_CONFIG_DIR: dir, ANTHROPIC_BASE_URL: url, ANTHROPIC_AUTH_TOKEN: key, ANTHROPIC_DEFAULT_HAIKU_MODEL: m.id,
    CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(ctx), CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(Math.min(16000, Math.floor(ctx / 4))),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_ATTRIBUTION_HEADER: '0',
    CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '1' }          // naming the session is a request of its own
  delete env.ANTHROPIC_API_KEY
  // helper agents take turns on the one model, and each turn makes it forget the others and read everything again
  const alone = helpers ? [] : ['--disallowedTools=Agent,Workflow']
  await launch(program('claude', ['--model', m.id, ...mode(rest, dir), ...alone, ...rest]), env)
  // the command Claude Code prints at its end would open it without this model
  if (interactive() && !process.exitCode && !rest.some(a => /^(-p|--print|--version|-v)$/.test(a))) console.log(`\nTo go on with it later: llm-fleet code${on ? ` --${on}` : ''} --continue   (or --resume, to choose one)`)
}
async function launch([file, args, how], env) {
  process.on('SIGINT', () => {})
  const p = spawn(file, args, { ...how, stdio: 'inherit', env })
  process.exitCode = await new Promise((ok, no) => { p.on('exit', c => ok(c ?? 1)); p.on('error', e => no(e.code === 'ENOENT' ? Object.assign(new Error('Claude Code is not installed on this computer.'), { expected: true }) : e)) })
}
const newName = (kind, n, have) => {
  if (!n || !NAME.test(n)) fail(`Give the ${kind} a name made of letters, numbers, - and _.`)
  if (kind === 'computer' && RESERVED.includes(n)) fail(`"${n}" is used by the program itself. Pick another name.`)
  if (have[n]) fail(`There is already a ${kind} called ${n}. Remove it first.`)
}
async function computer(cfg, [cmd, name], flags) {
  if (cmd === 'add') {
    newName('computer', name, cfg.computers)
    for (const m of Object.values(cfg.models)) for (const e of Object.values(m.on || {})) if (e.settings?.[name]) fail(`"${name}" is already the name of a model setting. Pick another name.`)
    if (flags.url) {
      const url = flags.url.replace(/\/+$/, '').replace(/\/v1$/, '')
      if (!/^https:\/\/[^\s/]+|^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(url)) fail('The address must start with https:// (or be on this computer).')
      const key = await askSecret('Paste the key they gave you, then press Enter (just Enter if there is none): ')
      cfg.computers[name] = { url }; save(cfg)
      if (key) saveSecrets({ ...secrets(), [name]: key })
      if (process.stdout.isTTY) console.log('Checking the address...')
      const r = await info(url, key, 15000).then(i => `It answers with ${i.id}.`, e => e.status === 401 ? 'But the key was refused.' : 'It is not answering right now.')
      return console.log(`Added ${name}. ${r}\nUse it with: llm-fleet code --${name}`)
    }
    if (!flags.ssh || flags.ssh.startsWith('-') || /\s/.test(flags.ssh)) fail('Use: llm-fleet computer add NAME --ssh HOST   (or --url ADDRESS)')
    const c = { ssh: flags.ssh, os: detectOs(flags.ssh) }
    if (flags.python) c.python = flags.python
    if (flags.dir) c.dir = flags.dir
    cfg.computers[name] = c; save(cfg)
    return console.log(`Added ${name} (${c.os}). Next, tell it about a model: llm-fleet model add NAME --path FILE --${name}`)
  }
  if (cmd === 'list' || !cmd) {
    if (flags.json) return printJson(Object.entries(cfg.computers).map(([name, c]) => ({ name, default: name === cfg.default, ...(c.url ? { url: c.url } : { os: c.os || process.platform, ssh: c.ssh }) })))
    for (const [n, c] of Object.entries(cfg.computers)) console.log(`${n}${n === cfg.default ? ' (default)' : ''}: ${c.url || (c.ssh ? `${c.os}, ssh ${c.ssh}` : 'this computer')}`)
    return
  }
  if (!cfg.computers[name]) fail(`There is no computer called "${name}".`)
  if (cmd === 'default') { if (cfg.computers[name].url) fail('The default must be a computer that runs models.'); cfg.default = name; save(cfg); return console.log(`${name} is now the default.`) }
  if (cmd === 'remove') {
    if (name === 'local') fail('This computer is always in the list.')
    const left = running().filter(r => r.computer === name)
    if (left.some(r => r.kind !== 'away' || r.connected)) fail(`Something is running on ${name}. Stop it first.`)
    for (const r of left) {          // out of reach, maybe for good
      console.log(`${r.model} may still be running${r.url ? ' and ONLINE' : ''} on ${name}, which cannot be reached. This computer no longer keeps track of it.`)
      try { process.kill(r.pid, 'SIGKILL') } catch {}
      for (const f of [r.entry, `${r.entry}.stop`, `${r.entry}.share`, r.file]) fs.rmSync(f, { force: true })
    }
    delete cfg.computers[name]
    for (const [m, v] of Object.entries(cfg.models)) { delete v.on?.[name]; if (!Object.keys(v.on || {}).length) delete cfg.models[m] }
    if (cfg.default === name) cfg.default = 'local'
    save(cfg); const s = secrets(); delete s[name]; saveSecrets(s)
    return console.log(`Removed ${name} from the settings. Nothing on that computer was changed.`)
  }
  fail('Use: llm-fleet computer add, list, remove or default')
}
function model(cfg, [cmd, name], flags, on) {
  if (cmd === 'list' || !cmd) {
    if (flags.json) return printJson(Object.entries(cfg.models).flatMap(([name, m]) => Object.entries(m.on).map(([computer, e]) => ({ name, computer, port: e.port, settings: e.settings || {} }))))
    for (const [n, m] of Object.entries(cfg.models)) for (const [c, e] of Object.entries(m.on)) {
      const s = Object.entries(e.settings || {}).map(([k, v]) => `--${k} ${v.values ? (Array.isArray(v.values) ? v.values : Object.keys(v.values)).join('|') : 'VALUE'} (${v.default})`).join('  ')
      console.log(`${n} on ${c}, port ${e.port}${s ? `\n    ${s}` : ''}`)
    }
    if (!Object.keys(cfg.models).length) console.log('No models yet. See: llm-fleet help')
    return
  }
  if (cmd === 'remove') {
    if (!cfg.models[name]) fail(`There is no model called "${name}".`)
    if (on) delete cfg.models[name].on[on]
    if (!on || !Object.keys(cfg.models[name].on).length) delete cfg.models[name]
    save(cfg); return console.log(`Removed ${name}${on ? ` on ${on}` : ''} from the settings. The model file was not deleted.`)
  }
  if (cmd !== 'add') fail('Use: llm-fleet model add, list or remove')
  const where = on ?? cfg.default, c = cfg.computers[where]
  if (c.url) fail(`${where} is someone's shared address, so models cannot be added there.`)
  newName('model', name, cfg.models[name]?.on?.[where] ? cfg.models : {})
  const port = Number(flags.port || 8080)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) fail('--port must be between 1024 and 65535.')
  let e
  if (flags.command) e = { command: flags.command, port }
  else {
    if (!flags.path) fail('Use: llm-fleet model add NAME --path FILE   (a .gguf for llama.cpp), or --command "..." for any other engine')
    const bin = flags.bin || 'llama-server'
    if (/["$`\r\n]/.test(flags.path + bin)) fail('The path may not contain quotes, $ or backticks.')
    const file = c.ssh ? flags.path : path.resolve(flags.path)
    if (!c.ssh && !fs.existsSync(file)) fail(`There is no file at ${file}.`)
    e = { command: `"${bin}" -m "${file}" --alias ${name} -c {context} -np 1 --jinja --host 127.0.0.1 --port {port}`, port, settings: { context: { default: flags.context || '32768' } } }
  }
  for (const k of ['stop', 'cwd']) if (flags[k]) e[k] = flags[k]
  if (flags.background) e.background = true
  cfg.models[name] ||= { on: {} }
  cfg.models[name].on[where] = e; save(cfg)
  console.log(`Added ${name} on ${where}. Start it with: llm-fleet start ${name}${where === cfg.default ? '' : ` --${where}`}`)
}
function doctor(cfg) {
  for (const [n, c] of Object.entries(cfg.computers)) {
    if (c.url) continue
    const py = c.python || (isWin(c) ? 'python' : 'python3')
    const r = run(c, {
      unix: `echo connected; '${py}' --version 2>&1 | head -1; if [ -x "$(command -v tailscale)" ] || [ -x /Applications/Tailscale.app/Contents/MacOS/Tailscale ]; then echo "Tailscale: installed"; else echo "Tailscale: not found (needed only for sharing)"; fi; command -v nvidia-smi >/dev/null && nvidia-smi --query-gpu=name,memory.total,memory.used --format=csv,noheader; true`,
      windows: `'connected'; try { & '${py}' --version 2>&1 | % { "$_" } } catch { 'Python: not found (needed only for sharing)' }; if (Test-Path 'C:\\Program Files\\Tailscale\\tailscale.exe') { 'Tailscale: installed' } else { 'Tailscale: not found (needed only for sharing)' }; if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) { nvidia-smi --query-gpu=name,memory.total,memory.used --format=csv,noheader }; exit 0`,
    })
    console.log(`${n}:\n${(r.ok ? r.out : `NOT REACHABLE  ${r.err}`).split('\n').map(l => '  ' + l).join('\n')}`)
  }
  const [claude, args, how] = program('claude', ['--version'])
  console.log(`Claude Code: ${spawnSync(claude, args, { ...how, encoding: 'utf8', windowsHide: true }).stdout?.trim() || 'not installed'}`)
}
/** The end of a log, and with `follow` whatever is added to it until Ctrl+C. */
async function showLog(file, lines, follow) {
  const all = fs.readFileSync(file), text = all.toString('utf8'), end = tail(file, lines)
  let at = all.length
  if (end) process.stdout.write(end + (text.endsWith('\n') || !follow ? '\n' : ''))
  for (; follow; await sleep(300)) {
    let size
    try { size = fs.statSync(file).size } catch { continue }
    if (size < at) at = 0          // started again
    if (size === at) continue
    const f = fs.openSync(file, 'r'), part = Buffer.alloc(Math.min(size - at, 1 << 20))
    try { at += fs.readSync(f, part, 0, part.length, at) } finally { fs.closeSync(f) }
    process.stdout.write(part)
  }
}
const hasKeys = (r, id) => { try { return fs.readFileSync(r.log, 'utf8').includes(`using key list ${id}`) } catch { return false } }
async function key([cmd, name, ...more], on, json) {
  if (!['add', 'remove', 'list'].includes(cmd) || more.length || (cmd === 'list' ? name : !NAME.test(name || ''))) fail('Use: llm-fleet key add NAME, key remove NAME or key list')
  const all = keys().keys
  if (cmd === 'list') {
    if (json) return printJson(Object.entries(all).map(([name, k]) => ({ name, added: k.added })))
    for (const [n, k] of Object.entries(all)) console.log(`${n}  (added ${k.added})`)
    return console.log(Object.keys(all).length ? '\nEach key works for every model you share, from any of your computers.' : 'No keys yet.')
  }
  const had = Object.hasOwn(all, name)
  if (cmd === 'add' && had) fail(`${name} already has a key. Remove it first to make a new one.`)
  if (cmd === 'remove' && !had) fail(`There is no key called ${name}.`)
  if (cmd === 'add') {
    const k = `sk-local-${crypto.randomBytes(32).toString('base64url')}`
    all[name] = { sha256: crypto.createHash('sha256').update(k).digest('hex'), added: new Date().toLocaleDateString('sv') }
    console.log(`Key for ${name} (shown only once, save it now):\n${k}\n`)
  } else delete all[name]
  const { id } = saveKeys(all), shares = running().filter(shared)
  const late = []
  for (const s of shares) {
    const end = Date.now() + 10000
    let ok
    while (!(ok = hasKeys(s, id) || !running().some(r => r.pid === s.pid)) && Date.now() < end) await sleep(200)
    if (!ok) late.push(s)
  }
  if (on) console.log(`Keys work on all your computers, so --${on} is not needed here.`)
  if (!late.length) return console.log(cmd === 'add' ? `It works for every model you share, from any of your computers${shares.length ? ', starting now' : ''}.` : `Removed ${name}. That key no longer works anywhere.`)
  const far = late.find(s => s.kind === 'away')
  if (far) fail(`${cmd === 'add' ? 'The key is saved, but' : `${name} is off the list, but THE KEY STILL WORKS on ${far.computer}:`} ${far.computer} cannot be reached right now. The change is sent as soon as this computer can reach it${far.until ? `. Sharing there ends at ${when(far.until)} in any case` : ''}.`)
  const where = late.map(s => `${s.model} on ${s.computer}`).join(', ')
  fail(cmd === 'add' ? `The key is saved, but ${where} did not confirm it. Stop and share it again to use the key there.`
    : `${name} is off the list, but ${where} did not confirm it, so THE KEY MAY STILL WORK THERE. Run "llm-fleet stop" to be sure.`)
}
async function menu(cfg) {
  const some = Object.keys(cfg.models).length || running().length || Object.values(cfg.computers).some(c => c.url)
  if (!interactive()) {
    await status(cfg)
    return console.log(some ? '\nSee "llm-fleet help" for commands.' : '\nNo models yet. See: llm-fleet help')
  }
  // loaded only here, so the other commands start as fast as before
  const { screen } = await drawing('./screen.js')
  await screen(cfg, { ...tools(cfg), code, offline, monitor: () => monitor(cfg) })
}
/** Loads a screen with the fast version of React. Programs started from there must not see that setting. */
async function drawing(file) {
  const before = process.env.NODE_ENV
  process.env.NODE_ENV = 'production'
  try { return await import(file) } finally { if (before === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = before }
}
const tools = cfg => ({ version: version(), newer: () => known(cfg), update, info, logFile, tail, accessLog: name => inDir(cfg.computers[name], 'access.log') })
async function monitor(cfg, json) {
  const { snapshot } = await import('./samples.js')
  if (json) return printJson(await snapshot(cfg, tools(cfg), true))
  if (!interactive()) fail('The monitor needs a terminal. For scripts: llm-fleet monitor --json')
  const { watch } = await drawing('./monitor.js')
  await watch(cfg, tools(cfg))
}
const printJson = data => console.log(JSON.stringify(data, null, 2))
/** Without a name: the only model running. Without a computer: where that model runs now. */
function runningFirst(words, on) {
  const live = running().filter(r => r.kind !== 'share' && (!words.length || r.model === words[0]) && (!on || r.computer === on))
  return live.length === 1 && words.length < 2 ? { words: [live[0].model], on: live[0].computer } : { words, on }
}

export async function main(args) {
  process.stdout.on('error', e => { if (e.code === 'EPIPE') process.exit(0); throw e })     // such as: llm-fleet logs | head
  const end = args.indexOf('--'), mine = end < 0 ? args : args.slice(0, end)
  // the colour library decides when it is loaded, which is later
  if (process.env.NO_COLOR || mine.includes('--no-color')) process.env.FORCE_COLOR = '0'
  args = [...mine.filter(a => a !== '--no-color'), ...(end < 0 ? [] : args.slice(end))]
  const cmd = args[0], cfg = load()
  if (interactive() && [undefined, 'code', 'start', 'share', 'monitor'].includes(cmd)) look(cfg)          // not waited for: it is for the next time, or for the screen while it is open
  if (!cmd) { await revive(); return menu(cfg) }
  if (['help', '--help', '-h'].includes(cmd)) return console.log(COMMANDS[args[1]] ? helpFor(args[1]) : overview(CONFIG))
  if (['version', '--version', '-v', '-V'].includes(cmd)) return console.log(version())
  if (!COMMANDS[cmd]) fail(`Unknown command "${cmd}".${suggest(cmd) ? ` Did you mean "llm-fleet ${suggest(cmd)}"?` : ''} See: llm-fleet help`)
  if (cmd === 'code') args = ['code', ...forClaude(args.slice(1), Object.keys(cfg.computers))]
  let { words, flags, rest } = parse(args.slice(1), [...startFlags(cfg), 'background', 'follow', 'help', 'json', 'check', 'helpers'])
  if (flags.help) return console.log(helpFor(cmd))
  if (cmd === 'completion') {
    if (words[0] === 'words') return console.log(candidates(cfg, rest, { running: running().filter(r => r.kind !== 'share').map(r => r.model), keys: Object.keys(keys().keys) }).join('\n'))
    return console.log(completion(words[0]))
  }
  if (process.stderr.isTTY && ['code', 'start', 'share', 'status'].includes(cmd) && !flags.json && known(cfg)) console.error(`llm-fleet ${known(cfg)} is available. Install it with: llm-fleet update\n`)
  await revive()
  let on = pickComputer(cfg, flags)
  if (cmd === 'share' || cmd === 'logs') ({ words, on } = runningFirst(words, on))
  const only = (...ok) => { for (const f of Object.keys(flags)) if (!ok.includes(f)) fail(`Unknown option --${f} for "${cmd}".${maybe(f, ok)} See: llm-fleet ${cmd} --help`) }
  const need = () => { if (words.length !== 1) fail(`Say which model: ${Object.keys(cfg.models).join(', ') || 'none set up yet'}.`); return words[0] }
  const lines = n => { const v = Number(flags.lines ?? n); if (!Number.isInteger(v) || v < 1 || v > 10000) fail('--lines must be a whole number from 1 to 10000.'); return v }
  if (cmd !== 'code' && on && cfg.computers[on].url && ['start', 'share', 'stop', 'logs', 'who'].includes(cmd)) fail(`${on} is someone's shared address. You can only use it: llm-fleet code --${on}`)
  switch (cmd) {
    case 'start': if (flags.for) fail('--for goes with "share".'); if (flags.private) fail('--private goes with "share".'); return void await start(cfg, need(), flags, rest, on)
    case 'share': return share(cfg, need(), flags, rest, on)
    case 'stop': only(); return stop(cfg, words[0], on)
    case 'update': only('check'); if (words.length) fail('Use: llm-fleet update [--check]'); return update(flags.check)
    case 'monitor': only('json'); await monitor(cfg, flags.json); return void process.stdin.destroy()
    case 'status': {
      only('json'); if (!flags.json) return status(cfg)
      const { snapshot } = await import('./samples.js')
      return printJson(await snapshot(cfg, tools(cfg)))
    }
    case 'code': only('helpers'); return code(cfg, words, rest, on, flags.helpers)
    case 'key': only(words[0] === 'list' ? 'json' : ''); return key(words, on, flags.json)
    case 'computer': only('ssh', 'url', 'python', 'dir', 'json'); return computer(cfg, words, flags)
    case 'model': only('path', 'bin', 'context', 'port', 'command', 'stop', 'cwd', 'background', 'json'); return model(cfg, words, flags, on)
    case 'doctor': only(); return doctor(cfg)
    case 'logs': {
      only('follow', 'lines')
      const f = logFile(resolve(cfg, need(), on ?? running().find(r => r.model === words[0])?.computer).computer, words[0])
      if (!fs.existsSync(f)) fail('There is no log yet.')
      return showLog(f, lines(60), flags.follow)
    }
    case 'who': {
      only('follow', 'lines', 'json'); if (words.length) fail('Use: llm-fleet who [-f], with --on NAME for another computer.')
      const sharing = [...new Set(running().filter(shared).map(r => r.computer))]
      if (!on && sharing.length > 1) fail(`You are sharing from: ${sharing.join(', ')}. Choose one with --on NAME.`)
      const name = on ?? sharing[0] ?? cfg.default, c = cfg.computers[name]
      if (!c || c.url) fail('Choose a computer with --on NAME.')
      return who(name, c, inDir(c, 'access.log'), { follow: flags.follow, lines: lines(20), json: flags.json })
    }
  }
}
