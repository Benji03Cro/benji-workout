// Pure business logic for FitClips (DOM-free for easy testing & portability)

export const EXERCISE_SPLITS = ['Push', 'Pull', 'Legs'];
export const SPLIT_COLORS = {
  Push: '#fb7185',
  Pull: '#38bdf8',
  Legs: '#22c55e'
};
export const EXERCISE_STYLES = ['HANIK', 'KLASIK'];

// Kept for backward compatibility when importing older backups
export const DEFAULT_CATEGORIES = [
  { id: 'legs', name: 'Legs', color: '#38bdf8' },
  { id: 'glutes', name: 'Glutes', color: '#f472b6' },
  { id: 'core', name: 'Core', color: '#facc15' },
  { id: 'back', name: 'Back', color: '#818cf8' },
  { id: 'chest', name: 'Chest', color: '#fb7185' },
  { id: 'shoulders', name: 'Shoulders', color: '#fb923c' },
  { id: 'arms', name: 'Arms', color: '#a78bfa' },
  { id: 'full-body', name: 'Full Body', color: '#22c55e' },
  { id: 'mobility', name: 'Mobility', color: '#2dd4bf' },
  { id: 'conditioning', name: 'Conditioning', color: '#ef4444' }
];

export const DEFAULT_EQUIPMENT = [
  { id: 'eq-kettlebell', name: 'Kettlebell' },
  { id: 'eq-barbell', name: 'Barbell' },
  { id: 'eq-dumbbell', name: 'Dumbbell' },
  { id: 'eq-cable', name: 'Cable Machine' }
];

export const DEFAULT_EXERCISES = [
  {
    id: 'ex-turkish-getup',
    name: 'Turkish Get-Up',
    splits: ['Push', 'Pull'],
    style: 'HANIK',
    equipmentIds: ['eq-kettlebell'],
    alternativeIds: [],
    notes: 'Keep eyes on the bell, lock elbow, move slowly through each transition.',
    videoUrl: '',
    videoStart: null,
    videoEnd: null,
    hasLocalVideo: false,
    thumbnailDataUrl: '',
    createdAt: '2026-01-01T00:00:00.000Z'
  },
  {
    id: 'ex-bulgarian-split-squat',
    name: 'Bulgarian Split Squat',
    splits: ['Legs'],
    style: 'KLASIK',
    equipmentIds: ['eq-dumbbell'],
    alternativeIds: [],
    notes: 'Slight forward torso lean for glute bias; control the eccentric 3s.',
    videoUrl: '',
    videoStart: null,
    videoEnd: null,
    hasLocalVideo: false,
    thumbnailDataUrl: '',
    createdAt: '2026-01-01T00:00:01.000Z'
  },
  {
    id: 'ex-kb-swing',
    name: 'Kettlebell Swing',
    splits: ['Pull', 'Legs'],
    style: 'HANIK',
    equipmentIds: ['eq-kettlebell'],
    alternativeIds: [],
    notes: 'Explosive hip hinge, not a squat. Snap hips and brace abs at top.',
    videoUrl: '',
    videoStart: null,
    videoEnd: null,
    hasLocalVideo: false,
    thumbnailDataUrl: '',
    createdAt: '2026-01-01T00:00:02.000Z'
  },
  {
    id: 'ex-copenhagen-plank',
    name: 'Copenhagen Plank',
    splits: ['Legs'],
    style: 'HANIK',
    equipmentIds: [],
    alternativeIds: [],
    notes: 'Stack hips, press top inner thigh into bench, keep body straight.',
    videoUrl: '',
    videoStart: null,
    videoEnd: null,
    hasLocalVideo: false,
    thumbnailDataUrl: '',
    createdAt: '2026-01-01T00:00:03.000Z'
  }
];

const SPLIT_CANONICAL_MAP = new Map(EXERCISE_SPLITS.map((s) => [s.toLowerCase(), s]));
const STYLE_CANONICAL_MAP = new Map(EXERCISE_STYLES.map((s) => [s.toLowerCase(), s]));

