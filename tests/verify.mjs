import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_CATEGORIES,
  DEFAULT_EQUIPMENT,
  DEFAULT_EXERCISES,
  DEFAULT_SETTINGS,
  SPLIT_COLORS,
  clampTimerGain,
  normalizeVideoLoop,
  formatDateKey,
  parseDateKey,
  shiftDateKey,
  formatHumanDate,
  getMonthGrid,
  matchesSplitFilter,
  filterExercises,
  estimate1RM,
  getPreviousSession,
  getExerciseHistory,
  computeExercisePRs,
  isSetPR,
  getDaySummary,
  recommendExercises,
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
await test('Date formatting, parsing, and shifting stay in local calendar days', () => {
  const dt = parseDateKey('2026-12-12');
  assert.equal(formatDateKey(dt), '2026-12-12');
  assert.equal(shiftDateKey('2026-12-31', 1), '2027-01-01');
  assert.equal(shiftDateKey('2026-03-01', -1), '2026-02-28');
  assert.equal(formatHumanDate('2026-12-12', '2026-12-12'), 'Today');
  assert.equal(formatHumanDate('2026-12-11', '2026-12-12'), 'Yesterday');
  assert.equal(formatHumanDate('2026-12-13', '2026-12-12'), 'Tomorrow');
});

await test('Calendar month grid is Monday-first and complete rows of 7', () => {
  const grid = getMonthGrid(2026, 11, '2026-12-12');
  assert.equal(grid.length % 7, 0);
  assert.equal(grid[0].dateKey, '2026-11-30');
  assert.equal(grid[1].dateKey, '2026-12-01');
  assert.equal(grid.find((c) => c.dateKey === '2026-12-12')?.isToday, true);
  assert.equal(grid.filter((c) => c.inCurrentMonth).length, 31);
});

// 2. Splits (Any/Exact), Style, and Equipment filtering
await test('Split Any/Exact, Style (HANIK/KLASIK), and Equipment filters work with backwards compatibility', () => {
  const mixed = [
    { id: '1', name: 'Bench Press', splits: ['Push'], style: 'KLASIK', equipmentIds: ['eq-barbell'] },
    { id: '2', name: 'Kettlebell Clean & Press', splits: ['Pull', 'Push'], style: 'HANIK', equipmentIds: ['eq-kettlebell'] },
    { id: '3', name: 'Thruster', splits: ['Push', 'Legs'], style: 'HANIK', equipmentIds: ['eq-barbell', 'eq-kettlebell'] },
    { id: '4', name: 'Lat Pulldown', splits: ['Pull'], style: 'KLASIK', equipmentIds: ['eq-cable'] },
    { id: '5', name: 'Legacy Plank' }, // missing splits, style, equipmentIds
    { id: '6', name: 'Burpee Pull-Up', splits: ['Push', 'Pull', 'Legs'], style: 'HANIK', equipmentIds: [] }
  ];

  // Empty split selection returns all exercises
  assert.equal(filterExercises(mixed, {}).length, 6);

  // Direct matchesSplitFilter checks (order-insensitive & deduplicated)
  assert.equal(matchesSplitFilter(['pull', 'push', 'Push'], ['Push', 'Pull'], 'exact'), true);
  assert.equal(matchesSplitFilter(['Push', 'Pull', 'Legs'], ['Push', 'Pull'], 'exact'), false);
  assert.equal(matchesSplitFilter(['Push'], ['Push', 'Pull'], 'exact'), false);
  assert.equal(matchesSplitFilter([], [], 'exact'), true);

  // Split Any (OR): Push + Pull matches 1, 2, 3, 4, 6
  assert.deepEqual(
    filterExercises(mixed, { splits: ['Push', 'Pull'], splitMatchMode: 'any' }).map((e) => e.id),
    ['1', '6', '2', '4', '3']
  );

  // Split Exact: Push + Pull strictly matches ONLY ['Push', 'Pull'] (2), never ['Push', 'Pull', 'Legs'] (6) or ['Push'] (1)
  assert.deepEqual(
    filterExercises(mixed, { splits: ['Push', 'Pull'], splitMatchMode: 'exact' }).map((e) => e.id),
    ['2']
  );

  // Single split Exact: Pull strictly matches ONLY ['Pull'] (4), never ['Push', 'Pull'] (2) or ['Push', 'Pull', 'Legs'] (6)
  assert.deepEqual(
    filterExercises(mixed, { splits: ['Pull'], splitMatchMode: 'exact' }).map((e) => e.id),
    ['4']
  );

  // Style OR logic
  assert.deepEqual(filterExercises(mixed, { styles: ['HANIK'] }).map((e) => e.id), ['6', '2', '3']);
  assert.deepEqual(filterExercises(mixed, { styles: ['HANIK', 'KLASIK'] }).map((e) => e.id), ['1', '6', '2', '4', '3']);

  // Dynamic equipment filter
  assert.deepEqual(filterExercises(mixed, { equipmentIds: ['eq-barbell'] }).map((e) => e.id), ['1', '3']);

  // Combined query + split + style + equipment
  assert.deepEqual(
    filterExercises(mixed, { query: 'thruster', splits: ['Push', 'Legs'], splitMatchMode: 'exact', styles: ['HANIK'], equipmentIds: ['eq-kettlebell'] }).map((e) => e.id),
    ['3']
  );
});

