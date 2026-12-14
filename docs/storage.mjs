const DB_NAME = 'beanbox-personal';
const KEY = 'device';

const empty = () => ({ connection: null, snapshot: null, queue: [] });

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('dashboard');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function readDevice() {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('dashboard');
    const request = transaction.objectStore('dashboard').get(KEY);
    transaction.oncomplete = () => { db.close(); resolve(request.result || empty()); };
    transaction.onerror = () => { db.close(); reject(transaction.error); };
    transaction.onabort = () => { db.close(); reject(transaction.error); };
  });
}

export async function updateDevice(update) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('dashboard', 'readwrite');
    const store = transaction.objectStore('dashboard');
    const request = store.get(KEY);
    let next;
    let error;
    request.onsuccess = () => {
      try {
        next = update(request.result || empty());
        store.put(next, KEY);
      } catch (err) {
        error = err;
        transaction.abort();
      }
    };
    transaction.oncomplete = () => { db.close(); resolve(next); };
    transaction.onerror = () => { db.close(); reject(error || transaction.error); };
    transaction.onabort = () => { db.close(); reject(error || transaction.error); };
  });
}
