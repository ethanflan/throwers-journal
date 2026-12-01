// The Thrower's Journal — frontend (vanilla JS, no build step).
// Talks to the Express API in server.js. Token is kept in localStorage
// so the user stays logged in until they tap Log out.
const $ = (id) => document.getElementById(id);
const TOKEN_KEY = 'throwers_journal_token';
const IMPORT_OWNER_EMAIL = 'ethanflan@gmail.com';

const STEP_DEFS = [
  { key: 'checkin', label: 'Check-in', field: null, type: 'checkin' },
  { key: 'whoop', label: 'Whoop', field: null, type: 'whoop' },
  { key: 'warmups_mobility', label: 'Warm-ups + Mobility', field: 'warmupsMobility', type: 'text' },
  { key: 'strength_training', label: 'Strength training', field: 'strengthTraining', type: 'text' },
  { key: 'rehab', label: 'Rehab', field: 'rehab', type: 'text' },
  { key: 'sprinting_conditioning', label: 'Sprinting & conditioning', field: 'sprintingConditioning', type: 'text' },
  { key: 'pre_throwing_arm_care', label: 'Pre-Throwing Arm Care', field: 'preThrowingArmCare', type: 'text' },
  { key: 'throwing', label: 'Throwing', field: 'throwing', type: 'text' },
  { key: 'pulse', label: 'Pulse', field: null, type: 'pulse' },
  { key: 'post_throwing_arm_care', label: 'Post-Throwing Arm Care', field: 'postThrowingArmCare', type: 'text' },
  { key: 'notes', label: 'Notes', field: 'notes', type: 'text' },
];
const SUGGESTIONS = [
  'How was throwing this week?',
  'What did I lift this week?',
  'How has my weight been trending?',
  'When was my last bullpen?',
];

let currentUser = null;
let settings = {};
let settingsSteps = [];
let entries = [];
let form = {};
let visibleSteps = [];
let stepIndex = 0;
let editingId = null;

async function api(path, options = {}) {
  const token = localStorage.getItem(TOKEN_KEY);
  const res = await fetch(path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(options.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}

let authMode = 'login';
function setAuthMode(mode) {
  authMode = mode;
  $('tab-login').classList.toggle('active', mode === 'login');
  $('tab-signup').classList.toggle('active', mode === 'signup');
  $('name-label').classList.toggle('hidden', mode !== 'signup');
  $('auth-submit').textContent = mode === 'signup' ? 'Create account' : 'Log in';
  $('auth-error').classList.add('hidden');
}
$('tab-login').onclick = () => setAuthMode('login');
$('tab-signup').onclick = () => setAuthMode('signup');
$('auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('auth-error').classList.add('hidden');
  const email = $('auth-email').value.trim();
  const password = $('auth-password').value;
  try {
    const body = { email, password };
    if (authMode === 'signup') body.name = $('auth-name').value.trim();
    const data = await api(authMode === 'signup' ? '/api/auth/signup' : '/api/auth/login', {
      method: 'POST', body: JSON.stringify(body),
    });
    localStorage.setItem(TOKEN_KEY, data.token);
    currentUser = data.user;
    await enterApp();
  } catch (err) {
    $('auth-error').textContent = err.message;
    $('auth-error').classList.remove('hidden');
  }
});
$('logout-btn').onclick = () => {
  localStorage.removeItem(TOKEN_KEY);
  currentUser = null;
  $('main-screen').classList.add('hidden');
  $('auth-screen').classList.remove('hidden');
  $('auth-password').value = '';
};

let forgotEmail = '';
function showForgot() {
  forgotEmail = $('auth-email').value.trim();
  $('auth-form').classList.add('hidden');
  $('forgot-link-row').classList.add('hidden');
  document.querySelector('.auth-tabs').classList.add('hidden');
  $('forgot-screen').classList.remove('hidden');
  $('forgot-step1').classList.remove('hidden');
  $('forgot-step2').classList.add('hidden');
  $('forgot-done').classList.add('hidden');
  $('forgot-error').classList.add('hidden');
  $('reset-error').classList.add('hidden');
  $('forgot-email').value = forgotEmail;
}
function hideForgot() {
  $('forgot-screen').classList.add('hidden');
  $('auth-form').classList.remove('hidden');
  $('forgot-link-row').classList.remove('hidden');
  document.querySelector('.auth-tabs').classList.remove('hidden');
  setAuthMode('login');
  $('auth-email').value = forgotEmail;
}
$('forgot-link').onclick = showForgot;
$('forgot-back').onclick = hideForgot;
$('forgot-done-btn').onclick = hideForgot;
$('forgot-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('forgot-error').classList.add('hidden');
  const email = $('forgot-email').value.trim();
  try {
    const data = await api('/api/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email }) });
    forgotEmail = email;
    $('forgot-sent').textContent = data.message || 'If an account exists for that email, a reset code has been sent.';
    $('forgot-step1').classList.add('hidden');
    $('forgot-step2').classList.remove('hidden');
  } catch (err) {
    $('forgot-error').textContent = err.message;
    $('forgot-error').classList.remove('hidden');
  }
});
$('reset-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('reset-error').classList.add('hidden');
  const newPassword = $('reset-password').value;
  if (newPassword !== $('reset-password-confirm').value) {
    $('reset-error').textContent = 'The new passwords do not match.';
    $('reset-error').classList.remove('hidden');
    return;
  }
  try {
    await api('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({
        email: forgotEmail,
        code: $('reset-code').value.trim(),
        newPassword,
        confirmPassword: $('reset-password-confirm').value,
      }),
    });
    $('forgot-step2').classList.add('hidden');
    $('forgot-done').classList.remove('hidden');
  } catch (err) {
    $('reset-error').textContent = err.message;
    $('reset-error').classList.remove('hidden');
  }
});