// 3. History, previous session, PR detection & Split-based Calendar Day Summary
await test('Previous session, PR detection, and split-colored day summary compute accurately', () => {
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
  assert.equal(isSetPR({ id: 's4', weight: 16, reps: 3 }, workouts, 'ex-turkish-getup'), false);

  const exMap = new Map(DEFAULT_EXERCISES.map((e) => [e.id, e]));
  const summary = getDaySummary(workouts[1], exMap);
  assert.equal(summary.exerciseCount, 2);
  assert.equal(summary.setCount, 2);
  assert.equal(summary.totalVolume, 24 * 12 + 16 * 3);
  // Turkish Get-Up (Push, Pull) + KB Swing (Pull, Legs) -> Push + Pull + Legs
  assert.deepEqual(summary.splits, ['Push', 'Pull', 'Legs']);
  assert.equal(summary.splitLabel, 'Push + Pull + Legs');
  assert.equal(summary.splitItems[0].color, SPLIT_COLORS.Push);
});

// 4. Offline 3-item Recommender
await test('Offline exercise recommender returns up to 3 items in Smart Random and By Split Any/Exact modes', () => {
  const pool = [
    { id: 'a', name: 'A', splits: ['Push'] },
    { id: 'b', name: 'B', splits: ['Pull'] },
    { id: 'c', name: 'C', splits: ['Legs'] },
    { id: 'd', name: 'D', splits: ['Push', 'Legs'] },
    { id: 'e', name: 'E', splits: ['Legs', 'Push'] },
    { id: 'f', name: 'F', splits: ['Push', 'Pull', 'Legs'] }
  ];
  const workouts = [
    { dateKey: '2026-12-22', entries: [{ exerciseId: 'a', sets: [{ id: 's', weight: 10, reps: 10 }] }] }
  ];

  const smart = recommendExercises({
    exercises: pool,
    workouts,
    mode: 'smart',
    count: 3,
    todayKey: '2026-12-22',
    rng: () => 0.5
  });
  assert.equal(smart.length, 3);
  assert.equal(new Set(smart.map((x) => x.id)).size, 3);

  // Exact mode must exclude 'f' (['Push', 'Pull', 'Legs']) and 'a' (['Push'])
  const splitExact = recommendExercises({
    exercises: pool,
    workouts,
    mode: 'split',
    splits: ['Push', 'Legs'],
    splitMatchMode: 'exact',
    count: 3,
    todayKey: '2026-12-22'
  });
  assert.deepEqual(splitExact.map((x) => x.id).sort(), ['d', 'e']);

  // Single split Exact mode must return only 'a' (['Push'])
  const singleSplitExact = recommendExercises({
    exercises: pool,
    workouts,
    mode: 'split',
    splits: ['Push'],
    splitMatchMode: 'exact',
    count: 3,
    todayKey: '2026-12-22'
  });
  assert.deepEqual(singleSplitExact.map((x) => x.id), ['a']);

  const splitAny = recommendExercises({
    exercises: pool,
    workouts,
    mode: 'split',
    splits: ['Push', 'Legs'],
    splitMatchMode: 'any',
    count: 3,
    todayKey: '2026-12-22'
  });
  assert.equal(splitAny.length, 3);
  assert.ok(splitAny.every((x) => x.splits.includes('Push') || x.splits.includes('Legs')));
});

