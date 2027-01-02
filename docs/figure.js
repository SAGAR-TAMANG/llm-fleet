// Figure 1: a cut-open home, drawn in line. frame(t) returns the drawing at t seconds as SVG, so the website and the
// film in the README come from the same source. Units: 10 = one metre, x to the lower right, y to the lower left, z up.
export const DURATION = 27
export const STEPS = [
  { id: 'a', at: 0, name: 'Start', cmd: 'llm-fleet start qwen4 --desktop', text: 'The model starts on the computer with the graphics card.' },
  { id: 'b', at: 9, name: 'Use', cmd: 'llm-fleet code', text: 'It answers on your laptop as if it ran there.' },
  { id: 'c', at: 14, name: 'Share', cmd: 'llm-fleet share qwen4 --desktop', text: 'A friend with a key can use it too. Nobody else gets in.' },
  { id: 'd', at: 20.2, name: 'Leave', cmd: '', text: 'Close the laptop. The desktop keeps answering until you stop it.' },
]
export const stepAt = t => STEPS.findLastIndex(s => t >= s.at)

const C = Math.cos(Math.PI / 6), n = v => +v.toFixed(3)
const P = (x, y, z = 0) => [(x - y) * C, (x + y) / 2 - z]
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v))
const ease = v => { v = clamp(v); return v < 0.5 ? 4 * v ** 3 : 1 - (-2 * v + 2) ** 3 / 2 }
const ramp = (t, a, b) => ease((t - a) / (b - a))
const pts = a => a.map(p => P(...p).map(n).join(',')).join(' ')
const poly = (a, c = 'f') => `<polygon class="${c}" points="${pts(a)}"/>`
const line = (a, c = 'l', more = '') => `<polyline class="${c}" points="${pts(a)}" ${more}/>`
const box = (x, y, z, w, d, h, { top = 'f', left = 'f', right = 's' } = {}) =>
  poly([[x, y + d, z], [x + w, y + d, z], [x + w, y + d, z + h], [x, y + d, z + h]], left) +
  poly([[x + w, y, z], [x + w, y + d, z], [x + w, y + d, z + h], [x + w, y, z + h]], right) +
  poly([[x, y, z + h], [x + w, y, z + h], [x + w, y + d, z + h], [x, y + d, z + h]], top)
/** A flat drawing placed on an upright wall that faces the lower left: (u right, v down) from its top left corner. */
const onFace = (x, y, z, inner, lean = [0, 0, -1]) => {
  const o = P(x, y, z), u = P(1, 0, 0), v = P(lean[0], lean[1], lean[2])
  return `<g transform="matrix(${[...u, ...v, ...o].map(n).join(' ')})">${inner}</g>`
}
const WALL = { top: 'k', left: 'f', right: 's' }

// ---- signal: along the floor from the laptop to the desktop, then out of the door to the friend ----
const TO_DESKTOP = [[21, 7, 6.1], [25, 7, 6.1], [25, 7, 0], [25, 23, 0], [45, 23, 0], [45, 8, 0], [51, 8, 0]]
const TO_FRIEND = [[61, 7.5, 0], [67.5, 7.5, 0], [67.5, -14, 0], [80, -14, 0], [80, -14, 4]]
const dist = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]))
const length = path => path.slice(1).reduce((s, p, i) => s + dist(path[i], p), 0)
const at = (path, d) => {
  for (let i = 1; i < path.length; i++) {
    const s = dist(path[i - 1], path[i])
    if (d <= s || i === path.length - 1) { const k = clamp(d / s); return path[i].map((v, j) => path[i - 1][j] + (v - path[i - 1][j]) * k) }
    d -= s
  }
}
const part = (path, from, to) => {
  if (to - from < 0.05) return []
  const out = [at(path, from)]; let d = 0
  for (let i = 1; i < path.length; i++) { d += dist(path[i - 1], path[i]); if (d > from && d < to) out.push(path[i]) }
  return [...out, at(path, to)]
}
const L1 = length(TO_DESKTOP), L2 = length(TO_FRIEND)
const WALL1 = 4 + 6.1 + 16 + 11.5, DOOR = 6.5 + 8          // where each path passes through a wall
const dot = (path, d, r, c) => { const [x, y] = P(...at(path, d)); return `<circle class="${c}" cx="${n(x)}" cy="${n(y)}" r="${r}"/>` }

