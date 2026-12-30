import * as archive from './archive.js'
import { draw, time } from './dial.js'
import { capture } from './capture.js'
import { transcribe } from './audio.js'

const $ = id => document.getElementById(id)
const player = document.querySelector('audio')
const date = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const defaultDictionary = fetch('assets/meeting.txt').then(r => r.ok ? r.text() : '').catch(() => '')
let current, blob, recorder, job, wakeLock, toastTimer
let library = [], favorites = false
const temporary = new Map()

function show(id) {
  for (const page of document.querySelectorAll('.screen')) page.hidden = page.id !== id
  window.scrollTo(0, 0)
}

function notify(text) {
  clearTimeout(toastTimer)
  $('toast').textContent = text
  $('toast').hidden = false
  toastTimer = setTimeout(() => $('toast').hidden = true, 5000)
}

function button(label, icon, handler) {
  const node = document.createElement('button')
  if (icon) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    const use = document.createElementNS(svg.namespaceURI, 'use')
    use.setAttribute('href', '#i-' + icon)
    svg.append(use)
    node.append(svg)
  }
  if (label) node.append(label)
  node.onclick = handler
  return node
}

function setIcon(id, name, label) {
  $(id).querySelector('use').setAttribute('href', '#i-' + name)
  $(id).setAttribute('aria-label', label)
}

async function offline() {
  const status = $('offline')
  const failed = () => {
    status.classList.remove('ready')
    status.textContent = 'Офлайн-версия недоступна · Повторить'
  }
  try {
    navigator.serviceWorker.onmessage = ({ data }) => {
      if (data === 'offline-ready') {
        status.classList.add('ready')
        status.textContent = 'Доступно офлайн'
      } else if (data === 'offline-failed') failed()
    }
    const reg = await navigator.serviceWorker.register('./sw.js')
    if (!reg.active && reg.installing) {
      const installing = reg.installing
      installing.onstatechange = () => {
        if (installing.state === 'redundant') failed()
      }
    }
    const ready = await navigator.serviceWorker.ready
    ready.active.postMessage('check')
  } catch { failed() }
}

$('offline').onclick = () => {
  if ($('offline').classList.contains('ready')) $('about').showModal()
  else {
    $('offline').textContent = 'Подготовка к работе без сети…'
    offline()
  }
}
offline()

async function keepAwake() {
  if (document.hidden || !(recorder || job)) {
    wakeLock?.release()
    wakeLock = null
  } else if (!wakeLock && navigator.wakeLock) {
    try {
      wakeLock = await navigator.wakeLock.request('screen')
      wakeLock.onrelease = () => { wakeLock = null }
    } catch { /* The screen lock is a best-effort request on iOS. */ }
  }
}
document.addEventListener('visibilitychange', keepAwake)

$('info').onclick = () => $('about').showModal()
for (const close of document.querySelectorAll('[data-close]')) {
  close.onclick = () => close.closest('dialog').close()
}
async function dictionary() {
  try { return localStorage.getItem('aurel-terms') ?? await defaultDictionary }
  catch { return defaultDictionary }
}
$('settings').onclick = async () => {
  $('dictionary').value = await dictionary()
  $('options').showModal()
}
$('reset').onclick = async () => { $('dictionary').value = await defaultDictionary }
$('options-form').onsubmit = event => {
  event.preventDefault()
  const words = $('dictionary').value.split('\n').map(s => s.trim()).filter(Boolean)
  const value = [...new Set(words)].join('\n')
  try {
    localStorage.setItem('aurel-terms', value)
    $('options').close()
    notify('Словарь сохранён')
  } catch { alert('Не удалось сохранить словарь. Проверьте свободное место.') }
}

function entryFor(file) {
  const created = Date.now()
  return {
    id: crypto.randomUUID(), created, markers: [], phrases: [], duration: 0,
    name: file?.name.replace(/\.[^.]+$/, '') || 'Запись ' + date.format(created),
    type: file?.type || '', extension: file?.name.match(/\.([a-z0-9]{1,5})$/i)?.[1],
  }
}

