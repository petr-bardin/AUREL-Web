// Both the microphone and imported files go through the same local decoder.
const rate = 16000
const secondsPerBlock = 5

async function resample(buffers) {
  const inputRate = buffers[0].sampleRate
  const count = buffers.reduce((sum, buf) => sum + buf.length, 0)
  const context = new OfflineAudioContext(1, Math.round(count * rate / inputRate), rate)
  const source = context.createBufferSource()
  source.buffer = context.createBuffer(1, count, inputRate)
  const mono = source.buffer.getChannelData(0)
  let offset = 0
  for (const buffer of buffers) {
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const channel = buffer.getChannelData(c)
      for (let i = 0; i < buffer.length; i++) mono[offset + i] += channel[i] / buffer.numberOfChannels
    }
    offset += buffer.length
  }
  source.connect(context.destination)
  source.start()
  return (await context.startRendering()).getChannelData(0).slice()
}

async function* blocks(blob) {
  // WebCodecs lets us avoid decoding an entire meeting into one large AudioBuffer.
  if (window.AudioDecoder) {
    const { Input, BlobSource, ALL_FORMATS, AudioBufferSink } = await import('./assets/mediabunny.mjs')
    const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS })
    let emitted = false
    try {
      const track = await input.getPrimaryAudioTrack()
      if (track && await track.canDecode()) {
        const total = await track.computeDuration()
        let group = [], length = 0
        for await (const { buffer } of new AudioBufferSink(track).buffers()) {
          group.push(buffer)
          length += buffer.duration
          if (length >= secondsPerBlock) {
            const samples = await resample(group)
            emitted = true
            yield { samples, total }
            group = []
            length = 0
          }
        }
        if (group.length) yield { samples: await resample(group), total }
        if (group.length || emitted) return
      }
    } catch (error) {
      if (emitted) throw error // Never feed the beginning of a file twice.
    } finally {
      input.dispose()
    }
  }

  // Safari before WebCodecs, or a codec the browser only supports through Web Audio.
  const audio = await new OfflineAudioContext(1, 1, rate).decodeAudioData(await blob.arrayBuffer())
  for (let i = 0; i < audio.length; i += secondsPerBlock * rate) {
    const samples = audio.getChannelData(0).slice(i, i + secondsPerBlock * rate)
    for (let c = 1; c < audio.numberOfChannels; c++) {
      const channel = audio.getChannelData(c)
      for (let j = 0; j < samples.length; j++) samples[j] += channel[i + j]
    }
    if (audio.numberOfChannels > 1) {
      for (let j = 0; j < samples.length; j++) samples[j] /= audio.numberOfChannels
    }
    yield { samples, total: audio.duration }
  }
}

export async function transcribe(blob, dictionary, progress, signal) {
  const worker = new Worker('./recognizer.js')
  const abortError = new DOMException('Остановлено', 'AbortError')
  let fail
  const abort = () => fail?.(abortError)
  signal.addEventListener('abort', abort)
  function send(message, transfer = []) {
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(abortError)
      fail = reject
      const problem = new Error(message.type === 'start'
        ? 'Не удалось открыть модель. Подключитесь к сети и обновите страницу.'
        : 'Не удалось завершить расшифровку. Повторите попытку.')
      worker.onerror = () => reject(problem)
      worker.onmessage = ({ data }) => data.error ? reject(problem) : resolve(data)
      worker.postMessage(message, transfer)
    })
  }

  let duration = 0
  try {
    progress('Загружаем модель…')
    await send({ type: 'start', dictionary })
    progress('Открываем аудио…')
    const stream = blocks(blob)
    try {
      while (true) {
        const { value, done } = await stream.next().catch(() => {
          throw new Error('Не удалось прочитать звук. Попробуйте M4A, MP3 или WAV.')
        })
        if (done) break
        const { samples, total } = value
        duration += samples.length / rate
        await send({ type: 'pcm', samples }, [samples.buffer])
        progress('Распознаём речь…', total > 0 ? Math.min(99, Math.round(duration / total * 100)) : null)
      }
    } finally {
      await stream.return()
    }
    if (!duration) throw new Error('В файле нет звука.')
    const { phrases } = await send({ type: 'finish' })
    return { duration, phrases }
  } finally {
    signal.removeEventListener('abort', abort)
    worker.terminate()
  }
}
