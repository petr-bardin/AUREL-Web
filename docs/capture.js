import { save } from './archive.js'
import { draw } from './dial.js'

export async function capture(entry, finished) {
  const context = new AudioContext()
  let stream, recorder, analyser
  try {
    await context.resume()
    stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    const mimeType = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/ogg;codecs=opus']
      .find(type => MediaRecorder.isTypeSupported(type))
    recorder = new MediaRecorder(stream, mimeType ? { mimeType, audioBitsPerSecond: 96000 } : {})
    analyser = context.createAnalyser()
    context.createMediaStreamSource(stream).connect(analyser)
  } catch (error) {
    stream?.getTracks().forEach(track => track.stop())
    context.close()
    throw error
  }

  const samples = new Float32Array(analyser.fftSize)
  const chunks = []
  let frame, since, accumulated = 0, interrupted = false
  let writes = Promise.resolve()
  const elapsed = () => accumulated + (since === null ? 0 : performance.now() - since)
  function tick() {
    analyser.getFloatTimeDomainData(samples)
    let peak = 0
    for (const sample of samples) peak = Math.max(peak, Math.abs(sample))
    draw(elapsed(), peak)
    frame = requestAnimationFrame(tick)
  }

  function pauseClock() {
    accumulated = elapsed()
    since = null
    cancelAnimationFrame(frame)
  }

  function stop(early = false) {
    if (recorder.state === 'inactive') return
    interrupted = early
    pauseClock()
    recorder.stop()
  }
  const onHide = () => stop(true)
  const track = stream.getAudioTracks()[0]
  track.onended = onHide
  track.onmute = () => {
    if (recorder.state === 'recording') stop(true)
  }
  recorder.onerror = () => { interrupted = true; stop(true) }
  recorder.ondataavailable = ({ data }) => {
    if (!data.size) return
    const index = chunks.push(data) - 1
    entry.type = data.type || recorder.mimeType
    entry.duration = elapsed() / 1000
    entry.problem = 'Запись прервалась. Проверьте сохранённый фрагмент.'
    // A reload can leave the last fragment incomplete. Preserve all previous chunks.
    writes = writes.then(() => !entry.unsaved && save(entry, data, index)).catch(() => {
      entry.unsaved = true
      stop(true)
    })
  }
  recorder.onstop = async () => {
    window.removeEventListener('pagehide', onHide)
    pauseClock()
    stream.getTracks().forEach(t => t.stop())
    context.close()
    await writes
    entry.duration = accumulated / 1000
    entry.interrupted = interrupted
    const blob = new Blob(chunks, { type: entry.type })
    finished(blob)
  }

  try {
    recorder.start(4000)
  } catch (error) {
    stream.getTracks().forEach(t => t.stop())
    context.close()
    throw error
  }
  window.addEventListener('pagehide', onHide)
  since = performance.now()
  tick()
  return {
    stop,
    marker() { return elapsed() / 1000 },
    toggle() {
      if (recorder.state === 'recording') {
        recorder.pause()
        track.enabled = false
        pauseClock()
        return true
      }
      track.enabled = true
      recorder.resume()
      since = performance.now()
      tick()
      return false
    },
  }
}
