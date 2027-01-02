// Background process behind `start` and `share`: keeps one server (or key checker) running and ends it cleanly.
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { RUN_DIR, keys, write } from './config.js'
import { openServer } from './channel.js'
import { record } from './history.js'

const job = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
fs.rmSync(process.argv[2])
const log = fs.openSync(job.log, 'a')
const child = job.kind === 'server'
  ? openServer(job.target, job.spec, job.port, log)
  : spawn(job.argv[0], job.argv[1], { stdio: ['pipe', log, log], detached: process.platform !== 'win32', windowsHide: true })
child.stdin.on('error', () => {})

const file = path.join(RUN_DIR, `${job.computer}__${job.kind === 'server' ? job.model : 'share'}.json`)
const { target, spec, argv, ...info } = job
fs.rmSync(`${file}.stop`, { force: true })
write(file, { ...info, pid: process.pid, started: Date.now() })

const beat = setInterval(() => child.stdin.write('beat\n'), 5000)
child.stdin.write('beat\n')
// The key checker gets the key list from here, again after every change, so a removed key stops working everywhere.
let sent
function sendKeys() {
  let all
  try { all = keys() } catch { return }         // not readable right now: try again at the next check
  if (all.id !== sent) { sent = all.id; child.stdin.write(`keys ${JSON.stringify(all)}\n`) }
}
const watch = job.kind === 'share' ? setInterval(sendKeys, 500) : undefined
if (watch) sendKeys()
// sharing from a laptop would otherwise end when it goes to sleep
if (job.kind === 'share' && process.platform === 'darwin') spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }).on('error', () => {})

const recording = job.kind === 'server' ? record(job.computer, job.model, job.port) : () => {}          // for the 24 hours in the monitor

let stopping = false
function stop() {
  if (stopping) return
  stopping = true
  clearInterval(beat); clearInterval(watch); recording()
  child.stdin.end('stop\n')
  setTimeout(() => { fs.writeSync(log, 'LLM_NO_ANSWER\n'); child.kill('SIGTERM') }, 25000)
  setTimeout(() => child.kill('SIGKILL'), 30000)
}
for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, stop)
if (process.platform === 'win32') setInterval(() => { if (fs.existsSync(`${file}.stop`)) stop() }, 200)          // see askToEnd in config.js
function gone() { for (const f of [file, `${file}.stop`]) fs.rmSync(f, { force: true }); process.exit(0) }
child.on('exit', gone)
child.on('error', e => { fs.writeSync(log, `${e.message}\n`); gone() })
