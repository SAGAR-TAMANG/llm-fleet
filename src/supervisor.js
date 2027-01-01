// Background process behind `start` and `share`: keeps one server (or key checker) running and ends it cleanly.
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { RUN_DIR, write } from './config.js'
import { openServer } from './channel.js'

const job = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
fs.rmSync(process.argv[2])
const log = fs.openSync(job.log, 'a')
const child = job.kind === 'server'
  ? openServer(job.target, job.spec, job.port, log)
  : spawn(job.argv[0], job.argv[1], { stdio: ['pipe', log, log], detached: true })
child.stdin.on('error', () => {})

const file = path.join(RUN_DIR, `${job.computer}__${job.kind === 'server' ? job.model : 'share'}.json`)
const { target, spec, argv, ...info } = job
write(file, { ...info, pid: process.pid, started: Date.now() })

const beat = setInterval(() => child.stdin.write('beat\n'), 5000)
child.stdin.write('beat\n')
// sharing from a laptop would otherwise end when it goes to sleep
if (job.kind === 'share' && process.platform === 'darwin') spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }).on('error', () => {})

let stopping = false
function stop() {
  if (stopping) return
  stopping = true
  clearInterval(beat)
  child.stdin.end('stop\n')
  setTimeout(() => { fs.writeSync(log, 'LLM_NO_ANSWER\n'); child.kill('SIGTERM') }, 25000)
  setTimeout(() => child.kill('SIGKILL'), 30000)
}
for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, stop)
function gone() { fs.rmSync(file, { force: true }); process.exit(0) }
child.on('exit', gone)
child.on('error', e => { fs.writeSync(log, `${e.message}\n`); gone() })
