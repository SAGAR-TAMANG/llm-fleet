// What differs between Windows and the other systems in the tests.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
export const WINDOWS = process.platform === 'win32'
export const python = WINDOWS ? 'python' : 'python3'
const here = path.dirname(fileURLToPath(import.meta.url)), q = s => WINDOWS ? `"${s}"` : `'${s}'`
/** A command line, as in the settings, that runs one of the helper programs in this folder. */
export const command = (file, ...words) => `${WINDOWS ? '' : 'exec '}${q(process.execPath)} ${q(path.join(here, file))} ${words.join(' ')}`.trim()
export const quoted = q
/** The start of a GGUF file with these facts. */
export function gguf(facts) {
  const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }, u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b }, text = s => Buffer.concat([u64(Buffer.byteLength(s)), Buffer.from(s)])
  return Buffer.concat([Buffer.from('GGUF'), u32(3), u64(0), u64(Object.keys(facts).length), ...Object.entries(facts).flatMap(([k, v]) => [text(k), typeof v === 'string' ? Buffer.concat([u32(8), text(v)]) : Buffer.concat([u32(4), u32(v)])])])
}
