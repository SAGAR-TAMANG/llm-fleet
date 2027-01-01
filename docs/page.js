// Plays Figure 1, draws the still in Figure 3, and makes the copy button work.
import { DURATION, STEPS, camera, frame, stepAt } from './figure.js'

const svg = document.getElementById('film'), pick = document.querySelector('.pick'), now = document.querySelector('.now'), play = document.querySelector('.play')
const calm = matchMedia('(prefers-reduced-motion: reduce)'), narrow = matchMedia('(max-width: 40rem)')
// The best single moment of each part, shown when it is not playing.
const REST = [8.7, 12.6, 19.2, 22.4]
let t = 0, playing = !calm.matches, seen = false, last = 0, shown = -1

const buttons = STEPS.map((s, i) => {
  const b = document.createElement('button'); b.type = 'button'; b.textContent = s.name
  b.addEventListener('click', () => { t = playing ? s.at + (i ? 0 : 0.9) : REST[i]; draw() })
  pick.append(b); return b
})
function draw() {
  const aspect = narrow.matches ? 1.4 : 16 / 9, i = stepAt(t)
  svg.setAttribute('viewBox', camera(t, aspect).join(' '))
  svg.innerHTML = frame(t, { size: narrow.matches ? 5.2 : 2.6, short: narrow.matches })
  if (i === shown) return
  shown = i; now.textContent = STEPS[i].text; buttons.forEach((b, j) => b.setAttribute('aria-pressed', i === j))
}
function tick(ms) {
  if (!playing || !seen || document.hidden) { last = 0; return }
  if (last) t = (t + Math.min(0.1, (ms - last) / 1000)) % DURATION
  last = ms; draw(); requestAnimationFrame(tick)
}
const go = () => { last = 0; play.textContent = playing ? 'Pause' : 'Play'; requestAnimationFrame(tick) }
play.addEventListener('click', () => { playing = !playing; go() })
document.addEventListener('visibilitychange', go)
narrow.addEventListener('change', draw)
new IntersectionObserver(([e]) => { if (e.isIntersecting !== seen) { seen = e.isIntersecting; go() } }).observe(svg)
if (calm.matches) t = REST[2]
draw()

document.getElementById('door').innerHTML = frame(18.8, { labels: false, lattice: false })
for (const b of document.querySelectorAll('[data-copy]')) b.addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(document.getElementById(b.dataset.copy).textContent); b.textContent = 'Copied' } catch { b.textContent = 'Select it' }
  setTimeout(() => { b.textContent = 'Copy' }, 1800)
})