function studio(mode) {
  const idle = mode === 'idle', paused = mode === 'paused', active = paused || mode === 'recording'
  $('studio').dataset.mode = mode
  $('state').textContent = {
    idle: 'ГОТОВ', recording: 'ЗАПИСЬ', paused: 'ПАУЗА', saving: 'СОХРАНЯЕМ', opening: 'ОЖИДАНИЕ',
  }[mode]
  $('record').disabled = !idle && !active
  $('marker').disabled = !active
  $('stop').disabled = !active
  $('settings').disabled = !idle
  $('idle-actions').hidden = !idle && mode !== 'opening'
  $('archive').disabled = $('import').disabled = !idle
  $('record-note').hidden = !$('idle-actions').hidden
  setIcon('record', !active ? 'mic' : paused ? 'play' : 'pause',
    !active ? 'Начать запись' : paused ? 'Продолжить запись' : 'Приостановить запись')
  $('record-name').textContent = !active ? 'Записать' : paused ? 'Продолжить' : 'Пауза'
  if (idle) {
    draw(0)
    $('markers-count').textContent = ''
  }
}

$('record').onclick = async () => {
  if (recorder) {
    try { studio(recorder.toggle() ? 'paused' : 'recording') }
    catch { notify('Не удалось переключить паузу.') }
    return
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder || !window.AudioContext) {
    notify('Откройте AUREL в Safari по HTTPS или загрузите готовую запись.')
    return
  }
  studio('opening')
  try {
    const entry = entryFor()
    recorder = await capture(entry, async sound => {
      recorder = null
      studio('idle')
      if (!sound.size) {
        keepAwake()
        notify('Микрофон не передал звук. Попробуйте записать ещё раз.')
        return
      }
      await addEntry(entry, sound, false)
    })
    current = entry
    studio('recording')
    keepAwake()
  } catch (error) {
    studio('idle')
    notify(error.name === 'NotAllowedError'
      ? 'Разрешите доступ к микрофону в настройках сайта и повторите попытку.'
      : 'Не удалось включить микрофон. Проверьте доступ и повторите попытку.')
  }
}
$('marker').onclick = () => {
  const at = recorder.marker()
  current.markers.push(at)
  $('markers-count').textContent = 'Метка ' + current.markers.length + '  ·  ' + time(at)
}
$('stop').onclick = () => {
  studio('saving')
  recorder.stop()
}
$('import').onclick = $('add').onclick = () => $('file').click()
$('file').onchange = async () => {
  const file = $('file').files[0]
  $('file').value = ''
  if (!file) return
  if (!file.size) return notify('Файл пуст. Выберите другую запись.')
  if (!file.type.startsWith('audio/') && !/\.(m4a|wav|mp3|webm|ogg|aac|mp4|flac)$/i.test(file.name)) {
    return notify('Выберите аудиофайл, например M4A, MP3 или WAV.')
  }
  await addEntry(entryFor(file), file.slice(0, file.size, file.type), true)
}

async function addEntry(entry, sound, imported) {
  entry.problem = 'Расшифровка не завершена.'
  $('record').disabled = $('import').disabled = $('add').disabled = $('archive').disabled = true
  try {
    if (!entry.unsaved) await archive.save(entry, imported ? sound : null)
  } catch { entry.unsaved = true }
  if (entry.unsaved) temporary.set(entry.id, { entry, sound })
  $('record').disabled = $('import').disabled = $('add').disabled = $('archive').disabled = false
  openEntry(entry, sound)
  await recognize()
}

