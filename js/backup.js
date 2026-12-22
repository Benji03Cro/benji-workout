// Full Backup (.zip) packer and unpacker using local fflate (100% offline, zero-build)
import { zipSync, unzipSync, strToU8, strFromU8 } from './vendor/fflate.js';
import { formatDateKey, sanitizeBackupPayload } from './core.js';

const MIME_TO_EXT = {
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'video/x-m4v': 'm4v',
  'video/ogg': 'ogg'
};

const EXT_TO_MIME = {
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  m4v: 'video/x-m4v',
  ogg: 'video/ogg'
};

export function getVideoExtension(mimeType = '') {
  const clean = String(mimeType).split(';')[0].trim().toLowerCase();
  return MIME_TO_EXT[clean] || 'mp4';
}

export function inferMimeTypeFromPath(filePath = '', fallback = 'video/mp4') {
  const match = String(filePath).toLowerCase().match(/\.([a-z0-9]+)$/);
  if (match && EXT_TO_MIME[match[1]]) {
    return EXT_TO_MIME[match[1]];
  }
  return fallback;
}

function slugifyName(name) {
  const slug = String(name || 'exercise')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug || 'exercise';
}

function sanitizeIdPart(id) {
  return String(id || 'id').replace(/[^a-zA-Z0-9_-]/g, '_');
}

export function buildVideoZipPath(exercise, mimeType = 'video/mp4') {
  const slug = slugifyName(exercise?.name);
  const idPart = sanitizeIdPart(exercise?.id);
  const ext = getVideoExtension(mimeType);
  return `videos/${slug}--${idPart}.${ext}`;
}

async function toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (input && typeof input.arrayBuffer === 'function') {
    return new Uint8Array(await input.arrayBuffer());
  }
  throw new Error('Unsupported binary input.');
}

/**
 * Packages categories, exercises, workouts, settings, and IndexedDB video blobs
 * into a single offline .zip archive with backup.json + videos/*.
 */
export async function createFullBackupZip({
  categories = [],
  equipment = [],
  exercises,
  workouts,
  settings,
  videoRecords = [],
  exportedAt = new Date().toISOString()
}) {
  const videosByExerciseId = new Map();
  for (const rec of videoRecords) {
    if (rec && rec.exerciseId && rec.blob) {
      videosByExerciseId.set(rec.exerciseId, rec);
    }
  }

  const zipFiles = {};
  const usedPaths = new Set();
  let videoCount = 0;

  const exportedExercises = [];
  for (const ex of exercises || []) {
    const rec = videosByExerciseId.get(ex.id);
    if (rec) {
      const mimeType = rec.mimeType || rec.blob.type || 'video/mp4';
      let zipPath = buildVideoZipPath(ex, mimeType);
      if (usedPaths.has(zipPath)) {
        const ext = getVideoExtension(mimeType);
        zipPath = `videos/${sanitizeIdPart(ex.id)}-${videoCount + 1}.${ext}`;
      }
      usedPaths.add(zipPath);

      const bytes = await toUint8Array(rec.blob);
      // Video files are already compressed, so level 0 avoids slow mobile re-compression.
      zipFiles[zipPath] = [bytes, { level: 0 }];
      videoCount++;

      exportedExercises.push({
        ...ex,
        hasLocalVideo: true,
        videoFile: zipPath,
        videoMimeType: mimeType
      });
    } else {
      exportedExercises.push({
        ...ex,
        hasLocalVideo: false,
        thumbnailDataUrl: '',
        videoFile: ''
      });
    }
  }

  const manifest = {
    app: 'FitClips',
    version: 3,
    exportedAt,
    categories,
    equipment,
    exercises: exportedExercises,
    workouts,
    settings
  };

  zipFiles['backup.json'] = [strToU8(JSON.stringify(manifest, null, 2)), { level: 6 }];
  const zipUint8 = zipSync(zipFiles);
  const filename = `fitclips-backup-${formatDateKey(new Date())}.zip`;

  return {
    zipUint8,
    filename,
    exerciseCount: exportedExercises.length,
    videoCount,
    manifest
  };
}

function normalizeZipPath(p) {
  return String(p || '').replace(/^\.\//, '').replace(/^\/+/, '');
}

/**
 * Unpacks a FitClips Full Backup .zip into sanitized metadata and video records
 * ready to persist into IndexedDB.
 */
export async function parseFullBackupZip(zipInput) {
  const bytes = await toUint8Array(zipInput);
  let entries;
  try {
    entries = unzipSync(bytes);
  } catch {
    throw new Error('Invalid or corrupted ZIP archive.');
  }

  const entryKeys = Object.keys(entries);
  const backupKey =
    entryKeys.find((k) => normalizeZipPath(k).toLowerCase() === 'backup.json') ||
    entryKeys.find((k) => normalizeZipPath(k).toLowerCase().endsWith('/backup.json'));

  if (!backupKey) {
    throw new Error('Invalid backup ZIP: backup.json not found.');
  }

  let rawPayload;
  try {
    rawPayload = JSON.parse(strFromU8(entries[backupKey]));
  } catch {
    throw new Error('Invalid backup.json inside ZIP archive.');
  }

  const normalized = sanitizeBackupPayload(rawPayload);

  // Build lookup map of normalized paths -> entry key (also strip optional top-level folder prefix)
  const backupPrefix = backupKey.includes('/') ? backupKey.slice(0, backupKey.lastIndexOf('/') + 1) : '';
  const pathMap = new Map();
  for (const key of entryKeys) {
    const norm = normalizeZipPath(key);
    pathMap.set(norm, key);
    if (backupPrefix && key.startsWith(backupPrefix)) {
      pathMap.set(normalizeZipPath(key.slice(backupPrefix.length)), key);
    }
  }

  const nowIso = new Date().toISOString();
  const videoRecords = [];
  const preparedExercises = normalized.exercises.map((ex) => {
    const requestedPath = normalizeZipPath(ex.videoFile);
    let matchedKey = requestedPath ? pathMap.get(requestedPath) : null;

    // Fallback: match by "--<exerciseId>." inside videos/ if videoFile wasn't specified
    if (!matchedKey && ex.hasLocalVideo) {
      const idToken = `--${sanitizeIdPart(ex.id)}.`;
      matchedKey = entryKeys.find((k) => {
        const norm = normalizeZipPath(k);
        return norm.startsWith('videos/') && norm.includes(idToken);
      });
    }

    const { videoFile, videoMimeType, ...cleanExercise } = ex;

    if (matchedKey && entries[matchedKey] && entries[matchedKey].length > 0) {
      const videoBytes = entries[matchedKey];
      const mimeType = videoMimeType || inferMimeTypeFromPath(matchedKey, 'video/mp4');
      const blob = new Blob([videoBytes], { type: mimeType });
      videoRecords.push({
        exerciseId: cleanExercise.id,
        blob,
        mimeType,
        size: videoBytes.byteLength,
        updatedAt: nowIso
      });
      return {
        ...cleanExercise,
        hasLocalVideo: true
      };
    }

    return {
      ...cleanExercise,
      hasLocalVideo: false,
      thumbnailDataUrl: ''
    };
  });

  return {
    categories: normalized.categories,
    equipment: normalized.equipment,
    exercises: preparedExercises,
    workouts: normalized.workouts,
    settings: normalized.settings,
    videoRecords
  };
}
