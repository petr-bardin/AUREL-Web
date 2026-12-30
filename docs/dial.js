const svg = document.querySelector('#dial')
const needle = document.querySelector('#needle')
const trace = document.querySelector('#trace')
const echo = document.querySelector('#echo')
const clock = document.querySelector('#clock')
const fraction = document.querySelector('#fraction')
const reduced = matchMedia('(prefers-reduced-motion: reduce)')

export function time(seconds) {
  const whole = Math.max(0, Math.floor(seconds || 0))
  const pad = n => String(n).padStart(2, '0')
  return pad(Math.floor(whole / 60)) + ':' + pad(whole % 60)
}

// Scale and dial geometry from RecorderInstrumentView.
function point(angle, radius) {
  const a = angle * Math.PI / 180
  return [160 + radius * Math.cos(a), 160 + radius * Math.sin(a)]
}

for (let i = 0; i <= 50; i++) {
  const major = i % 5 === 0
  const angle = -200 + i * 4.4
  const path = document.createElementNS(svg.namespaceURI, 'path')
  path.setAttribute('d', 'M' + point(angle, 124) + ' L' + point(angle, major ? 111 : 117))
  path.setAttribute('stroke-width', major ? 1.2 : 0.6)
  svg.querySelector('#ticks').append(path)
}
for (const [i, value] of ['−40', '−20', '−10', '−5', '0'].entries()) {
  const [x, y] = point(-190 + i * 45, 98)
  const label = document.createElementNS(svg.namespaceURI, 'text')
  label.setAttribute('x', x)
  label.setAttribute('y', y + 3)
  label.textContent = value
  svg.querySelector('#scale').append(label)
}

let level = 0, angle = 0, phase = 0, lastFrame = 0
function drawWave(amplitude) {
  let a = '', b = ''
  for (let i = 0; i <= 200; i++) {
    const u = i / 200
    const height = amplitude * Math.sin(u * Math.PI) ** 1.65
    const x = (i ? 'L' : 'M') + (u * 400) + ' '
    a += x + (32 + height * (Math.sin(u * 25 - phase * 2.2) * .58 + Math.sin(u * 45 + phase * 1.3) * .25 + Math.sin(u * 71 - phase * .7) * .12)).toFixed(2)
    b += x + (32 + height * (Math.sin(u * 25 - phase * 2.2 + .6) * .42 + Math.sin(u * 43 + phase) * .17)).toFixed(2)
  }
  trace.setAttribute('d', a)
  echo.setAttribute('d', b)
}

export function draw(ms, amplitude) {
  const now = performance.now()
  const dt = Math.min(.08, (now - lastFrame) / 1000)
  lastFrame = now
  if (amplitude === undefined) {
    level = angle = phase = 0
    drawWave(15)
  } else {
    const target = Math.min(1, Math.max(0, 1 + Math.log10(amplitude || .001) / 3))
    level += (target - level) * (reduced.matches ? 1 : 1 - Math.exp(-dt * 5))
    angle += (target * 196 - angle) * (reduced.matches ? 1 : 1 - Math.exp(-dt * 3.5))
    if (!reduced.matches) phase += dt * .82
    drawWave(32 * level)
  }
  needle.setAttribute('transform', 'rotate(' + angle + ' 160 160)')
  const formatted = time(ms / 1000)
  if (clock.textContent !== formatted) clock.textContent = formatted
  fraction.textContent = '· ' + String(Math.floor(ms / 10) % 100).padStart(2, '0')
}

draw(0)