document.querySelectorAll('.tab').forEach((btn) => {
  btn.onclick = () => {
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b === btn));
    document.querySelectorAll('.tab-pane').forEach((p) => p.classList.add('hidden'));
    $(`tab-${btn.dataset.tab}`).classList.remove('hidden');
    if (btn.dataset.tab === 'history') loadHistory();
    if (btn.dataset.tab === 'settings') renderSettings();
  };
});

async function enterApp() {
  $('auth-screen').classList.add('hidden');
  $('main-screen').classList.remove('hidden');
  $('hello').textContent = currentUser ? `Signed in as ${currentUser.name}` : '';
  const s = await api('/api/settings');
  settings = s.settings;
  settingsSteps = s.steps;
  showStart();
  renderSuggestions();
}

function computeVisibleSteps() {
  visibleSteps = STEP_DEFS.filter((s) => s.key === 'checkin' || settings[s.key] !== false);
}
function newForm() {
  const today = new Date();
  const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  return { entryDate: iso, bodyWeight: '', sleepRating: null, feelingRating: null,
    whoopSleepPct: '', whoopRecoveryPct: '', pulseTotalThrows: '', pulseWorkload: '',
    warmupsMobility: '', strengthTraining: '', rehab: '', sprintingConditioning: '', preThrowingArmCare: '', throwing: '', postThrowingArmCare: '', notes: '' };
}

function showStart() {
  $('start-screen').classList.remove('hidden');
  $('form-screen').classList.add('hidden');
  $('done-screen').classList.add('hidden');
}
$('start-btn').onclick = () => {
  form = newForm();
  editingId = null;
  computeVisibleSteps();
  stepIndex = 0;
  $('start-screen').classList.add('hidden');
  $('done-screen').classList.add('hidden');
  $('form-screen').classList.remove('hidden');
  renderStep();
};
$('choose-steps-link').onclick = () => document.querySelector('[data-tab="settings"]').click();
$('cancel-btn').onclick = () => showStart();

function saveStepInput() {
  const step = visibleSteps[stepIndex];
  if (step.type === 'checkin') {
    form.entryDate = $('input-date').value || form.entryDate;
    form.bodyWeight = $('input-weight').value;
    form.sleepRating = form.sleepRating ?? null;
    form.feelingRating = form.feelingRating ?? null;
  } else if (step.type === 'whoop') {
    form.whoopSleepPct = $('input-whoop-sleep').value;
    form.whoopRecoveryPct = $('input-whoop-recovery').value;
  } else if (step.type === 'pulse') {
    form.pulseTotalThrows = $('input-pulse-throws').value;
    form.pulseWorkload = $('input-pulse-workload').value;
  } else if (step.field) {
    form[step.field] = $(`input-${step.key}`).value;
  }
}

function validateStep() {
  const step = visibleSteps[stepIndex];
  if (step.type === 'whoop') {
    for (const [id, label] of [['input-whoop-sleep', 'Sleep %'], ['input-whoop-recovery', 'Recovery %']]) {
      const v = $(id).value;
      if (v !== '' && (!/^(0|[1-9]\d?|100)$/.test(v))) return `${label} must be a whole percentage from 0 to 100.`;
    }
  }
  if (step.type === 'pulse') {
    const t = $('input-pulse-throws').value;
    if (t !== '' && !/^\d+$/.test(t)) return 'Total throws must be a whole number.';
    const w = $('input-pulse-workload').value;
    if (w !== '' && (Number.isNaN(Number(w)) || Number(w) < 0)) return 'Workload must be a number.';
  }
  return null;
}

