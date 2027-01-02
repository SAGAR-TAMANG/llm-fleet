// The screen behind plain `llm-fleet`. It shows what is running, and starts, shares and stops by running the same commands you can type.
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createElement as h, useEffect, useRef, useState } from 'react'
import { Box, Text, render, useApp, useInput, useStdout } from 'ink'
import { keys, running, secrets } from './config.js'
import { HEIGHT, Logo } from './logo.js'
import { ago, clean, clock, here, label, short } from './text.js'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'llm-fleet.js')

/** One line per model, and one per shared address of someone else. */
export function rows(cfg, runs) {
  const live = runs.filter(r => r.kind !== 'share'), out = []
  for (const model of new Set([...Object.keys(cfg.models), ...live.map(r => r.model)])) {
    const on = cfg.models[model]?.on || {}, mine = live.filter(r => r.model === model)
    const places = [...new Set([...Object.keys(on), ...mine.map(r => r.computer)])]
    if (!places.length) continue
    out.push({ id: `model ${model}`, model, places, first: mine[0]?.computer ?? (places.includes(cfg.default) ? cfg.default : places[0]),
      at: Object.fromEntries(places.map(c => [c, { port: on[c]?.port, run: mine.find(r => r.computer === c), share: runs.find(r => r.kind === 'share' && r.computer === c && r.model === model) }])) })
  }
  for (const [name, c] of Object.entries(cfg.computers)) if (c.url) out.push({ id: `address ${name}`, remote: name, url: c.url, places: [name], first: name, at: {} })
  return out
}
/** What has to stop before this model can start there. */
export const inTheWay = (runs, computer, port) => runs.filter(r => r.kind !== 'share' && (r.computer === computer || r.port === port))

const KEYS = [['↑ ↓', 'choose a model'], ['← →', 'choose the computer, if it is on several'], ['enter', 'start or stop it'], ['s', 'share it, or take it offline'], ['c', 'open Claude Code with it'],
  ['l', 'its log'], ['m', 'the live monitor'], ['u', 'install a new version, when there is one'], ['q or esc', 'leave; everything keeps running']]
