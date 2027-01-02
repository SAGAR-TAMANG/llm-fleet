// What a model spent its time on: a small count every minute, kept for good. A model on another computer is counted there,
// and away.js collects it. Only seconds are written down, never who asked or what. `llm-fleet monitor` draws them.
import fs from 'node:fs'
import path from 'node:path'
import { DATA_DIR } from './config.js'
import { engine } from './samples.js'

export const historyFile = (computer, model) => path.join(DATA_DIR, 'history', `${computer}__${model}.jsonl`)
/** The counts since a time. Reads only the end of the file, which is more than a day, because the file grows for years. */
export function readHistory(file, since = 0) {
  let text
  try {
    const f = fs.openSync(file, 'r')
    try {
      const { size } = fs.fstatSync(f), part = Buffer.alloc(Math.min(size, 400000))
      text = part.toString('utf8', 0, fs.readSync(f, part, 0, part.length, size - part.length))
    } finally { fs.closeSync(f) }
  } catch { return [] }
  return text.split('\n').flatMap(l => { try { const x = JSON.parse(l); return x.t >= since ? [x] : [] } catch { return [] } })
}
/** Writes counts down. */
export function add(computer, model, counts) {
  const file = historyFile(computer, model)
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.appendFileSync(file, counts.map(x => `${JSON.stringify(x)}\n`).join(''), { mode: 0o600 })
  } catch {}          // a full disk must not stop the model
}
/** Looks at a running model now and then, and writes one line a minute. Returns a function that ends it.
 *  Engines may log every question, so it asks less often when a model has been idle for five minutes, and hardly at all
 *  when the engine does not say what it is doing. */
export function record(computer, model, port, { every = 10000, flush = 60000, ask = before => engine(`http://127.0.0.1:${port}`, before) } = {}) {
  let before, count = {}, from = Date.now(), wait = every, idle = 0, timer, over = false
  const save = () => {
    const counts = { t: from, ...count }, some = Object.keys(count).length
    count = {}; from = Date.now()
    if (some) add(computer, model, [counts])
  }
  const look = async () => {
    if (Date.now() - from > flush + 2 * wait + 4 * every) { count = {}; from = Date.now() }          // this computer slept
    const passed = Math.min(wait, 3 * every) / 1000
    try {
      const e = await ask(before)
      if (over) return
      before = e
      if (e.work) count[e.work] = (count[e.work] || 0) + passed
      idle = e.work === 'idle' ? idle + passed : 0
      wait = !e.work ? Math.min(2 * wait, 60 * every) : idle >= 300 ? 3 * every : every
    } catch { wait = every }          // still starting, or out of reach
    if (over) return
    if (Date.now() - from >= flush) save()
    timer = setTimeout(look, wait)
  }
  timer = setTimeout(look, wait)
  return () => { over = true; clearTimeout(timer); save() }
}
/** The last 24 hours in equal parts, oldest first. A part without any record is undefined, which is not the same as idle. */
export function parts(lines, n, now = Date.now()) {
  const size = 864e5 / n, zone = new Date(now).getTimezoneOffset() * 60000, end = Math.ceil((now - zone) / size) * size + zone, start = end - 864e5
  const out = Array(n).fill(undefined), sum = { reading: 0, writing: 0, idle: 0, busy: 0 }
  for (const l of lines) {
    const i = Math.floor((l.t - start) / size)
    if (i < 0 || i >= n) continue
    const p = out[i] ||= { reading: 0, writing: 0, idle: 0, busy: 0 }
    for (const k of Object.keys(sum)) { p[k] += l[k] || 0; sum[k] += l[k] || 0 }
  }
  return { start, size, parts: out, sum }
}