function sliderRow(id, label, value) {
  const shown = value == null ? '—' : value;
  const pos = value == null ? 5 : value;
  return `<div class="slider-row">
    <div class="slider-head"><span>${label}</span><span class="slider-value" id="${id}-value">${shown} / 10</span></div>
    <input id="${id}" type="range" min="1" max="10" step="1" value="${pos}" aria-label="${label}">
    <div class="slider-labels"><span>1 — Poor</span><span>10 — Good</span><span><button id="${id}-clear" class="link" type="button">Clear</button></span></div>
  </div>`;
}
function wireSlider(id, field) {
  const el = $(id);
  el.oninput = () => { form[field] = Number(el.value); $(`${id}-value`).textContent = `${el.value} / 10`; };
  $(`${id}-clear`).onclick = (e) => { e.preventDefault(); form[field] = null; $(`${id}-value`).textContent = '— / 10'; el.value = 5; };
}

function renderStep() {
  const step = visibleSteps[stepIndex];
  const isLast = stepIndex === visibleSteps.length - 1;
  $('step-count').textContent = `Step ${stepIndex + 1} of ${visibleSteps.length}`;
  $('step-title').textContent = step.label;
  $('progress-segments').innerHTML = visibleSteps.map((_, i) =>
    `<span class="seg ${i < stepIndex ? 'done' : i === stepIndex ? 'current' : ''}"></span>`).join('');
  $('back-btn').style.visibility = stepIndex === 0 ? 'hidden' : 'visible';
  $('next-btn').textContent = isLast ? 'Save entry' : 'Next';
  $('next-btn').classList.toggle('save', isLast);
  $('form-error').classList.add('hidden');
  const body = $('step-body');
  if (step.type === 'checkin') {
    body.innerHTML = `
      <label>Date <input id="input-date" type="date" value="${form.entryDate}"></label>
      <label>Body weight — optional
        <span class="number-field"><input id="input-weight" type="number" step="0.1" min="0" value="${form.bodyWeight}" placeholder="e.g. 195"><span class="unit">lbs</span></span>
      </label>
      ${sliderRow('input-sleep', 'How did you sleep?', form.sleepRating)}
      ${sliderRow('input-feeling', 'How are you feeling today?', form.feelingRating)}
      <p class="muted small">Sliders are optional — leave a day unrated if you want.</p>`;
    wireSlider('input-sleep', 'sleepRating');
    wireSlider('input-feeling', 'feelingRating');
  } else if (step.type === 'whoop') {
    body.innerHTML = `
      <label>Sleep
        <span class="number-field"><input id="input-whoop-sleep" type="number" min="0" max="100" step="1" value="${form.whoopSleepPct}" placeholder="e.g. 92"><span class="unit">%</span></span>
      </label>
      <label>Recovery
        <span class="number-field"><input id="input-whoop-recovery" type="number" min="0" max="100" step="1" value="${form.whoopRecoveryPct}" placeholder="e.g. 66"><span class="unit">%</span></span>
      </label>
      <p class="muted small">Whole percentages from 0 to 100.</p>`;
  } else if (step.type === 'pulse') {
    body.innerHTML = `
      <label>Total throws
        <span class="number-field"><input id="input-pulse-throws" type="number" min="0" step="1" value="${form.pulseTotalThrows}" placeholder="e.g. 87"><span class="unit">throws</span></span>
      </label>
      <label>Today's workload
        <span class="number-field"><input id="input-pulse-workload" type="number" min="0" step="any" value="${form.pulseWorkload}" placeholder="e.g. 850.5"><span class="unit">load</span></span>
      </label>`;
  } else {
    const hint = step.key === 'throwing'
      ? 'Write whatever you did for throwing today — types, velos, throw counts, bullpen, pitching.'
      : step.key === 'strength_training'
        ? 'Include weight / sets / reps if you want.'
        : 'Type what you did. Leave it blank if you didn’t do anything here today.';
    body.innerHTML = `
      <label>${step.label}
        <textarea id="input-${step.key}" placeholder="${hint}">${form[step.field] || ''}</textarea>
      </label>`;
  }
}

