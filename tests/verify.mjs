import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_CATEGORIES,
  DEFAULT_EXERCISES,
  DEFAULT_SETTINGS,
  formatDateKey,
  parseDateKey,
  shiftDateKey,
  formatHumanDate,
  getMonthGrid,
  filterExercises,
  estimate1RM,
  getPreviousSession,
  getExerciseHistory,
  computeExercisePRs,
  isSetPR,
  getDaySummary,
  formatTimer,
  parseVideoUrl,
  sanitizeBackupPayload
} from '../js/core.js';
import { RestTimer } from '../js/timer.js';
import { createFullBackupZip, parseFullBackupZip } from '../js/backup.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${err.message}`);
    process.exitCode = 1;
  }
}

console.log('Running FitClips automated verification suite...\n');

// 1. Date helpers & Calendar Grid
test('Date formatting, parsing, and shifting stay in local calendar days', () => {
  const dt = parseDateKey('2026-12-12');
  assert.equal(formatDateKey(dt), '2026-12-12');
  assert.equal(shiftDateKey('2026-12-31', 1), '2027-01-01');
  assert.equal(shiftDateKey('2026-03-01', -1), '2026-02-28');
  assert.equal(formatHumanDate('2026-12-12', '2026-12-12'), 'Today');
  assert.equal(formatHumanDate('2026-12-11', '2026-12-12'), 'Yesterday');
  assert.equal(formatHumanDate('2026-12-13', '2026-12-12'), 'Tomorrow');
});

test('Calendar month grid is Monday-first and complete rows of 7', () => {
  const grid = getMonthGrid(2026, 11, '2026-12-12'); // Dec 2026 (Dec 1 is Tuesday)
  assert.equal(grid.length % 7, 0);
  assert.equal(grid[0].dateKey, '2026-11-30'); // Monday before Dec 1
  assert.equal(grid[1].dateKey, '2026-12-01');
  assert.equal(grid.find((c) => c.dateKey === '2026-12-12')?.isToday, true);
  assert.equal(grid.filter((c) => c.inCurrentMonth).length, 31);
});

// 2. Multi-muscle functional exercise filtering
test('Multi-muscle filtering supports both ANY and ALL match modes', () => {
  const anyCoreOrShoulders = filterExercises(DEFAULT_EXERCISES, {
    muscleIds: ['core', 'shoulders'],
    matchMode: 'any'
  });
  assert.equal(anyCoreOrShoulders.length, 4);

  const allCoreAndShoulders = filterExercises(DEFAULT_EXERCISES, {
    muscleIds: ['core', 'shoulders'],
    matchMode: 'all'
  });
  assert.equal(allCoreAndShoulders.length, 1);
  assert.equal(allCoreAndShoulders[0].id, 'ex-turkish-getup');

  const queryFiltered = filterExercises(DEFAULT_EXERCISES, { query: 'hinge' });
  assert.equal(queryFiltered.length, 1);
  assert.equal(queryFiltered[0].id, 'ex-kb-swing');
});

test('Split (Push/Pull/Legs) and Style (HANIK/KLASIK) filtering use OR logic and stay backwards compatible', () => {
  const mixed = [
    { id: '1', name: 'Bench Press', muscleIds: ['chest'], splits: ['Push'], style: 'KLASIK' },
    { id: '2', name: 'Kettlebell Clean & Press', muscleIds: ['shoulders', 'full-body'], splits: ['Push', 'Pull'], style: 'HANIK' },
    { id: '3', name: 'Barbell Squat', muscleIds: ['legs'], splits: ['Legs'], style: 'KLASIK' },
    { id: '4', name: 'Legacy Plank', muscleIds: ['core'] } // missing splits & style
  ];

  // Empty split/style filters include all (including legacy exercise)
  assert.equal(filterExercises(mixed, {}).length, 4);

  // Single & multi split OR logic
  assert.deepEqual(filterExercises(mixed, { splits: ['Push'] }).map((e) => e.id), ['1', '2']);
  assert.deepEqual(filterExercises(mixed, { splits: ['Pull', 'Legs'] }).map((e) => e.id), ['3', '2']);

  // Style OR logic
  assert.deepEqual(filterExercises(mixed, { styles: ['HANIK'] }).map((e) => e.id), ['2']);
  assert.deepEqual(filterExercises(mixed, { styles: ['HANIK', 'KLASIK'] }).map((e) => e.id), ['3', '1', '2']);

  // Combined split + style + muscle
  assert.deepEqual(
    filterExercises(mixed, { splits: ['Push'], styles: ['KLASIK'], muscleIds: ['chest'] }).map((e) => e.id),
    ['1']
  );
});

