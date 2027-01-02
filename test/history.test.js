// Where a model's time goes: reading, writing or idle, in the last minute and the last 24 hours.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
process.env.LLM_FLEET_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'llm history '))
const { historyFile, parts, readHistory, record } = await import('../src/history.js')
const { day, people } = await import('../src/monitor.js')
const { fromSlots, fromStrata, work } = await import('../src/samples.js')

test('reading, writing and idle are told apart', () => {
  const live = { state: 'busy', phase: 'reading the prompt', prompt_tokens: 110000, prompt_total: 110000, prompt_read: 50000, prefill_tok_s_mean: 2000, generated: 0, reused: 0 }
  const a = fromStrata({ live }); assert.equal(work(a), 'reading'); assert.deepEqual(a.reading, { read: 50000, total: 110000, left: 30 }); assert.equal(a.reused, 0)
  const b = fromStrata({ live: { ...live, generated: 5, tok_s: 80 } }); assert.equal(work(b), 'writing'); assert.equal(b.reading, undefined)
  assert.equal(work(fromStrata({ live: { state: 'idle' } })), 'idle'); assert.equal(work(fromSlots([{ id: 0, is_processing: false }])), 'idle')
  assert.equal(work({ kind: 'splash', busy: 1 }), 'busy'); assert.equal(work({ kind: 'other' }), undefined)
})
test('a count is saved regularly, and old lines go', async () => {
  const file = historyFile('local', 'm'); fs.mkdirSync(path.dirname(file)); fs.writeFileSync(file, `{"t":${Date.now() - 3 * 864e5},"idle":60}\n{"t":${Date.now() - 36e5},"idle":60}\nbroken`)
  const says = ['reading', 'reading', 'writing', undefined]; let n = 0
  const end = record('local', 'm', 1, { every: 20, flush: 1e6, ask: async () => { if (n === 4) throw new Error('away'); return { work: says[n++] } } })
  await new Promise(ok => setTimeout(ok, 400)); end()
  const l = readHistory(file); assert.equal(l.length, 2, JSON.stringify(l)); assert.equal(l[0].idle, 60)
  assert.ok(Math.abs(l[1].reading - .04) < 1e-9); assert.ok(Math.abs(l[1].writing - .02) < 1e-9); assert.equal(l[1].idle, undefined)
  const other = record('local', 'quiet', 1, { every: 20, ask: async () => ({}) }); await new Promise(ok => setTimeout(ok, 60)); other(); assert.ok(!fs.existsSync(historyFile('local', 'quiet')), 'nothing known, nothing written')
})
test('24 hours are cut into equal parts, and unknown is not idle', () => {
  const now = new Date(2027, 0, 2, 20, 10).getTime(), at = (h, m) => new Date(2027, 0, 2, h, m).getTime()
  const { parts: p, start, sum } = parts([{ t: at(20, 5), reading: 50, idle: 10 }, { t: at(19, 59), writing: 60 }, { t: at(10, 0), idle: 60 }, { t: now - 2 * 864e5, idle: 60 }], 48, now)
  assert.equal(start, new Date(2027, 0, 1, 20, 30).getTime()); assert.deepEqual(p[47], { reading: 50, writing: 0, idle: 10, busy: 0 }); assert.equal(p[46].writing, 60); assert.equal(p[27].idle, 60); assert.equal(p[30], undefined); assert.equal(sum.idle, 70)
})
test('people are counted from the access log, without strangers and old lines', () => {
  const now = new Date(2027, 0, 2, 20, 0).getTime(), l = (time, who, p = '/v1/chat/completions') => `${time} ${who} POST '${p}' 200 1.5s`
  assert.deepEqual(people([l('2027-01-01 19:00:00', 'anna'), l('2027-01-02 19:00:00', 'anna'), l('2027-01-02 19:00:01', 'ben', '/v1/messages'), l('2027-01-02 19:00:02', 'ben'), l('2027-01-02 19:00:03', '-'), l('2027-01-02 19:00:03', 'ben', '/v1/models')], now), [['ben', 2], ['anna', 1]])
})
test('engines that say nothing are hardly asked, and files of unused models go', async () => {
  const old = historyFile('local', 'unused'), fresh = historyFile('local', 'fresh'); fs.mkdirSync(path.dirname(old), { recursive: true })
  for (const f of [old, fresh]) fs.writeFileSync(f, '{"t":1,"idle":60}\n')
  fs.utimesSync(old, new Date(), new Date(Date.now() - 3 * 864e5))
  let silent = 0, talking = 0
  const a = record('local', 'silent', 1, { every: 10, ask: async () => { silent++; return { kind: 'other' } } }), b = record('local', 'talking', 1, { every: 10, ask: async () => { talking++; return { work: 'writing' } } })
  assert.ok(!fs.existsSync(old)); assert.ok(fs.existsSync(fresh))
  await new Promise(ok => setTimeout(ok, 600)); a(); b()
  assert.ok(silent >= 2 && silent <= 7, String(silent)); assert.ok(talking > 2 * silent, String(talking))
})
test('the times under the 24 hours never touch', () => {
  const text = e => typeof e === 'string' ? e : [e?.props?.children].flat(9).map(x => x ? text(x) : '').join('')
  for (const width of [30, 44, 60, 120]) {
    const marks = text(day([{ t: Date.now(), idle: 60 }], { width, height: 2 }).find(l => l.key === 'marks')).trim()
    assert.match(marks, /^\d+:\d+(\s?[ap]\.?m\.?)?(\s+\d+:\d+(\s?[ap]\.?m\.?)?)+\s+now$/i, marks)
  }
})