export function normalizeExerciseSplits(splits) {
  if (!Array.isArray(splits)) return [];
  const out = [];
  for (const raw of splits) {
    const canon = SPLIT_CANONICAL_MAP.get(String(raw || '').trim().toLowerCase());
    if (canon && !out.includes(canon)) out.push(canon);
  }
  return EXERCISE_SPLITS.filter((s) => out.includes(s));
}

export function normalizeExerciseStyle(style) {
  return STYLE_CANONICAL_MAP.get(String(style || '').trim().toLowerCase()) || '';
}

export function normalizeIdList(ids, excludeId = null) {
  if (!Array.isArray(ids)) return [];
  const out = [];
  for (const raw of ids) {
    const id = String(raw || '').trim();
    if (!id || (excludeId && id === excludeId) || out.includes(id)) continue;
    out.push(id);
  }
  return out;
}

export function normalizeVideoLoop(videoStart, videoEnd) {
  const startRaw = videoStart === '' || videoStart === null || videoStart === undefined ? null : Number(videoStart);
  const endRaw = videoEnd === '' || videoEnd === null || videoEnd === undefined ? null : Number(videoEnd);
  const start = Number.isFinite(startRaw) && startRaw >= 0 ? Math.round(startRaw * 10) / 10 : null;
  let end = Number.isFinite(endRaw) && endRaw > 0 ? Math.round(endRaw * 10) / 10 : null;
  if (end !== null && start !== null && end <= start) {
    end = null;
  }
  return { videoStart: start, videoEnd: end };
}

export function normalizeExerciseRecord(ex) {
  const { videoStart, videoEnd } = normalizeVideoLoop(ex?.videoStart, ex?.videoEnd);
  return {
    ...ex,
    splits: normalizeExerciseSplits(ex?.splits),
    style: normalizeExerciseStyle(ex?.style),
    equipmentIds: normalizeIdList(ex?.equipmentIds),
    alternativeIds: normalizeIdList(ex?.alternativeIds, ex?.id),
    videoStart,
    videoEnd
  };
}

export function clampTimerGain(gain) {
  const num = Number(gain);
  if (!Number.isFinite(num)) return 1.0;
  return Math.min(3.0, Math.max(0.5, Math.round(num * 100) / 100));
}

export const DEFAULT_SETTINGS = {
  unit: 'kg',
  defaultRestSeconds: 90,
  soundEnabled: true,
  vibrateEnabled: true,
  timerGain: 1.0,
  timerNotifyEnabled: true,
  timerNotifyMessage: 'Rest finished — next set!'
};

export function createId(prefix = 'id') {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

export function formatDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseDateKey(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function shiftDateKey(dateKey, deltaDays) {
  const dt = parseDateKey(dateKey);
  dt.setDate(dt.getDate() + deltaDays);
  return formatDateKey(dt);
}

export function formatHumanDate(dateKey, todayKey = formatDateKey(new Date())) {
  if (dateKey === todayKey) return 'Today';
  if (dateKey === shiftDateKey(todayKey, -1)) return 'Yesterday';
  if (dateKey === shiftDateKey(todayKey, 1)) return 'Tomorrow';
  const dt = parseDateKey(dateKey);
  return dt.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric'
  });
}

export function formatMonthTitle(year, monthIndex) {
  return new Date(year, monthIndex, 1).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric'
  });
}

/**
 * Generates a Monday-first 6-week (or 5-week) calendar grid for a given year & 0-indexed month.
 */
export function getMonthGrid(year, monthIndex, todayKey = formatDateKey(new Date())) {
  const firstOfMonth = new Date(year, monthIndex, 1);
  // JS getDay(): 0=Sun..6=Sat -> convert to Monday-first: 0=Mon..6=Sun
  const startWeekday = (firstOfMonth.getDay() + 6) % 7;
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const totalCells = Math.ceil((startWeekday + daysInMonth) / 7) * 7;

  const cells = [];
  for (let i = 0; i < totalCells; i++) {
    const cellDate = new Date(year, monthIndex, 1 - startWeekday + i);
    const dateKey = formatDateKey(cellDate);
    cells.push({
      dateKey,
      day: cellDate.getDate(),
      inCurrentMonth: cellDate.getMonth() === monthIndex,
      isToday: dateKey === todayKey
    });
  }
  return cells;
}