// 3. History, previous session, PR detection & Day Summary
test('Previous session, PR detection, and day summary compute accurately', () => {
  const workouts = [
    {
      dateKey: '2026-12-10',
      entries: [
        {
          exerciseId: 'ex-kb-swing',
          sets: [
            { id: 's1', weight: 16, reps: 15, note: '' },
            { id: 's2', weight: 20, reps: 12, note: '' }
          ]
        }
      ]
    },
    {
      dateKey: '2026-12-12',
      entries: [
        {
          exerciseId: 'ex-kb-swing',
          sets: [{ id: 's3', weight: 24, reps: 12, note: 'strong' }]
        },
        {
          exerciseId: 'ex-turkish-getup',
          sets: [{ id: 's4', weight: 16, reps: 3, note: '' }]
        }
      ]
    }
  ];

  const prev = getPreviousSession(workouts, 'ex-kb-swing', '2026-12-12');
  assert.equal(prev?.dateKey, '2026-12-10');
  assert.equal(prev?.sets.length, 2);

  const history = getExerciseHistory(workouts, 'ex-kb-swing');
  assert.equal(history.length, 2);
  assert.equal(history[0].dateKey, '2026-12-12');

  assert.equal(estimate1RM(100, 1), 100);
  assert.equal(estimate1RM(100, 10), 133.3);

  const prs = computeExercisePRs(workouts, 'ex-kb-swing');
  assert.equal(prs.maxWeight, 24);
  assert.equal(isSetPR({ id: 's3', weight: 24, reps: 12 }, workouts, 'ex-kb-swing'), true);
  // First-ever set for Turkish Get-Up shouldn't show as a "broken" PR yet
  assert.equal(isSetPR({ id: 's4', weight: 16, reps: 3 }, workouts, 'ex-turkish-getup'), false);

  const exMap = new Map(DEFAULT_EXERCISES.map((e) => [e.id, e]));
  const catMap = new Map(DEFAULT_CATEGORIES.map((c) => [c.id, c]));
  const summary = getDaySummary(workouts[1], exMap, catMap);
  assert.equal(summary.exerciseCount, 2);
  assert.equal(summary.setCount, 2);
  assert.equal(summary.totalVolume, 24 * 12 + 16 * 3);
  assert.ok(summary.muscleCategories.some((c) => c.id === 'glutes'));
  assert.ok(summary.muscleCategories.some((c) => c.id === 'shoulders'));
});

// 4. Timer & Video URL parsing
test('Rest timer formatting and video URL detection work for Instagram, YouTube, and MP4', () => {
  assert.equal(formatTimer(90), '01:30');
  assert.equal(formatTimer(5), '00:05');
  assert.equal(formatTimer(-3), '00:00');

  assert.equal(parseVideoUrl('https://www.instagram.com/reel/ABC123/')?.type, 'instagram');
  const yt = parseVideoUrl('https://youtu.be/dQw4w9WgXcQ');
  assert.equal(yt?.type, 'youtube');
  assert.ok(yt?.embedUrl.includes('youtube.com/embed/dQw4w9WgXcQ'));
  assert.equal(parseVideoUrl('https://example.com/clip.mp4')?.type, 'direct');
  assert.equal(parseVideoUrl(''), null);
});

