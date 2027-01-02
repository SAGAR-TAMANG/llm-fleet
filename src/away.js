// Background process for a model on another computer, which runs it by itself. This one only stays in touch.
// It passes on key changes, "share" and "stop", keeps the model's address on this computer working, and connects again
// after sleep or a lost connection. If it ends, the model goes on, and the next llm-fleet command starts it again.
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { RUN_DIR, keys, read, write } from './config.js'
import { argv } from './channel.js'
import { add, historyFile, readHistory, record as count } from './history.js'

const entry = process.argv[2], job = read(entry, null)
if (!job) process.exit(0)
const { target, words, ...info } = job
const file = path.join(RUN_DIR, `${path.basename(entry, '.json')}__away.json`)
const other = read(file, null)
if (other && other.pid !== process.pid) try { process.kill(other.pid, 0); process.exit(0) } catch {}
let record = { ...info, entry, pid: process.pid, connected: false }
const save = more => { record = { ...record, ...more }; write(file, record) }
save()

let child, sent, stopSent, shareSent, last = Date.now(), collected = job.collected ?? readHistory(historyFile(job.computer, job.model)).at(-1)?.t ?? 0, late = 0, mine, theirs = false
function done() {
  mine?.()
  for (const f of [entry, `${entry}.stop`, `${entry}.share`, file]) fs.rmSync(f, { force: true })
  process.exit(0)
}
function connect() {
  sent = stopSent = shareSent = undefined
  const [cmd, args] = argv(target, [...words, 'attend', job.id, ...(job.named ? [job.model] : [])], ['-L', `127.0.0.1:${job.port}:127.0.0.1:${job.port}`])
  child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  child.stdin.on('error', () => {})
  child.stdin.write(`history ${collected}\n`)
  const log = text => fs.appendFileSync(job.log, text, { mode: 0o600 })
  child.stderr.on('data', log)
  let rest = ''
  child.stdout.on('data', d => {
    const lines = (rest + d).split('\n'); rest = lines.pop()
    for (const l of lines) {
      if (l.startsWith('gateway: history ')) {          // counted there, also while this computer was closed
        const counts = JSON.parse(l.slice(17))
        theirs = true; mine?.(); mine = undefined
        if (!counts.length) continue
        add(job.computer, job.model, counts)
        collected = counts.at(-1).t; write(entry, { ...read(entry, job), collected })
        continue
      }
      log(`${l}\n`)
      const m = l.match(/^gateway: state (\{.*\})/)
      if (!m) continue
      const s = JSON.parse(m[1])
      if (s.phase === 'ended') return done()
      const until = s.left != null ? Date.now() + s.left * 1000 : job.named ? undefined : record.until
      const now = { phase: s.phase, url: s.url, until, ...(job.named ? { private: s.mode === '--tailnet', share: s.n, error: s.error, done: s.done } : {}) }
      if (s.n && s.n === read(`${entry}.share`, {}).n) fs.rmSync(`${entry}.share`, { force: true })
      save({ connected: true, ...now })
      write(entry, { ...job, ...now, collected })
      late = 0
    }
  })
  const again = () => {
    if (child === undefined) return
    child = undefined
    // well past its end and still out of reach: that computer has taken it down by itself. A few more tries, because this
    // one may just have woken up, and the history is still there
    if (record.until && Date.now() > record.until + 600000 && ++late > 20) return done()
    save({ connected: false })
    setTimeout(connect, 5000)
  }
  child.on('error', again); child.on('exit', again)
}
setInterval(() => {
  const now = Date.now(), slept = now - last > 20000
  last = now
  if (slept) return child?.kill('SIGKILL')          // the old connection is dead after sleep: do not wait for it to notice
  if (!child || !record.connected) return
  let all
  try { all = keys() } catch { return }
  if (all.id !== sent) { sent = all.id; child.stdin.write(`keys ${JSON.stringify(all)}\n`) }
  const share = read(`${entry}.share`, null)
  if (share && share.n !== shareSent) { shareSent = share.n; child.stdin.write(`share ${JSON.stringify(share)}\n`) }
  if (!stopSent && fs.existsSync(`${entry}.stop`)) { stopSent = true; child.stdin.write('stop\n') }
}, 500)
setInterval(() => child?.stdin.write('beat\n'), 5000)
// one started by an older version does not count by itself, so this computer does, while it can reach it
setInterval(() => { if (!theirs && !mine && record.connected) mine = count(job.computer, job.model, job.port) }, 20000)
connect()
