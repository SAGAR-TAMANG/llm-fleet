// The llm-fleet name in large letters. It is written across once when the screen opens; the screen works meanwhile.
import { createElement as h, memo, useEffect, useState } from 'react'
import { Box, Text } from 'ink'

const L = ['█  ', '█  ', '▀▀▀'], E = ['█▀▀', '█▀▀', '▀▀▀']
const LETTERS = [L, L, ['█▄ ▄█', '█ ▀ █', '▀   ▀'], ['   ', '▀▀▀', '   '], ['█▀▀', '█▀▀', '▀  '], L, E, E, ['▀█▀', ' █ ', ' ▀ ']]
export const ART = [0, 1, 2].map(row => LETTERS.map(l => l[row]).join(' '))
const WIDTH = ART[0].length, TIME = 800, FROM = [6, 182, 212], TO = [99, 102, 241], EDGE = 4
export const HEIGHT = 5          // with the line below it and the space after
const tint = x => `#${FROM.map((a, i) => Math.round(a + (TO[i] - a) * x / WIDTH).toString(16).padStart(2, '0')).join('')}`

/** What one row looks like when `part` (0 to 1) of the intro is over: pieces of text, each with its colour. */
export function pieces(row, part) {
  const front = part >= 1 ? Infinity : part * (WIDTH + EDGE), out = []
  for (let x = 0; x < WIDTH && x < front; x++) out.push([row[x], front - x <= EDGE ? '#a5f3fc' : tint(x)])
  return out
}
export const Logo = memo(function Logo({ still, version }) {
  const [part, setPart] = useState(still ? 1 : 0)
  useEffect(() => {
    if (still) return setPart(1)
    const since = Date.now(), t = setInterval(() => { const p = Math.min(1, (Date.now() - since) / TIME); setPart(p); if (p === 1) clearInterval(t) }, 33)
    return () => clearInterval(t)
  }, [still])
  return h(Box, { flexDirection: 'column', marginBottom: 1 },
    ...ART.map((row, i) => h(Text, { key: i }, ' ', ...pieces(row, part).map(([c, color], x) => h(Text, { key: x, color }, c)))),
    h(Text, { dimColor: true }, ` ${`your models, on any of your computers   ${version}`.slice(0, Math.ceil(part * 60))}`))
})
