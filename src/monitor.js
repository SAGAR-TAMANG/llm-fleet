// `llm-fleet monitor`: one full screen that shows everything live. It only looks; it never starts or stops anything.
import { spawn } from 'node:child_process'
import { createElement as h, useEffect, useRef, useState } from 'react'
import { Box, Text, render, useApp, useInput, useStdout } from 'ink'
import { look } from './samples.js'
import { historyFile, parts, readHistory } from './history.js'
import { reader } from './channel.js'
import { parts as request, pretty } from './who.js'
import { ago, bar, clean, clock, gb, here, label, short } from './text.js'

const line = (key, ...parts) => h(Text, { key, wrap: 'truncate-end' }, ...parts)
const dim = t => h(Text, { dimColor: true }, t)
const title = t => h(Text, { bold: true, color: 'cyan' }, t)
const hot = (part, t) => h(Text, { color: part >= .95 ? 'red' : part >= .8 ? 'yellow' : 'green' }, t)
const meter = (part, width) => hot(part, bar(part, width))
const pad = (s, n) => String(s).padEnd(n)
const fit = (s, n) => pad(s.length < n ? s : `${s.slice(0, n - 2)}…`, n)
const pct = n => n === undefined ? '  ? ' : `${String(Math.round(n)).padStart(3)}%`

