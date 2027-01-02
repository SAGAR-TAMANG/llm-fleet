// The film in the README: the same drawing as Figure 1 on the website, with its caption. See README.md here.
import React from 'react'
import { AbsoluteFill, Composition, continueRender, delayRender, registerRoot, useCurrentFrame, useVideoConfig } from 'remotion'
import { DURATION, STEPS, camera, frame, stepAt } from '../docs/figure.js'
import '../docs/figure.css'
import '../docs/fonts/fonts.css'

const INK = {
  light: { '--paper': '#ffffff', '--ink': '#111111', '--shade': '#f1f1ef', '--rule': '#e2e2df', '--signal': '#d92b1c', '--soft': '#5c5c58' },
  dark: { '--paper': '#0d1117', '--ink': '#ececec', '--shade': '#171d25', '--rule': '#252c36', '--signal': '#ff5a45', '--soft': '#9aa3ad' },
}
const wait = delayRender('fonts')
Promise.all(['italic 20px "STIX Two Text"', '20px "STIX Two Text"', '20px "Commit Mono"'].map(f => document.fonts.load(f))).then(() => continueRender(wait))

const Film = ({ theme }) => {
  const { fps, width, height } = useVideoConfig(), t = useCurrentFrame() / fps, strip = height * 0.145
  const i = stepAt(t), s = STEPS[i], k = Math.min(1, (t - s.at) / 0.35, ((STEPS[i + 1]?.at ?? DURATION) - t) / 0.25)
  const hours = Math.ceil(8 * Math.min(1, Math.max(0, (t - 21.8) / 3)))
  return <AbsoluteFill style={{ ...INK[theme], background: 'var(--paper)', color: 'var(--ink)' }}>
    <svg className="fig" width={width} height={height - strip} viewBox={camera(t, width / (height - strip)).join(' ')} style={{ '--hair': '1.5px' }} dangerouslySetInnerHTML={{ __html: frame(t) }} />
    <div style={{ height: strip, margin: '0 44px', borderTop: '1.5px solid var(--ink)', display: 'flex', alignItems: 'center', gap: 22, fontFamily: '"STIX Two Text"', fontSize: 29, opacity: Math.max(0, i === 0 ? Math.min(1, ((STEPS[1].at - t) / 0.25)) : k) }}>
      <span>({s.id})</span><span style={{ flex: 1 }}>{s.text}</span>
      <span style={{ fontFamily: '"Commit Mono"', fontSize: 22, color: s.cmd ? 'var(--ink)' : 'var(--signal)' }}>{s.cmd || (hours ? `laptop asleep for ${hours} h` : '')}</span>
    </div>
  </AbsoluteFill>
}
registerRoot(() => <>
  {['light', 'dark'].map(theme => <Composition key={theme} id={theme} component={Film} defaultProps={{ theme }} width={1280} height={800} fps={25} durationInFrames={DURATION * 25} />)}
  <Composition id="wide" component={Film} defaultProps={{ theme: 'light' }} width={1920} height={1080} fps={30} durationInFrames={DURATION * 30} />
</>)
