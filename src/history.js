// What a model spent its time on: a small count every minute, kept for two days on this computer.
// Only seconds are written down, never who asked or what. `llm-fleet monitor` draws them.
import fs from 'node:fs'
import path from 'node:path'
import { DATA_DIR } from './config.js'
import { engine } from './samples.js'

const KEEP = 2 * 864e5
export const historyFile = (computer, model) => path.join(DATA_DIR, 'history', `${computer}__${model}.jsonl`)
export function readHistory(file, since = 0) {
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch { return [] }
  return text.split('\n').flatMap(l => { try { const x = JSON.parse(l); return x.t >= since ? [x] : [] } catch { return [] } })
}
/** Looks at a running model every few seconds and writes one line a minute. Returns a function that ends it. */
export function record(computer, model, port, { every = 5000, flush = 60000, ask = before => engine(`http://127.0.0.1:${port}`, before) } = {}) {
  const file = historyFile(computer, model)
  let before, asking = false, count = {}, from = Date.now(), cleaned = 0
  const save = () => {
    const t = from, some = Object.keys(count).length, line = `${JSON.stringify({ t, ...count })}\n`
    count = {}; from = Date.now()
    if (!some) return
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      if (from - cleaned > 36e5) {          // once an hour, without the lines that are too old
        cleaned = from
        fs.writeFileSync(`${file}.tmp`, readHistory(file, from - KEEP).map(x => `${JSON.stringify(x)}\n`).join(''), { mode: 0o600 })
        fs.renameSync(`${file}.tmp`, file)
      }
      fs.appendFileSync(file, line, { mode: 0o600 })
    } catch {}          // a full disk must not stop the model
  }
  const look = async () => {
    if (Date.now() - from > flush + 4 * every) { count = {}; from = Date.now() }          // this computer slept
    if (!asking) {
      asking = true
      try { const e = await ask(before); before = e; if (e.work) count[e.work] = (count[e.work] || 0) + every / 1000 } catch {} finally { asking = false }
    }
    if (Date.now() - from >= flush) save()
  }
  const timer = setInterval(look, every)
  return () => { clearInterval(timer); save() }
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
