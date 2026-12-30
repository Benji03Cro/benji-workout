import {
  EXERCISE_SPLITS,
  SPLIT_COLORS,
  EXERCISE_STYLES,
  DEFAULT_SETTINGS,
  normalizeExerciseSplits,
  normalizeExerciseStyle,
  normalizeIdList,
  normalizeVideoLoop,
  normalizeExerciseRecord,
  clampTimerGain,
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
  getExerciseLastLoggedDates,
  recommendExercises,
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
  equipment: [],
  exercises: [],
  workouts: [],
  settings: null,
  activeView: 'workout',
  selectedDateKey: formatDateKey(new Date()),
  calYear: new Date().getFullYear(),
  calMonth: new Date().getMonth(),
  calSelectedDateKey: formatDateKey(new Date()),
  libraryQuery: '',
  librarySplits: [],
  librarySplitMatchMode: 'any',
  libraryStyles: [],
  libraryEquipmentIds: [],
  pickerQuery: '',
  pickerSplits: [],
  pickerSplitMatchMode: 'any',
  pickerStyles: [],
  pickerEquipmentIds: [],
  recMode: 'smart',
  recSplits: [],
  recSplitMatchMode: 'any',
  recItems: [],
  alternativesSourceExerciseId: null,
  expandedVideoExercises: new Set(),
  pendingVideoFile: null,
  pendingVideoCleared: false,
  editingReturnToPicker: false,
  exPreviewObjectUrl: null,
  exSelectedAltIds: [],
  exAltQuery: ''
};

const activeObjectUrls = new Set();
let swRegistration = null;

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

function revokeFormPreviewUrl() {
  if (state.exPreviewObjectUrl) {
    URL.revokeObjectURL(state.exPreviewObjectUrl);
    state.exPreviewObjectUrl = null;
  }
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
  showToast._t = setTimeout(() => el.classList.remove('show'), 2400);
}

function getEquipmentMap() {
  return new Map(state.equipment.map((eq) => [eq.id, eq]));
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

// ===================== TIMER PREFERENCES & NOTIFICATIONS =====================
const TIMER_SOUND_STORAGE_KEY = 'fitclips_timer_sound';
const TIMER_GAIN_STORAGE_KEY = 'fitclips_timer_gain';
const TIMER_NOTIFY_MSG_STORAGE_KEY = 'fitclips_timer_notify_msg';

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

function loadSavedGainPreference(fallback = 1.0) {
  try {
    const raw = localStorage.getItem(TIMER_GAIN_STORAGE_KEY);
    if (raw !== null && raw !== '') return clampTimerGain(raw);
  } catch {
    // localStorage unavailable
  }
  return clampTimerGain(fallback);
}

function persistGainPreference(gain) {
  try {
    localStorage.setItem(TIMER_GAIN_STORAGE_KEY, String(clampTimerGain(gain)));
  } catch {
    // localStorage unavailable
  }
}

function loadSavedNotifyMessage(fallback = DEFAULT_SETTINGS.timerNotifyMessage) {
  try {
    const raw = localStorage.getItem(TIMER_NOTIFY_MSG_STORAGE_KEY);
    if (raw && raw.trim()) return raw.trim();
  } catch {
    // localStorage unavailable
  }
  return String(fallback || DEFAULT_SETTINGS.timerNotifyMessage).trim() || DEFAULT_SETTINGS.timerNotifyMessage;
}

function persistNotifyMessage(msg) {
  try {
    const clean = String(msg || '').trim() || DEFAULT_SETTINGS.timerNotifyMessage;
    localStorage.setItem(TIMER_NOTIFY_MSG_STORAGE_KEY, clean);
  } catch {
    // localStorage unavailable
  }
}

function getTimerNotificationBody() {
  return String(state.settings?.timerNotifyMessage || '').trim() || DEFAULT_SETTINGS.timerNotifyMessage;
}

function postTimerMessageToSW(payload) {
  try {
    const controller = navigator.serviceWorker?.controller;
    if (controller) controller.postMessage(payload);
  } catch {
    // Ignore SW messaging failures
  }
}

function syncSwTimerSchedule({ running, endTimestamp }) {
  if (
    running &&
    endTimestamp &&
    state.settings?.timerNotifyEnabled &&
    typeof Notification !== 'undefined' &&
    Notification.permission === 'granted'
  ) {
    postTimerMessageToSW({
      type: 'SCHEDULE_TIMER_NOTIFICATION',
      endTimestamp,
      title: 'FitClips Rest Timer',
      body: getTimerNotificationBody()
    });
  } else {
    postTimerMessageToSW({ type: 'CANCEL_TIMER_NOTIFICATION' });
  }
}

async function triggerCompletionNotification() {
  if (!state.settings?.timerNotifyEnabled) return;
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;

  const isBackgrounded = typeof document !== 'undefined' && document.visibilityState !== 'visible';
  if (!isBackgrounded) return;

  const title = 'FitClips Rest Timer';
  const options = {
    body: getTimerNotificationBody(),
    icon: './icon.svg',
    badge: './icon.svg',
    tag: 'fitclips-rest-timer',
    renotify: true,
    vibrate: [180, 90, 180, 90, 260]
  };

  try {
    if (swRegistration && typeof swRegistration.showNotification === 'function') {
      await swRegistration.showNotification(title, options);
      return;
    }
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(title, options);
        return;
      }
    }
    new Notification(title, options);
  } catch {
    // Notification blocked or unsupported in this environment
  }
}

