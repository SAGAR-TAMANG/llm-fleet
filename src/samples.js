// Live numbers for `monitor` and `status --json`. Everything here only reads.
import { spawn } from 'node:child_process'
import { keys, running, secrets } from './config.js'
import { gauge, reader } from './channel.js'

const get = async (url, key) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(4000), headers: key ? { authorization: `Bearer ${key}` } : {} })
  if (!r.ok) { await r.body?.cancel(); return null }
  const text = await r.text()
  try { return JSON.parse(text) } catch { return text }
}
const num = x => x !== null && x !== '' && Number.isFinite(Number(x)) ? Number(x) : undefined

// Each engine describes itself differently. All become: state, speed (tokens/s), used (context), written, waiting, busy.
/** Strata: /metrics is JSON and already has the speed. */
export function fromStrata(m) {
  const l = m.live, busy = !['idle', 'ready', undefined, null].includes(l.state), last = m.requests?.at(-1)
  return { state: busy ? l.phase || l.state : 'idle', busy: busy ? 1 : 0, speed: busy ? num(l.tok_s) : 0, reading: busy && !l.generated && l.prompt_total ? { read: l.prompt_read || 0, total: l.prompt_total, left: l.prefill_tok_s_mean ? Math.round((l.prompt_total - (l.prompt_read || 0)) / l.prefill_tok_s_mean) : undefined } : undefined,
    reused: busy && l.prompt_total ? num(l.reused) : undefined, used: busy ? (l.prompt_tokens || 0) + (l.generated || 0) : last && last.prompt_tokens + last.output_tokens,
    written: busy ? l.generated : undefined, waiting: l.queued || 0, from: busy ? /gateway\.py/.test(l.caller?.client) ? 'shared address' : 'direct' : undefined, requests: m.totals?.requests, tokens: m.totals?.output_tokens, lastSpeed: num(last?.decode_tok_s) }
}
/** llama.cpp: /slots counts tokens, so the speed is the difference between two looks. `before` is the previous result. */
export function fromSlots(slots, before, now = Date.now()) {
  const on = slots.filter(s => s.is_processing), count = {}, step = (now - (before?.at ?? now)) / 1000
  let speed = 0, known = !on.length, written = 0
  for (const s of on) {
    const n = (Array.isArray(s.next_token) ? s.next_token[0] : s.next_token)?.n_decoded ?? 0, id = `${s.id}/${s.id_task}`, old = before?.count?.[id]
    count[id] = n; written += n
    if (old !== undefined && step > 0) { speed += Math.max(0, n - old) / step; known = true }
  }
  return { state: !on.length ? 'idle' : written ? 'writing' : 'reading the prompt', busy: on.length, speed: known ? speed : undefined, used: Math.max(0, ...slots.map(s => s.n_prompt_tokens || 0)) || undefined,
    written: on.length ? written : undefined, waiting: undefined, lastSpeed: speed || before?.lastSpeed, at: now, count }
}
/** Splash: /metrics is text. It counts requests, not tokens. */
export function fromSplash(text) {
  const at = n => num(text.match(new RegExp(`^${n} (\\S+)$`, 'm'))?.[1]), busy = at('splash_frontend_active') ?? 0
  return { state: busy ? 'working' : 'idle', busy, speed: busy ? undefined : 0, waiting: at('splash_scheduler_queued'), requests: at('splash_requests_completed_total') }
}
/** What its time goes to right now. Undefined when the engine does not say. */
export const work = e => e.kind === 'other' ? undefined : !e.busy ? 'idle' : e.written === undefined ? 'busy' : e.written ? 'writing' : 'reading'
export async function engine(url, before) { const e = await ask(url, before); return { ...e, work: work(e) } }
async function ask(url, before) {
  const m = before?.kind === 'slots' ? null : await get(`${url}/metrics`)
  if (m?.live) return { kind: 'strata', ...fromStrata(m) }
  if (typeof m === 'string' && /^splash_/m.test(m)) return { kind: 'splash', ...fromSplash(m) }
  const s = await get(`${url}/slots`)
  return Array.isArray(s) ? { kind: 'slots', ...fromSlots(s, before) } : { kind: 'other', state: 'running' }
}
/** One line from the gauge: cpu=12|mem=used,total|gpu=name,busy,used,total,degrees,watts|gpu=... Sizes are in bytes, for cards in MiB. */
export function machine(line) {
  const out = { online: true, gpus: [] }
  for (const part of line.trim().split('|')) {
    const [k, v = ''] = part.split(/=(.*)/s), f = v.split(',').map(x => x.trim())
    if (k === 'cpu') out.cpu = num(v)
    if (k === 'mem' && num(f[1])) out.memory = { used: num(f[0]), total: num(f[1]) }
    if (k === 'gpu' && f[0]) out.gpus.push({ name: f[0], busy: num(f[1]), ...(num(f[3]) ? { used: num(f[2]) * 2 ** 20, total: num(f[3]) * 2 ** 20 } : {}), degrees: num(f[4]), watts: num(f[5]) })
  }
  return out
}

