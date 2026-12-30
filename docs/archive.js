// Metadata and audio chunks are stored separately, so search never loads the recordings.
const database = new Promise((resolve, reject) => {
  const open = indexedDB.open('aurel-web', 1)
  open.onupgradeneeded = () => {
    open.result.createObjectStore('entries', { keyPath: 'id' })
    open.result.createObjectStore('audio')
  }
  open.onsuccess = () => resolve(open.result)
  open.onerror = () => reject(open.error)
})

async function transaction(stores, mode, action) {
  const db = await database
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode)
    const request = action(tx)
    tx.oncomplete = () => resolve(request?.result)
    tx.onabort = () => reject(tx.error)
  })
}

const range = id => IDBKeyRange.bound([id, 0], [id, Infinity])

export function entries() {
  return transaction(['entries'], 'readonly', tx => tx.objectStore('entries').getAll())
}

export function save(entry, chunk, index = 0) {
  return transaction(chunk ? ['audio', 'entries'] : ['entries'], 'readwrite', tx => {
    if (chunk) tx.objectStore('audio').put(chunk, [entry.id, index])
    tx.objectStore('entries').put(entry)
  })
}

export async function sound(entry) {
  const parts = await transaction(['audio'], 'readonly', tx => tx.objectStore('audio').getAll(range(entry.id)))
  if (!parts.length) throw new Error('Запись недоступна')
  return new Blob(parts, { type: entry.type })
}

export function remove(id) {
  return transaction(['audio', 'entries'], 'readwrite', tx => {
    tx.objectStore('audio').delete(range(id))
    tx.objectStore('entries').delete(id)
  })
}