/**
 * Checks whether an exercise's splits match the selected splits under
 * 'any' (OR) or 'exact' (strict deduplicated set equality) mode.
 */
export function matchesSplitFilter(exerciseSplits, selectedSplits, splitMatchMode = 'any') {
  const activeSplits = normalizeExerciseSplits(selectedSplits);
  if (activeSplits.length === 0) return true;
  const exSplits = normalizeExerciseSplits(exerciseSplits);
  if (splitMatchMode === 'exact') {
    return exSplits.length === activeSplits.length && activeSplits.every((s, idx) => exSplits[idx] === s);
  }
  return activeSplits.some((s) => exSplits.includes(s));
}

/**
 * Filters exercises by text query, movement splits (Any=OR / Exact=strict set match),
 * exercise styles (OR), and custom equipment tags (OR).
 */
export function filterExercises(
  exercises,
  {
    query = '',
    splits = [],
    splitMatchMode = 'any',
    styles = [],
    equipmentIds = []
  } = {}
) {
  const q = query.trim().toLowerCase();
  const activeSplits = normalizeExerciseSplits(splits);
  const activeStyles = Array.isArray(styles)
    ? styles.map(normalizeExerciseStyle).filter(Boolean)
    : [];
  const activeEquipment = normalizeIdList(equipmentIds);

  return exercises
    .filter((ex) => {
      if (q) {
        const hay = `${ex.name} ${ex.notes || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (!matchesSplitFilter(ex.splits, activeSplits, splitMatchMode)) {
        return false;
      }
      if (activeStyles.length > 0) {
        const exStyle = normalizeExerciseStyle(ex.style);
        if (!activeStyles.includes(exStyle)) return false;
      }
      if (activeEquipment.length > 0) {
        const exEquipment = normalizeIdList(ex.equipmentIds);
        if (!activeEquipment.some((id) => exEquipment.includes(id))) return false;
      }
      return true;
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function estimate1RM(weight, reps) {
  const w = Number(weight) || 0;
  const r = Number(reps) || 0;
  if (w <= 0 || r <= 0) return 0;
  if (r === 1) return w;
  return Math.round(w * (1 + r / 30) * 10) / 10;
}

/**
 * Finds the most recent workout session for an exercise strictly before `beforeDateKey`.
 */
export function getPreviousSession(workouts, exerciseId, beforeDateKey) {
  const matching = workouts
    .filter((w) => w.dateKey < beforeDateKey)
    .sort((a, b) => b.dateKey.localeCompare(a.dateKey));

  for (const w of matching) {
    const entry = (w.entries || []).find((e) => e.exerciseId === exerciseId && (e.sets || []).length > 0);
    if (entry) {
      return { dateKey: w.dateKey, sets: entry.sets };
    }
  }
  return null;
}

/**
 * Returns full chronological history (newest first) for one exercise across all workouts.
 */
export function getExerciseHistory(workouts, exerciseId) {
  return workouts
    .map((w) => {
      const entry = (w.entries || []).find((e) => e.exerciseId === exerciseId && (e.sets || []).length > 0);
      return entry ? { dateKey: w.dateKey, sets: entry.sets } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.dateKey.localeCompare(a.dateKey));
}

/**
 * Computes best weight & best est. 1RM across all sets of an exercise (optionally excluding one set).
 */
export function computeExercisePRs(workouts, exerciseId, excludeSetId = null) {
  let maxWeight = 0;
  let maxEst1RM = 0;
  let maxRepsAtBodyweight = 0;

  for (const w of workouts) {
    for (const entry of w.entries || []) {
      if (entry.exerciseId !== exerciseId) continue;
      for (const s of entry.sets || []) {
        if (excludeSetId && s.id === excludeSetId) continue;
        const wt = Number(s.weight) || 0;
        const rp = Number(s.reps) || 0;
        if (wt > maxWeight) maxWeight = wt;
        const e1rm = estimate1RM(wt, rp);
        if (e1rm > maxEst1RM) maxEst1RM = e1rm;
        if (wt === 0 && rp > maxRepsAtBodyweight) maxRepsAtBodyweight = rp;
      }
    }
  }
  return { maxWeight, maxEst1RM, maxRepsAtBodyweight };
}

export function isSetPR(set, workouts, exerciseId) {
  const wt = Number(set.weight) || 0;
  const rp = Number(set.reps) || 0;
  if (rp <= 0) return false;
  const prior = computeExercisePRs(workouts, exerciseId, set.id);
  if (wt > 0) {
    if (prior.maxWeight === 0 && prior.maxEst1RM === 0) return false; // first ever set isn't a "broken" PR
    return wt > prior.maxWeight || estimate1RM(wt, rp) > prior.maxEst1RM;
  }
  return prior.maxRepsAtBodyweight > 0 && rp > prior.maxRepsAtBodyweight;
}

/**
 * Summarizes a workout day for calendar split indicators & daily summary cards.
 * Uses only Push / Pull / Legs colors (no special colors for HANIK or KLASIK).
 */
export function getDaySummary(workout, exercisesById) {
  if (!workout || !Array.isArray(workout.entries) || workout.entries.length === 0) {
    return {
      exerciseCount: 0,
      setCount: 0,
      totalVolume: 0,
      splits: [],
      splitItems: [],
      splitLabel: ''
    };
  }

  let setCount = 0;
  let totalVolume = 0;
  const splitSet = new Set();
  let activeExerciseCount = 0;

  for (const entry of workout.entries) {
    const sets = entry.sets || [];
    if (sets.length > 0) activeExerciseCount++;
    for (const s of sets) {
      setCount++;
      totalVolume += (Number(s.weight) || 0) * (Number(s.reps) || 0);
    }
    const ex = exercisesById.get(entry.exerciseId);
    if (ex) {
      for (const sp of normalizeExerciseSplits(ex.splits)) {
        splitSet.add(sp);
      }
    }
  }

  const splits = EXERCISE_SPLITS.filter((sp) => splitSet.has(sp));
  const splitItems = splits.map((sp) => ({
    id: sp,
    name: sp,
    color: SPLIT_COLORS[sp]
  }));

  return {
    exerciseCount: activeExerciseCount || workout.entries.length,
    setCount,
    totalVolume: Math.round(totalVolume * 10) / 10,
    splits,
    splitItems,
    splitLabel: splits.join(' + ')
  };
}

/**
 * Maps each exerciseId to its most recent logged dateKey across workouts.
 */
export function getExerciseLastLoggedDates(workouts) {
  const map = new Map();
  for (const w of workouts || []) {
    if (!w || !w.dateKey) continue;
    for (const entry of w.entries || []) {
      const hasSets = Array.isArray(entry.sets) && entry.sets.length > 0;
      if (!hasSets && entry.exerciseId == null) continue;
      const prev = map.get(entry.exerciseId);
      if (!prev || w.dateKey > prev) {
        map.set(entry.exerciseId, w.dateKey);
      }
    }
  }
  return map;
}

function getRecencyWeight(lastDateKey, todayKey) {
  if (!lastDateKey) return 6; // Never logged -> strongest bias
  const diffMs = parseDateKey(todayKey).getTime() - parseDateKey(lastDateKey).getTime();
  const days = Math.max(0, Math.round(diffMs / 86400000));
  if (days >= 14) return 5;
  if (days >= 7) return 3.5;
  if (days >= 3) return 2;
  if (days >= 1) return 1.2;
  return 0.4; // Logged today -> lowest priority, still possible when pool is small
}

function weightedPickSubset(pool, lastLoggedMap, todayKey, count, rng) {
  const remaining = [...pool];
  const picked = [];
  while (remaining.length > 0 && picked.length < count) {
    const weights = remaining.map((ex) => getRecencyWeight(lastLoggedMap.get(ex.id), todayKey));
    const total = weights.reduce((acc, w) => acc + w, 0);
    let target = (typeof rng === 'function' ? rng() : Math.random()) * total;
    let chosenIdx = remaining.length - 1;
    for (let i = 0; i < remaining.length; i++) {
      target -= weights[i];
      if (target <= 0) {
        chosenIdx = i;
        break;
      }
    }
    picked.push(remaining.splice(chosenIdx, 1)[0]);
  }
  return picked;
}

/**
 * Generates up to `count` (default 3) offline exercise recommendations.
 * - mode 'smart': soft rotation bias toward exercises not logged recently.
 * - mode 'split': filters by chosen split(s) respecting `splitMatchMode` ('any' | 'exact'),
 *   then applies soft recency bias.
 */
export function recommendExercises({
  exercises = [],
  workouts = [],
  mode = 'smart',
  splits = [],
  splitMatchMode = 'any',
  excludeIds = [],
  count = 3,
  todayKey = formatDateKey(new Date()),
  rng = Math.random
} = {}) {
  const basePool =
    mode === 'split'
      ? filterExercises(exercises, { splits, splitMatchMode })
      : [...exercises];

  if (basePool.length === 0) return [];

  const lastLoggedMap = getExerciseLastLoggedDates(workouts);
  const excludeSet = new Set(Array.isArray(excludeIds) ? excludeIds : []);
  const freshPool = basePool.filter((ex) => !excludeSet.has(ex.id));

  const picked = weightedPickSubset(freshPool, lastLoggedMap, todayKey, count, rng);
  if (picked.length < count && freshPool.length < basePool.length) {
    const pickedIds = new Set(picked.map((e) => e.id));
    const fallbackPool = basePool.filter((ex) => !pickedIds.has(ex.id));
    picked.push(...weightedPickSubset(fallbackPool, lastLoggedMap, todayKey, count - picked.length, rng));
  }
  return picked;
}

export function formatTimer(totalSeconds) {
  const clamped = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function parseVideoUrl(rawUrl) {
  const url = (rawUrl || '').trim();
  if (!url) return null;

  let parsed;
  try {
    parsed = new URL(url.startsWith('http') ? url : `https://${url}`);
  } catch {
    return null;
  }

  const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
  const href = parsed.href;

  // YouTube
  if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtu.be') {
    let vid = '';
    if (host === 'youtu.be') {
      vid = parsed.pathname.slice(1).split('/')[0];
    } else if (parsed.pathname.startsWith('/shorts/')) {
      vid = parsed.pathname.split('/')[2] || '';
    } else {
      vid = parsed.searchParams.get('v') || '';
    }
    if (vid) {
      return {
        type: 'youtube',
        url: href,
        embedUrl: `https://www.youtube.com/embed/${encodeURIComponent(vid)}?rel=0`
      };
    }
  }

  // Instagram
  if (host === 'instagram.com' || host === 'instagr.am') {
    return { type: 'instagram', url: href };
  }

  // Direct video file
  if (/\.(mp4|webm|mov|m4v|ogg)(\?.*)?$/i.test(parsed.pathname)) {
    return { type: 'direct', url: href };
  }

  return { type: 'link', url: href };
}

export function sanitizeEquipmentList(equipment) {
  if (!Array.isArray(equipment)) return [];
  const seen = new Set();
  const out = [];
  for (const item of equipment) {
    if (!item || !item.id || !item.name) continue;
    const id = String(item.id).trim();
    const name = String(item.name).trim();
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name });
  }
  return out;
}