// List metadata can be searched offline without loading any sound.
function renderList() {
  const query = $('search').value.trim().toLocaleLowerCase('ru')
  $('all').setAttribute('aria-pressed', !favorites)
  $('favorites').setAttribute('aria-pressed', favorites)
  $('list').replaceChildren()
  for (const entry of library) {
    if (favorites && !entry.favorite) continue
    const matches = s => s.toLocaleLowerCase('ru').includes(query)
    if (!matches(entry.name) && !entry.phrases.some(p => matches(p.text))) continue
    const row = document.createElement('div')
    row.className = 'row'
    const item = button('', null, async () => {
      try { openEntry(entry, temporary.get(entry.id)?.sound || await archive.sound(entry)) }
      catch { notify('Запись недоступна. Проверьте хранилище устройства.') }
    })
    item.className = 'entry'
    const name = document.createElement('strong')
    name.textContent = entry.name
    const meta = document.createElement('small')
    meta.textContent = date.format(entry.created) + '  ·  ' + time(entry.duration)
    const status = document.createElement('span')
    status.textContent = entry.unsaved ? 'Только в этой вкладке'
      : entry.phrases.length ? 'Текст готов' : 'Без расшифровки'
    item.append(name, meta, status)
    const star = button('', 'star', async () => {
      entry.favorite = !entry.favorite
      if (!entry.unsaved) {
        try { await archive.save(entry) }
        catch { entry.favorite = !entry.favorite; notify('Не удалось изменить избранное.') }
      }
      renderList()
    })
    star.className = 'icon'
    star.setAttribute('aria-label', 'Избранное · ' + entry.name)
    star.setAttribute('aria-pressed', Boolean(entry.favorite))
    row.append(item, star)
    $('list').append(row)
  }
  $('empty').textContent = $('list').childElementCount ? '' :
    query ? 'Ничего не найдено' : favorites ? 'Пока без избранного' : 'Пока нет записей'
  $('empty').hidden = !!$('list').childElementCount
}

async function openArchive() {
  player.pause()
  if (player.src) {
    URL.revokeObjectURL(player.src)
    player.removeAttribute('src')
    player.load()
  }
  current = blob = null
  try { library = (await archive.entries()).filter(item => !temporary.has(item.id)) }
  catch { library = []; notify('Хранилище браузера недоступно.') }
  for (const { entry } of temporary.values()) library.push(entry)
  library.sort((a, b) => b.created - a.created)
  favorites = false
  $('search').value = ''
  renderList()
  show('library')
}
$('archive').onclick = $('back').onclick = openArchive
$('home').onclick = () => show('studio')
$('search').oninput = renderList
$('all').onclick = () => { favorites = false; renderList() }
$('favorites').onclick = () => { favorites = true; renderList() }

function openEntry(entry, sound) {
  current = entry
  blob = sound
  $('title').textContent = entry.name
  $('markers').replaceChildren()
  for (const at of entry.markers) $('markers').append(button(time(at), 'flag', () => play(at)))
  $('position').textContent = '00:00'
  $('seek').value = 0
  player.src = URL.createObjectURL(sound)
  updateDuration()
  renderTranscript()
  show('detail')
}

function renderTranscript() {
  const hasText = current.phrases.length > 0
  const warnings = []
  if (current.unsaved) warnings.push('Не удалось записать в архив. Сохраните аудио и текст до закрытия страницы.')
  if (current.interrupted) warnings.push('Запись прервалась. Проверьте сохранённый фрагмент.')
  $('warning').textContent = warnings.join(' ')
  $('warning').hidden = !warnings.length
  $('result').textContent = job ? 'Оставьте AUREL открытым до завершения.' : current.problem || ''
  $('copy').disabled = $('export-text').disabled = !hasText
  $('retry').textContent = hasText ? 'Расшифровать заново' : 'Расшифровать'
  $('retry').hidden = $('delete').hidden = Boolean(job)
  $('progress').hidden = !job
  $('back').disabled = $('edit').disabled = Boolean(job)
  $('phrases').replaceChildren()
  for (const phrase of current.phrases) {
    const node = button('', null, () => play(phrase.at))
    const stamp = document.createElement('time')
    stamp.textContent = time(phrase.at)
    node.append(stamp, phrase.text)
    $('phrases').append(node)
  }
}

