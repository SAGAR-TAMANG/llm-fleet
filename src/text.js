// Small helpers for showing things in a terminal.
export const here = process.platform === 'darwin' ? 'this Mac' : 'this computer'
export const label = c => c === 'local' ? here : c
// logs and answers can hold anything, so nothing in them may control the terminal
export const clean = s => String(s).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\t/g, '  ').replace(/[^\P{C}\n]/gu, '')
export const short = n => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(Math.round(n))
export const gb = bytes => `${(bytes / 2 ** 30).toFixed(1)}`
export const ago = t => { const m = Math.floor((Date.now() - t) / 60000); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min` }
export const clock = t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
export const bar = (part, width) => { const n = Math.round(Math.min(1, Math.max(0, part || 0)) * width); return '█'.repeat(n) + '░'.repeat(width - n) }
export function spark(values, width) {
  const v = values.slice(-width), top = Math.max(1, ...v)
  return v.map(x => x ? '▁▂▃▄▅▆▇█'[Math.min(7, Math.floor(x / top * 7.99))] : ' ').join('').padStart(width)
}
/** The closest known word, if what was typed looks like a slip. */
export function near(word, known) {
  const far = (a, b) => {
    let row = Array.from({ length: b.length + 1 }, (_, i) => i), before
    for (let i = 1; i <= a.length; i++) {
      const next = [i]
      for (let j = 1; j <= b.length; j++) {
        next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] !== b[j - 1]))
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) next[j] = Math.min(next[j], before[j - 2] + 1)
      }
      before = row; row = next
    }
    return row[b.length]
  }
  const w = String(word).toLowerCase(), best = known.map(k => [far(w, k.toLowerCase()), k]).sort((a, b) => a[0] - b[0])[0]
  return best && best[0] <= Math.max(1, Math.floor(w.length / 3)) ? best[1] : undefined
}
export const maybe = (word, known) => { const n = near(word, known); return n ? ` Did you mean "${n}"?` : '' }
/** Is someone looking, in a terminal that can redraw? */
export const interactive = () => !!(process.stdin.isTTY && process.stdout.isTTY && process.env.TERM !== 'dumb')
