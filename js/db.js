// IndexedDB persistence layer for FitClips (supports large offline video blobs)
import {
  DEFAULT_CATEGORIES,
  DEFAULT_EQUIPMENT,
  DEFAULT_EXERCISES,
  DEFAULT_SETTINGS,
  normalizeExerciseRecord,
  sanitizeEquipmentList
} from './core.js';

const DB_NAME = 'fitclips_db';
const DB_VERSION = 2;

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains('categories')) {
        db.createObjectStore('categories', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('equipment')) {
        db.createObjectStore('equipment', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('exercises')) {
        db.createObjectStore('exercises', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('workouts')) {
        db.createObjectStore('workouts', { keyPath: 'dateKey' });
      }
      if (!db.objectStoreNames.contains('videos')) {
        db.createObjectStore('videos', { keyPath: 'exerciseId' });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function reqPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getAll(storeName) {
  const db = await openDB();
  const tx = db.transaction(storeName, 'readonly');
  return reqPromise(tx.objectStore(storeName).getAll());
}

export async function getByKey(storeName, key) {
  const db = await openDB();
  const tx = db.transaction(storeName, 'readonly');
  return reqPromise(tx.objectStore(storeName).get(key));
}

export async function putItem(storeName, item) {
  const db = await openDB();
  const tx = db.transaction(storeName, 'readwrite');
  tx.objectStore(storeName).put(item);
  await txDone(tx);
  return item;
}

export async function deleteItem(storeName, key) {
  const db = await openDB();
  const tx = db.transaction(storeName, 'readwrite');
  tx.objectStore(storeName).delete(key);
  await txDone(tx);
}

export async function clearAndBulkPut(storeName, items) {
  const db = await openDB();
  const tx = db.transaction(storeName, 'readwrite');
  const store = tx.objectStore(storeName);
  store.clear();
  for (const item of items) {
    store.put(item);
  }
  await txDone(tx);
}

/**
 * Seeds default muscle categories and sample functional exercises only on first launch.
 */
export async function initializeData() {
  const seeded = await getByKey('meta', 'seeded');
  if (!seeded) {
    await clearAndBulkPut('categories', DEFAULT_CATEGORIES);
    await clearAndBulkPut('equipment', DEFAULT_EQUIPMENT);
    await clearAndBulkPut('exercises', DEFAULT_EXERCISES);
    await putItem('meta', { key: 'settings', value: DEFAULT_SETTINGS });
    await putItem('meta', { key: 'seeded', value: true });
    await putItem('meta', { key: 'equipmentSeeded', value: true });
  } else {
    const eqSeeded = await getByKey('meta', 'equipmentSeeded');
    if (!eqSeeded) {
      const existingEq = await getAll('equipment');
      if (!existingEq.length) {
        await clearAndBulkPut('equipment', DEFAULT_EQUIPMENT);
      }
      await putItem('meta', { key: 'equipmentSeeded', value: true });
    }
  }

  const [categories, equipment, exercises, workouts, settingsRecord] = await Promise.all([
    getAll('categories'),
    getAll('equipment'),
    getAll('exercises'),
    getAll('workouts'),
    getByKey('meta', 'settings')
  ]);

  return {
    categories: categories.length ? categories : DEFAULT_CATEGORIES,
    equipment: sanitizeEquipmentList(equipment),
    exercises: exercises.map((ex) => normalizeExerciseRecord(ex)),
    workouts,
    settings: { ...DEFAULT_SETTINGS, ...(settingsRecord?.value || {}) }
  };
}

export async function saveSettings(settings) {
  await putItem('meta', { key: 'settings', value: settings });
}

export async function saveVideoBlob(exerciseId, fileOrBlob) {
  await putItem('videos', {
    exerciseId,
    blob: fileOrBlob,
    mimeType: fileOrBlob.type || 'video/mp4',
    size: fileOrBlob.size || 0,
    updatedAt: new Date().toISOString()
  });
}

export async function getVideoRecord(exerciseId) {
  return getByKey('videos', exerciseId);
}

export async function deleteVideoBlob(exerciseId) {
  return deleteItem('videos', exerciseId);
}

/**
 * Captures a lightweight JPEG thumbnail from a video File/Blob using an offscreen video + canvas.
 */
export function generateVideoThumbnail(fileOrBlob) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(fileOrBlob);
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.src = url;

    let done = false;
    const finish = (dataUrl) => {
      if (done) return;
      done = true;
      URL.revokeObjectURL(url);
      resolve(dataUrl || '');
    };

    const timeout = setTimeout(() => finish(''), 4000);

    video.onloadeddata = () => {
      try {
        video.currentTime = Math.min(0.4, (video.duration || 1) / 3);
      } catch {
        clearTimeout(timeout);
        finish('');
      }
    };

    video.onseeked = () => {
      clearTimeout(timeout);
      try {
        const maxW = 320;
        const scale = video.videoWidth > maxW ? maxW / video.videoWidth : 1;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
        canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
        const ctx = canvas.getContext('2d');
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        finish(canvas.toDataURL('image/jpeg', 0.72));
      } catch {
        finish('');
      }
    };

    video.onerror = () => {
      clearTimeout(timeout);
      finish('');
    };
  });
}
