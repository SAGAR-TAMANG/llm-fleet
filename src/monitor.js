// `llm-fleet monitor`: one full screen that shows everything live. It only looks; it never starts or stops anything.
import { createElement as h, useEffect, useRef, useState } from 'react'
import { Box, Text, render, useApp, useInput, useStdout } from 'ink'
import { look } from './samples.js'
import { pretty } from './who.js'
import { ago, bar, clean, clock, gb, here, label, short, spark } from './text.js'

const line = (key, ...parts) => h(Text, { key, wrap: 'truncate-end' }, ...parts)
const dim = t => h(Text, { dimColor: true }, t)
const title = t => h(Text, { bold: true, color: 'cyan' }, t)
const hot = (part, t) => h(Text, { color: part >= .95 ? 'red' : part >= .8 ? 'yellow' : 'green' }, t)
const meter = (part, width) => hot(part, bar(part, width))
const pad = (s, n) => String(s).padEnd(n)
const fit = (s, n) => pad(s.length < n ? s : `${s.slice(0, n - 2)}…`, n)
const pct = n => n === undefined ? '  ? ' : `${String(Math.round(n)).padStart(3)}%`

/** Two lines for a model: what it does now, and how full it is. */
export function modelLines(m, { on, name, place, doing, wide, people }) {
  const speed = m.speed === undefined ? '' : m.busy ? `${m.speed.toFixed(m.speed < 10 ? 1 : 0)} tok/s` : m.lastSpeed ? `last ${Math.round(m.lastSpeed)} tok/s` : ''
  const color = !m.answering ? 'yellow' : 'green'
  const shared = m.shared ? `${m.shared.who === 'public' ? `public, ${people} key${people === 1 ? '' : 's'}` : 'shared with my devices'}${m.shared.until ? ` until ${clock(m.shared.until)}` : ''}` : 'not shared'
  return [
    line(`${m.id}a`, h(Text, { color: 'cyan' }, on ? '❯ ' : '  '), h(Text, { color }, m.busy ? '● ' : '○ '), h(Text, { bold: true }, pad(m.model, name)), pad(label(m.computer), place), h(Text, { color }, fit(clean(m.state), doing)), h(Text, { bold: !!m.busy }, pad(speed, 14)), wide ? h(Text, { color: 'cyan' }, spark(m.speeds, wide)) : ''),
    line(`${m.id}b`, '    ', ...(m.context ? m.used === undefined ? [dim(`${short(m.context)} context`)] : [meter(m.used / m.context, 10), ` ${short(m.used)} of ${short(m.context)} context`] : []),
      dim([m.context ? '' : undefined, m.written !== undefined && `${m.written.toLocaleString('en-US')} written`, m.from && (m.from === 'direct' ? 'from your own computer' : 'from the shared address'), m.waiting ? `${m.waiting} waiting` : '', shared, `up ${ago(m.since)}`].filter(x => x || x === '').join('   '))),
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
const KEYS = [['↑ ↓', 'choose a model'], ['tab', 'switch between requests and the log'], ['p', 'pause, to read or copy something'], ['?', 'these shortcuts'], ['q or esc', 'leave; everything keeps running']]

function Monitor({ cfg, tools }) {
  const { exit } = useApp(), { stdout } = useStdout()
  const [, draw] = useState(0), [chosen, choose] = useState(null), [pane, setPane] = useState('requests'), [paused, setPaused] = useState(false), [help, setHelp] = useState(false)
  const eyes = useRef(null), frozen = useRef(null)
  useEffect(() => {
    const again = () => draw(x => x + 1)
    eyes.current = look(cfg, tools, { changed: again })
    stdout.on('resize', again)
    return () => { eyes.current.close(); stdout.off('resize', again) }
  }, [])
  const now = eyes.current?.now || { models: [], computers: {}, requests: [] }
  const at = Math.max(0, now.models.findIndex(m => m.id === chosen)), model = now.models[at]
  useInput((input, key) => {
    if (key.ctrl && input === 'c') return exit()
    if (help) return setHelp(false)
    if (input === 'q' || key.escape) return exit()
    if (input === '?') setHelp(true)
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
  const doing = columns >= 110 ? 34 : 20, wide = Math.max(0, Math.min(40, columns - name - place - doing - 19)), width = Math.max(...Object.keys(now.computers).map(c => label(c).length), 6) + 2
  const computers = Object.entries(now.computers).flatMap(([n, c]) => computerLines(n, c, width))
  const fit = Math.max(1, Math.floor((rows - 6 - Math.min(computers.length, 8)) / 2)), from = Math.max(0, Math.min(at - fit + 1, now.models.length - fit))
  const models = now.models.slice(from, from + fit).flatMap(m => modelLines(m, { on: now.models.length > 1 && m === model, name, place, doing, wide: wide < 8 ? 0 : wide, people: now.people }))
  const room = rows - (models.length || 1) - computers.length - 6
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
    title('Computers'), ...computers,
    ...(room > 0 ? [h(Text, { key: 'pane' }, h(Text, { bold: pane === 'requests', color: pane === 'requests' ? 'cyan' : undefined, dimColor: pane !== 'requests' }, 'Requests'), dim('  |  '), h(Text, { bold: pane === 'log', color: pane === 'log' ? 'cyan' : undefined, dimColor: pane !== 'log' }, model ? `Log of ${model.model}` : 'Log')),
      ...(text.length ? text.slice(-room).map((l, i) => line(`t${i}`, `  ${l}`)) : [line('empty', dim(`  ${empty}`))])] : []),
    h(Box, { key: 'gap', flexGrow: 1 }),
    line('keys', dim([now.models.length > 1 && '↑↓ model', `tab ${pane === 'log' ? 'requests' : 'log'}`, `p ${paused ? 'go on' : 'pause'}`, '? shortcuts', 'q quit'].filter(Boolean).join('   '))))
}

/** Uses the terminal's second screen, so what was there before comes back afterwards. */
export async function watch(cfg, tools) {
  const back = () => process.stdout.write('\x1b[?1049l\x1b[?25h')
  process.stdout.write('\x1b[?1049h\x1b[H')
  process.once('exit', back)
  try { await render(h(Monitor, { cfg, tools }), { exitOnCtrlC: false }).waitUntilExit() }
  finally { process.off('exit', back); back() }
}