$('back-btn').onclick = () => {
  if (stepIndex === 0) return;
  saveStepInput();
  stepIndex -= 1;
  renderStep();
};
$('next-btn').onclick = async () => {
  saveStepInput();
  const err = validateStep();
  if (err) { $('form-error').textContent = err; $('form-error').classList.remove('hidden'); return; }
  if (stepIndex < visibleSteps.length - 1) {
    stepIndex += 1;
    renderStep();
    return;
  }
  try {
    const payload = {
      entryDate: form.entryDate,
      bodyWeight: form.bodyWeight === '' ? null : Number(form.bodyWeight),
      sleepRating: form.sleepRating ?? null,
      feelingRating: form.feelingRating ?? null,
      whoopSleepPct: form.whoopSleepPct === '' ? null : Number(form.whoopSleepPct),
      whoopRecoveryPct: form.whoopRecoveryPct === '' ? null : Number(form.whoopRecoveryPct),
      pulseTotalThrows: form.pulseTotalThrows === '' ? null : Number(form.pulseTotalThrows),
      pulseWorkload: form.pulseWorkload === '' ? null : Number(form.pulseWorkload),
      warmupsMobility: form.warmupsMobility, strengthTraining: form.strengthTraining,
      rehab: form.rehab, sprintingConditioning: form.sprintingConditioning,
      preThrowingArmCare: form.preThrowingArmCare, throwing: form.throwing,
      postThrowingArmCare: form.postThrowingArmCare, notes: form.notes,
    };
    if (editingId) await api(`/api/entries/${editingId}`, { method: 'PUT', body: JSON.stringify(payload) });
    else await api('/api/entries', { method: 'POST', body: JSON.stringify(payload) });
    $('form-screen').classList.add('hidden');
    $('done-screen').classList.remove('hidden');
  } catch (err) {
    $('form-error').textContent = err.message;
    $('form-error').classList.remove('hidden');
  }
};
$('done-btn').onclick = () => showStart();

let exportCsv = '';
let exportFilename = 'throwers-journal.csv';
async function loadHistory() {
  const data = await api('/api/entries');
  entries = data.entries;
  if (entries.length) {
    const dates = entries.map((e) => e.entryDate).sort();
    if (!$('export-start').value) $('export-start').value = dates[0];
    if (!$('export-end').value) $('export-end').value = dates[dates.length - 1];
  }
  const list = $('history-list');
  $('history-empty').classList.toggle('hidden', entries.length > 0);
  $('entry-detail').classList.add('hidden');
  updateImportCard();
  list.innerHTML = entries.map((e) => {
    const preview = [e.throwing, e.strengthTraining, e.notes].find((t) => t) || '';
    return `<div class="history-item" data-id="${e.id}">
      <h3>${fmtDate(e.entryDate)}</h3>
      ${e.bodyWeight ? `<span class="chip">${e.bodyWeight} lb</span>` : ''}
      ${e.sleepRating != null ? `<span class="chip">Sleep ${e.sleepRating}/10</span>` : ''}
      ${e.feelingRating != null ? `<span class="chip">Feeling ${e.feelingRating}/10</span>` : ''}
      ${e.whoopRecoveryPct != null ? `<span class="chip">Whoop ${e.whoopRecoveryPct}%</span>` : ''}
      ${e.pulseTotalThrows != null ? `<span class="chip">${e.pulseTotalThrows} throws</span>` : ''}
      ${e.throwing ? '<span class="chip">Throwing</span>' : ''}
      <p>${escapeHtml(preview.slice(0, 120))}</p>
    </div>`;
  }).join('');
  list.querySelectorAll('.history-item').forEach((el) => {
    el.onclick = () => showEntry(Number(el.dataset.id));
  });
}