test('RestTimer unlocks audio, plays audio file with mute support, and falls back to Web Audio beep', () => {
  let createdOscillators = 0;
  let resumedCalls = 0;
  let bufferStarted = 0;
  const startedBuffers = [];

  class MockAudioContext {
    constructor() {
      this.state = 'suspended';
      this.currentTime = 1.0;
      this.destination = {};
    }
    resume() {
      resumedCalls++;
      this.state = 'running';
      return Promise.resolve();
    }
    createBuffer() {
      return { isSilentUnlock: true };
    }
    createBufferSource() {
      const node = {
        buffer: null,
        connect() {},
        start() {
          bufferStarted++;
          startedBuffers.push(node.buffer);
        }
      };
      return node;
    }
    createOscillator() {
      createdOscillators++;
      return {
        type: 'sine',
        frequency: { setValueAtTime() {} },
        connect() {},
        start() {},
        stop() {}
      };
    }
    createGain() {
      return {
        gain: {
          setValueAtTime() {},
          exponentialRampToValueAtTime() {}
        },
        connect() {}
      };
    }
  }

  const prevWindow = globalThis.window;
  globalThis.window = { AudioContext: MockAudioContext };
  try {
    let soundEnabled = true;
    const timer = new RestTimer({
      getSettings: () => ({ soundEnabled, vibrateEnabled: false }),
      onTick: () => {},
      onComplete: () => {}
    });

    timer.unlockAudio();
    assert.ok(resumedCalls >= 1);
    assert.equal(bufferStarted, 1);

    // 1. Plays loaded audio buffer when unmuted
    const fakeDecodedAudio = { isDecodedMp3: true };
    timer._finishAudioBuffer = fakeDecodedAudio;
    timer.playFinishChime();
    assert.equal(bufferStarted, 2);
    assert.equal(startedBuffers[1], fakeDecodedAudio);
    assert.equal(createdOscillators, 0);

    // 2. Respects Mute setting
    soundEnabled = false;
    timer.playFinishChime();
    assert.equal(bufferStarted, 2);
    assert.equal(createdOscillators, 0);

    // 3. Falls back to synthesized Web Audio beep if file playback is unavailable
    soundEnabled = true;
    timer._finishAudioBuffer = null;
    timer.playFinishChime();
    assert.equal(createdOscillators, 3);
    assert.ok(!DEFAULT_SETTINGS.autoStartTimer);
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});

// 5. Backup sanitization
test('Backup payload sanitization validates structure and falls back cleanly', () => {
  const clean = sanitizeBackupPayload({
    categories: [{ id: 'c1', name: 'Core', color: '#fff' }],
    exercises: [{ id: 'e1', name: 'Plank', muscleIds: ['c1'] }],
    workouts: [{ dateKey: '2026-12-12', entries: [] }],
    settings: { unit: 'lb' }
  });
  assert.equal(clean.settings.unit, 'lb');
  assert.equal(clean.settings.defaultRestSeconds, 90);
  assert.deepEqual(clean.exercises[0].splits, []);
  assert.equal(clean.exercises[0].style, '');
  assert.throws(() => sanitizeBackupPayload(null));
});

await test('Full Backup ZIP export and import round-trips exercises, logs, and video blobs', async () => {
  const sampleBytes = new Uint8Array([0, 1, 2, 3, 250, 251, 252]);
  const videoBlob = new Blob([sampleBytes], { type: 'video/mp4' });
  const exercises = [
    {
      id: 'ex-1',
      name: 'Bulgarian Split Squat',
      muscleIds: ['legs', 'glutes'],
      splits: ['Legs'],
      style: 'HANIK',
      notes: 'Control eccentric',
      videoUrl: '',
      hasLocalVideo: true,
      thumbnailDataUrl: 'data:image/jpeg;base64,abc',
      createdAt: '2026-12-17T00:00:00.000Z'
    },
    {
      id: 'ex-2',
      name: 'Plank',
      muscleIds: ['core'],
      notes: '',
      videoUrl: '',
      hasLocalVideo: false,
      thumbnailDataUrl: '',
      createdAt: '2026-12-17T00:00:01.000Z'
    }
  ];
  const workouts = [
    {
      dateKey: '2026-12-17',
      entries: [{ exerciseId: 'ex-1', sets: [{ id: 's1', weight: 20, reps: 10, note: '' }] }]
    }
  ];

  const { zipUint8, filename, exerciseCount, videoCount, manifest } = await createFullBackupZip({
    categories: DEFAULT_CATEGORIES,
    exercises,
    workouts,
    settings: DEFAULT_SETTINGS,
    videoRecords: [{ exerciseId: 'ex-1', blob: videoBlob, mimeType: 'video/mp4', size: sampleBytes.length }]
  });

  assert.match(filename, /^fitclips-backup-\d{4}-\d{2}-\d{2}\.zip$/);
  assert.equal(exerciseCount, 2);
  assert.equal(videoCount, 1);
  assert.ok(manifest.exercises[0].videoFile.startsWith('videos/'));

  const restored = await parseFullBackupZip(zipUint8);
  assert.equal(restored.exercises.length, 2);
  assert.equal(restored.exercises[0].hasLocalVideo, true);
  assert.deepEqual(restored.exercises[0].splits, ['Legs']);
  assert.equal(restored.exercises[0].style, 'HANIK');
  assert.equal(restored.exercises[1].hasLocalVideo, false);
  assert.deepEqual(restored.exercises[1].splits, []);
  assert.equal(restored.exercises[1].style, '');
  assert.equal(restored.workouts.length, 1);
  assert.equal(restored.videoRecords.length, 1);
  assert.equal(restored.videoRecords[0].exerciseId, 'ex-1');
  assert.equal(restored.videoRecords[0].mimeType, 'video/mp4');
  const restoredBytes = new Uint8Array(await restored.videoRecords[0].blob.arrayBuffer());
  assert.deepEqual([...restoredBytes], [...sampleBytes]);
});

// 6. Static DOM ID & JS syntax verification
await test('All getElementById targets in js/app.js exist in index.html', () => {
  const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(rootDir, 'js', 'app.js'), 'utf8');
  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const referencedIds = [...appJs.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]);
  const missing = referencedIds.filter((id) => !htmlIds.has(id) && id !== 'modal-video-slot');
  assert.deepEqual(missing, [], `Missing DOM IDs in index.html: ${missing.join(', ')}`);
});

await test('All JS files pass Node syntax checks and PWA assets exist', () => {
  const jsFiles = ['js/core.js', 'js/db.js', 'js/timer.js', 'js/backup.js', 'js/vendor/fflate.js', 'js/app.js', 'sw.js'];
  for (const rel of jsFiles) {
    execFileSync(process.execPath, ['--check', path.join(rootDir, rel)]);
  }
  const requiredFiles = ['index.html', 'manifest.json', 'icon.svg', 'css/styles.css', 'README.md', 'assets/bipzatajmer.mp3.mp4'];
  for (const rel of requiredFiles) {
    assert.ok(fs.existsSync(path.join(rootDir, rel)), `Missing file: ${rel}`);
  }
});

console.log(`\n${passed} checks passed.`);