export function sanitizeBackupPayload(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Invalid backup file format.');
  }
  const categories = Array.isArray(payload.categories) && payload.categories.length > 0
    ? payload.categories.filter((c) => c && c.id && c.name)
    : DEFAULT_CATEGORIES;
  const equipment = Array.isArray(payload.equipment)
    ? sanitizeEquipmentList(payload.equipment)
    : [];
  const exercises = Array.isArray(payload.exercises)
    ? payload.exercises
        .filter((e) => e && e.id && e.name)
        .map((e) => normalizeExerciseRecord(e))
    : [];
  const workouts = Array.isArray(payload.workouts)
    ? payload.workouts.filter((w) => w && w.dateKey && Array.isArray(w.entries))
    : [];
  const mergedSettings = { ...DEFAULT_SETTINGS, ...(payload.settings || {}) };
  const settings = {
    ...mergedSettings,
    timerGain: clampTimerGain(mergedSettings.timerGain),
    timerNotifyEnabled: Boolean(mergedSettings.timerNotifyEnabled ?? true),
    timerNotifyMessage: String(mergedSettings.timerNotifyMessage || DEFAULT_SETTINGS.timerNotifyMessage).trim() ||
      DEFAULT_SETTINGS.timerNotifyMessage
  };

  return { categories, equipment, exercises, workouts, settings };
}