// 5. Timer, Gain + Limiter, Video URL & Loop markers
await test('Timer formatting, gain clamping, video URL detection, and Od-Do loop normalization work', () => {
  assert.equal(formatTimer(90), '01:30');
  assert.equal(formatTimer(5), '00:05');
  assert.equal(formatTimer(-3), '00:00');

  assert.equal(clampTimerGain(0.1), 0.5);
  assert.equal(clampTimerGain(2.5), 2.5);
  assert.equal(clampTimerGain(5.0), 3.0);
  assert.equal(clampTimerGain('bad'), 1.0);

  assert.deepEqual(normalizeVideoLoop('1.24', '5.68'), { videoStart: 1.2, videoEnd: 5.7 });
  assert.deepEqual(normalizeVideoLoop('5', '3'), { videoStart: 5, videoEnd: null });
  assert.deepEqual(normalizeVideoLoop('', ''), { videoStart: null, videoEnd: null });

  assert.equal(parseVideoUrl('https://www.instagram.com/reel/ABC123/')?.type, 'instagram');
  const yt = parseVideoUrl('https://youtu.be/dQw4w9WgXcQ');
  assert.equal(yt?.type, 'youtube');
  assert.ok(yt?.embedUrl.includes('youtube.com/embed/dQw4w9WgXcQ'));
  assert.equal(parseVideoUrl('https://example.com/clip.mp4')?.type, 'direct');
  assert.equal(parseVideoUrl(''), null);
});

await test('RestTimer routes audio through GainNode + DynamicsCompressorNode limiter and respects mute', () => {
  let createdOscillators = 0;
  let resumedCalls = 0;
  let bufferStarted = 0;
  let compressorCreated = 0;
  let lastGainValue = null;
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
    createDynamicsCompressor() {
      compressorCreated++;
      return {
        threshold: { value: 0 },
        knee: { value: 0 },
        ratio: { value: 0 },
        attack: { value: 0 },
        release: { value: 0 },
        connect() {}
      };
    }
    createGain() {
      const g = {
        gain: {
          value: 1,
          setValueAtTime() {},
          exponentialRampToValueAtTime() {}
        },
        connect() {}
      };
      return new Proxy(g, {
        get(target, prop) {
          if (prop === 'gain') {
            return new Proxy(target.gain, {
              set(gt, gp, val) {
                if (gp === 'value') lastGainValue = val;
                gt[gp] = val;
                return true;
              }
            });
          }
          return target[prop];
        }
      });
    }
  }

  const prevWindow = globalThis.window;
  globalThis.window = { AudioContext: MockAudioContext };
  try {
    let soundEnabled = true;
    let timerGain = 2.5;
    const timer = new RestTimer({
      getSettings: () => ({ soundEnabled, timerGain, vibrateEnabled: false }),
      onTick: () => {},
      onComplete: () => {}
    });

    timer.unlockAudio();
    assert.ok(resumedCalls >= 1);
    assert.equal(bufferStarted, 1);

    const fakeDecodedAudio = { isDecodedMp3: true };
    timer._finishAudioBuffer = fakeDecodedAudio;
    timer.playFinishChime();
    assert.equal(bufferStarted, 2);
    assert.equal(startedBuffers[1], fakeDecodedAudio);
    assert.equal(compressorCreated, 1);
    assert.equal(lastGainValue, 2.5);
    assert.equal(createdOscillators, 0);

    soundEnabled = false;
    timer.playFinishChime();
    assert.equal(bufferStarted, 2);
    assert.equal(createdOscillators, 0);

    soundEnabled = true;
    timerGain = 9.0; // clamps to 3.0
    timer._finishAudioBuffer = null;
    timer.playFinishChime();
    assert.equal(createdOscillators, 3);
    assert.equal(compressorCreated, 2);
    assert.equal(lastGainValue, 3.0);
    assert.ok(!DEFAULT_SETTINGS.autoStartTimer);
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});

