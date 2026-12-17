import {
  EXERCISE_SPLITS,
  EXERCISE_STYLES,
  normalizeExerciseSplits,
  normalizeExerciseStyle,
  createId,
  formatDateKey,
  parseDateKey,
  shiftDateKey,
  formatHumanDate,
  formatMonthTitle,
  getMonthGrid,
  filterExercises,
  getPreviousSession,
  getExerciseHistory,
  computeExercisePRs,
  isSetPR,
  getDaySummary,
  formatTimer,
  parseVideoUrl,
  sanitizeBackupPayload
} from './core.js';

import {
  initializeData,
  getAll,
  putItem,
  deleteItem,
  clearAndBulkPut,
  saveSettings,
  saveVideoBlob,
  getVideoRecord,
  deleteVideoBlob,
  generateVideoThumbnail
} from './db.js';

import { createFullBackupZip, parseFullBackupZip } from './backup.js';

import { RestTimer } from './timer.js';

const state = {
  categories: [],
  exercises: [],
  workouts: [],
  settings: null,
  activeView: 'workout',
  selectedDateKey: formatDateKey(new Date()),
  calYear: new Date().getFullYear(),
  calMonth: new Date().getMonth(),
  calSelectedDateKey: formatDateKey(new Date()),
  libraryQuery: '',
  libraryMuscles: [],
  librarySplits: [],
  libraryStyles: [],
  libraryMatchMode: 'any',
  pickerQuery: '',
  pickerMuscles: [],
  pickerSplits: [],
  pickerStyles: [],
  expandedVideoExercises: new Set(),
  pendingVideoFile: null,
  pendingVideoCleared: false,
  editingReturnToPicker: false
};

const activeObjectUrls = new Set();

function trackObjectUrl(blob) {
  const url = URL.createObjectURL(blob);
  activeObjectUrls.add(url);
  return url;
}

function revokeAllObjectUrls() {
  for (const url of activeObjectUrls) {
    URL.revokeObjectURL(url);
  }
  activeObjectUrls.clear();
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.remove('show'), 2300);
}

function getCategoryMap() {
  return new Map(state.categories.map((c) => [c.id, c]));
}

function getExerciseMap() {
  return new Map(state.exercises.map((e) => [e.id, e]));
}

function getWorkout(dateKey) {
  return state.workouts.find((w) => w.dateKey === dateKey) || null;
}

async function saveWorkout(workout) {
  const idx = state.workouts.findIndex((w) => w.dateKey === workout.dateKey);
  if (!workout.entries || workout.entries.length === 0) {
    if (idx !== -1) state.workouts.splice(idx, 1);
    await deleteItem('workouts', workout.dateKey);
    return;
  }
  if (idx === -1) state.workouts.push(workout);
  else state.workouts[idx] = workout;
  await putItem('workouts', workout);
}

// Rest Timer
const TIMER_SOUND_STORAGE_KEY = 'fitclips_timer_sound';

function loadSavedSoundPreference(fallback = true) {
  try {
    const raw = localStorage.getItem(TIMER_SOUND_STORAGE_KEY);
    if (raw === 'true' || raw === '1') return true;
    if (raw === 'false' || raw === '0' || raw === 'muted') return false;
  } catch {
    // localStorage unavailable
  }
  return Boolean(fallback);
}

