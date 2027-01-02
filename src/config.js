// Settings (computers and models), saved keys, and the list of what is running.
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const base = process.env.LLM_FLEET_HOME
export const CONFIG_DIR = base || path.join(os.homedir(), '.config', 'llm-fleet')
export const DATA_DIR = base || path.join(os.homedir(), '.local', 'share', 'llm-fleet')
export const CONFIG = path.join(CONFIG_DIR, 'config.json')
const SECRETS = path.join(CONFIG_DIR, 'secrets.json')
const KEYS = path.join(CONFIG_DIR, 'keys.json')
export const RUN_DIR = path.join(DATA_DIR, 'run')
// shares that another computer runs by itself; kept until they end, also when this computer restarts
export const AWAY_DIR = path.join(DATA_DIR, 'away')

export function fail(msg) { const e = new Error(msg); e.expected = true; throw e }
export const NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/i
// flags the program uses itself, so no computer or setting may take these names
export const RESERVED = ['on', 'private', 'replace', 'alongside', 'help', 'version', 'ssh', 'url', 'key', 'command', 'path', 'context', 'port', 'bin', 'background', 'stop', 'cwd', 'dir', 'python', 'set', 'follow', 'for', 'lines', 'json', 'check', 'helpers', 'no-color']

/** Windows refuses to replace or open a file in the moment another program has it open, so this tries again for a second. */
function patient(work) {
  for (let i = 0; ; i++) try { return work() } catch (e) {
    if (process.platform !== 'win32' || i >= 50 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
  }
}
export function read(file, fallback) {
  let text
  try { text = patient(() => fs.readFileSync(file, 'utf8')) } catch (e) { if (e.code === 'ENOENT') return fallback; throw e }
  try { return JSON.parse(text) } catch (e) { fail(`${file} is not valid JSON: ${e.message}`) }
}
export function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
  patient(() => fs.renameSync(file + '.tmp', file))
}
export function load() {
  const c = read(CONFIG, {})
  c.default ||= 'local'
  c.computers ||= {}
  c.computers.local ||= {}
  c.models ||= {}
  return c
}
export const save = c => write(CONFIG, c)
export const secrets = () => read(SECRETS, {})
export const saveSecrets = s => write(SECRETS, s)
/** Who may use your shared models: one list for all your computers. `id` is new after every change. */
export const keys = () => read(KEYS, { id: 'none', keys: {} })
export const saveKeys = k => { const all = { id: crypto.randomUUID(), keys: k }; write(KEYS, all); return all }

const alive = pid => { try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' } }
/** Asks a supervisor to end. Windows has no polite signal, only an end without clean-up, so there a file says it. */
export function askToEnd(r) {
  if (process.platform === 'win32') return fs.writeFileSync(`${r.file}.stop`, '')
  try { process.kill(r.pid, 'SIGTERM') } catch {}
}
/** Can others use it right now? */
export const shared = r => r.kind === 'share' || (r.kind === 'away' && !!r.url)
/** Everything started by this program that is still running. */
export function running() {
  let files = []
  try { files = fs.readdirSync(RUN_DIR).filter(f => f.endsWith('.json')) } catch { return [] }
  const out = []
  for (const f of files) {
    const file = path.join(RUN_DIR, f)
    const r = read(file, null)
    if (r && alive(r.pid)) out.push({ ...r, file })
    else for (const old of [file, `${file}.stop`]) fs.rmSync(old, { force: true })
  }
  return out
}
