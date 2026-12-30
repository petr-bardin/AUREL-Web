// One job per worker. Terminating the worker also releases the WASM heap.
const decoder = new TextDecoder()
let api, file, pcm, phrase, lastEnd
const phrases = []

async function asset(names, hash) {
  const urls = [].concat(names).map(name => 'assets/' + name)
  const parts = await Promise.all(urls.map(async url => {
    const response = await fetch(url)
    if (!response.ok) throw new Error(url)
    return response.blob()
  }))
  const data = await new Blob(parts).arrayBuffer()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  if (Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') !== hash) {
    // The next offline check will re-fetch just this asset, leaving IndexedDB intact.
    const prefix = 'aurel-web:' + new URL('./', self.location.href).href + ':'
    for (const key of await caches.keys()) {
      if (!key.startsWith(prefix)) continue
      const cache = await caches.open(key)
      await Promise.all(urls.map(url => cache.delete(url)))
    }
    throw new Error('Model checksum mismatch')
  }
  return data
}

async function model(name, hash) {
  const data = await asset(name, hash)
  const stream = new Response(data).body.pipeThrough(new DecompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

function write(bytes) {
  const ptr = api.tinyasr_alloc(bytes.length)
  new Uint8Array(api.memory.buffer, ptr, bytes.length).set(bytes)
  return ptr
}

function read(ptr) {
  const bytes = new Uint8Array(api.memory.buffer)
  return decoder.decode(bytes.subarray(ptr, bytes.indexOf(0, ptr)))
}

async function prepare(dictionary) {
  const wasm = await asset('tinyasr.wasm', 'feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7')
  const { instance } = await WebAssembly.instantiate(wasm, { env: { now: () => performance.now() / 1000 } })
  api = instance.exports
  const parts = Array.from({ length: 16 }, (_, i) => 'en-ru-uk.tzf.' + String(i).padStart(2, '0') + '.pack')
  const asr = await model(parts, '5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53')
  const vad = await model('silero_vad.onnx.pack', '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13')
  const a = write(asr), v = write(vad), error = api.tinyasr_alloc(512)
  const models = api.tinyasr_load(a, asr.length, v, vad.length, error, 512)
  api.tinyasr_dealloc(a, asr.length)
  api.tinyasr_dealloc(v, vad.length)
  if (!models) throw new Error(read(error))
  const encode = text => new TextEncoder().encode(text + '\0')
  file = api.tinyasr_file_new(models, write(encode('ru')), 4, error, 512)
  if (!file) throw new Error(read(error))
  if (dictionary) api.tinyasr_file_set_context(file, 0, write(encode(dictionary)), 0, 1.3)
  pcm = api.tinyasr_alloc(80000 * 4)
}

function finishPhrase() {
  if (phrase) phrases.push(phrase)
  phrase = null
}

function drain() {
  // Keep the same phrase boundaries and word joins as Transcripts.kt.
  for (let ptr; (ptr = api.tinyasr_file_next(file));) {
    for (const word of JSON.parse(read(ptr))) {
      const { start, end, text, join } = word
      if (!text.trim()) { finishPhrase(); continue }
      if (phrase && !join && (start - lastEnd > 1.2 || phrase.text.length >= 180 || start - phrase.at > 20)) {
        finishPhrase()
      }
      if (!phrase) phrase = { at: Math.max(0, start), text: '' }
      else if (!join) phrase.text += ' '
      phrase.text += text
      lastEnd = end
      if (/[.?!…]$/.test(text)) finishPhrase()
    }
  }
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'start') {
      await prepare(data.dictionary)
    } else if (data.type === 'pcm') {
      for (let offset = 0; offset < data.samples.length; offset += 80000) {
        const part = data.samples.subarray(offset, offset + 80000)
        new Float32Array(api.memory.buffer, pcm, part.length).set(part)
        api.tinyasr_file_push(file, pcm, part.length)
        drain()
      }
    } else if (data.type === 'finish') {
      api.tinyasr_file_finish(file)
      drain()
      finishPhrase()
      api.tinyasr_file_free(file)
      postMessage({ phrases })
      return
    }
    postMessage({ ready: true })
  } catch (error) {
    console.error('TinyASR', error)
    postMessage({ error: true })
  }
}