// 6. Backup sanitization & Full ZIP round-trip
await test('Backup payload sanitization validates structure and falls back cleanly', () => {
  const clean = sanitizeBackupPayload({
    categories: [{ id: 'c1', name: 'Core', color: '#fff' }],
    exercises: [{ id: 'e1', name: 'Plank', muscleIds: ['c1'] }],
    workouts: [{ dateKey: '2026-12-12', entries: [] }],
    settings: { unit: 'lb', timerGain: 4.5 }
  });
  assert.equal(clean.settings.unit, 'lb');
  assert.equal(clean.settings.defaultRestSeconds, 90);
  assert.equal(clean.settings.timerGain, 3.0);
  assert.deepEqual(clean.equipment, []);
  assert.deepEqual(clean.exercises[0].splits, []);
  assert.equal(clean.exercises[0].style, '');
  assert.deepEqual(clean.exercises[0].equipmentIds, []);
  assert.deepEqual(clean.exercises[0].alternativeIds, []);
  assert.equal(clean.exercises[0].videoStart, null);
  assert.equal(clean.exercises[0].videoEnd, null);
  assert.throws(() => sanitizeBackupPayload(null));
});

await test('Full Backup ZIP export and import round-trips exercises, equipment, alternatives, video loop, and blobs', async () => {
  const sampleBytes = new Uint8Array([0, 1, 2, 3, 250, 251, 252]);
  const videoBlob = new Blob([sampleBytes], { type: 'video/mp4' });
  const exercises = [
    {
      id: 'ex-1',
      name: 'Bulgarian Split Squat',
      splits: ['Legs'],
      style: 'HANIK',
      equipmentIds: ['eq-dumbbell'],
      alternativeIds: ['ex-2'],
      notes: 'Control eccentric',
      videoUrl: '',
      videoStart: 1.5,
      videoEnd: 6.2,
      hasLocalVideo: true,
      thumbnailDataUrl: 'data:image/jpeg;base64,abc',
      createdAt: '2026-12-17T00:00:00.000Z'
    },
    {
      id: 'ex-2',
      name: 'Goblet Squat',
      splits: ['Legs'],
      style: 'KLASIK',
      equipmentIds: ['eq-kettlebell'],
      alternativeIds: ['ex-1'],
      notes: '',
      videoUrl: '',
      videoStart: null,
      videoEnd: null,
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
    equipment: DEFAULT_EQUIPMENT,
    exercises,
    workouts,
    settings: { ...DEFAULT_SETTINGS, timerGain: 2.0, timerNotifyMessage: 'Go lift!' },
    videoRecords: [{ exerciseId: 'ex-1', blob: videoBlob, mimeType: 'video/mp4', size: sampleBytes.length }]
  });

  assert.match(filename, /^fitclips-backup-\d{4}-\d{2}-\d{2}\.zip$/);
  assert.equal(exerciseCount, 2);
  assert.equal(videoCount, 1);
  assert.ok(manifest.exercises[0].videoFile.startsWith('videos/'));

  const restored = await parseFullBackupZip(zipUint8);
  assert.equal(restored.equipment.length, DEFAULT_EQUIPMENT.length);
  assert.equal(restored.exercises.length, 2);
  assert.equal(restored.exercises[0].hasLocalVideo, true);
  assert.deepEqual(restored.exercises[0].splits, ['Legs']);
  assert.equal(restored.exercises[0].style, 'HANIK');
  assert.deepEqual(restored.exercises[0].equipmentIds, ['eq-dumbbell']);
  assert.deepEqual(restored.exercises[0].alternativeIds, ['ex-2']);
  assert.equal(restored.exercises[0].videoStart, 1.5);
  assert.equal(restored.exercises[0].videoEnd, 6.2);
  assert.equal(restored.settings.timerGain, 2.0);
  assert.equal(restored.settings.timerNotifyMessage, 'Go lift!');
  assert.equal(restored.workouts.length, 1);
  assert.equal(restored.videoRecords.length, 1);
  const restoredBytes = new Uint8Array(await restored.videoRecords[0].blob.arrayBuffer());
  assert.deepEqual([...restoredBytes], [...sampleBytes]);
});

// 7. Static DOM ID & JS syntax verification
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
