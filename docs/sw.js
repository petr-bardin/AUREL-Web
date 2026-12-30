const prefix = 'aurel-web:' + self.registration.scope + ':'
const version = prefix + '1'
const files = [
  'index.html', 'style.css', 'app.js', 'capture.js', 'dial.js', 'archive.js', 'audio.js', 'recognizer.js',
  'manifest.webmanifest', 'assets/icon.svg', 'assets/icon-192.png', 'assets/icon-512.png',
  'assets/aurel_sans.ttf', 'assets/aurel_serif.ttf', 'assets/meeting.txt', 'assets/mediabunny.mjs',
  'assets/tinyasr.wasm', 'assets/silero_vad.onnx.pack',
  ...Array.from({ length: 16 }, (_, i) => 'assets/en-ru-uk.tzf.' + String(i).padStart(2, '0') + '.pack'),
  'licenses/NOTICE.txt', 'licenses/tinyasr-src.zip', 'licenses/TinyASR-GPL-3.0.txt',
  'licenses/Silero-MIT.txt', 'licenses/Mediabunny-MPL-2.0.txt',
  'licenses/Manrope-OFL.txt', 'licenses/CormorantGaramond-OFL.txt',
].map(path => new URL(path, self.registration.scope).href)

async function prepare() {
  const cache = await caches.open(version)
  const existing = new Set((await cache.keys()).map(request => request.url))
  const missing = files.filter(url => !existing.has(url))
  if (missing.length) await cache.addAll(missing.map(url => new Request(url, { cache: 'reload' })))
}

self.addEventListener('install', event => event.waitUntil(prepare()))

self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const key of await caches.keys()) {
    if (key.startsWith(prefix) && key !== version) await caches.delete(key)
  }
  await self.clients.claim()
})()))

self.addEventListener('message', event => {
  if (event.data !== 'check') return
  event.waitUntil(prepare().then(() => event.source.postMessage('offline-ready'),
    () => event.source.postMessage('offline-failed')))
})

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return
  const url = new URL(event.request.url)
  url.search = ''
  if (url.href === self.registration.scope) url.pathname += 'index.html'
  if (!files.includes(url.href)) return
  event.respondWith(caches.match(url.href, { cacheName: version }).then(hit => hit || fetch(event.request)))
})