/** The signal between two distances: the line itself, the heartbeat, and answers on their way back. */
function signal(path, L, from, to, { reach, fade, beats, tokens, t }) {
  let o = ''
  const end = Math.min(to, reach * L)
  if (end > from && fade > 0) {
    o += line(part(path, from, end), 'sig', `opacity="${n(fade)}"`)
    if (reach < 1 && end < to) o += dot(path, end, 0.62, 'sigdot')
  }
  if (beats) for (let i = 0; i < 2; i++) { const d = ((t / 2.6 + i / 2) % 1) * L; if (d > from && d < to) o += dot(path, d, 0.5, 'sigdot') }
  if (tokens) for (let i = 0; i < 9; i++) { const d = L - ((t / 2.2 + i / 9) % 1) * L; if (d > from && d < to) o += dot(path, d, 0.34, 'tok') }
  return o
}

// ---- state at time t ----
function state(t) {
  const shut = ramp(t, 20.8, 22), off = ramp(t, 25.8, 26.8), back = ramp(t, 26, 27)
  return {
    t, typed: clamp((t - 2.3) / 1.9), sent: ramp(t, 4.6, 6.6), model: ramp(t, 6.6, 8.6) * (1 - off),
    answer: clamp((t - 10) / 3.6), using: t > 9.6 && t < 14.2, line: 1 - ramp(t, 21.6, 22.6),
    share: ramp(t, 15, 17.6), door: ramp(t, 15.7, 16.5) * (1 - off), friend: t > 17.6 && t < 25.6, friendLine: 1 - off,
    friendText: clamp(t < 22.4 ? (t - 18) / 2.2 : (t - 22.4) / 2.8) * (1 - off), lid: 1 - shut + back, spin: t, alive: t > 6.8 && t < 21,
  }
}

