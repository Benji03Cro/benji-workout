// Pure business logic for FitClips (DOM-free for easy testing & portability)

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

export const DEFAULT_EXERCISES = [
  {
    id: 'ex-turkish-getup',
    name: 'Turkish Get-Up',
    muscleIds: ['full-body', 'shoulders', 'core', 'glutes'],
    notes: 'Keep eyes on the bell, lock elbow, move slowly through each transition.',
    videoUrl: '',
    hasLocalVideo: false,
    thumbnailDataUrl: '',
    createdAt: '2026-01-01T00:00:00.000Z'
  },
  {
    id: 'ex-bulgarian-split-squat',
    name: 'Bulgarian Split Squat',
    muscleIds: ['legs', 'glutes', 'core'],
    notes: 'Slight forward torso lean for glute bias; control the eccentric 3s.',
    videoUrl: '',
    hasLocalVideo: false,
    thumbnailDataUrl: '',
    createdAt: '2026-01-01T00:00:01.000Z'
  },
  {
    id: 'ex-kb-swing',
    name: 'Kettlebell Swing',
    muscleIds: ['glutes', 'back', 'core', 'conditioning'],
    notes: 'Explosive hip hinge, not a squat. Snap hips and brace abs at top.',
    videoUrl: '',
    hasLocalVideo: false,
    thumbnailDataUrl: '',
    createdAt: '2026-01-01T00:00:02.000Z'
  },
  {
    id: 'ex-copenhagen-plank',
    name: 'Copenhagen Plank',
    muscleIds: ['core', 'legs', 'glutes'],
    notes: 'Stack hips, press top inner thigh into bench, keep body straight.',
    videoUrl: '',
    hasLocalVideo: false,
    thumbnailDataUrl: '',
    createdAt: '2026-01-01T00:00:03.000Z'
  }
];

export const EXERCISE_SPLITS = ['Push', 'Pull', 'Legs'];
export const EXERCISE_STYLES = ['HANIK', 'KLASIK'];

const SPLIT_CANONICAL_MAP = new Map(EXERCISE_SPLITS.map((s) => [s.toLowerCase(), s]));
const STYLE_CANONICAL_MAP = new Map(EXERCISE_STYLES.map((s) => [s.toLowerCase(), s]));

export function normalizeExerciseSplits(splits) {
  if (!Array.isArray(splits)) return [];
  const out = [];
  for (const raw of splits) {
    const canon = SPLIT_CANONICAL_MAP.get(String(raw || '').trim().toLowerCase());
    if (canon && !out.includes(canon)) out.push(canon);
  }
  return out;
}

export function normalizeExerciseStyle(style) {
  return STYLE_CANONICAL_MAP.get(String(style || '').trim().toLowerCase()) || '';
}

export const DEFAULT_SETTINGS = {
  unit: 'kg',
  defaultRestSeconds: 90,
  soundEnabled: true,
  vibrateEnabled: true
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
 * Filters exercises by text query, muscle category IDs, movement splits (OR), and exercise styles (OR).
 * matchMode: 'any' (at least one selected muscle) or 'all' (every selected muscle).
 */
export function filterExercises(
  exercises,
  { query = '', muscleIds = [], matchMode = 'any', splits = [], styles = [] } = {}
) {
  const q = query.trim().toLowerCase();
  const activeMuscles = Array.isArray(muscleIds) ? muscleIds.filter(Boolean) : [];
  const activeSplits = normalizeExerciseSplits(splits);
  const activeStyles = Array.isArray(styles)
    ? styles.map(normalizeExerciseStyle).filter(Boolean)
    : [];

  return exercises
    .filter((ex) => {
      if (q) {
        const hay = `${ex.name} ${ex.notes || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (activeSplits.length > 0) {
        const exSplits = normalizeExerciseSplits(ex.splits);
        if (!activeSplits.some((s) => exSplits.includes(s))) return false;
      }
      if (activeStyles.length > 0) {
        const exStyle = normalizeExerciseStyle(ex.style);
        if (!activeStyles.includes(exStyle)) return false;
      }
      if (activeMuscles.length > 0) {
        const exMuscles = ex.muscleIds || [];
        if (matchMode === 'all') {
          return activeMuscles.every((id) => exMuscles.includes(id));
        }
        return activeMuscles.some((id) => exMuscles.includes(id));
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
 * Summarizes a workout day for calendar dots & daily summary cards.
 */
export function getDaySummary(workout, exercisesById, categoriesById) {
  if (!workout || !Array.isArray(workout.entries) || workout.entries.length === 0) {
    return { exerciseCount: 0, setCount: 0, totalVolume: 0, muscleCategories: [] };
  }

  let setCount = 0;
  let totalVolume = 0;
  const muscleIdSet = new Set();
  let activeExerciseCount = 0;

  for (const entry of workout.entries) {
    const sets = entry.sets || [];
    if (sets.length > 0) activeExerciseCount++;
    for (const s of sets) {
      setCount++;
      totalVolume += (Number(s.weight) || 0) * (Number(s.reps) || 0);
    }
    const ex = exercisesById.get(entry.exerciseId);
    if (ex && Array.isArray(ex.muscleIds)) {
      for (const mId of ex.muscleIds) muscleIdSet.add(mId);
    }
  }

  const muscleCategories = [...muscleIdSet]
    .map((id) => categoriesById.get(id))
    .filter(Boolean);

  return {
    exerciseCount: activeExerciseCount || workout.entries.length,
    setCount,
    totalVolume: Math.round(totalVolume * 10) / 10,
    muscleCategories
  };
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

export function sanitizeBackupPayload(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Invalid backup file format.');
  }
  const categories = Array.isArray(payload.categories) && payload.categories.length > 0
    ? payload.categories.filter((c) => c && c.id && c.name)
    : DEFAULT_CATEGORIES;
  const exercises = Array.isArray(payload.exercises)
    ? payload.exercises
        .filter((e) => e && e.id && e.name)
        .map((e) => ({
          ...e,
          muscleIds: Array.isArray(e.muscleIds) ? e.muscleIds : [],
          splits: normalizeExerciseSplits(e.splits),
          style: normalizeExerciseStyle(e.style)
        }))
    : [];
  const workouts = Array.isArray(payload.workouts)
    ? payload.workouts.filter((w) => w && w.dateKey && Array.isArray(w.entries))
    : [];
  const settings = { ...DEFAULT_SETTINGS, ...(payload.settings || {}) };

  return { categories, exercises, workouts, settings };
}