function updateImportCard() {
  const card = $('import-card');
  const isOwner = currentUser && (currentUser.email || '').toLowerCase() === IMPORT_OWNER_EMAIL;
  if (!isOwner) { card.classList.add('hidden'); return; }
  const inRange = entries.filter((e) => e.entryDate >= '2026-01-01' && e.entryDate <= '2026-11-30');
  const hasAll = inRange.length >= 334
    && inRange.some((e) => e.entryDate === '2026-01-01')
    && inRange.some((e) => e.entryDate === '2026-11-30');
  card.classList.toggle('hidden', hasAll);
}
$('import-btn').onclick = async () => {
  const btn = $('import-btn');
  const status = $('import-status');
  btn.disabled = true;
  status.classList.remove('hidden');
  try {
    status.textContent = 'Fetching your 2026 history…';
    const data = await api('/api/import-data');
    const toImport = data.entries || [];
    if (!toImport.length) { status.textContent = 'Nothing to import — no entries were returned.'; return; }
    const existing = new Set(entries.map((e) => e.entryDate));
    let imported = 0, skipped = 0, failed = 0;
    const failures = [];
    for (let i = 0; i < toImport.length; i++) {
      const e = toImport[i];
      if (existing.has(e.entryDate)) { skipped += 1; continue; }
      status.textContent = `Importing… ${i + 1} of ${toImport.length}`;
      try {
        await api('/api/entries', { method: 'POST', body: JSON.stringify(e) });
        imported += 1;
        existing.add(e.entryDate);
      } catch (err) {
        failed += 1;
        failures.push(`${e.entryDate}: ${err.message}`);
      }
    }
    status.textContent = `Done — imported ${imported}, skipped ${skipped} already saved`
      + (failed ? `, ${failed} failed. ${failures.slice(0, 5).join('; ')}` : '.');
    await loadHistory();
  } catch (err) {
    status.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
};
function fmtDate(iso) {
  return new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function showEntry(id) {
  const e = entries.find((x) => x.id === id);
  if (!e) return;
  const sections = [
    ['Warm-ups + Mobility', e.warmupsMobility], ['Strength training', e.strengthTraining],
    ['Rehab', e.rehab], ['Sprinting & conditioning', e.sprintingConditioning],
    ['Pre-Throwing Arm Care', e.preThrowingArmCare], ['Throwing', e.throwing],
    ['Post-Throwing Arm Care', e.postThrowingArmCare], ['Notes', e.notes],
  ].filter(([, v]) => v);
  $('entry-detail').innerHTML = `
    <h2>${fmtDate(e.entryDate)}</h2>
    ${e.bodyWeight ? `<p><strong>Body weight:</strong> ${e.bodyWeight} lb</p>` : ''}
    ${e.sleepRating != null ? `<p><strong>Sleep:</strong> ${e.sleepRating} / 10</p>` : ''}
    ${e.feelingRating != null ? `<p><strong>Feeling:</strong> ${e.feelingRating} / 10</p>` : ''}
    ${(e.whoopSleepPct != null || e.whoopRecoveryPct != null) ? `<div class="detail-section"><h4>Whoop</h4><p>${e.whoopSleepPct != null ? `Sleep ${e.whoopSleepPct}%` : ''}${e.whoopSleepPct != null && e.whoopRecoveryPct != null ? ' · ' : ''}${e.whoopRecoveryPct != null ? `Recovery ${e.whoopRecoveryPct}%` : ''}</p></div>` : ''}
    ${(e.pulseTotalThrows != null || e.pulseWorkload != null) ? `<div class="detail-section"><h4>Pulse</h4><p>${e.pulseTotalThrows != null ? `Total throws: ${e.pulseTotalThrows}` : ''}${e.pulseTotalThrows != null && e.pulseWorkload != null ? ' · ' : ''}${e.pulseWorkload != null ? `Workload: ${e.pulseWorkload}` : ''}</p></div>` : ''}
    ${sections.map(([label, text]) => `<div class="detail-section"><h4>${label}</h4><p>${escapeHtml(text)}</p></div>`).join('') || '<p class="muted">Nothing else logged that day.</p>'}
    <div class="row">
      <button id="edit-entry-btn" class="ghost" type="button">Edit</button>
      <button id="delete-entry-btn" class="ghost" type="button" style="color:var(--danger);border-color:var(--danger)">Delete</button>
    </div>`;
  $('entry-detail').classList.remove('hidden');
  $('entry-detail').scrollIntoView({ behavior: 'smooth' });
  $('edit-entry-btn').onclick = () => {
    form = {
      entryDate: e.entryDate, bodyWeight: e.bodyWeight ?? '',
      sleepRating: e.sleepRating ?? null, feelingRating: e.feelingRating ?? null,
      whoopSleepPct: e.whoopSleepPct ?? '', whoopRecoveryPct: e.whoopRecoveryPct ?? '',
      pulseTotalThrows: e.pulseTotalThrows ?? '', pulseWorkload: e.pulseWorkload ?? '',
      warmupsMobility: e.warmupsMobility, strengthTraining: e.strengthTraining,
      rehab: e.rehab, sprintingConditioning: e.sprintingConditioning,
      preThrowingArmCare: e.preThrowingArmCare, throwing: e.throwing,
      postThrowingArmCare: e.postThrowingArmCare, notes: e.notes,
    };
    editingId = e.id;
    computeVisibleSteps();
    stepIndex = 0;
    document.querySelector('[data-tab="log"]').click();
    $('start-screen').classList.add('hidden');
    $('done-screen').classList.add('hidden');
    $('form-screen').classList.remove('hidden');
    renderStep();
  };
  $('delete-entry-btn').onclick = async () => {
    if (!confirm(`Delete the entry for ${fmtDate(e.entryDate)}?`)) return;
    await api(`/api/entries/${e.id}`, { method: 'DELETE' });
    loadHistory();
  };
}

function renderSettings() {
  $('settings-list').innerHTML = settingsSteps.map((s) => `
    <div class="toggle-row">
      <span>${s.label}</span>
      <label class="switch">
        <input type="checkbox" data-step="${s.key}" ${settings[s.key] !== false ? 'checked' : ''}>
        <span class="slider"></span>
      </label>
    </div>`).join('');
  $('settings-list').querySelectorAll('input[type="checkbox"]').forEach((box) => {
    box.onchange = async () => {
      settings[box.dataset.step] = box.checked;
      try {
        const data = await api('/api/settings', { method: 'PUT', body: JSON.stringify({ settings: { [box.dataset.step]: box.checked } }) });
        settings = data.settings;
      } catch (err) {
        box.checked = !box.checked;
        alert(err.message);
      }
    };
  });
}

$('export-prepare-btn').onclick = async () => {
  const start = $('export-start').value, end = $('export-end').value;
  const status = $('export-status');
  status.classList.remove('hidden');
  if (start && end && start > end) { status.textContent = 'Start date must be on or before the end date.'; return; }
  status.textContent = 'Preparing…';
  try {
    const qs = new URLSearchParams({ ...(start ? { start } : {}), ...(end ? { end } : {}) });
    const data = await api(`/api/entries/export?${qs}`);
    exportCsv = data.csv;
    exportFilename = data.filename;
    $('export-preview').value = exportCsv;
    $('export-preview').classList.remove('hidden');
    $('export-download-btn').disabled = false;
    $('export-copy-btn').disabled = false;
    status.textContent = data.count === 0
      ? 'No entries in that date window.'
      : `${data.count} day${data.count === 1 ? '' : 's'} ready — ${data.start || 'earliest'} to ${data.end || 'latest'}. Tap Download CSV to save the file.`;
  } catch (err) {
    status.textContent = err.message;
  }
};
$('export-download-btn').onclick = () => {
  if (!exportCsv) return;
  const blob = new Blob([exportCsv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = exportFilename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  $('export-status').textContent = 'Download started — check your downloads for the CSV.';
};
$('export-copy-btn').onclick = async () => {
  if (!exportCsv) return;
  try {
    await navigator.clipboard.writeText(exportCsv);
    $('export-status').textContent = 'Copied — paste it straight into Google Sheets or Excel.';
  } catch {
    $('export-preview').focus(); $('export-preview').select();
    $('export-status').textContent = 'Copy didn’t work in this browser — the CSV is selected in the box below, copy it manually.';
  }
};

function renderSuggestions() {
  $('suggestions').innerHTML = SUGGESTIONS.map((s) => `<button class="suggestion" type="button">${s}</button>`).join('');
  $('suggestions').querySelectorAll('.suggestion').forEach((b) => {
    b.onclick = () => { $('ask-input').value = b.textContent; $('ask-form').requestSubmit(); };
  });
}
$('ask-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('ask-input').value.trim();
  if (!q) return;
  document.querySelectorAll('.bubble-user').forEach((b) => b.remove());
  const userBubble = document.createElement('div');
  userBubble.className = 'bubble-user';
  userBubble.textContent = q;
  $('ask-thread').append(userBubble);
  const box = $('ask-answer');
  box.classList.add('bubble-assistant');
  box.textContent = 'Thinking…';
  box.classList.remove('hidden');
  try {
    const data = await api('/api/ask', { method: 'POST', body: JSON.stringify({ question: q }) });
    box.textContent = data.answer;
  } catch (err) {
    box.textContent = err.message;
  }
});

(async () => {
  const token = localStorage.getItem(TOKEN_KEY);
  if (!token) { $('auth-screen').classList.remove('hidden'); return; }
  try {
    const data = await api('/api/auth/me');
    currentUser = data.user;
    await enterApp();
  } catch {
    localStorage.removeItem(TOKEN_KEY);
    $('auth-screen').classList.remove('hidden');
  }
})();