// ---- things ----
function laptop(s) {
  const a = (4 + 98 * clamp(s.lid)) * Math.PI / 180, [x, y, z, w, d] = [12, 4, 6, 9, 6]
  const up = [0, Math.cos(a) * d, Math.sin(a) * d], top = [x, y + up[1], z + 0.45 + up[2]]
  let o = box(x, y, z, w, d, 0.45)
  if (s.lid > 0.25) {
    for (let r = 0; r < 4; r++) o += line([[x + 0.8, y + 1.2 + r * 0.8, z + 0.45], [x + w - 0.8, y + 1.2 + r * 0.8, z + 0.45]], 'h', 'stroke-dasharray="3 2"')
    o += poly([[x + 3.2, y + 4.5, z + 0.45], [x + 5.8, y + 4.5, z + 0.45], [x + 5.8, y + 5.6, z + 0.45], [x + 3.2, y + 5.6, z + 0.45]], 'th')
  }
  o += poly([[x, y, z + 0.45], [x + w, y, z + 0.45], [x + w, top[1], top[2]], top], s.lid > 0.25 ? 'scr' : 'f')
  if (s.lid > 0.6) {
    const all = ['$ llm-fleet start', '  qwen4 --desktop'], show = Math.round(s.typed * all.join('').length)
    let txt = ''
    if (s.t < 9.4) {
      txt = `<text class="m" x=".7" y="1.55" font-size=".72">${all[0].slice(0, show)}</text><text class="m" x=".7" y="2.6" font-size=".72">${all[1].slice(0, Math.max(0, show - all[0].length))}</text>`
      if (s.sent > 0.98) txt += '<text class="m sigt" x=".7" y="4.3" font-size=".72">running on desktop</text>'
    } else {
      txt = `<text class="m" x=".7" y="1.45" font-size=".72">${s.t < 15 || s.t > 20 ? '$ llm-fleet code' : '$ llm-fleet share'}</text>`
      const rows = [6.8, 5.2, 7.4, 4.1, 6.2], total = rows.reduce((p, q) => p + q)
      let left = s.answer * total
      rows.forEach((r, i) => { const g = clamp(left, 0, r); left -= r; if (g > 0) txt += `<rect class="bar" x=".7" y="${2.3 + i * 0.65}" width="${n(g)}" height=".24"/>` })
    }
    o += onFace(x, top[1], top[2], txt, [0, -up[1] / d, -up[2] / d])
  }
  return o
}
function tower(s) {
  const [x, y, w, d, h] = [51, 4, 10, 6, 12.5]
  let o = box(x, y, 0, w, d, h, { right: 's' })
  for (let i = 0; i < 11; i++) o += line([[x + w, y + 0.9, 1.4 + i * 0.95], [x + w, y + d - 0.9, 1.4 + i * 0.95]], 'h')
  const blade = (cx, r, sp) => {
    let b = `<circle class="f" cx="${cx}" cy="7" r="${r}"/>`
    for (let i = 0; i < 7; i++) { const a = i / 7 * 2 * Math.PI + sp; b += `<path class="h" d="M${n(cx + 0.3 * Math.cos(a))} ${n(7 + 0.3 * Math.sin(a))}Q${n(cx + r * 0.7 * Math.cos(a + 0.25))} ${n(7 + r * 0.7 * Math.sin(a + 0.25))} ${n(cx + r * 0.9 * Math.cos(a + 0.75))} ${n(7 + r * 0.9 * Math.sin(a + 0.75))}"/>` }
    return b + `<circle class="k" cx="${cx}" cy="7" r=".3"/>`
  }
  const sp = s.spin * 7 * (s.model > 0.02 ? 1 : 0)
  o += onFace(x, y + d, h, `<rect class="l" x=".7" y=".8" width="8.6" height="10.9"/>
    <rect class="h" x="1.5" y="1.6" width="5.2" height="2.9"/><rect class="h" x="2.3" y="2.2" width="1.7" height="1.7"/><path class="h" d="M7.3 1.6V4.5M7.8 1.6V4.5M8.3 1.6V4.5M1.5 10h7"/>
    <rect class="f" x="1.1" y="5.5" width="7.9" height="3"/>${blade(2.5, 1.15, sp)}${blade(5.05, 1.15, -sp)}${blade(7.6, 1.15, sp)}
    <rect class="sigfill" x="1.1" y="8.9" width="${n(7.9 * s.model)}" height=".2"/>`)
  return o
}
/** The model, as a lattice of points above the desktop. Some of them light up while it answers. */
function model(s) {
  if (s.model <= 0) return ''
  let o = '', i = 0
  const N = 7, g = 1.3, x0 = 52.1, y0 = 3.1, busy = s.using || s.friend
  for (let k = 0; k < N; k++) for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) {
    i++
    if (a !== N - 1 && b !== N - 1 && k !== N - 1) continue            // only the outside is visible
    const born = clamp(s.model * 1.6 - k / N * 0.6)
    if (born <= 0) continue
    const [x, y] = P(x0 + a * g, y0 + b * g, 16 + k * g + (1 - born) * -3)
    const hot = busy && Math.sin(i * 12.9898 + Math.floor(s.t * 7 + i * 0.37) * 78.233) > 0.86
    o += `<circle class="${hot ? 'sigdot' : 'k0'}" cx="${n(x)}" cy="${n(y)}" r="${n((hot ? 0.36 : 0.2) * born)}"/>`
  }
  return o
}
function friend(s) {
  let o = box(70.5, -25, -1.2, 21, 20, 1.2)
  o += signal(TO_FRIEND, L2, DOOR, L2, { reach: s.share, fade: s.friendLine, beats: false, tokens: s.friend, t: s.t })
  o += box(77.5, -17, 0, 7, 6, 4)
  const on = s.friendText
  o += box(79, -14.2, 4, 4.2, 0.6, 7.4)
  let rows = `<rect class="h" x=".35" y=".45" width="3.5" height="6.5" rx=".3"/>`
  const w = [2.6, 1.9, 2.5, 2.1, 1.4]; let left = on * 10.5
  if (on > 0) rows += '<rect class="sigfill" x="2" y="1.1" width="1.5" height=".26"/>'
  w.forEach((r, i) => { const g = clamp(left, 0, r); left -= r; if (g > 0) rows += `<rect class="bar" x=".75" y="${1.9 + i * 0.62}" width="${n(g)}" height=".26"/>` })
  o += onFace(79, -13.6, 11.4, rows)
  return o + plant(87.5, -21)
}
function plant(x, y, z = 0, k = 1) {
  const [cx, cy] = P(x + k, y + k, z + 2.4 * k)
  const leaf = (dx, dy, b) => `<path class="f" d="M${n(cx)} ${n(cy)}Q${n(cx + dx * 0.2 - b * k)} ${n(cy + dy * 0.7)} ${n(cx + dx * k)} ${n(cy + dy * k)}Q${n(cx + dx * 0.7 + b * k)} ${n(cy + dy * 0.45)} ${n(cx)} ${n(cy)}Z"/>`
  return box(x, y, z, 2 * k, 2 * k, 2.4 * k) + leaf(-2.6, -4.2, 0.7) + leaf(2.7, -4.4, 0.8) + leaf(-0.9, -6.2, 0.9) + leaf(1.1, -5.4, 0.9) + leaf(-3.1, -2, 0.5) + leaf(3.2, -2.2, 0.5)
}
const H = 8
function home(s) {
  const gapX = [64.5, 70.5]
  let o = box(-1, -1, -1.2, 77, 36, 1.2)                                     // floor
  for (let i = 1; i < 12; i++) o += line([[0, i * 3, 0], [36.5, i * 3, 0]], 'b') + line([[37.5, i * 3, 0], [76, i * 3, 0]], 'b')
  o += box(-1, 0, 0, 1, 35, H, WALL)
  o += box(-1, -1, 0, gapX[0] + 1, 1, H, WALL) + box(gapX[1], -1, 0, 76 - gapX[1], 1, H, WALL)
  // room one
  o += poly([[6, 13, 0], [30, 13, 0], [30, 31, 0], [6, 31, 0]], 'rug') + line([[7, 14, 0], [29, 14, 0], [29, 30, 0], [7, 30, 0], [7, 14, 0]], 'h')
  o += box(5, 2, 0, 0.8, 9, 5.4) + box(23.4, 2, 0, 0.8, 9, 5.4) + box(4, 1.5, 5.4, 21, 10, 0.6)
  o += box(5.6, 3, 6, 3.4, 4.6, 0.7) + box(5.9, 3.2, 6.7, 3, 4.2, 0.6) + laptop(s)
  const sig = { reach: s.sent, fade: s.line, beats: s.alive, tokens: s.using, t: s.t }
  o += signal(TO_DESKTOP, L1, 0, WALL1, sig)
  o += box(13.5, 15, 0, 0.5, 0.5, 3.2) + box(18.5, 15, 0, 0.5, 0.5, 3.2) + box(13.5, 20, 0, 0.5, 0.5, 3.2) + box(18.5, 20, 0, 0.5, 0.5, 3.2)
  o += box(13.2, 14.8, 3.2, 6, 6, 0.6) + box(13.2, 20.2, 3.8, 6, 0.6, 4.6)
  o += box(36.5, 0, 0, 1, 35, H, WALL)
  // the other room
  o += box(39, 0.3, 0, 7, 3, 11.5)
  for (const z of [1, 4.6, 8.2]) { o += onFace(39, 3.3, z + 2.7, '<rect class="h" x=".5" y="0" width="6" height="2.7"/>'); for (let i = 0; i < 7; i++) if ((i * 7 + z * 3 | 0) % 5) o += onFace(39, 3.3, z + 2.7, `<rect class="${i % 3 ? 'f' : 'k'}" x="${0.7 + i * 0.68}" y="${0.35 + i * 5 % 3 * 0.2}" width=".56" height="${2.35 - i * 5 % 3 * 0.2}"/>`) }
  o += signal(TO_DESKTOP, L1, WALL1, L1, sig) + tower(s)
  o += signal(TO_FRIEND, L2, 0, DOOR, { reach: s.share, fade: s.friendLine, tokens: s.friend, t: s.t })
  o += plant(70.6, 29, 0, 1.15)
  return o
}
function door(s) {        // hinged on the left post, opens outwards when the key is right
  const a = (s.door * 80) * Math.PI / 180, w = 6, x = 64.5
  const e = [x + w * Math.cos(a), -1 - w * Math.sin(a)], k = P(x + (w - 1) * Math.cos(a), -1 - (w - 1) * Math.sin(a), 3.6)
  return poly([[x, -1, 0], [...e, 0], [...e, H - 0.6], [x, -1, H - 0.6]]) + `<circle class="k" cx="${n(k[0])}" cy="${n(k[1])}" r=".32"/>`
}