async function requestNotificationPermission() {
  if (typeof Notification === 'undefined') {
    showToast('Notifications are not supported in this browser');
    return;
  }
  try {
    const result = await Notification.requestPermission();
    syncTimerExtraUI();
    if (result === 'granted') {
      if (timer.running && timer.endTimestamp) {
        syncSwTimerSchedule({ running: true, endTimestamp: timer.endTimestamp });
      }
      showToast('Background alerts enabled');
    } else if (result === 'denied') {
      showToast('Alerts blocked in browser settings');
    }
  } catch {
    showToast('Unable to request alert permission');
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

function syncTimerExtraUI() {
  const gain = clampTimerGain(state.settings?.timerGain);
  const slider = document.getElementById('timer-gain-slider');
  const readout = document.getElementById('timer-gain-value');
  if (slider) slider.value = String(gain);
  if (readout) readout.textContent = `${gain.toFixed(2)}×`;

  const msgInput = document.getElementById('timer-notify-msg');
  if (msgInput && document.activeElement !== msgInput) {
    msgInput.value = getTimerNotificationBody();
  }

  const notifyCheckbox = document.getElementById('setting-notify-enabled');
  if (notifyCheckbox) {
    notifyCheckbox.checked = Boolean(state.settings?.timerNotifyEnabled ?? true);
  }

  const perm = typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
  const permLabel =
    perm === 'granted' ? 'Alerts On ✓' : perm === 'denied' ? 'Blocked' : perm === 'unsupported' ? 'Unsupported' : 'Enable Alerts';

  for (const id of ['btn-timer-notify-perm', 'btn-settings-notify-perm']) {
    const btn = document.getElementById(id);
    if (!btn) continue;
    btn.textContent = permLabel;
    btn.disabled = perm === 'granted' || perm === 'unsupported';
  }
}

const timer = new RestTimer({
  getSettings: () => state.settings || DEFAULT_SETTINGS,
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
  onStateChange: (info) => syncSwTimerSchedule(info),
  onComplete: () => {
    const pill = document.getElementById('timer-pill');
    pill.classList.add('done');
    const msg = getTimerNotificationBody();
    showToast(msg);
    postTimerMessageToSW({ type: 'CANCEL_TIMER_NOTIFICATION' });
    triggerCompletionNotification();
  }
});

// ===================== MODALS & SHARED TAG RENDERERS =====================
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
  if (id === 'modal-exercise') {
    const previewVideo = document.getElementById('ex-preview-video');
    if (previewVideo) {
      previewVideo.pause();
      previewVideo.removeAttribute('src');
      previewVideo.load();
    }
    revokeFormPreviewUrl();
  }
}

function renderExerciseMetaTagsHtml(exercise, equipMap) {
  const parts = [];
  const style = normalizeExerciseStyle(exercise?.style);
  if (style) {
    parts.push(`<span class="style-badge style-badge-${style.toLowerCase()}">${escapeHtml(style)}</span>`);
  }
  for (const sp of normalizeExerciseSplits(exercise?.splits)) {
    parts.push(`<span class="split-badge split-badge-${sp.toLowerCase()}">${escapeHtml(sp)}</span>`);
  }
  for (const eqId of normalizeIdList(exercise?.equipmentIds)) {
    const eq = equipMap.get(eqId);
    if (!eq) continue;
    parts.push(`<span class="equip-badge">${escapeHtml(eq.name)}</span>`);
  }
  return parts.length ? `<div class="muscle-tags">${parts.join('')}</div>` : '';
}

function getValidAlternatives(exercise, exMap) {
  return normalizeIdList(exercise?.alternativeIds, exercise?.id)
    .map((id) => exMap.get(id))
    .filter(Boolean);
}

function formatSecondsCompact(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n < 0) return '0.0s';
  return `${n.toFixed(1)}s`;
}