function persistSoundPreference(enabled) {
  try {
    localStorage.setItem(TIMER_SOUND_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // localStorage unavailable
  }
}

function syncSoundUI() {
  const enabled = Boolean(state.settings?.soundEnabled);

  const pillBtn = document.getElementById('btn-timer-sound-pill');
  const pillIcon = document.getElementById('timer-sound-pill-icon');
  const pillText = document.getElementById('timer-sound-pill-text');
  if (pillBtn && pillIcon && pillText) {
    pillBtn.classList.toggle('muted', !enabled);
    pillBtn.setAttribute('aria-pressed', String(enabled));
    pillBtn.setAttribute('title', enabled ? 'Sound On — click to mute' : 'Muted — click to turn sound on');
    pillIcon.textContent = enabled ? '🔊' : '🔇';
    pillText.textContent = enabled ? 'Sound On' : 'Mute';
  }

  const modalBtn = document.getElementById('btn-timer-sound');
  if (modalBtn) {
    modalBtn.classList.toggle('muted', !enabled);
    modalBtn.setAttribute('aria-pressed', String(enabled));
    modalBtn.textContent = enabled ? '🔊 Sound On' : '🔇 Mute';
  }

  const settingCheckbox = document.getElementById('setting-sound');
  if (settingCheckbox) {
    settingCheckbox.checked = enabled;
  }
}

const timer = new RestTimer({
  getSettings: () => state.settings || { soundEnabled: true, vibrateEnabled: true },
  onTick: ({ running, remainingSeconds, progress }) => {
    const formatted = formatTimer(remainingSeconds);
    const pill = document.getElementById('timer-pill');
    const pillText = document.getElementById('timer-pill-text');
    const bigTime = document.getElementById('timer-big-time');
    const bar = document.getElementById('timer-progress-fill');
    const toggleBtn = document.getElementById('btn-timer-toggle');

    pillText.textContent = formatted;
    pill.classList.toggle('running', running);
    if (running) pill.classList.remove('done');

    bigTime.textContent = formatted;
    bar.style.width = `${Math.round(progress * 100)}%`;
    toggleBtn.textContent = running ? 'Pause' : (remainingSeconds === 0 ? 'Restart' : 'Start');
  },
  onComplete: () => {
    const pill = document.getElementById('timer-pill');
    pill.classList.add('done');
    showToast('Rest finished — next set!');
  }
});

// Modals
function openModal(id) {
  document.getElementById(id).classList.add('open');
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.remove('open');
  if (id === 'modal-video') {
    document.getElementById('video-modal-body').innerHTML = '';
  }
}

function renderMuscleTagsHtml(muscleIds, catMap) {
  const tags = (muscleIds || [])
    .map((id) => catMap.get(id))
    .filter(Boolean);
  if (!tags.length) return '';
  return `<div class="muscle-tags">${tags
    .map(
      (c) => `<span class="muscle-tag"><span class="muscle-dot" style="background:${escapeHtml(c.color)}"></span>${escapeHtml(c.name)}</span>`
    )
    .join('')}</div>`;
}

function renderExerciseMetaTagsHtml(exercise, catMap) {
  const parts = [];
  const style = normalizeExerciseStyle(exercise?.style);
  if (style) {
    parts.push(`<span class="style-badge style-badge-${style.toLowerCase()}">${escapeHtml(style)}</span>`);
  }
  for (const sp of normalizeExerciseSplits(exercise?.splits)) {
    parts.push(`<span class="split-badge">${escapeHtml(sp)}</span>`);
  }
  for (const id of exercise?.muscleIds || []) {
    const c = catMap.get(id);
    if (!c) continue;
    parts.push(
      `<span class="muscle-tag"><span class="muscle-dot" style="background:${escapeHtml(c.color)}"></span>${escapeHtml(c.name)}</span>`
    );
  }
  return parts.length ? `<div class="muscle-tags">${parts.join('')}</div>` : '';
}

// ===================== WORKOUT VIEW =====================
async function renderWorkoutView() {
  revokeAllObjectUrls();

  const todayKey = formatDateKey(new Date());
  document.getElementById('workout-date-title').textContent = formatHumanDate(state.selectedDateKey, todayKey);
  document.getElementById('workout-date-sub').textContent = state.selectedDateKey;
  document.getElementById('btn-jump-today').style.display = state.selectedDateKey === todayKey ? 'none' : 'inline-flex';

  const container = document.getElementById('workout-entries');
  const workout = getWorkout(state.selectedDateKey);
  const exMap = getExerciseMap();
  const catMap = getCategoryMap();
  const unit = state.settings.unit;
  const weightStep = unit === 'lb' ? 5 : 2.5;

  if (!workout || !workout.entries.length) {
    container.innerHTML = `
      <div class="empty-state">
        <div style="font-size: 2.1rem;">🏋️</div>
        <h3>No exercises logged yet</h3>
        <p style="margin: 0 0 14px; font-size: 0.88rem;">Tap "+ Add Exercise" to pick from your library or save a new functional clip.</p>
      </div>
    `;
    return;
  }

  const cardsHtml = workout.entries
    .map((entry) => {
      const ex = exMap.get(entry.exerciseId);
      if (!ex) return '';

      const prev = getPreviousSession(state.workouts, ex.id, state.selectedDateKey);
      const lastSet = entry.sets.length
        ? entry.sets[entry.sets.length - 1]
        : prev?.sets?.[prev.sets.length - 1] || null;
      const defaultWeight = lastSet ? lastSet.weight : 0;
      const defaultReps = lastSet ? lastSet.reps : 10;

      const hasVideo = Boolean(ex.hasLocalVideo || (ex.videoUrl && ex.videoUrl.trim()));
      const videoExpanded = state.expandedVideoExercises.has(ex.id);

      const prevHtml = prev
        ? `<div class="prev-session-banner">
            <span>Last (${escapeHtml(prev.dateKey)}): <strong>${prev.sets.map((s) => `${s.weight}${unit}×${s.reps}`).join(', ')}</strong></span>
          </div>`
        : '';

      const setsHtml = entry.sets.length
        ? `<div class="set-list">${entry.sets
            .map((s, idx) => {
              const pr = isSetPR(s, state.workouts, ex.id);
              const weightDisplay = Number(s.weight) > 0 ? `${s.weight} ${unit}` : 'BW';
              return `
                <div class="set-row">
                  <div class="set-num">${idx + 1}</div>
                  <div class="set-values">
                    <span class="set-main">${escapeHtml(weightDisplay)} × ${escapeHtml(s.reps)} reps</span>
                    ${pr ? '<span class="pr-badge">PR</span>' : ''}
                    ${s.note ? `<span class="set-note">· ${escapeHtml(s.note)}</span>` : ''}
                  </div>
                  <button class="btn-icon" data-del-set="${escapeHtml(s.id)}" data-ex-id="${escapeHtml(ex.id)}" type="button" title="Delete set" aria-label="Delete set">✕</button>
                </div>
              `;
            })
            .join('')}</div>`
        : '';

      return `
        <article class="card" data-workout-card="${escapeHtml(ex.id)}">
          <div class="card-header">
            <div style="min-width: 0; flex: 1;">
              <h3 class="card-title">${escapeHtml(ex.name)}</h3>
              ${renderExerciseMetaTagsHtml(ex, catMap)}
            </div>
            <div class="row-gap">
              ${
                hasVideo
                  ? `<button class="btn btn-secondary btn-sm" data-toggle-video="${escapeHtml(ex.id)}" type="button">${videoExpanded ? 'Hide Video' : '▶ Video'}</button>`
                  : `<button class="btn btn-secondary btn-sm" data-edit-ex="${escapeHtml(ex.id)}" type="button">+ Video</button>`
              }
              <button class="btn-icon" data-show-history="${escapeHtml(ex.id)}" type="button" title="History" aria-label="History">📊</button>
              <button class="btn-icon" data-remove-entry="${escapeHtml(ex.id)}" type="button" title="Remove exercise" aria-label="Remove exercise">✕</button>
            </div>
          </div>

          ${ex.notes ? `<div class="cue-text">${escapeHtml(ex.notes)}</div>` : ''}
          ${videoExpanded ? `<div class="video-preview-box" data-video-slot="${escapeHtml(ex.id)}"><div style="padding:14px; text-align:center; color:var(--text-muted);">Loading video...</div></div>` : ''}
          ${prevHtml}
          ${setsHtml}

          <div class="set-input-box" data-set-form="${escapeHtml(ex.id)}">
            <div class="stepper-grid">
              <div class="stepper-group">
                <span class="stepper-label">Weight (${escapeHtml(unit)})</span>
                <div class="stepper">
                  <button type="button" data-step-target="weight" data-step-delta="${-weightStep}">−</button>
                  <input type="number" inputmode="decimal" step="0.5" min="0" name="weight" value="${escapeHtml(defaultWeight)}">
                  <button type="button" data-step-target="weight" data-step-delta="${weightStep}">+</button>
                </div>
              </div>
              <div class="stepper-group">
                <span class="stepper-label">Reps</span>
                <div class="stepper">
                  <button type="button" data-step-target="reps" data-step-delta="-1">−</button>
                  <input type="number" inputmode="numeric" step="1" min="1" name="reps" value="${escapeHtml(defaultReps)}">
                  <button type="button" data-step-target="reps" data-step-delta="1">+</button>
                </div>
              </div>
            </div>
            <div class="set-action-row">
              <input class="input" type="text" name="note" placeholder="Optional note (e.g. left side, slow)">
              <button class="btn btn-primary" data-add-set="${escapeHtml(ex.id)}" type="button">+ Set</button>
            </div>
          </div>
        </article>
      `;
    })
    .join('');

  container.innerHTML = cardsHtml;

  // Hydrate any expanded inline videos from IndexedDB or URL
  for (const exId of state.expandedVideoExercises) {
    const slot = container.querySelector(`[data-video-slot="${CSS.escape(exId)}"]`);
    if (slot) {
      const ex = exMap.get(exId);
      if (ex) await renderVideoIntoElement(slot, ex);
    }
  }
}

async function renderVideoIntoElement(containerEl, exercise) {
  const parts = [];

  if (exercise.hasLocalVideo) {
    const rec = await getVideoRecord(exercise.id);
    if (rec && rec.blob) {
      const url = trackObjectUrl(rec.blob);
      parts.push(`
        <video src="${url}" controls loop playsinline muted autoplay></video>
      `);
    }
  }

  const parsed = parseVideoUrl(exercise.videoUrl);
  if (parsed) {
    if (parsed.type === 'youtube' && parsed.embedUrl) {
      parts.push(`<iframe src="${escapeHtml(parsed.embedUrl)}" allowfullscreen loading="lazy"></iframe>`);
    } else if (parsed.type === 'direct') {
      parts.push(`<video src="${escapeHtml(parsed.url)}" controls loop playsinline muted></video>`);
    } else {
      const label = parsed.type === 'instagram' ? 'Instagram Clip' : 'External Video Link';
      parts.push(`
        <div class="video-link-bar">
          <span>${label}</span>
          <a href="${escapeHtml(parsed.url)}" target="_blank" rel="noopener noreferrer">Open Clip ↗</a>
        </div>
      `);
    }
  }

  if (!parts.length) {
    containerEl.innerHTML = `<div style="padding: 14px; text-align: center; color: var(--text-muted); font-size: 0.85rem;">No video attached yet. Edit this exercise to attach a screen recording or link.</div>`;
    return;
  }

  containerEl.innerHTML = parts.join('');
}

// ===================== CALENDAR VIEW =====================
function renderCalendarView() {
  document.getElementById('cal-month-title').textContent = formatMonthTitle(state.calYear, state.calMonth);

  const todayKey = formatDateKey(new Date());
  const cells = getMonthGrid(state.calYear, state.calMonth, todayKey);
  const exMap = getExerciseMap();
  const catMap = getCategoryMap();
  const workoutMap = new Map(state.workouts.map((w) => [w.dateKey, w]));

  // Monthly stats
  const monthPrefix = `${state.calYear}-${String(state.calMonth + 1).padStart(2, '0')}-`;
  let monthWorkouts = 0;
  let monthSets = 0;
  const muscleCounts = new Map();

  for (const w of state.workouts) {
    if (!w.dateKey.startsWith(monthPrefix)) continue;
    const summary = getDaySummary(w, exMap, catMap);
    if (summary.setCount > 0 || summary.exerciseCount > 0) {
      monthWorkouts++;
      monthSets += summary.setCount;
      for (const c of summary.muscleCategories) {
        muscleCounts.set(c.name, (muscleCounts.get(c.name) || 0) + 1);
      }
    }
  }

  let topMuscle = '—';
  let topCount = 0;
  for (const [name, count] of muscleCounts.entries()) {
    if (count > topCount) {
      topCount = count;
      topMuscle = name;
    }
  }

  document.getElementById('cal-stats').innerHTML = `
    <div class="stat-box"><div class="stat-val">${monthWorkouts}</div><div class="stat-lbl">Workouts</div></div>
    <div class="stat-box"><div class="stat-val">${monthSets}</div><div class="stat-lbl">Total Sets</div></div>
    <div class="stat-box"><div class="stat-val" style="font-size: 0.96rem;">${escapeHtml(topMuscle)}</div><div class="stat-lbl">Top Muscle</div></div>
  `;

  // Calendar Grid
  const grid = document.getElementById('cal-grid');
  grid.innerHTML = cells
    .map((cell) => {
      const w = workoutMap.get(cell.dateKey);
      const summary = getDaySummary(w, exMap, catMap);
      const classes = [
        'cal-cell',
        cell.inCurrentMonth ? '' : 'other-month',
        cell.isToday ? 'today' : '',
        cell.dateKey === state.calSelectedDateKey ? 'selected' : ''
      ]
        .filter(Boolean)
        .join(' ');

      const dots = summary.muscleCategories
        .slice(0, 6)
        .map((c) => `<span class="cal-dot" style="background:${escapeHtml(c.color)}" title="${escapeHtml(c.name)}"></span>`)
        .join('');

      return `
        <button class="${classes}" data-cal-date="${cell.dateKey}" type="button">
          <span class="cal-day-num">${cell.day}</span>
          <span class="cal-dots">${dots}</span>
        </button>
      `;
    })
    .join('');

  // Selected Day Summary Card
  const detail = document.getElementById('cal-day-detail');
  const selWorkout = workoutMap.get(state.calSelectedDateKey);
  const selSummary = getDaySummary(selWorkout, exMap, catMap);
  const unit = state.settings.unit;

  if (!selWorkout || !selWorkout.entries.length) {
    detail.innerHTML = `
      <div class="card">
        <div class="row-between">
          <div>
            <div class="card-title">${escapeHtml(formatHumanDate(state.calSelectedDateKey, todayKey))}</div>
            <div style="font-size: 0.82rem; color: var(--text-muted);">${escapeHtml(state.calSelectedDateKey)} · Rest day</div>
          </div>
          <button class="btn btn-primary btn-sm" data-open-workout-date="${state.calSelectedDateKey}" type="button">Log Workout</button>
        </div>
      </div>
    `;
    return;
  }

  const entryList = selWorkout.entries
    .map((e) => {
      const ex = exMap.get(e.exerciseId);
      if (!ex) return '';
      return `<div style="display:flex; justify-content:space-between; padding: 5px 0; border-bottom: 1px solid var(--border); font-size: 0.88rem;">
        <span>${escapeHtml(ex.name)}</span>
        <span style="color: var(--text-muted); font-variant-numeric: tabular-nums;">${e.sets.length} sets</span>
      </div>`;
    })
    .join('');

  detail.innerHTML = `
    <div class="card">
      <div class="row-between" style="margin-bottom: 8px;">
        <div>
          <div class="card-title">${escapeHtml(formatHumanDate(state.calSelectedDateKey, todayKey))}</div>
          <div style="font-size: 0.8rem; color: var(--text-muted);">
            ${escapeHtml(state.calSelectedDateKey)} · ${selSummary.exerciseCount} exercises · ${selSummary.setCount} sets${selSummary.totalVolume > 0 ? ` · ${selSummary.totalVolume} ${unit} vol` : ''}
          </div>
        </div>
        <button class="btn btn-primary btn-sm" data-open-workout-date="${state.calSelectedDateKey}" type="button">Open</button>
      </div>
      ${renderMuscleTagsHtml(selSummary.muscleCategories.map((c) => c.id), catMap)}
      <div style="margin-top: 10px;">${entryList}</div>
    </div>
  `;
}

// ===================== EXERCISE LIBRARY VIEW =====================
function renderMuscleFilterChips(containerId, selectedIds, dataAttr) {
  const el = document.getElementById(containerId);
  el.innerHTML = state.categories
    .map((c) => {
      const isSelected = selectedIds.includes(c.id);
      return `
        <button class="chip ${isSelected ? 'selected' : ''}" ${dataAttr}="${escapeHtml(c.id)}" type="button">
          <span class="muscle-dot" style="background:${escapeHtml(c.color)}"></span>
          ${escapeHtml(c.name)}
        </button>
      `;
    })
    .join('');
}

function renderOptionChips(containerId, options, selectedValues, dataAttr) {
  const container = document.getElementById(containerId);
  container.innerHTML = options
    .map((opt) => {
      const value = typeof opt === 'string' ? opt : opt.value;
      const label = typeof opt === 'string' ? opt : opt.label;
      const selected = selectedValues.includes(value);
      return `
        <button type="button" class="chip ${selected ? 'selected' : ''}" ${dataAttr}="${escapeHtml(value)}">
          ${escapeHtml(label)}
        </button>
      `;
    })
    .join('');
}

function toggleArrayValue(list, value) {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

function hasActiveExerciseFilters({ query, muscleIds, splits, styles }) {
  return Boolean(
    (query && query.trim()) ||
    (muscleIds && muscleIds.length > 0) ||
    (splits && splits.length > 0) ||
    (styles && styles.length > 0)
  );
}

function renderExerciseLibrary() {
  document.getElementById('btn-muscle-match-mode').textContent =
    state.libraryMatchMode === 'all' ? 'Match: All' : 'Match: Any';

  renderOptionChips('library-split-chips', EXERCISE_SPLITS, state.librarySplits, 'data-lib-split');
  renderOptionChips('library-style-chips', EXERCISE_STYLES, state.libraryStyles, 'data-lib-style');
  renderMuscleFilterChips('library-muscle-chips', state.libraryMuscles, 'data-lib-muscle');

  const resetBtn = document.getElementById('btn-reset-library-filters');
  resetBtn.disabled = !hasActiveExerciseFilters({
    query: state.libraryQuery,
    muscleIds: state.libraryMuscles,
    splits: state.librarySplits,
    styles: state.libraryStyles
  });

  const filtered = filterExercises(state.exercises, {
    query: state.libraryQuery,
    muscleIds: state.libraryMuscles,
    matchMode: state.libraryMatchMode,
    splits: state.librarySplits,
    styles: state.libraryStyles
  });

  const catMap = getCategoryMap();
  const list = document.getElementById('exercise-list');

  if (!filtered.length) {
    list.innerHTML = `
      <div class="empty-state">
        <div style="font-size: 2rem;">🎬</div>
        <h3>No matching exercises</h3>
        <p style="font-size: 0.86rem; margin: 0;">Try clearing filters or tap "+ New" to add your screen recording.</p>
      </div>
    `;
    return;
  }

  list.innerHTML = filtered
    .map((ex) => {
      const hasVideo = Boolean(ex.hasLocalVideo || (ex.videoUrl && ex.videoUrl.trim()));
      const thumbInner = ex.thumbnailDataUrl
        ? `<img src="${ex.thumbnailDataUrl}" alt="${escapeHtml(ex.name)} thumbnail"><div class="play-overlay">▶</div>`
        : hasVideo
          ? `<span>▶</span>`
          : `<span style="font-size: 1.1rem; opacity: 0.45;">🎬</span>`;

      return `
        <article class="exercise-card">
          <button class="exercise-thumb" data-watch-video="${escapeHtml(ex.id)}" type="button" aria-label="Watch ${escapeHtml(ex.name)} video">
            ${thumbInner}
          </button>
          <div class="exercise-meta">
            <div>
              <div class="card-title">${escapeHtml(ex.name)}</div>
              ${renderExerciseMetaTagsHtml(ex, catMap)}
              ${ex.notes ? `<div class="cue-text" style="margin-top: 5px;">${escapeHtml(ex.notes)}</div>` : ''}
            </div>
            <div class="exercise-actions">
              <button class="btn btn-primary btn-sm" data-quick-log="${escapeHtml(ex.id)}" type="button">+ Log</button>
              ${hasVideo ? `<button class="btn btn-secondary btn-sm" data-watch-video="${escapeHtml(ex.id)}" type="button">▶ Watch</button>` : ''}
              <button class="btn btn-secondary btn-sm" data-edit-ex="${escapeHtml(ex.id)}" type="button">Edit</button>
            </div>
          </div>
        </article>
      `;
    })
    .join('');
}

// ===================== PICKER MODAL =====================
function renderPickerModal() {
  renderOptionChips('picker-split-chips', EXERCISE_SPLITS, state.pickerSplits, 'data-pick-split');
  renderOptionChips('picker-style-chips', EXERCISE_STYLES, state.pickerStyles, 'data-pick-style');
  renderMuscleFilterChips('picker-muscle-chips', state.pickerMuscles, 'data-pick-muscle');

  const resetBtn = document.getElementById('btn-reset-picker-filters');
  resetBtn.disabled = !hasActiveExerciseFilters({
    query: state.pickerQuery,
    muscleIds: state.pickerMuscles,
    splits: state.pickerSplits,
    styles: state.pickerStyles
  });

  const filtered = filterExercises(state.exercises, {
    query: state.pickerQuery,
    muscleIds: state.pickerMuscles,
    matchMode: 'any',
    splits: state.pickerSplits,
    styles: state.pickerStyles
  });

  const catMap = getCategoryMap();
  const list = document.getElementById('picker-list');
  const currentWorkout = getWorkout(state.selectedDateKey);
  const alreadyAdded = new Set((currentWorkout?.entries || []).map((e) => e.exerciseId));

  if (!filtered.length) {
    list.innerHTML = `<div class="empty-state" style="padding: 20px;">No exercises match. Try clearing filters or tap "+ New" above!</div>`;
    return;
  }

  list.innerHTML = filtered
    .map((ex) => {
      const added = alreadyAdded.has(ex.id);
      const hasVideo = Boolean(ex.hasLocalVideo || (ex.videoUrl && ex.videoUrl.trim()));
      return `
        <div class="card" style="padding: 10px 12px; margin-bottom: 8px;">
          <div class="row-between">
            <div style="min-width: 0; flex: 1;">
              <div style="font-weight: 700;">${escapeHtml(ex.name)} ${hasVideo ? '🎬' : ''}</div>
              ${renderExerciseMetaTagsHtml(ex, catMap)}
            </div>
            <button class="btn ${added ? 'btn-secondary' : 'btn-primary'} btn-sm" data-pick-exercise="${escapeHtml(ex.id)}" type="button">
              ${added ? 'Added ✓' : '+ Add'}
            </button>
          </div>
        </div>
      `;
    })
    .join('');
}

// ===================== CREATE / EDIT EXERCISE MODAL =====================
function openExerciseModal(exerciseId = null, returnToPicker = false) {
  state.pendingVideoFile = null;
  state.pendingVideoCleared = false;
  state.editingReturnToPicker = returnToPicker;

  const ex = exerciseId ? state.exercises.find((e) => e.id === exerciseId) : null;
  document.getElementById('exercise-modal-title').textContent = ex ? 'Edit Exercise' : 'New Exercise';
  document.getElementById('ex-id').value = ex ? ex.id : '';
  document.getElementById('ex-name').value = ex ? ex.name : '';
  document.getElementById('ex-video-url').value = ex ? ex.videoUrl || '' : '';
  document.getElementById('ex-notes').value = ex ? ex.notes || '' : '';
  document.getElementById('ex-video-file').value = '';

  const delBtn = document.getElementById('btn-delete-exercise');
  delBtn.style.display = ex ? 'inline-flex' : 'none';

  const clearBtn = document.getElementById('btn-clear-video');
  const statusEl = document.getElementById('ex-video-status');
  if (ex && ex.hasLocalVideo) {
    clearBtn.style.display = 'inline-flex';
    statusEl.textContent = '✓ Local video clip attached on this device.';
  } else {
    clearBtn.style.display = 'none';
    statusEl.textContent = 'Tip: Pick your Instagram screen recording straight from Photos/Gallery.';
  }

  renderExerciseMuscleSelector(ex ? ex.muscleIds || [] : []);
  renderOptionChips('ex-split-selector', EXERCISE_SPLITS, normalizeExerciseSplits(ex?.splits), 'data-form-split');
  renderOptionChips(
    'ex-style-selector',
    [{ value: '', label: 'Unspecified' }, ...EXERCISE_STYLES.map((s) => ({ value: s, label: s }))],
    [normalizeExerciseStyle(ex?.style)],
    'data-form-style'
  );
  openModal('modal-exercise');
}

function renderExerciseMuscleSelector(selectedIds) {
  const el = document.getElementById('ex-muscle-selector');
  el.innerHTML = state.categories
    .map((c) => {
      const selected = selectedIds.includes(c.id);
      return `
        <button type="button" class="chip ${selected ? 'selected' : ''}" data-form-muscle="${escapeHtml(c.id)}">
          <span class="muscle-dot" style="background:${escapeHtml(c.color)}"></span>
          ${escapeHtml(c.name)}
        </button>
      `;
    })
    .join('');
}

// ===================== CATEGORIES MODAL & SETTINGS =====================
function renderCategoriesModal() {
  const list = document.getElementById('categories-list');
  list.innerHTML = state.categories
    .map(
      (c) => `
      <div class="row-between" style="padding: 8px 0; border-bottom: 1px solid var(--border);">
        <div class="row-gap">
          <span class="muscle-dot" style="width: 14px; height: 14px; background:${escapeHtml(c.color)}"></span>
          <span style="font-weight: 600;">${escapeHtml(c.name)}</span>
        </div>
        <button class="btn btn-danger btn-sm" data-del-category="${escapeHtml(c.id)}" type="button">Delete</button>
      </div>
    `
    )
    .join('');
}

function renderSettingsView() {
  document.getElementById('setting-unit').value = state.settings.unit;
  document.getElementById('setting-default-rest').value = String(state.settings.defaultRestSeconds);
  document.getElementById('setting-vibrate').checked = Boolean(state.settings.vibrateEnabled);
  syncSoundUI();

  const catMap = getCategoryMap();
  document.getElementById('settings-categories-preview').innerHTML = renderMuscleTagsHtml(
    state.categories.map((c) => c.id),
    catMap
  );
}

// ===================== HISTORY & VIDEO MODALS =====================
function openHistoryModal(exerciseId) {
  const ex = state.exercises.find((e) => e.id === exerciseId);
  if (!ex) return;
  const unit = state.settings.unit;
  const history = getExerciseHistory(state.workouts, exerciseId);
  const prs = computeExercisePRs(state.workouts, exerciseId);

  document.getElementById('history-modal-title').textContent = `${ex.name} — History`;
  const body = document.getElementById('history-modal-body');

  if (!history.length) {
    body.innerHTML = `<div class="empty-state" style="padding: 20px;">No logged sets for this exercise yet.</div>`;
    openModal('modal-history');
    return;
  }

  const prStrip = `
    <div class="stats-strip" style="margin-top: 0;">
      <div class="stat-box"><div class="stat-val">${prs.maxWeight > 0 ? `${prs.maxWeight}${unit}` : 'BW'}</div><div class="stat-lbl">Best Weight</div></div>
      <div class="stat-box"><div class="stat-val">${prs.maxEst1RM > 0 ? `${prs.maxEst1RM}${unit}` : '—'}</div><div class="stat-lbl">Est. 1RM</div></div>
      <div class="stat-box"><div class="stat-val">${history.length}</div><div class="stat-lbl">Sessions</div></div>
    </div>
  `;

  const rows = history
    .map(
      (h) => `
      <div class="card" style="padding: 10px 12px; margin-bottom: 8px;">
        <div class="row-between" style="margin-bottom: 6px;">
          <strong>${escapeHtml(h.dateKey)}</strong>
          <button class="btn btn-secondary btn-sm" data-open-workout-date="${escapeHtml(h.dateKey)}" type="button">Go to Day</button>
        </div>
        <div style="font-size: 0.88rem; color: var(--text-muted);">
          ${h.sets.map((s, i) => `<div>Set ${i + 1}: <strong style="color:var(--text);">${Number(s.weight) > 0 ? `${s.weight} ${unit}` : 'BW'} × ${s.reps}</strong>${s.note ? ` · ${escapeHtml(s.note)}` : ''}</div>`).join('')}
        </div>
      </div>
    `
    )
    .join('');

  body.innerHTML = prStrip + rows;
  openModal('modal-history');
}

async function openVideoModal(exerciseId) {
  const ex = state.exercises.find((e) => e.id === exerciseId);
  if (!ex) return;
  document.getElementById('video-modal-title').textContent = ex.name;
  const body = document.getElementById('video-modal-body');
  body.innerHTML = `<div class="video-preview-box" id="modal-video-slot"></div>${ex.notes ? `<div class="cue-text" style="margin-top: 10px;">${escapeHtml(ex.notes)}</div>` : ''}`;
  openModal('modal-video');
  await renderVideoIntoElement(document.getElementById('modal-video-slot'), ex);
}

// ===================== ACTIONS =====================
async function addExerciseToSelectedWorkout(exerciseId) {
  let workout = getWorkout(state.selectedDateKey);
  if (!workout) {
    workout = { dateKey: state.selectedDateKey, entries: [] };
  }
  if (!workout.entries.some((e) => e.exerciseId === exerciseId)) {
    workout.entries.push({ exerciseId, sets: [] });
    await saveWorkout(workout);
  }
}

function switchView(viewName) {
  state.activeView = viewName;
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  document.getElementById(`view-${viewName}`).classList.add('active');
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });

  if (viewName === 'workout') renderWorkoutView();
  if (viewName === 'calendar') renderCalendarView();
  if (viewName === 'exercises') renderExerciseLibrary();
  if (viewName === 'settings') renderSettingsView();
}

