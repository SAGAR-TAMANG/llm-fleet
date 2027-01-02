// Looks for a newer release at most once a day, and installs it when asked. It never installs anything by itself.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { DATA_DIR, fail, write } from './config.js'
import { program } from './channel.js'

const ROOT = fs.realpathSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..'))
const REPO = 'SAGAR-TAMANG/llm-fleet', NOTE = path.join(DATA_DIR, 'update.json'), DAY = 864e5
const LATEST = process.env.LLM_FLEET_RELEASES || 'https://registry.npmjs.org/llm-fleet/latest'
export const version = () => JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version
const parts = v => v.split('.').map(Number)
export function newer(a, b) {
  const x = parts(a), y = parts(b), i = x.findIndex((n, i) => n !== y[i])
  return i >= 0 && x[i] > y[i]
}
/** The newest version on npm. Nothing is sent but the question. */
async function latest(wait) {
  const r = await fetch(LATEST, { signal: AbortSignal.timeout(wait) }), v = (await r.json().catch(() => ({}))).version
  if (!r.ok || !/^\d+\.\d+\.\d+$/.test(v)) throw new Error(`no version found (answer ${r.status})`)
  write(NOTE, { checked: Date.now(), latest: v })
  return v
}
const off = cfg => cfg.updates === false || process.env.NO_UPDATE_NOTIFIER || process.env.CI
const noted = () => { try { return JSON.parse(fs.readFileSync(NOTE, 'utf8')) } catch { return {} } }
/** A newer version that is already known, or undefined. Reads one small file, so it costs no time. */
export function known(cfg) {
  const v = noted().latest
  return !off(cfg) && /^\d+\.\d+\.\d+$/.test(v) && newer(v, version()) ? v : undefined
}
/** Asks npm if the last time was over a day ago. Being offline is no problem. */
export async function look(cfg) {
  const last = noted().checked
  if (off(cfg) || (last <= Date.now() && Date.now() - last < DAY)) return
  try { await latest(3000) } catch { try { write(NOTE, { ...noted(), checked: Date.now() }) } catch {} }
}
/** The npm folder this very copy is in, since a computer can have several. */
export function prefix(root = ROOT) {
  if (process.platform !== 'win32') return root.match(/^(.+)\/lib\/node_modules\/llm-fleet$/)?.[1]
  const top = root.match(/^(.+)\\node_modules\\llm-fleet$/)?.[1]
  return top && fs.existsSync(path.join(top, 'llm-fleet.cmd')) ? top : undefined          // no lib folder there, so look for the command itself
}
export async function update(checkOnly) {
  const have = version(), v = await latest(10000).catch(e => fail(`Could not ask npm for the newest version: ${e.message}.`))
  if (!newer(v, have)) return console.log(`You have the newest version, ${have}.`)
  if (checkOnly) return console.log(`${v} is available; you have ${have}. Install it with: llm-fleet update\nWhat changed: https://github.com/${REPO}/releases/tag/v${v}`)
  if (fs.existsSync(path.join(ROOT, '.git'))) fail(`${v} is available. This copy is a git checkout, so update it with: git -C "${ROOT}" pull`)
  const where = prefix(), from = `llm-fleet@${v}`
  if (!where) fail(`${v} is available, but this copy was not installed with "npm install -g" (it is in ${ROOT}). Install it the way you did before, from ${from}`)
  console.log(`Updating ${have} to ${v}...`)
  const [npm, args, how] = program('npm', ['install', '-g', '--no-fund', '--no-audit', '--prefix', where, from])
  const r = spawnSync(npm, args, { ...how, windowsHide: true, cwd: os.homedir(), stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 300000 })
  const now = (() => { try { return version() } catch { return undefined } })()
  if (r.status !== 0 || now !== v) fail(`The update did not work, ${now ? `so you still have ${now}` : 'and this copy is damaged'}. What npm said:\n${(r.error?.message || r.stderr || r.stdout || '').trim().split('\n').slice(-12).join('\n')}\nBy hand: npm install -g --prefix "${where}" ${from}`)
  console.log(`Updated to ${v}. Models that are running were not touched.\nWhat changed: https://github.com/${REPO}/releases/tag/v${v}`)
}