// ---- camera: centre and width of the view ----
const WIDE = [35.5, 23, 140]
const SHOTS = [[0, ...WIDE], [0.9, ...WIDE], [2.1, 9, 2.6, 33], [4.5, 9, 2.6, 33], [5.7, 24, 15, 58], [7, 42, 15.5, 70], [8.8, 42, 15.5, 70],
  [10, 25, 16, 96], [14, 25, 16, 96], [15.3, 60, 21, 78], [19.6, 61, 21, 78], [20.7, ...WIDE], [DURATION, ...WIDE]]
/** viewBox for a picture of the given shape (width / height). */
export function camera(t, aspect = 16 / 9) {
  const i = Math.max(1, SHOTS.findIndex(s => s[0] >= t)), a = SHOTS[i - 1], b = SHOTS[i] || a, k = ramp(t, a[0], b[0])
  let [cx, cy, w] = [1, 2, 3].map(j => a[j] + (b[j] - a[j]) * k)
  const h = Math.max(w / aspect, w * 0.5); w = h * aspect < w ? w : h * aspect
  return [n(cx - w / 2), n(cy - h / 2), n(w), n(h)]
}
const LABELS = [
  ['your laptop', [16.5, 3, 12.6], [-9, -8], 'end', ''], ['your graphics card, in the other room', [61, 5, 12.5], [7, -20], 'start', 'your graphics card'],
  ['a friend, with a key', [81, -13.9, 11.5], [0, -8.5], 'middle', 'a friend'],
]
/** Everything inside the <svg>. `labels` adds the names used in the wide view. */
export function frame(t, { labels = true, size = 3, lattice = true, short = false } = {}) {
  t = ((t % DURATION) + DURATION) % DURATION
  const s = state(t), w = camera(t)[2], show = labels ? clamp((w - 120) / 20) : 0
  let o = friend(s) + door(s) + home(s) + (lattice ? model(s) : '')
  if (show > 0) o += `<g opacity="${n(show)}">` + LABELS.map(([txt, p, [dx, dy], anchor, brief]) => {
    const [x, y] = P(...p), X = x + dx, Y = y + dy
    return `<path class="lead" d="M${n(x)} ${n(y)}L${n(X)} ${n(Y)}"/><text class="lab" font-size="${size}" x="${n(X + (anchor === 'end' ? -1 : anchor === 'start' ? 1 : 0))}" y="${n(Y + (anchor === 'middle' ? -0.5 : 0.3) * size)}" text-anchor="${anchor}">${short && brief || txt}</text>`
  }).join('') + '</g>'
  return o
}