function attachVideoLoopHandlers(videoEl, exercise) {
  if (!videoEl || !exercise) return;
  const { videoStart, videoEnd } = normalizeVideoLoop(exercise.videoStart, exercise.videoEnd);
  if (videoStart === null && videoEnd === null) return;

  const startAt = videoStart ?? 0;
  let initialSeekDone = false;

  const seekToStart = () => {
    try {
      if (startAt > 0 && Number.isFinite(videoEl.duration) && startAt < videoEl.duration) {
        videoEl.currentTime = startAt;
      }
    } catch {
      // Ignore seek errors before metadata is ready
    }
  };

  videoEl.addEventListener('loadedmetadata', () => {
    if (!initialSeekDone) {
      initialSeekDone = true;
      seekToStart();
    }
  });

  videoEl.addEventListener('play', () => {
    if (videoStart !== null && videoEl.currentTime < videoStart - 0.15) {
      seekToStart();
    }
    if (videoEnd !== null && videoEl.currentTime >= videoEnd) {
      seekToStart();
    }
  });

  videoEl.addEventListener('timeupdate', () => {
    if (videoEnd !== null && videoEl.currentTime >= videoEnd) {
      videoEl.currentTime = startAt;
      if (videoEl.paused) videoEl.play().catch(() => {});
    } else if (videoStart !== null && videoEl.currentTime < videoStart - 0.25) {
      videoEl.currentTime = startAt;
    }
  });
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
  const equipMap = getEquipmentMap();
  const unit = state.settings.unit;
  const weightStep = unit === 'lb' ? 5 : 2.5;

  if (!workout || !workout.entries.length) {
    container.innerHTML = `
      <div class="empty-state">
        <div style="font-size: 2.1rem;">🏋️</div>
        <h3>No exercises logged yet</h3>
        <p style="margin: 0 0 14px; font-size: 0.88rem;">Tap "+ Add Exercise" or "✨ Suggest 3" to start logging sets.</p>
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
      const alternatives = getValidAlternatives(ex, exMap);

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
              ${renderExerciseMetaTagsHtml(ex, equipMap)}
              ${
                alternatives.length
                  ? `<button class="alt-pill" data-open-alternatives="${escapeHtml(ex.id)}" type="button">
                      ⇄ ${alternatives.length} ${alternatives.length === 1 ? 'Alternative' : 'Alternatives'}
                    </button>`
                  : ''
              }
            </div>
            <div class="row-gap" style="flex-wrap: wrap; justify-content: flex-end;">
              ${
                hasVideo
                  ? `<button class="btn btn-secondary btn-sm" data-toggle-video="${escapeHtml(ex.id)}" type="button">${videoExpanded ? 'Hide Video' : '▶ Video'}</button>`
                  : ''
              }
              <button class="btn btn-secondary btn-sm" data-edit-ex="${escapeHtml(ex.id)}" type="button">Edit</button>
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
  let hasDirectVideoEl = false;

  if (exercise.hasLocalVideo) {
    const rec = await getVideoRecord(exercise.id);
    if (rec && rec.blob) {
      const url = trackObjectUrl(rec.blob);
      hasDirectVideoEl = true;
      parts.push(`<video src="${url}" controls loop playsinline muted autoplay></video>`);
    }
  }

  const parsed = parseVideoUrl(exercise.videoUrl);
  if (parsed) {
    if (parsed.type === 'youtube' && parsed.embedUrl) {
      parts.push(`<iframe src="${escapeHtml(parsed.embedUrl)}" allowfullscreen loading="lazy"></iframe>`);
    } else if (parsed.type === 'direct') {
      hasDirectVideoEl = true;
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
    containerEl.innerHTML = `<div style="padding: 14px; text-align: center; color: var(--text-muted); font-size: 0.85rem;">No video attached yet. Tap Edit to record or attach a clip.</div>`;
    return;
  }

  containerEl.innerHTML = parts.join('');
  if (hasDirectVideoEl) {
    const videoEl = containerEl.querySelector('video');
    attachVideoLoopHandlers(videoEl, exercise);
  }
}

// ===================== CALENDAR VIEW =====================
function renderCalendarView() {
  document.getElementById('cal-month-title').textContent = formatMonthTitle(state.calYear, state.calMonth);

  const todayKey = formatDateKey(new Date());
  const cells = getMonthGrid(state.calYear, state.calMonth, todayKey);
  const exMap = getExerciseMap();
  const workoutMap = new Map(state.workouts.map((w) => [w.dateKey, w]));

  // Legend for the 3 Split colors (Push, Pull, Legs)
  document.getElementById('cal-legend').innerHTML = EXERCISE_SPLITS.map(
    (sp) => `
      <span class="cal-legend-item">
        <span class="cal-dot-lg" style="background:${escapeHtml(SPLIT_COLORS[sp])}"></span>
        <span>${escapeHtml(sp)}</span>
      </span>
    `
  ).join('');

  // Monthly stats
  const monthPrefix = `${state.calYear}-${String(state.calMonth + 1).padStart(2, '0')}-`;
  let monthWorkouts = 0;
  let monthSets = 0;
  const splitCounts = new Map();

  for (const w of state.workouts) {
    if (!w.dateKey.startsWith(monthPrefix)) continue;
    const summary = getDaySummary(w, exMap);
    if (summary.setCount > 0 || summary.exerciseCount > 0) {
      monthWorkouts++;
      monthSets += summary.setCount;
      for (const sp of summary.splits) {
        splitCounts.set(sp, (splitCounts.get(sp) || 0) + 1);
      }
    }
  }

  let topSplit = '—';
  let topCount = 0;
  for (const [name, count] of splitCounts.entries()) {
    if (count > topCount) {
      topCount = count;
      topSplit = name;
    }
  }

  document.getElementById('cal-stats').innerHTML = `
    <div class="stat-box"><div class="stat-val">${monthWorkouts}</div><div class="stat-lbl">Workouts</div></div>
    <div class="stat-box"><div class="stat-val">${monthSets}</div><div class="stat-lbl">Total Sets</div></div>
    <div class="stat-box"><div class="stat-val" style="font-size: 0.96rem;">${escapeHtml(topSplit)}</div><div class="stat-lbl">Top Split</div></div>
  `;

  // Calendar Grid
  const grid = document.getElementById('cal-grid');
  grid.innerHTML = cells
    .map((cell) => {
      const w = workoutMap.get(cell.dateKey);
      const summary = getDaySummary(w, exMap);
      const classes = [
        'cal-cell',
        cell.inCurrentMonth ? '' : 'other-month',
        cell.isToday ? 'today' : '',
        cell.dateKey === state.calSelectedDateKey ? 'selected' : ''
      ]
        .filter(Boolean)
        .join(' ');

      const dots = summary.splitItems
        .map((sp) => `<span class="cal-dot" style="background:${escapeHtml(sp.color)}" title="${escapeHtml(sp.name)}"></span>`)
        .join('');

      return `
        <button class="${classes}" data-cal-date="${cell.dateKey}" type="button" title="${escapeHtml(summary.splitLabel || cell.dateKey)}">
          <span class="cal-day-num">${cell.day}</span>
          <span class="cal-dots">${dots}</span>
        </button>
      `;
    })
    .join('');

  // Selected Day Summary Card
  const detail = document.getElementById('cal-day-detail');
  const selWorkout = workoutMap.get(state.calSelectedDateKey);
  const selSummary = getDaySummary(selWorkout, exMap);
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

  const splitBadges = selSummary.splitItems
    .map((sp) => `<span class="split-badge split-badge-${sp.id.toLowerCase()}">${escapeHtml(sp.name)}</span>`)
    .join('');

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
            ${escapeHtml(state.calSelectedDateKey)}${selSummary.splitLabel ? ` · ${escapeHtml(selSummary.splitLabel)}` : ''} · ${selSummary.exerciseCount} exercises · ${selSummary.setCount} sets · ${selSummary.totalVolume} ${escapeHtml(unit)} vol
          </div>
          ${splitBadges ? `<div class="muscle-tags">${splitBadges}</div>` : ''}
        </div>
        <button class="btn btn-primary btn-sm" data-open-workout-date="${state.calSelectedDateKey}" type="button">Open</button>
      </div>
      ${entryList}
    </div>
  `;
}

// ===================== EXERCISE LIBRARY & SHARED FILTER CHIPS =====================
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

function renderEquipmentChips(containerId, selectedIds, dataAttr, emptyMessage = '') {
  const container = document.getElementById(containerId);
  if (!state.equipment.length) {
    container.innerHTML = emptyMessage
      ? `<span style="font-size: 0.78rem; color: var(--text-muted);">${escapeHtml(emptyMessage)}</span>`
      : '';
    return;
  }
  container.innerHTML = state.equipment
    .map((eq) => {
      const selected = selectedIds.includes(eq.id);
      return `
        <button type="button" class="chip ${selected ? 'selected' : ''}" ${dataAttr}="${escapeHtml(eq.id)}">
          ${escapeHtml(eq.name)}
        </button>
      `;
    })
    .join('');
}

function toggleArrayValue(list, value) {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

function hasActiveExerciseFilters({ query, splits, styles, equipmentIds }) {
  return Boolean(
    (query && query.trim()) ||
    (splits && splits.length > 0) ||
    (styles && styles.length > 0) ||
    (equipmentIds && equipmentIds.length > 0)
  );
}

function renderExerciseLibrary() {
  document.getElementById('btn-lib-split-mode').textContent =
    state.librarySplitMatchMode === 'exact' ? 'Match: Exact' : 'Match: Any';

  renderOptionChips('library-split-chips', EXERCISE_SPLITS, state.librarySplits, 'data-lib-split');
  renderOptionChips('library-style-chips', EXERCISE_STYLES, state.libraryStyles, 'data-lib-style');
  renderEquipmentChips(
    'library-equipment-chips',
    state.libraryEquipmentIds,
    'data-lib-eq',
    'No equipment tags yet — tap Manage Equipment to add.'
  );

  const resetBtn = document.getElementById('btn-reset-library-filters');
  resetBtn.disabled = !hasActiveExerciseFilters({
    query: state.libraryQuery,
    splits: state.librarySplits,
    styles: state.libraryStyles,
    equipmentIds: state.libraryEquipmentIds
  });

  const filtered = filterExercises(state.exercises, {
    query: state.libraryQuery,
    splits: state.librarySplits,
    splitMatchMode: state.librarySplitMatchMode,
    styles: state.libraryStyles,
    equipmentIds: state.libraryEquipmentIds
  });

  const equipMap = getEquipmentMap();
  const exMap = getExerciseMap();
  const list = document.getElementById('exercise-list');

  if (!filtered.length) {
    list.innerHTML = `
      <div class="empty-state">
        <div style="font-size: 2rem;">🎬</div>
        <h3>No matching exercises</h3>
        <p style="font-size: 0.86rem; margin: 0;">Try clearing filters or tap "+ New" to add your exercise.</p>
      </div>
    `;
    return;
  }

  list.innerHTML = filtered
    .map((ex) => {
      const hasVideo = Boolean(ex.hasLocalVideo || (ex.videoUrl && ex.videoUrl.trim()));
      const alternatives = getValidAlternatives(ex, exMap);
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
              ${renderExerciseMetaTagsHtml(ex, equipMap)}
              ${alternatives.length ? `<div style="font-size:0.74rem; color:var(--gold); margin-top:4px;">⇄ ${alternatives.length} ${alternatives.length === 1 ? 'alternative' : 'alternatives'}</div>` : ''}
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
  document.getElementById('btn-picker-split-mode').textContent =
    state.pickerSplitMatchMode === 'exact' ? 'Match: Exact' : 'Match: Any';

  renderOptionChips('picker-split-chips', EXERCISE_SPLITS, state.pickerSplits, 'data-pick-split');
  renderOptionChips('picker-style-chips', EXERCISE_STYLES, state.pickerStyles, 'data-pick-style');
  renderEquipmentChips('picker-equipment-chips', state.pickerEquipmentIds, 'data-pick-eq');

  const resetBtn = document.getElementById('btn-reset-picker-filters');
  resetBtn.disabled = !hasActiveExerciseFilters({
    query: state.pickerQuery,
    splits: state.pickerSplits,
    styles: state.pickerStyles,
    equipmentIds: state.pickerEquipmentIds
  });

  const filtered = filterExercises(state.exercises, {
    query: state.pickerQuery,
    splits: state.pickerSplits,
    splitMatchMode: state.pickerSplitMatchMode,
    styles: state.pickerStyles,
    equipmentIds: state.pickerEquipmentIds
  });

  const equipMap = getEquipmentMap();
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
              ${renderExerciseMetaTagsHtml(ex, equipMap)}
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

// ===================== OFFLINE RECOMMENDER MODAL =====================
function generateRecommendations({ excludeIds = [] } = {}) {
  state.recItems = recommendExercises({
    exercises: state.exercises,
    workouts: state.workouts,
    mode: state.recMode,
    splits: state.recSplits,
    splitMatchMode: state.recSplitMatchMode,
    excludeIds,
    count: 3,
    todayKey: state.selectedDateKey
  });
}

function formatRecencyLabel(lastDateKey, todayKey) {
  if (!lastDateKey) return 'Not logged yet';
  const diffDays = Math.max(0, Math.round((parseDateKey(todayKey) - parseDateKey(lastDateKey)) / 86400000));
  if (diffDays === 0) return 'Logged today';
  if (diffDays === 1) return 'Last: yesterday';
  return `Last: ${lastDateKey} (${diffDays}d ago)`;
}

function renderRecommenderModal() {
  const isSplit = state.recMode === 'split';
  document.getElementById('btn-rec-mode-smart').className = `btn ${isSplit ? 'btn-secondary' : 'btn-primary'} btn-sm`;
  document.getElementById('btn-rec-mode-split').className = `btn ${isSplit ? 'btn-primary' : 'btn-secondary'} btn-sm`;
  document.getElementById('rec-split-controls').style.display = isSplit ? 'block' : 'none';
  document.getElementById('btn-rec-split-mode').textContent =
    state.recSplitMatchMode === 'exact' ? 'Match: Exact' : 'Match: Any';

  renderOptionChips('rec-split-chips', EXERCISE_SPLITS, state.recSplits, 'data-rec-split');

  const list = document.getElementById('rec-list');
  if (!state.recItems.length) {
    list.innerHTML = `
      <div class="empty-state" style="padding: 20px;">
        No exercises match the selected split filter. Try toggling Match: Any or selecting another split.
      </div>
    `;
    return;
  }

  const equipMap = getEquipmentMap();
  const lastLoggedMap = getExerciseLastLoggedDates(state.workouts);
  const currentWorkout = getWorkout(state.selectedDateKey);
  const alreadyAdded = new Set((currentWorkout?.entries || []).map((e) => e.exerciseId));

  list.innerHTML = state.recItems
    .map((ex) => {
      const hasVideo = Boolean(ex.hasLocalVideo || (ex.videoUrl && ex.videoUrl.trim()));
      const added = alreadyAdded.has(ex.id);
      const thumbInner = ex.thumbnailDataUrl
        ? `<img src="${ex.thumbnailDataUrl}" alt="${escapeHtml(ex.name)} thumbnail"><div class="play-overlay">▶</div>`
        : hasVideo
          ? `<span>▶</span>`
          : `<span style="font-size: 1.1rem; opacity: 0.45;">🎬</span>`;

      return `
        <div class="rec-card">
          <button class="exercise-thumb" data-watch-video="${escapeHtml(ex.id)}" type="button" aria-label="Preview ${escapeHtml(ex.name)}">
            ${thumbInner}
          </button>
          <div style="flex: 1; min-width: 0;">
            <div style="font-weight: 700;">${escapeHtml(ex.name)}</div>
            ${renderExerciseMetaTagsHtml(ex, equipMap)}
            <div class="rec-recency">${escapeHtml(formatRecencyLabel(lastLoggedMap.get(ex.id), state.selectedDateKey))}</div>
            <div class="row-gap" style="margin-top: 8px; flex-wrap: wrap;">
              <button class="btn ${added ? 'btn-secondary' : 'btn-primary'} btn-sm" data-rec-add="${escapeHtml(ex.id)}" type="button">
                ${added ? 'Added ✓' : '+ Add'}
              </button>
              <button class="btn btn-secondary btn-sm" data-rec-replace="${escapeHtml(ex.id)}" type="button" title="Swap this suggestion">
                ↻ Next
              </button>
              ${hasVideo ? `<button class="btn btn-secondary btn-sm" data-watch-video="${escapeHtml(ex.id)}" type="button">▶</button>` : ''}
            </div>
          </div>
        </div>
      `;
    })
    .join('');
}

// ===================== ALTERNATIVES MODAL =====================
function openAlternativesModal(sourceExerciseId) {
  const exMap = getExerciseMap();
  const equipMap = getEquipmentMap();
  const source = exMap.get(sourceExerciseId);
  if (!source) return;

  state.alternativesSourceExerciseId = sourceExerciseId;
  document.getElementById('alternatives-modal-title').textContent = `Alternatives — ${source.name}`;
  const alts = getValidAlternatives(source, exMap);
  const body = document.getElementById('alternatives-list');

  if (!alts.length) {
    body.innerHTML = `<div class="empty-state" style="padding: 20px;">No alternative exercises linked yet. Edit this exercise to link alternatives.</div>`;
    openModal('modal-alternatives');
    return;
  }

  body.innerHTML = alts
    .map((alt) => {
      const hasVideo = Boolean(alt.hasLocalVideo || (alt.videoUrl && alt.videoUrl.trim()));
      return `
        <div class="card" style="padding: 10px 12px; margin-bottom: 8px;">
          <div class="row-between">
            <div style="min-width: 0; flex: 1;">
              <div style="font-weight: 700;">${escapeHtml(alt.name)}</div>
              ${renderExerciseMetaTagsHtml(alt, equipMap)}
            </div>
            <div class="row-gap">
              ${hasVideo ? `<button class="btn btn-secondary btn-sm" data-watch-video="${escapeHtml(alt.id)}" type="button">▶</button>` : ''}
              <button class="btn btn-primary btn-sm" data-swap-alt="${escapeHtml(alt.id)}" type="button">Swap</button>
            </div>
          </div>
        </div>
      `;
    })
    .join('');

  openModal('modal-alternatives');
}

// ===================== CREATE / EDIT EXERCISE MODAL & VIDEO LOOP =====================
function renderExerciseAltSelector(currentId) {
  const container = document.getElementById('ex-alternatives-selector');
  const q = state.exAltQuery.trim().toLowerCase();
  const others = state.exercises
    .filter((ex) => ex.id !== currentId)
    .filter((ex) => !q || ex.name.toLowerCase().includes(q))
    .sort((a, b) => a.name.localeCompare(b.name));

  if (!others.length) {
    container.innerHTML = `<span style="font-size:0.78rem; color:var(--text-muted); padding: 4px;">No other exercises available to link.</span>`;
    return;
  }

  container.innerHTML = others
    .map((ex) => {
      const selected = state.exSelectedAltIds.includes(ex.id);
      return `
        <button type="button" class="chip ${selected ? 'selected' : ''}" data-form-alt="${escapeHtml(ex.id)}">
          ${escapeHtml(ex.name)}
        </button>
      `;
    })
    .join('');
}

function updateVideoTimeReadout() {
  const video = document.getElementById('ex-preview-video');
  const scrub = document.getElementById('ex-video-scrub');
  const readout = document.getElementById('ex-video-time-readout');
  if (!video || !readout) return;
  const dur = Number.isFinite(video.duration) ? video.duration : 0;
  const cur = Number.isFinite(video.currentTime) ? video.currentTime : 0;
  if (scrub && dur > 0) {
    scrub.max = String(dur);
    scrub.value = String(cur);
  }
  readout.textContent = `${formatSecondsCompact(cur)} / ${formatSecondsCompact(dur)}`;
}

async function refreshExerciseFormVideoPreview({ file = null, existingExercise = null } = {}) {
  revokeFormPreviewUrl();
  const editor = document.getElementById('ex-video-loop-editor');
  const video = document.getElementById('ex-preview-video');
  let srcUrl = '';

  if (file) {
    state.exPreviewObjectUrl = URL.createObjectURL(file);
    srcUrl = state.exPreviewObjectUrl;
  } else if (!state.pendingVideoCleared && existingExercise?.hasLocalVideo) {
    const rec = await getVideoRecord(existingExercise.id);
    if (rec && rec.blob) {
      state.exPreviewObjectUrl = URL.createObjectURL(rec.blob);
      srcUrl = state.exPreviewObjectUrl;
    }
  } else {
    const parsed = parseVideoUrl(document.getElementById('ex-video-url').value);
    if (parsed && parsed.type === 'direct') {
      srcUrl = parsed.url;
    }
  }

  if (!srcUrl) {
    editor.style.display = 'none';
    video.pause();
    video.removeAttribute('src');
    video.load();
    return;
  }

  editor.style.display = 'block';
  video.src = srcUrl;
  video.load();
}

async function openExerciseModal(exerciseId = null, returnToPicker = false) {
  state.pendingVideoFile = null;
  state.pendingVideoCleared = false;
  state.editingReturnToPicker = returnToPicker;
  state.exAltQuery = '';

  const ex = exerciseId ? state.exercises.find((e) => e.id === exerciseId) : null;
  state.exSelectedAltIds = normalizeIdList(ex?.alternativeIds, ex?.id);

  document.getElementById('exercise-modal-title').textContent = ex ? 'Edit Exercise' : 'New Exercise';
  document.getElementById('ex-id').value = ex ? ex.id : '';
  document.getElementById('ex-name').value = ex ? ex.name : '';
  document.getElementById('ex-video-url').value = ex ? ex.videoUrl || '' : '';
  document.getElementById('ex-notes').value = ex ? ex.notes || '' : '';
  document.getElementById('ex-video-file').value = '';
  document.getElementById('ex-video-camera').value = '';
  document.getElementById('ex-alt-search').value = '';

  const { videoStart, videoEnd } = normalizeVideoLoop(ex?.videoStart, ex?.videoEnd);
  document.getElementById('ex-video-start').value = videoStart !== null ? String(videoStart) : '';
  document.getElementById('ex-video-end').value = videoEnd !== null ? String(videoEnd) : '';

  const delBtn = document.getElementById('btn-delete-exercise');
  delBtn.style.display = ex ? 'inline-flex' : 'none';

  const clearBtn = document.getElementById('btn-clear-video');
  const statusEl = document.getElementById('ex-video-status');
  if (ex && ex.hasLocalVideo) {
    clearBtn.style.display = 'inline-flex';
    statusEl.textContent = '✓ Local video clip attached on this device.';
  } else {
    clearBtn.style.display = 'none';
    statusEl.textContent = 'Pick a clip from Gallery or record directly with your camera.';
  }

  renderOptionChips('ex-split-selector', EXERCISE_SPLITS, normalizeExerciseSplits(ex?.splits), 'data-form-split');
  renderOptionChips(
    'ex-style-selector',
    [{ value: '', label: 'Unspecified' }, ...EXERCISE_STYLES.map((s) => ({ value: s, label: s }))],
    [normalizeExerciseStyle(ex?.style)],
    'data-form-style'
  );
  renderEquipmentChips('ex-equipment-selector', normalizeIdList(ex?.equipmentIds), 'data-form-eq', 'No equipment tags yet.');
  renderExerciseAltSelector(ex ? ex.id : null);

  openModal('modal-exercise');
  await refreshExerciseFormVideoPreview({ existingExercise: ex });
}

// ===================== EQUIPMENT MODAL & SETTINGS =====================
function renderEquipmentModal() {
  const list = document.getElementById('equipment-list');
  if (!state.equipment.length) {
    list.innerHTML = `<div class="empty-state" style="padding: 18px;">No custom equipment yet. Add one above (optional).</div>`;
    return;
  }

  list.innerHTML = state.equipment
    .map(
      (eq) => `
      <div class="equip-manage-row">
        <input class="input" type="text" value="${escapeHtml(eq.name)}" data-eq-name-input="${escapeHtml(eq.id)}" style="flex: 1; padding: 7px 10px;" aria-label="Equipment name">
        <button class="btn btn-secondary btn-sm" data-rename-eq="${escapeHtml(eq.id)}" type="button">Save</button>
        <button class="btn btn-danger btn-sm" data-del-eq="${escapeHtml(eq.id)}" type="button">Delete</button>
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
  syncTimerExtraUI();

  const preview = document.getElementById('settings-equipment-preview');
  if (!state.equipment.length) {
    preview.innerHTML = `<span style="font-size:0.8rem; color:var(--text-muted);">No custom equipment tags configured.</span>`;
  } else {
    preview.innerHTML = state.equipment
      .map((eq) => `<span class="equip-badge">${escapeHtml(eq.name)}</span>`)
      .join('');
  }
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

async function syncBidirectionalAlternatives(savedExercise, previousAltIds = []) {
  const newAltIds = normalizeIdList(savedExercise.alternativeIds, savedExercise.id);
  const removedIds = previousAltIds.filter((id) => !newAltIds.includes(id));

  for (const targetId of newAltIds) {
    const target = state.exercises.find((e) => e.id === targetId);
    if (!target) continue;
    const targetAlts = normalizeIdList(target.alternativeIds, target.id);
    if (!targetAlts.includes(savedExercise.id)) {
      const updated = { ...target, alternativeIds: [...targetAlts, savedExercise.id] };
      await putItem('exercises', updated);
      const idx = state.exercises.findIndex((x) => x.id === updated.id);
      if (idx !== -1) state.exercises[idx] = updated;
    }
  }

  for (const targetId of removedIds) {
    const target = state.exercises.find((e) => e.id === targetId);
    if (!target) continue;
    const targetAlts = normalizeIdList(target.alternativeIds, target.id);
    if (targetAlts.includes(savedExercise.id)) {
      const updated = { ...target, alternativeIds: targetAlts.filter((id) => id !== savedExercise.id) };
      await putItem('exercises', updated);
      const idx = state.exercises.findIndex((x) => x.id === updated.id);
      if (idx !== -1) state.exercises[idx] = updated;
    }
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
  // Re-sync timestamp timer when app returns to foreground
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      timer.syncFromClock();
    }
  });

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

  // Timer gain slider & notification text
  document.getElementById('timer-gain-slider').addEventListener('input', (e) => {
    const gain = clampTimerGain(e.target.value);
    state.settings = { ...state.settings, timerGain: gain };
    document.getElementById('timer-gain-value').textContent = `${gain.toFixed(2)}×`;
    persistGainPreference(gain);
  });
  document.getElementById('timer-gain-slider').addEventListener('change', async () => {
    await saveSettings(state.settings);
  });

  document.getElementById('timer-notify-msg').addEventListener('change', async (e) => {
    const clean = e.target.value.trim() || DEFAULT_SETTINGS.timerNotifyMessage;
    e.target.value = clean;
    state.settings = { ...state.settings, timerNotifyMessage: clean };
    persistNotifyMessage(clean);
    await saveSettings(state.settings);
    if (timer.running && timer.endTimestamp) {
      syncSwTimerSchedule({ running: true, endTimestamp: timer.endTimestamp });
    }
    showToast('Alert message saved');
  });

  document.getElementById('btn-timer-notify-perm').addEventListener('click', requestNotificationPermission);
  document.getElementById('btn-settings-notify-perm').addEventListener('click', requestNotificationPermission);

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

  // Add Exercise & Offline Recommender
  document.getElementById('btn-add-workout-exercise').addEventListener('click', () => {
    state.pickerQuery = '';
    state.pickerSplits = [];
    state.pickerStyles = [];
    state.pickerEquipmentIds = [];
    document.getElementById('picker-search').value = '';
    renderPickerModal();
    openModal('modal-picker');
  });

  document.getElementById('btn-open-recommender').addEventListener('click', () => {
    generateRecommendations();
    renderRecommenderModal();
    openModal('modal-recommend');
  });

  document.getElementById('btn-rec-mode-smart').addEventListener('click', () => {
    state.recMode = 'smart';
    generateRecommendations();
    renderRecommenderModal();
  });
  document.getElementById('btn-rec-mode-split').addEventListener('click', () => {
    state.recMode = 'split';
    generateRecommendations();
    renderRecommenderModal();
  });
  document.getElementById('btn-rec-split-mode').addEventListener('click', () => {
    state.recSplitMatchMode = state.recSplitMatchMode === 'any' ? 'exact' : 'any';
    generateRecommendations();
    renderRecommenderModal();
  });
  document.getElementById('rec-split-chips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-rec-split]');
    if (!chip) return;
    state.recSplits = toggleArrayValue(state.recSplits, chip.dataset.recSplit);
    generateRecommendations();
    renderRecommenderModal();
  });
  document.getElementById('btn-rec-shuffle').addEventListener('click', () => {
    generateRecommendations({ excludeIds: state.recItems.map((ex) => ex.id) });
    renderRecommenderModal();
  });
  document.getElementById('rec-list').addEventListener('click', async (e) => {
    const watchBtn = e.target.closest('[data-watch-video]');
    if (watchBtn) {
      await openVideoModal(watchBtn.dataset.watchVideo);
      return;
    }
    const replaceBtn = e.target.closest('[data-rec-replace]');
    if (replaceBtn) {
      const replaceId = replaceBtn.dataset.recReplace;
      const currentIds = state.recItems.map((item) => item.id);
      const [replacement] = recommendExercises({
        exercises: state.exercises,
        workouts: state.workouts,
        mode: state.recMode,
        splits: state.recSplits,
        splitMatchMode: state.recSplitMatchMode,
        excludeIds: currentIds,
        count: 1,
        todayKey: state.selectedDateKey
      });
      if (replacement) {
        state.recItems = state.recItems.map((item) => (item.id === replaceId ? replacement : item));
        renderRecommenderModal();
      } else {
        showToast('No more matching exercises to swap');
      }
      return;
    }
    const addBtn = e.target.closest('[data-rec-add]');
    if (addBtn) {
      await addExerciseToSelectedWorkout(addBtn.dataset.recAdd);
      renderRecommenderModal();
      renderWorkoutView();
      showToast('Exercise added to workout');
    }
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

    const removeEntryBtn = e.target.closest('[data-remove-entry]');
    if (removeEntryBtn) {
      const exId = removeEntryBtn.dataset.removeEntry;
      const workout = getWorkout(state.selectedDateKey);
      if (!workout) return;
      workout.entries = workout.entries.filter((en) => en.exerciseId !== exId);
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

    const altBtn = e.target.closest('[data-open-alternatives]');
    if (altBtn) {
      openAlternativesModal(altBtn.dataset.openAlternatives);
      return;
    }

    const historyBtn = e.target.closest('[data-show-history]');
    if (historyBtn) {
      openHistoryModal(historyBtn.dataset.showHistory);
      return;
    }

    const editBtn = e.target.closest('[data-edit-ex]');
    if (editBtn) {
      await openExerciseModal(editBtn.dataset.editEx, false);
    }
  });

  // Alternatives Modal Events
  document.getElementById('alternatives-list').addEventListener('click', async (e) => {
    const watchBtn = e.target.closest('[data-watch-video]');
    if (watchBtn) {
      await openVideoModal(watchBtn.dataset.watchVideo);
      return;
    }
    const swapBtn = e.target.closest('[data-swap-alt]');
    if (!swapBtn) return;

    const altId = swapBtn.dataset.swapAlt;
    const sourceId = state.alternativesSourceExerciseId;
    const workout = getWorkout(state.selectedDateKey);
    const altExercise = state.exercises.find((ex) => ex.id === altId);
    if (!workout || !altExercise) return;

    const sourceIdx = workout.entries.findIndex((en) => en.exerciseId === sourceId);
    const existingAlt = workout.entries.some((en) => en.exerciseId === altId);

    if (sourceIdx !== -1 && workout.entries[sourceIdx].sets.length === 0 && !existingAlt) {
      workout.entries[sourceIdx].exerciseId = altId;
      await saveWorkout(workout);
      showToast(`Swapped to "${altExercise.name}"`);
    } else if (!existingAlt) {
      const insertAt = sourceIdx !== -1 ? sourceIdx + 1 : workout.entries.length;
      workout.entries.splice(insertAt, 0, { exerciseId: altId, sets: [] });
      await saveWorkout(workout);
      showToast(`Added "${altExercise.name}" (kept logged sets)`);
    } else {
      showToast(`"${altExercise.name}" is already in this workout`);
    }

    closeModal('modal-alternatives');
    renderWorkoutView();
  });

  // Calendar View Events
  document.getElementById('btn-cal-prev').addEventListener('click', () => {
    if (state.calMonth === 0) {
      state.calYear--;
      state.calMonth = 11;
    } else {
      state.calMonth--;
    }
    renderCalendarView();
  });
  document.getElementById('btn-cal-next').addEventListener('click', () => {
    if (state.calMonth === 11) {
      state.calYear++;
      state.calMonth = 0;
    } else {
      state.calMonth++;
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
    const cell = e.target.closest('[data-cal-date]');
    if (!cell) return;
    state.calSelectedDateKey = cell.dataset.calDate;
    renderCalendarView();
  });
  document.addEventListener('click', (e) => {
    const openDayBtn = e.target.closest('[data-open-workout-date]');
    if (!openDayBtn) return;
    state.selectedDateKey = openDayBtn.dataset.openWorkoutDate;
    closeModal('modal-history');
    switchView('workout');
  });

  // Exercise Library Events
  document.getElementById('exercise-search').addEventListener('input', (e) => {
    state.libraryQuery = e.target.value;
    renderExerciseLibrary();
  });
  document.getElementById('btn-new-exercise').addEventListener('click', () => openExerciseModal(null, false));
  document.getElementById('btn-lib-split-mode').addEventListener('click', () => {
    state.librarySplitMatchMode = state.librarySplitMatchMode === 'any' ? 'exact' : 'any';
    renderExerciseLibrary();
  });
  document.getElementById('btn-open-equipment').addEventListener('click', () => {
    renderEquipmentModal();
    openModal('modal-equipment');
  });
  document.getElementById('btn-settings-equipment').addEventListener('click', () => {
    renderEquipmentModal();
    openModal('modal-equipment');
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
  document.getElementById('library-equipment-chips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-lib-eq]');
    if (!chip) return;
    state.libraryEquipmentIds = toggleArrayValue(state.libraryEquipmentIds, chip.dataset.libEq);
    renderExerciseLibrary();
  });
  document.getElementById('btn-reset-library-filters').addEventListener('click', () => {
    state.libraryQuery = '';
    state.librarySplits = [];
    state.libraryStyles = [];
    state.libraryEquipmentIds = [];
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
      await openExerciseModal(editBtn.dataset.editEx, false);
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
  document.getElementById('btn-picker-split-mode').addEventListener('click', () => {
    state.pickerSplitMatchMode = state.pickerSplitMatchMode === 'any' ? 'exact' : 'any';
    renderPickerModal();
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
  document.getElementById('picker-equipment-chips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-pick-eq]');
    if (!chip) return;
    state.pickerEquipmentIds = toggleArrayValue(state.pickerEquipmentIds, chip.dataset.pickEq);
    renderPickerModal();
  });
  document.getElementById('btn-reset-picker-filters').addEventListener('click', () => {
    state.pickerQuery = '';
    state.pickerSplits = [];
    state.pickerStyles = [];
    state.pickerEquipmentIds = [];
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

  // Exercise Form Modal Events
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
  document.getElementById('ex-equipment-selector').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-form-eq]');
    if (!chip) return;
    chip.classList.toggle('selected');
  });
  document.getElementById('btn-quick-add-eq').addEventListener('click', () => {
    renderEquipmentModal();
    openModal('modal-equipment');
  });
  document.getElementById('ex-alt-search').addEventListener('input', (e) => {
    state.exAltQuery = e.target.value;
    const currentId = document.getElementById('ex-id').value || null;
    renderExerciseAltSelector(currentId);
  });
  document.getElementById('ex-alternatives-selector').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-form-alt]');
    if (!chip) return;
    const altId = chip.dataset.formAlt;
    state.exSelectedAltIds = toggleArrayValue(state.exSelectedAltIds, altId);
    chip.classList.toggle('selected');
  });

  const handleVideoFileSelection = async (file) => {
    if (!file) return;
    state.pendingVideoFile = file;
    state.pendingVideoCleared = false;
    const mb = (file.size / (1024 * 1024)).toFixed(1);
    document.getElementById('ex-video-status').textContent = `Selected: ${file.name || 'Recorded clip'} (${mb} MB)`;
    document.getElementById('btn-clear-video').style.display = 'inline-flex';
    await refreshExerciseFormVideoPreview({ file });
  };

  document.getElementById('ex-video-file').addEventListener('change', (e) => {
    handleVideoFileSelection(e.target.files?.[0]);
  });
  document.getElementById('ex-video-camera').addEventListener('change', (e) => {
    handleVideoFileSelection(e.target.files?.[0]);
  });
  document.getElementById('ex-video-url').addEventListener('change', async () => {
    if (!state.pendingVideoFile) {
      const existingId = document.getElementById('ex-id').value;
      const existing = existingId ? state.exercises.find((x) => x.id === existingId) : null;
      await refreshExerciseFormVideoPreview({ existingExercise: existing });
    }
  });
  document.getElementById('btn-clear-video').addEventListener('click', async () => {
    state.pendingVideoFile = null;
    state.pendingVideoCleared = true;
    document.getElementById('ex-video-file').value = '';
    document.getElementById('ex-video-camera').value = '';
    document.getElementById('ex-video-status').textContent = 'Local video will be removed when saved.';
    document.getElementById('btn-clear-video').style.display = 'none';
    await refreshExerciseFormVideoPreview();
  });

  // Video Scrub & Od-Do Loop Editor Events
  const previewVideo = document.getElementById('ex-preview-video');
  const scrubSlider = document.getElementById('ex-video-scrub');
  previewVideo.addEventListener('loadedmetadata', updateVideoTimeReadout);
  previewVideo.addEventListener('timeupdate', () => {
    updateVideoTimeReadout();
    const { videoStart, videoEnd } = normalizeVideoLoop(
      document.getElementById('ex-video-start').value,
      document.getElementById('ex-video-end').value
    );
    const startAt = videoStart ?? 0;
    if (videoEnd !== null && previewVideo.currentTime >= videoEnd) {
      previewVideo.currentTime = startAt;
    } else if (videoStart !== null && previewVideo.currentTime < videoStart - 0.25) {
      previewVideo.currentTime = startAt;
    }
  });
  scrubSlider.addEventListener('input', (e) => {
    const t = Number(e.target.value) || 0;
    if (Number.isFinite(previewVideo.duration)) {
      previewVideo.currentTime = Math.min(previewVideo.duration, Math.max(0, t));
    }
    updateVideoTimeReadout();
  });
  document.getElementById('btn-set-video-start').addEventListener('click', () => {
    const cur = Math.round((previewVideo.currentTime || 0) * 10) / 10;
    document.getElementById('ex-video-start').value = String(cur);
    showToast(`Loop start set to ${cur}s`);
  });
  document.getElementById('btn-set-video-end').addEventListener('click', () => {
    const cur = Math.round((previewVideo.currentTime || 0) * 10) / 10;
    document.getElementById('ex-video-end').value = String(cur);
    showToast(`Loop end set to ${cur}s`);
  });
  document.getElementById('btn-clear-video-loop').addEventListener('click', () => {
    document.getElementById('ex-video-start').value = '';
    document.getElementById('ex-video-end').value = '';
    showToast('Loop markers cleared');
  });

  document.getElementById('form-exercise').addEventListener('submit', async (e) => {
    e.preventDefault();
    const existingId = document.getElementById('ex-id').value;
    const existing = existingId ? state.exercises.find((x) => x.id === existingId) : null;

    const name = document.getElementById('ex-name').value.trim();
    if (!name) return;

    const splits = normalizeExerciseSplits(
      [...document.querySelectorAll('#ex-split-selector .chip.selected')].map((c) => c.dataset.formSplit)
    );
    const selectedStyleChip = document.querySelector('#ex-style-selector .chip.selected');
    const style = normalizeExerciseStyle(selectedStyleChip?.dataset.formStyle || '');
    const equipmentIds = normalizeIdList(
      [...document.querySelectorAll('#ex-equipment-selector .chip.selected')].map((c) => c.dataset.formEq)
    );
    const id = existing ? existing.id : createId('ex');
    const alternativeIds = normalizeIdList(state.exSelectedAltIds, id);

    const videoUrl = document.getElementById('ex-video-url').value.trim();
    const notes = document.getElementById('ex-notes').value.trim();
    const { videoStart, videoEnd } = normalizeVideoLoop(
      document.getElementById('ex-video-start').value,
      document.getElementById('ex-video-end').value
    );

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

    const previousAltIds = existing ? normalizeIdList(existing.alternativeIds, id) : [];
    const saved = normalizeExerciseRecord({
      ...(existing || {}),
      id,
      name,
      splits,
      style,
      equipmentIds,
      alternativeIds,
      notes,
      videoUrl,
      videoStart,
      videoEnd,
      hasLocalVideo,
      thumbnailDataUrl,
      createdAt: existing ? existing.createdAt : new Date().toISOString()
    });

    await putItem('exercises', saved);
    const idx = state.exercises.findIndex((x) => x.id === id);
    if (idx === -1) state.exercises.push(saved);
    else state.exercises[idx] = saved;

    await syncBidirectionalAlternatives(saved, previousAltIds);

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
    for (const other of state.exercises) {
      if (Array.isArray(other.alternativeIds) && other.alternativeIds.includes(id)) {
        other.alternativeIds = other.alternativeIds.filter((aId) => aId !== id);
        await putItem('exercises', other);
      }
    }
    closeModal('modal-exercise');
    showToast('Exercise deleted');
    if (state.activeView === 'exercises') renderExerciseLibrary();
    if (state.activeView === 'workout') renderWorkoutView();
  });

  // Equipment CRUD Events
  const refreshAfterEquipmentChange = () => {
    renderEquipmentModal();
    renderSettingsView();
    if (state.activeView === 'exercises') renderExerciseLibrary();
    if (state.activeView === 'workout') renderWorkoutView();
    if (document.getElementById('modal-picker').classList.contains('open')) renderPickerModal();
  };

  document.getElementById('form-equipment').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('eq-name');
    const name = input.value.trim();
    if (!name) return;

    const eq = { id: createId('eq'), name };
    await putItem('equipment', eq);
    state.equipment.push(eq);
    input.value = '';
    refreshAfterEquipmentChange();

    if (document.getElementById('modal-exercise').classList.contains('open')) {
      const selected = [...document.querySelectorAll('#ex-equipment-selector .chip.selected')].map(
        (c) => c.dataset.formEq
      );
      selected.push(eq.id);
      renderEquipmentChips('ex-equipment-selector', selected, 'data-form-eq');
    }
    showToast(`Added "${name}"`);
  });

  document.getElementById('equipment-list').addEventListener('click', async (e) => {
    const renameBtn = e.target.closest('[data-rename-eq]');
    if (renameBtn) {
      const id = renameBtn.dataset.renameEq;
      const input = document.querySelector(`[data-eq-name-input="${CSS.escape(id)}"]`);
      const nextName = input?.value.trim();
      if (!nextName) return;
      const eq = state.equipment.find((item) => item.id === id);
      if (!eq) return;
      eq.name = nextName;
      await putItem('equipment', eq);
      refreshAfterEquipmentChange();
      if (document.getElementById('modal-exercise').classList.contains('open')) {
        const selected = [...document.querySelectorAll('#ex-equipment-selector .chip.selected')].map(
          (c) => c.dataset.formEq
        );
        renderEquipmentChips('ex-equipment-selector', selected, 'data-form-eq');
      }
      showToast(`Renamed to "${nextName}"`);
      return;
    }

    const delBtn = e.target.closest('[data-del-eq]');
    if (!delBtn) return;
    const id = delBtn.dataset.delEq;
    await deleteItem('equipment', id);
    state.equipment = state.equipment.filter((eq) => eq.id !== id);
    state.libraryEquipmentIds = state.libraryEquipmentIds.filter((eId) => eId !== id);
    state.pickerEquipmentIds = state.pickerEquipmentIds.filter((eId) => eId !== id);
    for (const ex of state.exercises) {
      if (Array.isArray(ex.equipmentIds) && ex.equipmentIds.includes(id)) {
        ex.equipmentIds = ex.equipmentIds.filter((eId) => eId !== id);
        await putItem('exercises', ex);
      }
    }
    refreshAfterEquipmentChange();
    if (document.getElementById('modal-exercise').classList.contains('open')) {
      const selected = [...document.querySelectorAll('#ex-equipment-selector .chip.selected')].map(
        (c) => c.dataset.formEq
      );
      renderEquipmentChips('ex-equipment-selector', selected.filter((eId) => eId !== id), 'data-form-eq', 'No equipment tags yet.');
    }
    showToast('Equipment removed');
  });

  // Settings Changes
  const updateSetting = async () => {
    const soundEnabled = document.getElementById('setting-sound').checked;
    if (soundEnabled) timer.unlockAudio();
    state.settings = {
      ...state.settings,
      unit: document.getElementById('setting-unit').value,
      defaultRestSeconds: Number(document.getElementById('setting-default-rest').value),
      soundEnabled,
      vibrateEnabled: document.getElementById('setting-vibrate').checked,
      timerNotifyEnabled: document.getElementById('setting-notify-enabled').checked
    };
    persistSoundPreference(soundEnabled);
    syncSoundUI();
    syncTimerExtraUI();
    await saveSettings(state.settings);
    if (!timer.running) timer.reset(state.settings.defaultRestSeconds);
    else syncSwTimerSchedule({ running: true, endTimestamp: timer.endTimestamp });
    showToast('Preferences saved');
  };

  ['setting-unit', 'setting-default-rest', 'setting-sound', 'setting-vibrate', 'setting-notify-enabled'].forEach((id) => {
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
    await clearAndBulkPut('equipment', restored.equipment || []);
    await clearAndBulkPut('exercises', restored.exercises);
    await clearAndBulkPut('workouts', restored.workouts);
    if (includeVideos) {
      await clearAndBulkPut('videos', restored.videoRecords || []);
    }
    await saveSettings(restored.settings);

    revokeAllObjectUrls();
    state.expandedVideoExercises.clear();
    state.categories = restored.categories;
    state.equipment = restored.equipment || [];
    state.exercises = restored.exercises;
    state.workouts = restored.workouts;
    state.settings = restored.settings;
    persistSoundPreference(Boolean(state.settings.soundEnabled));
    persistGainPreference(state.settings.timerGain);
    persistNotifyMessage(state.settings.timerNotifyMessage);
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
        equipment: state.equipment,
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
      version: 3,
      exportedAt: new Date().toISOString(),
      categories: state.categories,
      equipment: state.equipment,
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
  state.equipment = data.equipment;
  state.exercises = data.exercises;
  state.workouts = data.workouts;

  const soundEnabled = loadSavedSoundPreference(data.settings.soundEnabled);
  const timerGain = loadSavedGainPreference(data.settings.timerGain);
  const timerNotifyMessage = loadSavedNotifyMessage(data.settings.timerNotifyMessage);
  state.settings = {
    ...data.settings,
    soundEnabled,
    timerGain,
    timerNotifyMessage
  };
  persistSoundPreference(soundEnabled);
  persistGainPreference(timerGain);
  persistNotifyMessage(timerNotifyMessage);

  timer.reset(state.settings.defaultRestSeconds);
  syncSoundUI();
  syncTimerExtraUI();
  bindEvents();
  renderWorkoutView();
  renderSettingsView();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => {
        swRegistration = reg;
        return reg.update().catch(() => {});
      })
      .catch(() => {});
  }
}

init();