/** A program that answers each line sent to it, started again when it ends. It ends by itself when this one does. */
function talk([cmd, args], { every, line, gone, answers }) {
  let child, timer, again, closed = false
  const start = () => {
    let rest = '', waiting = 0
    child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    const p = child, ask = () => {
      if (waiting && Date.now() - waiting > 15000) return p.kill()
      if (waiting) return
      if (answers) waiting = Date.now()          // others are silent when there is nothing new
      p.stdin.write('more\n')
    }
    p.stdin.on('error', () => {})
    p.stdout.setEncoding('utf8')
    p.stdout.on('data', d => { const all = (rest + d).split('\n'); rest = all.pop(); waiting = 0; for (const l of all) if (l.trim()) line(l.replace(/\r$/, '')) })
    let over = false
    const end = () => { if (over) return; over = true; clearInterval(timer); if (!closed) { gone(); again = setTimeout(start, 10000) } }
    p.on('error', end); p.on('close', end)
    ask(); timer = setInterval(ask, every)
  }
  start()
  return () => { closed = true; clearInterval(timer); clearTimeout(again); child.stdin.end(); child.kill() }
}

/** Keeps looking at everything until close() is called. `now` always holds the latest. */
export function look(cfg, tools, { changed = () => {} } = {}) {
  const now = { models: [], computers: {}, requests: [] }, seen = {}, past = {}, closing = [], readers = {}
  let paused = false, busy = false
  const tell = () => { if (!paused) changed() }
  for (const [name, c] of Object.entries(cfg.computers)) {
    now.computers[name] = { online: undefined }
    if (c.url) continue
    const gone = () => { now.computers[name] = { online: false }; tell() }
    closing.push(talk(gauge(c), { every: 2000, answers: true, gone, line: l => { if (!paused) { now.computers[name] = machine(l); tell() } } }))
  }
  const addresses = async () => {
    await Promise.all(Object.entries(cfg.computers).filter(([, c]) => c.url).map(async ([name, c]) => {
      now.computers[name] = await tools.info(c.url, secrets()[name]).then(i => ({ online: true, url: c.url, model: i.id }), e => ({ online: false, url: c.url, why: e.status === 401 ? 'key refused' : undefined }))
    }))
    tell()
  }
  const models = async () => {
    if (paused || busy) return
    busy = true
    try {
      const all = running(), live = all.filter(r => r.kind !== 'share')
      const fresh = await Promise.all(live.map(async r => {
        const url = `http://127.0.0.1:${r.port}`, share = r.kind === 'away' ? r : all.find(s => s.kind === 'share' && s.computer === r.computer && s.model === r.model)
        const [facts, e] = await Promise.all([tools.info(url).catch(() => null), engine(url, seen[r.pid]).catch(() => null)])
        if (e) seen[r.pid] = e
        const seconds = past[r.pid] ||= []
        seconds.push({ work: e?.work, speed: e?.speed || 0 }); if (seconds.length > 60) seconds.shift()
        const { kind, at, count, ...live } = e || {}
        return { id: r.pid, model: r.model, computer: r.computer, port: r.port, url: `${url}/v1`, since: r.started, answering: !!facts, context: facts?.ctx, ...live, state: facts ? live.state || 'running' : 'starting or not answering',
          shared: share ? { url: share.url && `${share.url}/v1`, who: share.private ? 'my devices' : 'public', until: r.until } : null, seconds }
      }))
      now.looked = true; now.models = fresh; now.people = Object.keys(keys().keys).length
      // the list of requests stays on the computer that shares
      const sharing = new Set(all.filter(r => r.kind !== 'server').map(r => r.computer))
      for (const name of sharing) if (!readers[name] && cfg.computers[name] && !cfg.computers[name].url) {
        readers[name] = talk(reader(cfg.computers[name], tools.accessLog(name), 50), { every: 1000, gone: () => { now.requests = now.requests.filter(x => x.computer !== name) },
          line: l => { now.requests.push({ computer: name, line: l }); now.requests.sort((a, b) => a.line < b.line ? -1 : a.line > b.line ? 1 : 0); if (now.requests.length > 500) now.requests.shift() } })
        closing.push(readers[name])
      }
    } finally { busy = false }
    tell()
  }
  models(); addresses()
  const t1 = setInterval(models, 1000), t2 = setInterval(() => { if (!paused) addresses() }, 15000)
  return { now, models, pause: p => { paused = p }, close: () => { clearInterval(t1); clearInterval(t2); closing.forEach(f => f()) } }
}

/** One reading, for scripts. With `full` also the computers, and the speed, which needs two looks. */
export async function snapshot(cfg, tools, full) {
  const some = full ? cfg : { ...cfg, computers: Object.fromEntries(Object.entries(cfg.computers).filter(([, c]) => c.url)) }
  const l = look(some, tools), end = Date.now() + (full ? 13000 : 5000), known = () => Object.values(l.now.computers).every(c => c.online !== undefined)
  try {
    await new Promise(ok => setTimeout(ok, full ? 2200 : 0))
    while (Date.now() < end && (!known() || !l.now.looked)) await new Promise(ok => setTimeout(ok, 100))
    return {
      models: l.now.models.map(({ id, seconds, since, shared, ...m }) => ({ ...m, since: new Date(since).toISOString(), shared: shared && { ...shared, until: shared.until && new Date(shared.until).toISOString() } })),
      [full ? 'computers' : 'addresses']: Object.entries(l.now.computers).map(([name, c]) => ({ name, ...c, online: !!c.online })),
    }
  } finally { l.close() }
}