// ===================== EVENT BINDINGS =====================
function bindEvents() {
  // Bottom Nav
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  // Modal close buttons & backdrop clicks
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });
  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal(backdrop.id);
    });
  });

  // Timer pill & modal controls
  const toggleTimerSound = async () => {
    const next = !Boolean(state.settings?.soundEnabled);
    if (next) timer.unlockAudio();
    state.settings = { ...state.settings, soundEnabled: next };
    persistSoundPreference(next);
    syncSoundUI();
    await saveSettings(state.settings);
  };

  document.getElementById('btn-timer-sound-pill').addEventListener('click', toggleTimerSound);
  document.getElementById('btn-timer-sound').addEventListener('click', toggleTimerSound);
  document.getElementById('timer-pill').addEventListener('click', () => openModal('modal-timer'));
  document.getElementById('btn-timer-toggle').addEventListener('click', () => {
    timer.unlockAudio();
    if (timer.running) timer.pause();
    else timer.resume();
  });
  document.getElementById('btn-timer-reset').addEventListener('click', () => {
    timer.reset(state.settings.defaultRestSeconds);
  });
  document.getElementById('btn-timer-minus').addEventListener('click', () => timer.adjust(-15));
  document.getElementById('btn-timer-plus').addEventListener('click', () => timer.adjust(15));
  document.querySelectorAll('[data-timer-preset]').forEach((btn) => {
    btn.addEventListener('click', () => timer.start(Number(btn.dataset.timerPreset)));
  });

  // Workout Date Navigation
  document.getElementById('btn-prev-day').addEventListener('click', () => {
    state.selectedDateKey = shiftDateKey(state.selectedDateKey, -1);
    renderWorkoutView();
  });
  document.getElementById('btn-next-day').addEventListener('click', () => {
    state.selectedDateKey = shiftDateKey(state.selectedDateKey, 1);
    renderWorkoutView();
  });
  document.getElementById('btn-jump-today').addEventListener('click', () => {
    state.selectedDateKey = formatDateKey(new Date());
    renderWorkoutView();
  });
  document.getElementById('btn-date-center').addEventListener('click', () => {
    const dt = parseDateKey(state.selectedDateKey);
    state.calYear = dt.getFullYear();
    state.calMonth = dt.getMonth();
    state.calSelectedDateKey = state.selectedDateKey;
    switchView('calendar');
  });

  // Add Exercise to Workout
  document.getElementById('btn-add-workout-exercise').addEventListener('click', () => {
    state.pickerQuery = '';
    state.pickerMuscles = [];
    state.pickerSplits = [];
    state.pickerStyles = [];
    document.getElementById('picker-search').value = '';
    renderPickerModal();
    openModal('modal-picker');
  });

  // Workout View Delegated Events
  document.getElementById('workout-entries').addEventListener('click', async (e) => {
    const stepBtn = e.target.closest('[data-step-target]');
    if (stepBtn) {
      const formBox = stepBtn.closest('[data-set-form]');
      const input = formBox.querySelector(`input[name="${stepBtn.dataset.stepTarget}"]`);
      const delta = Number(stepBtn.dataset.stepDelta);
      const min = stepBtn.dataset.stepTarget === 'reps' ? 1 : 0;
      const next = Math.max(min, Math.round(((Number(input.value) || 0) + delta) * 10) / 10);
      input.value = next;
      return;
    }

    const addSetBtn = e.target.closest('[data-add-set]');
    if (addSetBtn) {
      const exId = addSetBtn.dataset.addSet;
      const formBox = addSetBtn.closest('[data-set-form]');
      const weight = Math.max(0, Number(formBox.querySelector('input[name="weight"]').value) || 0);
      const reps = Math.max(1, Math.round(Number(formBox.querySelector('input[name="reps"]').value) || 1));
      const note = formBox.querySelector('input[name="note"]').value.trim();

      const workout = getWorkout(state.selectedDateKey);
      const entry = workout?.entries.find((en) => en.exerciseId === exId);
      if (!entry) return;

      entry.sets.push({ id: createId('set'), weight, reps, note });
      await saveWorkout(workout);
      renderWorkoutView();
      return;
    }

    const delSetBtn = e.target.closest('[data-del-set]');
    if (delSetBtn) {
      const setId = delSetBtn.dataset.delSet;
      const exId = delSetBtn.dataset.exId;
      const workout = getWorkout(state.selectedDateKey);
      const entry = workout?.entries.find((en) => en.exerciseId === exId);
      if (!entry) return;
      entry.sets = entry.sets.filter((s) => s.id !== setId);
      await saveWorkout(workout);
      renderWorkoutView();
      return;
    }

    const toggleVidBtn = e.target.closest('[data-toggle-video]');
    if (toggleVidBtn) {
      const exId = toggleVidBtn.dataset.toggleVideo;
      if (state.expandedVideoExercises.has(exId)) state.expandedVideoExercises.delete(exId);
      else state.expandedVideoExercises.add(exId);
      renderWorkoutView();
      return;
    }

    const editExBtn = e.target.closest('[data-edit-ex]');
    if (editExBtn) {
      openExerciseModal(editExBtn.dataset.editEx, false);
      return;
    }

    const histBtn = e.target.closest('[data-show-history]');
    if (histBtn) {
      openHistoryModal(histBtn.dataset.showHistory);
      return;
    }

    const remBtn = e.target.closest('[data-remove-entry]');
    if (remBtn) {
      const exId = remBtn.dataset.removeEntry;
      const workout = getWorkout(state.selectedDateKey);
      const entry = workout?.entries.find((en) => en.exerciseId === exId);
      if (!entry) return;
      if (entry.sets.length > 0 && !confirm('Remove this exercise and its logged sets from this day?')) return;
      workout.entries = workout.entries.filter((en) => en.exerciseId !== exId);
      await saveWorkout(workout);
      renderWorkoutView();
    }
  });

  // Calendar Navigation & Clicks
  document.getElementById('btn-cal-prev').addEventListener('click', () => {
    state.calMonth -= 1;
    if (state.calMonth < 0) {
      state.calMonth = 11;
      state.calYear -= 1;
    }
    renderCalendarView();
  });
  document.getElementById('btn-cal-next').addEventListener('click', () => {
    state.calMonth += 1;
    if (state.calMonth > 11) {
      state.calMonth = 0;
      state.calYear += 1;
    }
    renderCalendarView();
  });
  document.getElementById('btn-cal-today').addEventListener('click', () => {
    const now = new Date();
    state.calYear = now.getFullYear();
    state.calMonth = now.getMonth();
    state.calSelectedDateKey = formatDateKey(now);
    renderCalendarView();
  });
  document.getElementById('cal-grid').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cal-date]');
    if (!btn) return;
    state.calSelectedDateKey = btn.dataset.calDate;
    renderCalendarView();
  });
  document.body.addEventListener('click', (e) => {
    const openDayBtn = e.target.closest('[data-open-workout-date]');
    if (!openDayBtn) return;
    state.selectedDateKey = openDayBtn.dataset.openWorkoutDate;
    closeModal('modal-history');
    switchView('workout');
  });

  // Exercise Library Controls
  document.getElementById('exercise-search').addEventListener('input', (e) => {
    state.libraryQuery = e.target.value;
    renderExerciseLibrary();
  });
  document.getElementById('btn-new-exercise').addEventListener('click', () => openExerciseModal(null, false));
  document.getElementById('btn-muscle-match-mode').addEventListener('click', () => {
    state.libraryMatchMode = state.libraryMatchMode === 'any' ? 'all' : 'any';
    renderExerciseLibrary();
  });
  document.getElementById('btn-open-categories').addEventListener('click', () => {
    renderCategoriesModal();
    openModal('modal-categories');
  });
  document.getElementById('btn-settings-categories').addEventListener('click', () => {
    renderCategoriesModal();
    openModal('modal-categories');
  });
  document.getElementById('library-split-chips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-lib-split]');
    if (!chip) return;
    state.librarySplits = toggleArrayValue(state.librarySplits, chip.dataset.libSplit);
    renderExerciseLibrary();
  });
  document.getElementById('library-style-chips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-lib-style]');
    if (!chip) return;
    state.libraryStyles = toggleArrayValue(state.libraryStyles, chip.dataset.libStyle);
    renderExerciseLibrary();
  });
  document.getElementById('library-muscle-chips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-lib-muscle]');
    if (!chip) return;
    state.libraryMuscles = toggleArrayValue(state.libraryMuscles, chip.dataset.libMuscle);
    renderExerciseLibrary();
  });
  document.getElementById('btn-reset-library-filters').addEventListener('click', () => {
    state.libraryQuery = '';
    state.libraryMuscles = [];
    state.librarySplits = [];
    state.libraryStyles = [];
    document.getElementById('exercise-search').value = '';
    renderExerciseLibrary();
  });
  document.getElementById('exercise-list').addEventListener('click', async (e) => {
    const quickLog = e.target.closest('[data-quick-log]');
    if (quickLog) {
      await addExerciseToSelectedWorkout(quickLog.dataset.quickLog);
      showToast('Added to workout');
      switchView('workout');
      return;
    }
    const watchBtn = e.target.closest('[data-watch-video]');
    if (watchBtn) {
      await openVideoModal(watchBtn.dataset.watchVideo);
      return;
    }
    const editBtn = e.target.closest('[data-edit-ex]');
    if (editBtn) {
      openExerciseModal(editBtn.dataset.editEx, false);
    }
  });

  // Picker Modal Events
  document.getElementById('picker-search').addEventListener('input', (e) => {
    state.pickerQuery = e.target.value;
    renderPickerModal();
  });
  document.getElementById('btn-picker-create').addEventListener('click', () => {
    closeModal('modal-picker');
    openExerciseModal(null, true);
  });
  document.getElementById('picker-split-chips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-pick-split]');
    if (!chip) return;
    state.pickerSplits = toggleArrayValue(state.pickerSplits, chip.dataset.pickSplit);
    renderPickerModal();
  });
  document.getElementById('picker-style-chips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-pick-style]');
    if (!chip) return;
    state.pickerStyles = toggleArrayValue(state.pickerStyles, chip.dataset.pickStyle);
    renderPickerModal();
  });
  document.getElementById('picker-muscle-chips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-pick-muscle]');
    if (!chip) return;
    state.pickerMuscles = toggleArrayValue(state.pickerMuscles, chip.dataset.pickMuscle);
    renderPickerModal();
  });
  document.getElementById('btn-reset-picker-filters').addEventListener('click', () => {
    state.pickerQuery = '';
    state.pickerMuscles = [];
    state.pickerSplits = [];
    state.pickerStyles = [];
    document.getElementById('picker-search').value = '';
    renderPickerModal();
  });
  document.getElementById('picker-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-pick-exercise]');
    if (!btn) return;
    await addExerciseToSelectedWorkout(btn.dataset.pickExercise);
    closeModal('modal-picker');
    renderWorkoutView();
    showToast('Exercise added');
  });

  // Exercise Form Modal
  document.getElementById('ex-muscle-selector').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-form-muscle]');
    if (!chip) return;
    chip.classList.toggle('selected');
  });
  document.getElementById('ex-split-selector').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-form-split]');
    if (!chip) return;
    chip.classList.toggle('selected');
  });
  document.getElementById('ex-style-selector').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-form-style]');
    if (!chip) return;
    const value = chip.dataset.formStyle || '';
    const wasSelected = chip.classList.contains('selected');
    const nextValue = wasSelected && value !== '' ? '' : value;
    document.querySelectorAll('#ex-style-selector [data-form-style]').forEach((btn) => {
      btn.classList.toggle('selected', (btn.dataset.formStyle || '') === nextValue);
    });
  });
  document.getElementById('btn-quick-add-cat').addEventListener('click', () => {
    renderCategoriesModal();
    openModal('modal-categories');
  });
  document.getElementById('ex-video-file').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    state.pendingVideoFile = file;
    state.pendingVideoCleared = false;
    const mb = (file.size / (1024 * 1024)).toFixed(1);
    document.getElementById('ex-video-status').textContent = `Selected: ${file.name} (${mb} MB)`;
    document.getElementById('btn-clear-video').style.display = 'inline-flex';
  });
  document.getElementById('btn-clear-video').addEventListener('click', () => {
    state.pendingVideoFile = null;
    state.pendingVideoCleared = true;
    document.getElementById('ex-video-file').value = '';
    document.getElementById('ex-video-status').textContent = 'Local video will be removed when saved.';
    document.getElementById('btn-clear-video').style.display = 'none';
  });

  document.getElementById('form-exercise').addEventListener('submit', async (e) => {
    e.preventDefault();
    const existingId = document.getElementById('ex-id').value;
    const existing = existingId ? state.exercises.find((x) => x.id === existingId) : null;

    const name = document.getElementById('ex-name').value.trim();
    if (!name) return;

    const muscleIds = [...document.querySelectorAll('#ex-muscle-selector .chip.selected')].map(
      (c) => c.dataset.formMuscle
    );
    const splits = normalizeExerciseSplits(
      [...document.querySelectorAll('#ex-split-selector .chip.selected')].map((c) => c.dataset.formSplit)
    );
    const selectedStyleChip = document.querySelector('#ex-style-selector .chip.selected');
    const style = normalizeExerciseStyle(selectedStyleChip?.dataset.formStyle || '');
    const videoUrl = document.getElementById('ex-video-url').value.trim();
    const notes = document.getElementById('ex-notes').value.trim();

    const id = existing ? existing.id : createId('ex');
    let hasLocalVideo = existing ? Boolean(existing.hasLocalVideo) : false;
    let thumbnailDataUrl = existing ? existing.thumbnailDataUrl || '' : '';

    if (state.pendingVideoCleared && existing?.hasLocalVideo) {
      await deleteVideoBlob(id);
      hasLocalVideo = false;
      thumbnailDataUrl = '';
    }

    if (state.pendingVideoFile) {
      await saveVideoBlob(id, state.pendingVideoFile);
      hasLocalVideo = true;
      thumbnailDataUrl = await generateVideoThumbnail(state.pendingVideoFile);
    }

    const saved = {
      id,
      name,
      muscleIds,
      splits,
      style,
      notes,
      videoUrl,
      hasLocalVideo,
      thumbnailDataUrl,
      createdAt: existing ? existing.createdAt : new Date().toISOString()
    };

    await putItem('exercises', saved);
    const idx = state.exercises.findIndex((x) => x.id === id);
    if (idx === -1) state.exercises.push(saved);
    else state.exercises[idx] = saved;

    closeModal('modal-exercise');
    showToast(existing ? 'Exercise updated' : 'Exercise saved');

    if (state.editingReturnToPicker && !existing) {
      await addExerciseToSelectedWorkout(saved.id);
      renderWorkoutView();
    } else if (state.activeView === 'workout') {
      renderWorkoutView();
    } else if (state.activeView === 'exercises') {
      renderExerciseLibrary();
    }
  });

  document.getElementById('btn-delete-exercise').addEventListener('click', async () => {
    const id = document.getElementById('ex-id').value;
    if (!id) return;
    if (!confirm('Delete this exercise from your library?')) return;
    await deleteItem('exercises', id);
    await deleteVideoBlob(id);
    state.exercises = state.exercises.filter((x) => x.id !== id);
    closeModal('modal-exercise');
    showToast('Exercise deleted');
    if (state.activeView === 'exercises') renderExerciseLibrary();
    if (state.activeView === 'workout') renderWorkoutView();
  });

  // Category Form & Delete
  document.getElementById('form-category').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('cat-name').value.trim();
    const color = document.getElementById('cat-color').value || '#22c55e';
    if (!name) return;

    const cat = { id: createId('cat'), name, color };
    await putItem('categories', cat);
    state.categories.push(cat);
    document.getElementById('cat-name').value = '';
    renderCategoriesModal();
    renderSettingsView();
    if (state.activeView === 'exercises') renderExerciseLibrary();
    // Refresh muscle selector inside exercise modal if open
    if (document.getElementById('modal-exercise').classList.contains('open')) {
      const currentSelected = [...document.querySelectorAll('#ex-muscle-selector .chip.selected')].map(
        (c) => c.dataset.formMuscle
      );
      currentSelected.push(cat.id);
      renderExerciseMuscleSelector(currentSelected);
    }
    showToast(`Added "${name}"`);
  });

  document.getElementById('categories-list').addEventListener('click', async (e) => {
    const delBtn = e.target.closest('[data-del-category]');
    if (!delBtn) return;
    const id = delBtn.dataset.delCategory;
    if (state.categories.length <= 1) {
      showToast('Keep at least one muscle category');
      return;
    }
    await deleteItem('categories', id);
    state.categories = state.categories.filter((c) => c.id !== id);
    state.libraryMuscles = state.libraryMuscles.filter((m) => m !== id);
    renderCategoriesModal();
    renderSettingsView();
    if (state.activeView === 'exercises') renderExerciseLibrary();
    showToast('Category removed');
  });

  // Settings Changes
  const updateSetting = async () => {
    const soundEnabled = document.getElementById('setting-sound').checked;
    if (soundEnabled) timer.unlockAudio();
    state.settings = {
      unit: document.getElementById('setting-unit').value,
      defaultRestSeconds: Number(document.getElementById('setting-default-rest').value),
      soundEnabled,
      vibrateEnabled: document.getElementById('setting-vibrate').checked
    };
    persistSoundPreference(soundEnabled);
    syncSoundUI();
    await saveSettings(state.settings);
    if (!timer.running) timer.reset(state.settings.defaultRestSeconds);
    showToast('Preferences saved');
  };

  ['setting-unit', 'setting-default-rest', 'setting-sound', 'setting-vibrate'].forEach((id) => {
    document.getElementById(id).addEventListener('change', updateSetting);
  });

  // Export / Import Full Backup (.zip) and Metadata (.json)
  const setBackupStatus = (msg, isError = false) => {
    const el = document.getElementById('backup-status');
    if (!el) return;
    el.textContent = msg;
    el.style.color = isError ? 'var(--danger)' : 'var(--text-muted)';
  };

  const applyRestoredBackup = async (restored, { includeVideos = false } = {}) => {
    await clearAndBulkPut('categories', restored.categories);
    await clearAndBulkPut('exercises', restored.exercises);
    await clearAndBulkPut('workouts', restored.workouts);
    if (includeVideos) {
      await clearAndBulkPut('videos', restored.videoRecords || []);
    }
    await saveSettings(restored.settings);

    revokeAllObjectUrls();
    state.expandedVideoExercises.clear();
    state.categories = restored.categories;
    state.exercises = restored.exercises;
    state.workouts = restored.workouts;
    state.settings = restored.settings;
    persistSoundPreference(Boolean(state.settings.soundEnabled));
    if (!timer.running) timer.reset(state.settings.defaultRestSeconds);

    renderSettingsView();
    await renderWorkoutView();
    renderExerciseLibrary();
    renderCalendarView();
  };

  document.getElementById('btn-export-zip').addEventListener('click', async () => {
    const btn = document.getElementById('btn-export-zip');
    const prevLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Exporting...';
    setBackupStatus('Packaging exercises and video clips...');
    try {
      const videoRecords = await getAll('videos');
      const { zipUint8, filename, exerciseCount, videoCount } = await createFullBackupZip({
        categories: state.categories,
        exercises: state.exercises,
        workouts: state.workouts,
        settings: state.settings,
        videoRecords
      });
      const blob = new Blob([zipUint8], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);

      const statusMsg = `Exported ${exerciseCount} exercises and ${videoCount} videos`;
      setBackupStatus(statusMsg);
      showToast(statusMsg);
    } catch (err) {
      const errMsg = err.message || 'Full backup export failed';
      setBackupStatus(errMsg, true);
      showToast(errMsg);
    } finally {
      btn.disabled = false;
      btn.textContent = prevLabel;
    }
  });

  document.getElementById('input-import-zip').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBackupStatus('Importing backup...');
    try {
      const restored = await parseFullBackupZip(file);
      await applyRestoredBackup(restored, { includeVideos: true });
      const statusMsg = `Imported ${restored.exercises.length} exercises and ${restored.videoRecords.length} videos`;
      setBackupStatus(statusMsg);
      showToast(statusMsg);
    } catch (err) {
      const errMsg = err.message || 'Full backup import failed';
      setBackupStatus(errMsg, true);
      showToast(errMsg);
    } finally {
      e.target.value = '';
    }
  });

  document.getElementById('btn-export-json').addEventListener('click', () => {
    const payload = {
      app: 'FitClips',
      version: 1,
      exportedAt: new Date().toISOString(),
      categories: state.categories,
      exercises: state.exercises.map((ex) => ({ ...ex, hasLocalVideo: false, thumbnailDataUrl: '' })),
      workouts: state.workouts,
      settings: state.settings
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `fitclips-backup-${formatDateKey(new Date())}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setBackupStatus(`Exported ${state.exercises.length} exercises (JSON only)`);
    showToast('Backup exported');
  });

  document.getElementById('input-import-json').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const normalized = sanitizeBackupPayload(JSON.parse(text));
      await applyRestoredBackup(normalized, { includeVideos: false });
      const statusMsg = `Imported ${normalized.exercises.length} exercises (JSON only)`;
      setBackupStatus(statusMsg);
      showToast('Backup restored');
    } catch (err) {
      const errMsg = err.message || 'Import failed';
      setBackupStatus(errMsg, true);
      showToast(errMsg);
    } finally {
      e.target.value = '';
    }
  });
}

// ===================== BOOTSTRAP =====================
async function init() {
  const data = await initializeData();
  state.categories = data.categories;
  state.exercises = data.exercises;
  state.workouts = data.workouts;
  const soundEnabled = loadSavedSoundPreference(data.settings.soundEnabled);
  state.settings = { ...data.settings, soundEnabled };
  persistSoundPreference(soundEnabled);

  timer.reset(state.settings.defaultRestSeconds);
  syncSoundUI();
  bindEvents();
  renderWorkoutView();
  renderSettingsView();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => reg.update().catch(() => {}))
      .catch(() => {});
  }
}

init();