const WINDOWS = process.platform === 'win32'          // there a signal ends a program without clean-up, so a message asks it to cancel
function Screen({ cfg, tools, leave }) {
  const { exit } = useApp(), { stdout } = useStdout()
  const [, tick] = useState(0), [at, setAt] = useState(() => Math.max(0, rows(cfg, running()).findIndex(r => r.places.some(c => r.at[c]?.run)))), [place, setPlace] = useState({}), [panel, setPanel] = useState(null)
  const [busy, setBusy] = useState(null), [note, setNote] = useState(null), [log, setLog] = useState(false), [help, setHelp] = useState(false), [away, setAway] = useState(false), [still, setStill] = useState(!leave.first)
  const facts = useRef({}), child = useRef(null)

  const runs = running(), list = rows(cfg, runs), row = list[Math.min(at, list.length - 1)]
  const where = r => place[r.id] && r.places.includes(place[r.id]) ? place[r.id] : r.first
  const spot = row.remote ? {} : row.at[where(row)], { run, share } = spot

  useEffect(() => {
    let stop = false, n = 0
    const look = async () => {
      for (const r of running().filter(r => r.kind !== 'share')) tools.info(`http://127.0.0.1:${r.port}`).then(i => { facts.current[r.pid] = i }, () => { facts.current[r.pid] = null })
      if (n++ % 10 === 0) for (const [name, c] of Object.entries(cfg.computers)) if (c.url) tools.info(c.url, secrets()[name]).then(i => { facts.current[name] = i }, e => { facts.current[name] = { error: e.status === 401 ? 'key refused' : 'not reachable' } })
      if (!stop) tick(x => x + 1)
    }
    look(); const t = setInterval(look, 1000)
    return () => { stop = true; clearInterval(t) }
  }, [])

  useEffect(() => { if (away) exit() }, [away])          // first drawn empty, so that no old copy stays above the next one

  const act = (what, args) => {
    setPanel(null); setNote(null); setBusy({ what, since: Date.now(), out: '' })
    const p = spawn(process.execPath, [BIN, ...args], { stdio: ['ignore', 'pipe', 'pipe', ...(WINDOWS ? ['ipc'] : [])], windowsHide: true })
    child.current = p
    let out = ''
    const more = d => { out += d; setBusy(b => b && { ...b, out: clean(out).trim() }) }
    p.stdout.on('data', more); p.stderr.on('data', more)
    p.on('error', e => { out += e.message })
    p.on('close', (code, signal) => { child.current = null; setBusy(null); setNote({ bad: code !== 0, text: (signal && !/Cancelled/.test(out) ? 'Cancelled.' : clean(out).trim()) || (code ? 'That did not work.' : 'Done.') }) })
  }
  const offline = async () => {
    setPanel(null); setNote(null); setBusy({ what: `Taking ${row.model} offline`, since: Date.now(), out: '', fixed: true })
    try { await tools.end(share, true); setNote({ text: `${row.model} is offline. It still runs on ${label(where(row))}.` }) }
    catch (e) { setNote({ bad: true, text: e.message }) }
    setBusy(null)
  }
  const choose = (title, options) => setPanel({ title, options: [...options, ['Cancel', () => setPanel(null)]], at: 0 })
  const words = [row.model, '--on', where(row)]
  const power = () => {
    if (row.remote) return
    const c = label(where(row))
    if (run) return choose(`Stop ${row.model} on ${c}?${share || run.kind === 'away' ? ' It also goes offline for everyone using it.' : ''}`, [[`Stop ${row.model}`, () => act(`Stopping ${row.model}`, ['stop', ...words])]])
    const others = inTheWay(runs, where(row), spot.port), go = () => act(`Starting ${row.model} on ${c}`, ['start', ...words, ...(others.length ? ['--replace'] : [])])
    if (!others.length) return go()
    choose(`${others.map(r => `${r.model} is running on ${label(r.computer)}`).join(', ')} and has to stop first.`, [[`Stop it and start ${row.model}`, go]])
  }
  const sharing = () => {
    if (row.remote) return
    if (run?.kind === 'away') return setNote({ text: `${label(where(row))} shares ${row.model} by itself. Stop it with Enter.` })
    if (share) return choose(`Take ${row.model} offline? It keeps running here for you.`, [['Take it offline', offline]])
    const others = run ? [] : inTheWay(runs, where(row), spot.port)
    const go = extra => () => act(`Sharing ${row.model}`, ['share', ...words, ...extra, ...(others.length ? ['--replace'] : [])])
    choose(`Who should be able to use ${row.model} on ${label(where(row))}?${others.length ? ` This stops ${others.map(r => r.model).join(', ')}.` : ''}`,
      [['Only my own Tailscale devices, with a key', go(['--private'])], ['Anyone on the internet who has a key', go([])]])
  }
  const open = () => {
    if (!row.remote && !run) return setNote({ text: `Start ${row.model} first, with Enter.` })
    leave.next = () => tools.code(cfg, row.remote ? [] : [row.model], [], where(row)); exit()
  }

  useInput((input, key) => {
    if (input === '\n' || input === '\r') key = { ...key, return: true }          // Enter typed before the screen was ready arrives like this
    setStill(true)          // a key ends the intro, and still does what it always does
    const quit = key.ctrl && input === 'c'
    if (busy) { if ((quit || key.escape) && child.current) { WINDOWS ? child.current.send('cancel', () => {}) : child.current.kill('SIGINT'); setBusy(b => b && { ...b, what: 'Cancelling' }) } return }
    if (quit) return exit()
    if (help) return setHelp(false)
    if (log) { if (key.escape || input === 'l' || input === 'q') setLog(false); return }
    const up = key.upArrow || input === 'k', down = key.downArrow || input === 'j'
    if (panel) {
      const n = panel.options.length
      if (key.escape || input === 'q') setPanel(null)
      else if (up || down) setPanel({ ...panel, at: (panel.at + (up ? n - 1 : 1)) % n })
      else if (key.return) panel.options[panel.at][1]()
      return
    }
    if (up || down) { setNote(null); setAt((Math.min(at, list.length - 1) + (up ? list.length - 1 : 1)) % list.length) }
    else if ((key.leftArrow || key.rightArrow) && row.places.length > 1) {
      const i = row.places.indexOf(where(row)), n = row.places.length
      setPlace({ ...place, [row.id]: row.places[(i + (key.leftArrow ? n - 1 : 1)) % n] })
    }
    else if (key.return) power()
    else if (input === 's') sharing()
    else if (input === 'c') open()
    else if (input === 'l' && !row.remote) setLog(true)
    else if (input === 'm') { leave.monitor = true; setAway(true) }
    else if (input === 'u' && tools.newer()) { leave.next = () => tools.update(); exit() }
    else if (input === '?') setHelp(true)
    else if (input === 'q' || key.escape) exit()
  })

  const people = Object.keys(keys().keys).length, width = Math.max(...list.map(r => (r.model || r.remote).length)) + 2
  const state = r => {
    if (r.remote) { const f = facts.current[r.remote]; return !f ? ['gray', 'looking'] : f.error ? ['red', f.error] : ['green', `answering with ${clean(f.id)}`] }
    const { run, share } = r.at[where(r)], f = run && facts.current[run.pid]
    if (!run) return share ? ['red', 'still shared, but the model has stopped'] : ['gray', '']
    if (run.kind === 'away' && run.until) return [run.connected ? 'green' : 'yellow', `${run.private ? 'shared with my devices' : 'public'} until ${clock(run.until)}${run.connected ? '' : ', cannot be reached right now'}`]
    if (f === undefined) return ['green', 'running']
    if (!f) return ['yellow', 'starting or not answering']
    return ['green', [`${ago(run.started)}`, f.ctx && `${short(f.ctx)} context`, share && (share.private ? 'shared with my devices' : `public, ${people} key${people === 1 ? '' : 's'}`)].filter(Boolean).join(', ')]
  }
  const keysHint = (...k) => h(Box, { flexWrap: 'wrap', columnGap: 3 }, ...k.filter(Boolean).map(t => h(Text, { key: t, dimColor: true }, t)))

  if (away) return null
  if (help) return h(Box, { flexDirection: 'column', paddingX: 1 }, h(Text, { bold: true }, 'Shortcuts'), ...KEYS.map(([k, t]) => h(Text, { key: k }, `  ${k.padEnd(11)}${t}`)), h(Text, { dimColor: true }, '\nPress any key to go back.'))

  if (log) {
    const text = tools.tail(tools.logFile(where(row), row.model), Math.max(5, (stdout.rows || 24) - 6))
    return h(Box, { flexDirection: 'column', paddingX: 1 }, h(Text, { bold: true }, `Log of ${row.model} on ${label(where(row))}`),
      h(Box, { flexDirection: 'column', marginY: 1 }, ...(clean(text) || 'There is no log yet.').split('\n').map((l, i) => h(Text, { key: i, wrap: 'truncate-end' }, l || ' '))), keysHint('esc back'))
  }
  const logo = cfg.intro !== false && (stdout.rows || 24) >= 20 && (stdout.columns || 80) >= 50
  const room = Math.max(3, (stdout.rows || 24) - 12 - (logo ? HEIGHT : 0)), sel = list.indexOf(row), from = Math.max(0, Math.min(sel - Math.floor(room / 2), list.length - room))
  const fresh = tools.newer()
  const url = run?.kind === 'away' ? run.url : share?.url
  return h(Box, { flexDirection: 'column', paddingX: 1 }, logo ? h(Logo, { still, version: tools.version }) : null,
    h(Box, { flexDirection: 'column', marginBottom: 1 }, ...list.slice(from, from + room).map(r => {
      const on = r === row, [color, text] = state(r), idle = color === 'gray'
      return h(Text, { key: r.id, wrap: 'truncate-end' },
        h(Text, { color: 'cyan' }, on ? '❯ ' : '  '), h(Text, { color }, idle ? '○ ' : '● '), h(Text, { bold: on }, (r.model || r.remote).padEnd(width)),
        ...(r.remote ? [h(Text, { key: 'r', dimColor: true }, 'shared with you')] : r.places.flatMap((c, i) => [i ? h(Text, { key: `${c}-`, dimColor: true }, ' · ') : '',
          h(Text, { key: c, dimColor: c !== where(r), color: on && c === where(r) ? 'cyan' : undefined, underline: on && r.places.length > 1 && c === where(r) }, label(c))])),
        text ? h(Text, { color: idle ? undefined : color }, `   ${text}`) : '')
    })),
    fresh && !busy && !panel ? h(Box, { marginBottom: 1 }, h(Text, { color: 'yellow' }, `llm-fleet ${fresh} is available`), h(Text, { dimColor: true }, '   u update')) : null,
    run && !busy && !panel ? h(Box, { flexDirection: 'column', marginBottom: 1 }, h(Text, null, `On ${here}: http://127.0.0.1:${run.port}/v1`),
      url ? h(Text, null, `${(run.kind === 'away' ? run : share).private ? 'My devices' : 'Public'}: ${url}/v1`) : null) : null,
    busy ? h(Box, { flexDirection: 'column', marginBottom: 1 }, h(Text, { color: 'yellow' }, `${busy.what}... ${Math.round((Date.now() - busy.since) / 1000)}s`), busy.out ? h(Text, null, busy.out) : null) : null,
    note && !busy && !panel ? h(Box, { marginBottom: 1 }, h(Text, { color: note.bad ? 'red' : 'green' }, note.text)) : null,
    panel ? h(Box, { flexDirection: 'column', marginBottom: 1 }, h(Text, { bold: true }, panel.title), ...panel.options.map(([t], i) => h(Text, { key: i, color: i === panel.at ? 'cyan' : undefined }, `${i === panel.at ? '❯' : ' '} ${t}`))) : null,
    busy ? keysHint(busy.fixed ? 'please wait' : 'esc cancel') : panel ? keysHint('↑↓ choose', 'enter confirm', 'esc back')
      : row.remote ? keysHint('↑↓ choose', 'c Claude Code', 'm monitor', 'q quit')
      : keysHint('↑↓ model', row.places.length > 1 && '←→ computer', `enter ${run ? 'stop' : 'start'}`, `s ${share ? 'unshare' : 'share'}`, run && 'c Claude Code', 'l log', 'm monitor', '? shortcuts', 'q quit'))
}

/** Shows the screen until you leave it, then does what you chose on the way out. */
export async function screen(cfg, tools) {
  let leave, first = true
  // Each screen switches the keyboard to single keys and back. Between two screens that can lose a key, above all on
  // Windows, so it stays switched until the last one is left.
  const { stdin } = process, raw = stdin.setRawMode
  stdin.setRawMode = on => on && !stdin.isRaw ? raw.call(stdin, true) : stdin
  try {
    do {
      leave = { first }; first = false
      const app = render(h(Screen, { cfg, tools, leave }), { exitOnCtrlC: false })
      await app.waitUntilExit()
      if (leave.monitor) { process.stdout.write('\x1b[1A'); await tools.monitor() }          // back over the empty line that leaving adds
    } while (leave.monitor)
  } finally { stdin.setRawMode = raw; stdin.setRawMode(false) }
  process.stdin.destroy()          // else this program keeps taking keys meant for what opens next
  if (leave.next) await leave.next()
}
