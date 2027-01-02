// Finding model files, and working out whether they fit.
import test from 'node:test'
import assert from 'node:assert/strict'
import { fits, header, join, known, nameFor, need, room, shape } from '../src/gguf.js'
import { gguf } from './system.js'

const GB = 2 ** 30
test('reads the facts at the start of a model file, also when the rest is missing', () => {
  const facts = header(gguf({ 'general.architecture': 'x', 'x.block_count': 10, 'x.embedding_length': 1000, 'x.attention.head_count': 10, 'x.attention.head_count_kv': 2, 'x.context_length': 32768 }))
  assert.equal(facts['x.block_count'], 10)
  assert.deepEqual(shape(facts), { perToken: 10 * 2 * 200 * 2, perTokenNear: 0, window: 0, longest: 32768 })
  const near = shape({ ...facts, 'x.attention.sliding_window': 512 }); assert.equal(near.perToken, 800); assert.equal(near.perTokenNear, 7200); assert.equal(near.window, 512)
  assert.equal(header(gguf({ 'general.architecture': 'x', 'x.block_count': 10 }).subarray(0, 70))['general.architecture'], 'x')
  assert.equal(header(Buffer.from('not a model file at all, really')), null); assert.equal(shape({}).longest, 0)
})
test('says what happens with the memory there is, and refuses nothing', () => {
  const card = { gpu: { total: 12 * GB, free: 2 * GB }, ram: 16 * GB }, mac = { unified: 11.5 * GB, ram: 16 * GB }
  const say = (b, pc) => fits(b * GB, pc).join(': ')
  assert.equal(say(1, card), 'good: fits'); assert.match(say(10, card), /^good: fits when nothing else/); assert.match(say(20, card), /^slow/); assert.match(say(40, card), /^bad/)
  assert.equal(say(11, mac), 'good: fits'); assert.match(say(14, mac), /^slow/); assert.match(say(15, mac), /^bad/); assert.match(say(5, { ram: 16 * GB }), /^slow/)
  assert.equal(room(card), 10); assert.equal(need(GB, 1000, 1000), GB + 1e6 + .8 * GB)
})
test('a model in several files is one model', () => {
  const got = join(new Map([['/m/b-00002-of-00002.gguf', 5], ['/m/b-00001-of-00002.gguf', 3], ['/m/a.gguf', 1], ['/m/c-00001-of-00003.gguf', 1]]))
  assert.deepEqual(got, [{ path: '/m/a.gguf', size: 1 }, { path: '/m/b-00001-of-00002.gguf', size: 8, missing: 0 }, { path: '/m/c-00001-of-00003.gguf', size: 1, missing: 2 }])
})
test('short names, and the folders and the engine already in use', () => {
  assert.equal(nameFor('/m/Qwen4-35B-A3B-GSQ-RCO-IQ3_XXS-00001-of-00002.gguf'), 'qwen4-35b-a3b'); assert.equal(nameFor('C:\\m\\GUI-Owl-1.5-4B-Instruct.Q4_K_M.gguf', ['gui-owl-1-5-4b-instruct']), 'gui-owl-1-5-4b-instruct-2')
  const on = command => ({ on: { far: { command, cwd: command.startsWith('exec') ? '/home/me' : undefined } } }), cfg = { computers: { far: { ssh: 'x', os: 'linux' } }, models: { a: on('exec ./llama/llama-server -m models/a/a.gguf'), b: on('"/opt/my llama/llama-server" -m "/data/my files/b.gguf"') } }
  const k = known(cfg, 'far'); assert.deepEqual(k.dirs, ['/home/me/models', '/data/my files']); assert.deepEqual(k.bins, ['/home/me/llama/llama-server', '/opt/my llama/llama-server']); assert.equal(k.files.get('/data/my files/b.gguf'), 'b')
  const win = known({ computers: { far: { ssh: 'x', os: 'windows' } }, models: { a: on('D:\\llm\\llama-server.exe -m D:\\llm\\models\\a.gguf') } }, 'far'); assert.deepEqual([win.dirs, win.bins], [['D:\\llm\\models'], ['D:\\llm\\llama-server.exe']])
})
