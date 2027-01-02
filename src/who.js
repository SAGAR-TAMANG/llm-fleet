// `llm-fleet who`: shows the key checker's access log, which stays on the computer that shares.
// One connection serves --follow: a line sent there asks for what is new, so the reader ends with the connection.
import { spawn } from 'node:child_process'
import { fail } from './config.js'
import { reader } from './channel.js'

const LINE = /^(\S+ \S+) (\S+) (\S+) (['"])(.*)\4 (\S+) ([\d.]+s)$/
const WHAT = { '/v1/models': 'model list', '/v1/chat/completions': 'chat', '/v1/messages': 'chat', '/v1/completions': 'completion', '/v1/messages/count_tokens': 'token count' }
const RESULT = { 200: 'ok', 401: 'refused: missing or wrong key', 404: 'refused: not available', 429: 'refused: too many waiting', 502: 'the model did not answer', 503: 'the model was not running', 'client-left': 'left before the end' }

/** The same line for scripts. */
export function parts(line) {
  const m = line.match(LINE)
  return m ? { time: m[1], key: m[2] === '-' ? null : m[2], method: m[3], path: m[5], status: m[6], seconds: parseFloat(m[7]) } : { line }
}
/** One log line for people. Strangers choose the path and method, so nothing in them may control the terminal. */
export function pretty(line) {
  const clean = line.replace(/[\u0000-\u001f\u007f-\u009f]/g, '?'), m = clean.match(LINE)
  if (!m) return clean
  const [, time, name, method, , path, status, took] = m
  return `${time}  ${(name === '-' ? '(no valid key)' : name).padEnd(14)}  ${(WHAT[path] || `${method} ${path}`).padEnd(16)}  ${(RESULT[status] || `error ${status}`).padEnd(5)}  ${took}`
}

export async function who(name, computer, file, { follow, lines = 20, json }) {
  const [cmd, args] = reader(computer, file, lines)
  const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  let rest = '', err = '', any = false, timer
  child.stdin.on('error', () => {})
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8')
  child.stderr.on('data', d => { err += d })
  child.stdout.on('data', d => {
    const lines = (rest + d).split('\n'); rest = lines.pop()
    for (const l of lines) if (l.trim()) { any = true; console.log(json ? JSON.stringify(parts(l.replace(/\r$/, ''))) : pretty(l.replace(/\r$/, ''))) }
  })
  const ended = new Promise(ok => { child.on('error', e => { err += e.message; ok(1) }); child.on('close', ok) })
  child.stdin.write('more\n')
  if (follow) timer = setInterval(() => child.stdin.write('more\n'), 1000)
  else child.stdin.end()
  const code = await ended
  clearInterval(timer)
  if (code !== 0 || follow) fail(`${any ? 'Lost the connection to' : 'Could not read the list on'} ${name}${err.trim() ? `: ${err.trim()}` : '.'}`)
  if (!any && !json) console.log(`Nobody has used a shared model on ${name} yet.`)
}