function progress(label, percent) {
  $('progress-label').textContent = percent == null ? label : label + ' ' + percent + '%'
  const bar = document.querySelector('progress')
  if (percent == null) bar.removeAttribute('value')
  else bar.value = percent
}

async function recognize() {
  if (job) return
  job = new AbortController()
  keepAwake()
  progress('Подготовка…')
  renderTranscript()
  try {
    const output = await transcribe(blob, await dictionary(), progress, job.signal)
    current.duration = output.duration
    if (output.phrases.length) {
      current.phrases = output.phrases
      current.problem = ''
    } else {
      current.problem = current.phrases.length ? 'Речь не найдена. Сохранён предыдущий текст.' : 'Речь не найдена.'
    }
  } catch (error) {
    current.problem = error.name === 'AbortError' ? 'Расшифровка остановлена.' : error.message
    if (error.name !== 'AbortError') offline()
    if (current.phrases.length) current.problem += ' Сохранён предыдущий текст.'
  }
  if (!current.unsaved) {
    try { await archive.save(current) }
    catch {
      current.unsaved = true
      temporary.set(current.id, { entry: current, sound: blob })
    }
  }
  job = null
  keepAwake()
  updateDuration()
  renderTranscript()
}
$('cancel').onclick = () => job?.abort()
$('retry').onclick = recognize

function updateDuration() {
  const seconds = Number.isFinite(player.duration) ? player.duration : current?.duration || 0
  $('duration').textContent = time(seconds)
  $('seek').max = seconds || 1
}

async function play(at) {
  try {
    if (at !== undefined) player.currentTime = at
    await player.play()
  } catch (error) {
    if (error.name !== 'AbortError') notify('Браузер не смог воспроизвести этот формат.')
  }
}

player.ondurationchange = updateDuration
player.onplay = () => setIcon('play', 'pause', 'Пауза')
player.onpause = () => setIcon('play', 'play', 'Воспроизвести')
player.ontimeupdate = () => {
  if (!current) return
  $('position').textContent = time(player.currentTime)
  $('seek').value = player.currentTime
  const index = current.phrases.findLastIndex(p => p.at <= player.currentTime)
  const active = $('phrases').children[index]
  $('phrases').querySelector('.current')?.classList.remove('current')
  active?.classList.add('current')
}
$('seek').oninput = () => { player.currentTime = Number($('seek').value) }
$('play').onclick = () => player.paused ? play() : player.pause()

$('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(current.phrases.map(p => p.text).join('\n'))
    notify('Текст скопирован')
  } catch { notify('Нет доступа к буферу обмена. Сохраните текст в TXT.') }
}

async function exportFile(data, extension) {
  const filename = current.name.replace(/[\\/:*?"<>|]/g, '_') + '.' + extension
  const file = new File([data], filename, { type: data.type.split(';')[0] })
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return }
    catch (error) { if (error.name === 'AbortError') return }
  }
  const link = document.createElement('a')
  link.href = URL.createObjectURL(file)
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(link.href), 60000)
}
$('export-audio').onclick = () => {
  const ext = current.extension || (blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm')
  exportFile(blob, ext)
}
$('export-text').onclick = () => {
  const text = current.phrases.map(p => '[' + time(p.at) + '] ' + p.text).join('\n')
  exportFile(new Blob([text], { type: 'text/plain;charset=utf-8' }), 'txt')
}
$('edit').onclick = () => {
  $('new-name').value = current.name
  $('rename').showModal()
}
$('rename-form').onsubmit = async event => {
  event.preventDefault()
  const name = $('new-name').value.trim()
  if (!name) return
  try {
    if (!current.unsaved) await archive.save({ ...current, name })
    current.name = $('title').textContent = name
    $('rename').close()
  } catch { alert('Не удалось переименовать запись.') }
}
$('delete').onclick = () => $('confirm').showModal()
$('remove').onclick = async () => {
  try {
    await archive.remove(current.id)
    temporary.delete(current.id)
    $('confirm').close()
    await openArchive()
  } catch { alert('Не удалось удалить запись.') }
}
