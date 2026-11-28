// "My games": files the user has opened, kept in this browser's IndexedDB.
// Nothing here leaves the device.

const DB_NAME = 'zxweb';
const STORE = 'games';

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'name' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore(mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const result = fn(tx.objectStore(STORE));
    tx.oncomplete = () => { db.close(); resolve(result && 'result' in result ? result.result : undefined); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

export async function saveGame(name, bytes) {
  const now = Date.now();
  await withStore('readwrite', (s) => s.put({ name, bytes, added: now, played: now }));
}

export async function markPlayed(name) {
  const db = await openDB();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    const s = tx.objectStore(STORE);
    const get = s.get(name);
    get.onsuccess = () => { if (get.result) { get.result.played = Date.now(); s.put(get.result); } };
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

export async function getGame(name) {
  return withStore('readonly', (s) => s.get(name));
}

export async function listGames() {
  const all = (await withStore('readonly', (s) => s.getAll())) || [];
  return all.sort((a, b) => b.played - a.played);
}

export async function deleteGame(name) {
  await withStore('readwrite', (s) => s.delete(name));
}