// One look for each kind of time, the same in both charts. Idle is an empty slot; without colours it is an open box.
const plain = () => process.env.FORCE_COLOR === '0', SLOT = '#444444'
const TIME = { reading: ['yellow', '░'], writing: ['green', '█'], busy: ['cyan', '▓'], idle: [SLOT, '□'] }
const swatch = k => h(Text, { key: k, color: TIME[k][0] }, plain() ? TIME[k][1] : '█')
/** Draws cells of [text, colour, background], neighbours with the same colours together. */
const cells = (key, list) => {
  const runs = []
  for (const [t, color, backgroundColor] of list) { const r = runs.at(-1); if (r && r.color === color && r.backgroundColor === backgroundColor) r.t += t; else runs.push({ t, color, backgroundColor }) }
  return line(key, '  ', ...runs.map(({ t, ...c }, i) => h(Text, { key: i, ...c }, t)))
}
/** The last minute, one cell a second. While it writes, a taller cell is faster. */
export function minute(m, width, name) {
  const s = m.seconds.slice(-Math.min(60, width)), known = s.filter(x => x.work), top = Math.max(1, ...s.map(x => x.speed)), fast = s.filter(x => x.work === 'writing' && x.speed)
  const share = k => Math.round(100 * known.filter(x => x.work === k).length / (known.length || 1)), some = ['reading', 'writing', 'busy', 'idle'].filter(k => k !== 'busy' || share(k))
  return [
    line('minute', h(Text, { bold: true, color: 'cyan' }, `Last ${width < 60 ? `${width} seconds` : 'minute'}${name ? ` of ${name}` : ''}`), ...(known.length ? some.flatMap(k => ['   ', swatch(k), ` ${k} ${share(k)}%`]) : [dim('   this engine does not say what it is doing')]),
      fast.length ? dim(`   writes ${Math.round(fast.reduce((a, x) => a + x.speed, 0) / fast.length)} tok/s`) : ''),
    cells('strip', [[' '.repeat(Math.min(60, width) - s.length)], ...s.map(({ work, speed }) => !work ? [' '] : plain() ? [work === 'writing' ? level(speed / top) : TIME[work][1]]
      : work === 'writing' ? [level(speed / top), 'green', SLOT] : ['█', TIME[work][0]])]),
  ]
}
const level = part => '▁▂▃▄▅▆▇█'[Math.min(7, Math.floor(part * 7.99))]
const long = s => s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.floor(s % 3600 / 60)} min` : s >= 60 ? `${Math.floor(s / 60)} min` : `${Math.round(s)} s`
/** The last 24 hours: each column is filled from below with writing, then reading; the rest is idle. */
export function day(lines, { width, height, now = Date.now() }) {
  const n = width >= 100 ? 96 : width >= 52 ? 48 : 24, { start, size, parts: all, sum } = parts(lines, n, now), total = sum.reading + sum.writing + sum.busy + sum.idle
  const rows = Array.from({ length: height }, (_, i) => cells(`d${i}`, all.map(p => {
    if (!p) return [' ']
    const t = p.reading + p.writing + p.busy + p.idle, low = (height - 1 - i) * 8
    // at least one step, so that a short answer is not lost
    const up = x => x ? Math.max(1, Math.round(x / t * height * 8)) : 0, ends = []
    let sumUp = 0
    for (const k of ['writing', 'busy', 'reading']) if (p[k]) ends.push([k, sumUp = Math.min(height * 8, sumUp + up(p[k]))])
    ends.push(['idle', height * 8])
    const at = x => ends.find(([, end]) => x < end)?.[0] || 'idle', first = at(low), end = ends.find(([k]) => k === first)[1] - low
    if (plain()) return [TIME[at(low + 3)][1]]
    return end >= 8 ? ['█', TIME[first][0]] : ['▁▂▃▄▅▆▇'[end - 1], TIME[first][0], TIME[at(low + end)][0]]
  })))
  const times = n / 4 > clock(start).length ? 4 : 2          // fewer in a narrow window, so that they do not touch
  const marks = Array.from({ length: times }, (_, i) => clock(start + i * 864e5 / times).padEnd(n / times)).join('').slice(0, n - 4) + ' now'
  return [
    line('legend', ...['reading', 'writing', ...(sum.busy ? ['busy'] : []), 'idle'].flatMap(k => ['  ', swatch(k), ` ${k} ${long(sum[k])}`]), dim(`   ${Math.round(100 * (total - sum.idle) / (total || 1))}% busy`)),
    line('gap1', ' '), ...rows, line('marks', dim(`  ${marks}`)), line('gap2', ' '),
    line('note', dim(`  Each column is ${size / 6e4 >= 60 ? 'one hour' : `${size / 6e4} minutes`}. Blank means not recorded: not running, or this computer was asleep.`)),
  ]
}
/** Who used the shared model in the last 24 hours, most first. */
export function people(lines, now = Date.now()) {
  const from = new Date(now - 864e5).toLocaleString('sv'), count = {}
  for (const l of lines) { const r = request(l); if (r.time >= from && r.key && /^\/v1\/(chat|messages$|completions)/.test(r.path)) count[r.key] = (count[r.key] || 0) + 1 }
  return Object.entries(count).sort((a, b) => b[1] - a[1])
}
/** Reads a computer's access log once. */
function requests(computer, file, done) {
  const [cmd, args] = reader(computer, file, 10000), p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
  let out = ''
  p.stdin.on('error', () => {}); p.stdout.setEncoding('utf8'); p.stdout.on('data', d => { out += d })
  p.on('error', () => done(null)); p.on('close', code => done(code === 0 ? out.split(/\r?\n/).filter(Boolean) : null))
  p.stdin.end('more\n')
  return () => p.kill()
}

/** Two lines for a model: what it does now, and how full it is. */
export function modelLines(m, { on, name, place, doing, people }) {
  const speed = m.speed === undefined ? '' : m.busy ? `${m.speed.toFixed(m.speed < 10 ? 1 : 0)} tok/s` : m.lastSpeed ? `last ${Math.round(m.lastSpeed)} tok/s` : ''
  const r = m.reading, state = r && doing >= 34 ? `reading ${short(r.read)} of ${short(r.total)}${r.left === undefined ? '' : `, ${r.left} s left`}` : m.state
  const again = m.reused === 0 && m.used > 4000          // everything is read from the start, which makes each step slow
  const color = !m.answering ? 'yellow' : 'green'
  const shared = m.shared ? `${m.shared.who === 'public' ? `public, ${people} key${people === 1 ? '' : 's'}` : 'shared with my devices'}${m.shared.until ? ` until ${clock(m.shared.until)}` : ''}` : 'not shared'
  return [
    line(`${m.id}a`, h(Text, { color: 'cyan' }, on ? '❯ ' : '  '), h(Text, { color }, m.busy ? '● ' : '○ '), h(Text, { bold: true }, pad(m.model, name)), pad(label(m.computer), place), h(Text, { color }, fit(clean(state), doing)), h(Text, { bold: !!m.busy }, speed)),
    line(`${m.id}b`, '    ', ...(m.context ? m.used === undefined ? [dim(`${short(m.context)} context`)] : [meter(m.used / m.context, 10), ` ${short(m.used)} of ${short(m.context)} context`] : []),
      ...(again ? ['   ', h(Text, { key: 'again', color: 'yellow' }, 'nothing reused')] : []),
      dim([m.context || again ? '' : undefined, m.reused ? `${short(m.reused)} reused` : undefined, m.written !== undefined && `${m.written.toLocaleString('en-US')} written`, m.from && (m.from === 'direct' ? 'from your own computer' : 'from the shared address'), m.waiting ? `${m.waiting} waiting` : undefined, shared, `up ${ago(m.since)}`].filter(x => x || x === '').join('   '))),
  ]
}
/** One line for a computer, and one more for each graphics card that says something. */
export function computerLines(name, c, width) {
  const known = c.online !== undefined
  const head = [h(Text, { color: !known ? undefined : c.online ? 'green' : 'red' }, c.online ? '  ● ' : '  ○ '), h(Text, { bold: true }, pad(label(name), width))]
  if (!known) return [line(name, ...head, dim('connecting'))]
  if (!c.online) return [line(name, ...head, h(Text, { color: 'red' }, c.why || 'not reachable'))]
  if (c.url) return [line(name, ...head, `shared with you, answering with ${clean(c.model)}`)]
  return [
    line(name, ...head, `CPU ${pct(c.cpu)}   `, ...(c.memory ? ['memory ', meter(c.memory.used / c.memory.total, 10), ` ${gb(c.memory.used)} of ${gb(c.memory.total)} GB`] : [])),
    ...c.gpus.map((g, i) => line(`${name}${i}`, ' '.repeat(4 + width), `GPU ${pct(g.busy)}   `, ...(g.total ? ['memory ', meter(g.used / g.total, 10), ` ${gb(g.used)} of ${gb(g.total)} GB`] : []),
      dim(['', g.degrees !== undefined && `${g.degrees}°C`, g.watts !== undefined && `${Math.round(g.watts)} W`, clean(g.name)].filter(x => x !== false).join('   ')))),
  ]
}
const KEYS = [['↑ ↓', 'choose a model'], ['tab', 'switch between requests and the log'], ['h', 'the last 24 hours'], ['p', 'pause, to read or copy something'], ['?', 'these shortcuts'], ['q or esc', 'leave; everything keeps running']]

function Monitor({ cfg, tools }) {
  const { exit } = useApp(), { stdout } = useStdout()
  const [, draw] = useState(0), [chosen, choose] = useState(null), [pane, setPane] = useState('requests'), [paused, setPaused] = useState(false), [help, setHelp] = useState(false), [past, setPast] = useState(false), [asked, setAsked] = useState(null)
  const eyes = useRef(null), frozen = useRef(null)
  useEffect(() => {
    const again = () => draw(x => x + 1)
    eyes.current = look(cfg, tools, { changed: again })
    stdout.on('resize', again)
    return () => { eyes.current.close(); stdout.off('resize', again) }
  }, [])
  const now = eyes.current?.now || { models: [], computers: {}, requests: [] }
  const at = Math.max(0, now.models.findIndex(m => m.id === chosen)), model = now.models[at]
  // the list of requests is on the computer that shares, so it is asked once each time this view opens
  const spot = past && model ? model.computer : undefined
  useEffect(() => {
    if (!spot || !cfg.computers[spot] || cfg.computers[spot].url) return
    let open = true
    setAsked(null)
    const end = requests(cfg.computers[spot], tools.accessLog(spot), list => { if (open) setAsked(list || []) })
    return () => { open = false; end() }
  }, [spot])
  useInput((input, key) => {
    if (key.ctrl && input === 'c') return exit()
    if (help) return setHelp(false)
    if (past && (input === 'q' || key.escape || input === 'h')) return setPast(false)
    if (input === 'q' || key.escape) return exit()
    if (input === 'h') setPast(true)
    else if (input === '?') setHelp(true)
    else if (key.tab) setPane(pane === 'log' ? 'requests' : 'log')
    else if (input === 'p' || input === ' ') { frozen.current = null; eyes.current.pause(!paused); setPaused(!paused) }
    else if ((key.upArrow || key.downArrow || input === 'k' || input === 'j') && now.models.length) {
      const n = now.models.length
      choose(now.models[(at + (key.upArrow || input === 'k' ? n - 1 : 1)) % n].id)
    }
  })
  const rows = (stdout.rows || 24) - 1, columns = stdout.columns || 80          // a frame as high as the window would make it jump
  const frame = (...body) => h(Box, { flexDirection: 'column', height: rows, overflow: 'hidden' }, ...body)
  if (help) return frame(title('Shortcuts'), ...KEYS.map(([k, t]) => line(k, `  ${pad(k, 11)}${t}`)), dim(' '), dim('Speed is in tokens per second. "last" is the speed of the last answer.'), dim('Press any key to go back.'))

  const name = Math.max(6, ...now.models.map(m => m.model.length)) + 2, place = Math.max(6, ...now.models.map(m => label(m.computer).length)) + 2
  const doing = columns >= name + place + 54 ? 34 : 20, width = Math.max(...Object.keys(now.computers).map(c => label(c).length), 6) + 2
  const computers = Object.entries(now.computers).flatMap(([n, c]) => computerLines(n, c, width))
  if (past) {
    const lines = model ? readHistory(historyFile(model.computer, model.model), Date.now() - 864e5) : [], who = people(asked || [])
    return frame(
      line('top', h(Text, { bold: true }, 'Last 24 hours'), model ? `   ${model.model} on ${label(model.computer)}` : '', dim(`   ${clock(Date.now())}`)), dim(' '),
      ...(!model ? [line('none', 'Nothing is running.')] : lines.length ? day(lines, { width: columns - 4, height: Math.max(2, Math.min(8, rows - 11)) })
        : [line('none', '  Nothing is recorded yet.'), line('why', dim(`  It starts about a minute after ${model.model} is started with this version of llm-fleet.`))]),
      dim(' '), ...(model ? [title(`Shared requests on ${label(model.computer)}`), line('who', asked ? who.length ? `  ${who.map(([n, c]) => `${n} ${c.toLocaleString('en-US')}`).join('   ')}` : dim('  None') : dim('  Looking'))] : []),
      h(Box, { key: 'gap', flexGrow: 1 }), line('keys', dim([now.models.length > 1 && '↑↓ model', 'h back'].filter(Boolean).join('   '))))
  }
  const fit = Math.max(1, Math.floor((rows - 8 - Math.min(computers.length, 8)) / 2)), from = Math.max(0, Math.min(at - fit + 1, now.models.length - fit))
  const models = now.models.slice(from, from + fit).flatMap(m => modelLines(m, { on: now.models.length > 1 && m === model, name, place, doing, people: now.people }))
  const strip = model && rows >= 16 ? minute(model, Math.min(60, columns - 4), now.models.length > 1 && model.model) : []
  const room = rows - (models.length || 1) - computers.length - strip.length - 6
  let text = []
  const today = `${new Date().toLocaleDateString('sv')} `
  if (room > 0) {
    if (pane === 'log') text = model ? paused && frozen.current || clean(tools.tail(tools.logFile(model.computer, model.model), 200)).split('\n').filter(l => l.trim()) : []
    else text = now.requests.map(r => pretty(r.line).replace(today, ''))
    if (pane === 'log' && paused) frozen.current ||= text
  }
  const empty = pane === 'log' ? 'There is no log yet.' : now.models.some(m => m.shared) ? 'Nobody has used it yet.' : 'Requests are listed while a model is shared.'
  return frame(
    line('top', h(Text, { bold: true }, 'llm-fleet monitor'), dim(`   ${clock(Date.now())}`), paused ? h(Text, { color: 'yellow', bold: true }, '   PAUSED') : ''),
    title('Models'), ...(models.length ? models : [line('none', !now.looked ? dim('  Looking') : `  Nothing is running on ${Object.keys(now.computers).length > 1 ? 'your computers' : here}. Start one with: llm-fleet start MODEL`)]),
    ...strip, title('Computers'), ...computers,
    ...(room > 0 ? [h(Text, { key: 'pane' }, h(Text, { bold: pane === 'requests', color: pane === 'requests' ? 'cyan' : undefined, dimColor: pane !== 'requests' }, 'Requests'), dim('  |  '), h(Text, { bold: pane === 'log', color: pane === 'log' ? 'cyan' : undefined, dimColor: pane !== 'log' }, model ? `Log of ${model.model}` : 'Log')),
      ...(text.length ? text.slice(-room).map((l, i) => line(`t${i}`, `  ${l}`)) : [line('empty', dim(`  ${empty}`))])] : []),
    h(Box, { key: 'gap', flexGrow: 1 }),
    line('keys', dim([now.models.length > 1 && '↑↓ model', `tab ${pane === 'log' ? 'requests' : 'log'}`, `p ${paused ? 'go on' : 'pause'}`, 'h 24 hours', '? shortcuts', 'q quit'].filter(Boolean).join('   '))))
}

/** Uses the terminal's second screen, so what was there before comes back afterwards. */
export async function watch(cfg, tools) {
  const back = () => process.stdout.write('\x1b[?1049l\x1b[?25h')
  process.stdout.write('\x1b[?1049h\x1b[H')
  process.once('exit', back)
  try { await render(h(Monitor, { cfg, tools }), { exitOnCtrlC: false }).waitUntilExit() }
  finally { process.off('exit', back); back() }
}
