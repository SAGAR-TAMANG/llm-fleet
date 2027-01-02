// Finds model files on a computer, and works out how much memory one needs there.
import path from 'node:path'
import { isWin, psq, runLater, sq } from './channel.js'

const GB = 2 ** 30
/** The folders of the models already in the settings, and the engine they use. New ones are probably there too. */
export function known(cfg, computer) {
  const c = cfg.computers[computer], p = isWin(c) ? path.win32 : path.posix, dirs = new Set(), bins = new Set(), files = new Map()
  for (const [name, m] of Object.entries(cfg.models)) {
    const e = m.on?.[computer]
    if (!e?.command) continue
    const full = f => e.cwd ? p.resolve(e.cwd, f) : f
    for (const [, a, b, d] of e.command.matchAll(/"([^"{]+\.gguf)"|'([^'{]+\.gguf)'|([^\s"'{]+\.gguf)/gi)) {
      const file = full(a || b || d), dir = p.dirname(file), up = p.dirname(dir)
      files.set(file, name)
      if (p.isAbsolute(dir)) dirs.add(/models/i.test(p.basename(up)) ? up : dir)
    }
    const [, a, b, d] = e.command.match(/"([^"]*llama-server(?:\.exe)?)"|'([^']*llama-server(?:\.exe)?)'|([^\s"']*llama-server(?:\.exe)?)(?=\s|$)/i) || []
    if ((a || b || d) && p.isAbsolute(full(a || b || d))) bins.add(full(a || b || d))
  }
  return { dirs: [...dirs], bins: [...bins], files }
}
/** What is on that computer: model files, graphics memory, normal memory and llama.cpp. */
export async function find(cfg, computer) {
  const c = cfg.computers[computer], { dirs, bins, files } = known(cfg, computer)
  const unix = `o() { printf '%s\\t%s\\n' "$1" "$2"; }
if [ "$(uname -s)" = Darwin ]; then o R "$(sysctl -n hw.memsize)"; o U "$(sysctl -n iogpu.wired_limit_mb 2>/dev/null)"
else o R "$(awk '/^MemTotal/{printf "%.0f", $2 * 1024}' /proc/meminfo)"; fi
command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi --query-gpu=memory.total,memory.free --format=csv,noheader,nounits 2>/dev/null | while read -r l; do o G "$l"; done
for b in ${bins.map(sq).join(' ')} "$(command -v llama-server)" /opt/homebrew/bin/llama-server /usr/local/bin/llama-server; do [ -n "$b" ] && [ -x "$b" ] && { o B "$b"; break; }; done
for d in ${dirs.map(sq).join(' ')} "$HOME/models" "$HOME/Downloads" "$HOME/.cache/huggingface/hub" "$HOME/.cache/llama.cpp" "$HOME/Library/Caches/llama.cpp" "$HOME/.lmstudio/models"; do
  [ -d "$d" ] && find -L "$d" -maxdepth 6 -type f -iname '*.gguf' -size +20000k 2>/dev/null
done | sort -u | while IFS= read -r f; do o F "$(ls -lnL "$f" | awk '{print $5; exit}')	$f"; done; exit 0`
  const windows = `$ErrorActionPreference = 'SilentlyContinue'; [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false; $t = "\`t"
"R$t$((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory)"
foreach ($l in @(nvidia-smi --query-gpu=memory.total,memory.free --format=csv,noheader,nounits)) { if ($l) { "G$t$l" } }
foreach ($b in @(${[...bins.map(psq), '(Get-Command llama-server.exe).Source'].join(', ')})) { if ($b -and (Test-Path -LiteralPath $b)) { "B$t$b"; break } }
foreach ($d in @(${[...dirs.map(psq), '"$env:USERPROFILE\\models"', '"$env:USERPROFILE\\Downloads"', '"$env:USERPROFILE\\.cache\\huggingface\\hub"', '"$env:USERPROFILE\\.lmstudio\\models"', '"$env:LOCALAPPDATA\\llama.cpp"'].join(', ')})) {
  if (Test-Path -LiteralPath $d) { Get-ChildItem -LiteralPath $d -Recurse -Depth 5 -File -Filter *.gguf | Where-Object { $_.Length -gt 20MB } | ForEach-Object { "F$t$($_.Length)$t$($_.FullName)" } }
}
[Environment]::Exit(0)`
  const r = await runLater(c, { unix, windows })
  if (!r.ok) throw new Error(`Could not look on ${computer}: ${r.err.split('\n').pop() || 'no answer'}`)
  const got = { gpu: null, ram: 0, unified: 0, bin: null, files: [] }, seen = new Map()
  for (const line of r.out.split('\n')) {
    const [kind, a, b] = line.split('\t')
    if (kind === 'R') got.ram = Number(a) || 0
    if (kind === 'U') got.unified = Number(a) ? Number(a) * 2 ** 20 : got.ram * 0.72          // what macOS lets its graphics use
    if (kind === 'B') got.bin = a
    if (kind === 'G') { const [total, free] = a.split(',').map(x => Number(x) * 2 ** 20); if (total) got.gpu = { total: (got.gpu?.total || 0) + total, free: (got.gpu?.free || 0) + free } }
    if (kind === 'F' && b && !/mmproj|dflash|draft/i.test(b.split(/[\\/]/).pop())) seen.set(b, Number(a))
  }
  got.files = join(seen).map(f => ({ ...f, used: files.get(f.path) })).sort((a, b) => !!a.used - !!b.used)          // new ones first
  return got
}
/** A model can be split over several files. They are one model, which is started with the first. */
export function join(sizes) {
  const out = []
  for (const [file, size] of sizes) {
    const [, start, n, of, end] = file.match(/^(.*-)(\d{5})-of-(\d{5})(\.gguf)$/i) || []
    if (!n) { out.push({ path: file, size }); continue }
    if (Number(n) !== 1) continue
    const parts = Array.from({ length: Number(of) }, (_, i) => sizes.get(`${start}${String(i + 1).padStart(5, '0')}-of-${of}${end}`))
    out.push({ path: file, size: parts.reduce((s, x) => s + (x || 0), 0), missing: parts.filter(x => x === undefined).length })
  }
  return out.sort((a, b) => a.path.localeCompare(b.path))
}
/** The facts at the start of a model file, from its first bytes. */
export function header(b) {
  if (b.length < 24 || b.toString('latin1', 0, 4) !== 'GGUF') return null
  const out = {}; let at = 24
  const n = Number(b.readBigUInt64LE(16)), text = () => { const l = Number(b.readBigUInt64LE(at)); at += 8; if (at + l > b.length) throw new RangeError(); const s = b.toString('utf8', at, at + l); at += l; return s }
  const sizes = [1, 1, 2, 2, 4, 4, 4, 1, , , 8, 8, 8], read = ['readUInt8', 'readInt8', 'readUInt16LE', 'readInt16LE', 'readUInt32LE', 'readInt32LE', 'readFloatLE', 'readUInt8', , , 'readBigUInt64LE', 'readBigInt64LE', 'readDoubleLE']
  const value = type => {
    if (type === 8) return text()
    if (type === 9) { const t = b.readUInt32LE(at), l = Number(b.readBigUInt64LE(at + 4)); at += 12; const a = []; for (let i = 0; i < l; i++) { const v = value(t); if (i < 4096) a.push(v) } return a }
    if (!sizes[type]) throw new RangeError()
    const v = b[read[type]](at); at += sizes[type]; return typeof v === 'bigint' ? Number(v) : v
  }
  try { for (let i = 0; i < n; i++) { const k = text(), type = b.readUInt32LE(at); at += 4; out[k] = value(type) } } catch {}          // the word list is long and comes last
  return out
}
/** Memory for remembering one token, and the longest text the model can follow. */
export function shape(facts) {
  const of = k => facts?.[`${facts['general.architecture']}.${k}`], layers = of('block_count'), heads = of('attention.head_count'), kv = of('attention.head_count_kv') ?? heads
  const one = Array.isArray(heads) ? Math.max(...heads) : heads, size = of('attention.key_length') ?? of('embedding_length') / one, size2 = of('attention.value_length') ?? size
  // some models follow the whole text only in some layers, and in the others just the last part, the window
  const window = of('attention.sliding_window') || 0, every = of('attention.sliding_window_pattern') ?? 6, near = i => window > 0 && (Array.isArray(every) ? !!every[i] : (i + 1) % every !== 0)
  const sum = { far: 0, near: 0 }
  for (let i = 0; i < (layers || 0); i++) sum[near(i) ? 'near' : 'far'] += (Array.isArray(kv) ? kv[i] ?? 0 : kv) * (near(i) ? (of('attention.key_length_swa') ?? size) + (of('attention.value_length_swa') ?? size2) : size + size2) * 2
  const ok = Number.isFinite(sum.far + sum.near)
  return { perToken: ok ? sum.far : 0, perTokenNear: ok ? sum.near : 0, window, longest: of('context_length') || 0 }
}
export async function look(cfg, computer, file) {
  const r = await runLater(cfg.computers[computer], { unix: `ls -lnL ${sq(file)} | awk '{print $5; exit}'; head -c 262144 ${sq(file)} | base64`, windows: `$s = [IO.File]::Open(${psq(file)}, 'Open', 'Read', 'ReadWrite'); $b = New-Object byte[] 262144; $n = $s.Read($b, 0, $b.Length); $s.Length; $s.Dispose(); [Convert]::ToBase64String($b, 0, $n); [Environment]::Exit(0)` })
  const [size, ...rest] = r.out.split('\n'), facts = header(Buffer.from(rest.join(''), 'base64'))
  if (!facts) throw new Error(rest.length ? 'That is not a GGUF file.' : `There is no readable file at ${file}.`)
  const s = shape(facts)
  if (!s.longest) throw new Error('That file is not a language model, so it cannot chat. It may make pictures or video.')
  return { ...s, size: Number(size) }
}
/** What a model needs with this much context: the file, its memory of the text, and room to work. */
export const need = (size, context = 0, perToken = 0) => size + context * perToken + 0.8 * GB
const TOO_BIG = ['bad', 'probably too big']
/** Will it run there? Nothing is refused: llama.cpp puts what does not fit in the graphics card into normal memory. */
export function fits(bytes, pc) {
  if (pc.unified) return bytes <= pc.unified ? ['good', 'fits'] : bytes <= pc.ram * 0.92 ? ['slow', 'tight, may be slow'] : TOO_BIG
  if (pc.gpu) {
    if (bytes <= pc.gpu.free) return ['good', 'fits']
    if (bytes <= pc.gpu.total) return ['good', 'fits when nothing else uses the card']
    if (bytes <= pc.gpu.total + pc.ram * 0.75) return ['slow', 'slower, partly in normal memory']
  } else if (bytes <= pc.ram * 0.75) return ['slow', 'slow, without a graphics card']
  return TOO_BIG
}
/** The largest file worth downloading for that computer. */
export const room = pc => Math.max(1, Math.floor(((pc.unified || pc.gpu?.total || pc.ram * 0.5) - 2 * GB) / GB))
/** A short name, from the file's name. */
export function nameFor(file, taken = []) {
  let n = file.split(/[\\/]/).pop().replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/, '').replace(/[-_.](UD[-_.]|i\d[-_.])?((GSQ|IQ|Q|BF|F|PQ|TQ)\d*[-_.\dA-Z]*)$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30).replace(/-$/, '') || 'model'
  for (let i = 2, first = n; taken.includes(n); i++) n = `${first}-${i}`
  return n
}
