// The Thrower's Journal — standalone server
// Node + Express + SQLite (Node built-in `node:sqlite`), bcrypt password hashing,
// JWT sessions. No external APIs. Ask AI is a local, entry-grounded
// summarizer: it only ever reads the logged-in user's own entries.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { DatabaseSync } = require('node:sqlite');

// Minimal .env loader (no extra dependency): if a .env file exists next to
// server.js, load KEY=VALUE lines into process.env without overriding
// variables the host already set (Railway/Render set them directly).
try {
  const envPath = path.join(__dirname, '.env');
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      const value = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
      if (key && process.env[key] === undefined) process.env[key] = value;
    }
  }
} catch { /* .env is optional; host env vars take precedence */ }

const PORT = parseInt(process.env.PORT || '3000', 10);
const JWT_SECRET = process.env.JWT_SECRET || 'dev-only-secret-change-me';
const RESEND_API_KEY = process.env.RESEND_API_KEY || '';
// Ask AI: when a free Gemini API key is set, questions are answered by the
// model from the user's own entries. Without it, the built-in local
// answers below are used instead — no key, no cost, just less flexible.
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
const FROM_EMAIL = process.env.FROM_EMAIL || '';
const DATABASE_PATH = process.env.DATABASE_PATH || path.join(__dirname, 'data', 'journal.db');
if (JWT_SECRET === 'dev-only-secret-change-me') {
  console.warn('[warn] Using default JWT_SECRET. Set JWT_SECRET in .env for production.');
}

fs.mkdirSync(path.dirname(DATABASE_PATH), { recursive: true });
const db = new DatabaseSync(DATABASE_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

// ---------------------------------------------------------------- tables
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    entry_date TEXT NOT NULL,
    body_weight REAL,
    warmups_mobility TEXT DEFAULT '',
    strength_training TEXT DEFAULT '',
    rehab TEXT DEFAULT '',
    sprinting_conditioning TEXT DEFAULT '',
    pre_throwing_arm_care TEXT DEFAULT '',
    throwing TEXT DEFAULT '',
    post_throwing_arm_care TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, entry_date)
  );
  CREATE TABLE IF NOT EXISTS settings (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    step_key TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (user_id, step_key)
  );
  CREATE TABLE IF NOT EXISTS password_resets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Migrations for columns added after v1 (safe to re-run: only adds
// a column when it does not already exist, so existing databases keep
// their entries).
for (const [col, def] of [
  ['sleep_rating', 'INTEGER'],
  ['feeling_rating', 'INTEGER'],
  ['whoop_sleep_pct', 'INTEGER'],
  ['whoop_recovery_pct', 'INTEGER'],
  ['pulse_total_throws', 'INTEGER'],
  ['pulse_workload', 'REAL'],
]) {
  const cols = db.prepare('PRAGMA table_info(entries)').all().map((c) => c.name);
  if (!cols.includes(col)) db.exec(`ALTER TABLE entries ADD COLUMN ${col} ${def}`);
}

// The toggleable steps. Check-in is always on and is not in this list.
const STEPS = [
  { key: 'whoop', label: 'Whoop' },
  { key: 'warmups_mobility', label: 'Warm-ups + Mobility' },
  { key: 'strength_training', label: 'Strength training' },
  { key: 'rehab', label: 'Rehab' },
  { key: 'sprinting_conditioning', label: 'Sprinting & conditioning' },
  { key: 'pre_throwing_arm_care', label: 'Pre-Throwing Arm Care' },
  { key: 'throwing', label: 'Throwing' },
  { key: 'pulse', label: 'Pulse' },
  { key: 'post_throwing_arm_care', label: 'Post-Throwing Arm Care' },
  { key: 'notes', label: 'Notes' },
];
const STEP_KEYS = new Set(STEPS.map((s) => s.key));
const TEXT_STEPS = STEPS.filter((s) => s.key !== 'whoop' && s.key !== 'pulse');
const ENTRY_FIELDS = ['body_weight', ...TEXT_STEPS.map((s) => s.key)];

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ---------------------------------------------------------------- helpers
function signToken(user) {
  return jwt.sign({ id: user.id, email: user.email }, JWT_SECRET, { expiresIn: '30d' });
}
function auth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Not logged in.' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ error: 'Session expired. Please log in again.' });
  }
}
function getSettings(userId) {
  const rows = db.prepare('SELECT step_key, enabled FROM settings WHERE user_id = ?').all(userId);
  const out = {};
  for (const s of STEPS) out[s.key] = true; // default: every step on
  for (const r of rows) if (STEP_KEYS.has(r.step_key)) out[r.step_key] = r.enabled === 1;
  return out;
}
function publicEntry(row) {
  if (!row) return null;
  return {
    id: row.id,
    entryDate: row.entry_date,
    bodyWeight: row.body_weight,
    sleepRating: row.sleep_rating ?? null,
    feelingRating: row.feeling_rating ?? null,
    whoopSleepPct: row.whoop_sleep_pct ?? null,
    whoopRecoveryPct: row.whoop_recovery_pct ?? null,
    pulseTotalThrows: row.pulse_total_throws ?? null,
    pulseWorkload: row.pulse_workload ?? null,
    warmupsMobility: row.warmups_mobility || '',
    strengthTraining: row.strength_training || '',
    rehab: row.rehab || '',
    sprintingConditioning: row.sprinting_conditioning || '',
    preThrowingArmCare: row.pre_throwing_arm_care || '',
    throwing: row.throwing || '',
    postThrowingArmCare: row.post_throwing_arm_care || '',
    notes: row.notes || '',
    updatedAt: row.updated_at,
  };
}
function cleanText(v) {
  return typeof v === 'string' ? v.trim() : '';
}
function parseBodyWeight(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n < 1000 ? n : null;
}
function parseRating(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 10 ? n : undefined; // undefined = invalid
}
function parsePct(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 100 ? n : undefined;
}
function parseWhole(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : undefined;
}
function parseDecimal(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}
function fieldValue(body, snake, camel) {
  if (body[snake] !== undefined) return body[snake];
  if (camel && body[camel] !== undefined) return body[camel];
  return undefined;
}
function isValidDate(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
}

// ------------------------------------------------------------------- auth
app.post('/api/auth/signup', (req, res) => {
  const name = cleanText(req.body.name);
  const email = cleanText(req.body.email).toLowerCase();
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  if (!name) return res.status(400).json({ error: 'Please enter your name.' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Please enter a valid email address.' });
  if (password.length < 7) return res.status(400).json({ error: 'Password needs at least 7 characters.' });
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) return res.status(409).json({ error: 'An account with that email already exists. Try logging in.' });
  const hash = bcrypt.hashSync(password, 10);
  const info = db.prepare('INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)').run(name, email, hash);
  const user = { id: info.lastInsertRowid, email };
  res.status(201).json({ token: signToken(user), user: { id: user.id, name, email } });
});

app.post('/api/auth/login', (req, res) => {
  const email = cleanText(req.body.email).toLowerCase();
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    return res.status(401).json({ error: 'Email or password is incorrect.' });
  }
  res.json({ token: signToken(user), user: { id: user.id, name: user.name, email: user.email } });
});

app.get('/api/auth/me', auth, (req, res) => {
  const user = db.prepare('SELECT id, name, email FROM users WHERE id = ?').get(req.user.id);
  if (!user) return res.status(401).json({ error: 'Account not found.' });
  res.json({ user });
});

// ------------------------------------------------------- forgot password
// Codes: random 6 digits, only the SHA-256 hash is stored, 15-minute
// expiry, single-use. Reset codes are NEVER returned in an API response.
// Email goes through Resend when RESEND_API_KEY + FROM_EMAIL are set;
// otherwise (local dev, no key) the code is printed to the server console
// clearly marked DEV ONLY so the flow can still be tested locally.
const RESET_CODE_TTL_MS = 15 * 60 * 1000;
const RESET_MAX_ATTEMPTS = 5; // wrong guesses per code, then it is voided
const RESET_REQUESTS_PER_HOUR = 5; // forgot-password requests per email
const RESET_ATTEMPTS_PER_15MIN = 10; // reset submissions per email
const forgotRequestLog = new Map(); // email -> [timestamps]
const resetAttemptLog = new Map(); // email -> [timestamps]

function rateLimited(log, key, max, windowMs) {
  const now = Date.now();
  const times = (log.get(key) || []).filter((t) => now - t < windowMs);
  if (times.length >= max) return true;
  times.push(now);
  log.set(key, times);
  return false;
}
function hashCode(code) {
  return crypto.createHash('sha256').update(String(code)).digest('hex');
}
function codesEqual(a, b) {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

async function sendResetEmail(email, code) {
  if (!RESEND_API_KEY || !FROM_EMAIL) {
    // DEV ONLY: no email provider configured. Log the code so the flow can
    // be tested locally. This never happens when Resend is configured, and
    // the code is never sent to the client in an API response.
    console.log(`[DEV ONLY] Password reset code for ${email}: ${code} (expires in 15 minutes)`);
    return;
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: FROM_EMAIL,
      to: [email],
      subject: 'Your Thrower\'s Journal password reset code',
      text: `Your password reset code for The Thrower's Journal is ${code}. It expires in 15 minutes and can only be used once. If you didn't ask for this, you can ignore this email — your password hasn't changed.`,
      html: `<p>Your password reset code for <strong>The Thrower's Journal</strong> is:</p><p style="font-size:28px;font-weight:700;letter-spacing:4px;">${code}</p><p>It expires in 15 minutes and can only be used once. If you didn't ask for this, you can ignore this email — your password hasn't changed.</p>`,
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Resend failed (${res.status}): ${body.slice(0, 200)}`);
  }
}

const GENERIC_FORGOT_RESPONSE = { message: 'If an account exists for that email, a reset code has been sent. It expires in 15 minutes.' };

app.post('/api/auth/forgot-password', async (req, res) => {
  const email = cleanText(req.body.email).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Please enter a valid email address.' });
  if (rateLimited(forgotRequestLog, email, RESET_REQUESTS_PER_HOUR, 60 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many reset requests for this email. Please wait a while and try again.' });
  }
  const user = db.prepare('SELECT id, email FROM users WHERE email = ?').get(email);
  if (!user) return res.json(GENERIC_FORGOT_RESPONSE); // do not reveal whether the email is registered
  // Invalidate any earlier unused codes for this user, then issue one code.
  db.prepare('UPDATE password_resets SET used = 1 WHERE user_id = ? AND used = 0').run(user.id);
  const code = String(crypto.randomInt(100000, 1000000));
  const expiresAt = new Date(Date.now() + RESET_CODE_TTL_MS).toISOString();
  db.prepare(
    'INSERT INTO password_resets (user_id, email, code_hash, expires_at) VALUES (?, ?, ?, ?)',
  ).run(user.id, user.email, hashCode(code), expiresAt);
  try {
    await sendResetEmail(user.email, code);
  } catch (e) {
    console.error('[reset] Failed to send reset email:', e.message);
    // Still return the generic response: don't reveal anything about the account.
  }
  res.json(GENERIC_FORGOT_RESPONSE);
});

app.post('/api/auth/reset-password', (req, res) => {
  const email = cleanText(req.body.email).toLowerCase();
  const code = String(req.body.code || '').trim();
  const newPassword = typeof req.body.newPassword === 'string' ? req.body.newPassword : '';
  const confirmPassword = req.body.confirmPassword;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Please enter a valid email address.' });
  if (!/^\d{6}$/.test(code)) return res.status(400).json({ error: 'Please enter the 6-digit code from your email.' });
  if (newPassword.length < 7) return res.status(400).json({ error: 'Password needs at least 7 characters.' });
  if (confirmPassword !== undefined && confirmPassword !== newPassword) {
    return res.status(400).json({ error: 'The new passwords do not match.' });
  }
  if (rateLimited(resetAttemptLog, email, RESET_ATTEMPTS_PER_15MIN, 15 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many reset attempts for this email. Please wait a while and try again.' });
  }
  const user = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  const row = user
    ? db.prepare(
        'SELECT * FROM password_resets WHERE user_id = ? AND used = 0 ORDER BY created_at DESC LIMIT 1',
      ).get(user.id)
    : null;
  if (!row) return res.status(400).json({ error: 'That code is incorrect or has expired. Request a new code and try again.' });
  if (Date.parse(row.expires_at) <= Date.now()) {
    db.prepare('UPDATE password_resets SET used = 1 WHERE id = ?').run(row.id);
    return res.status(400).json({ error: 'That code has expired. Request a new code and try again.' });
  }
  if (!codesEqual(hashCode(code), row.code_hash)) {
    const attempts = row.attempts + 1;
    db.prepare('UPDATE password_resets SET attempts = ? WHERE id = ?').run(attempts, row.id);
    if (attempts >= RESET_MAX_ATTEMPTS) {
      db.prepare('UPDATE password_resets SET used = 1 WHERE id = ?').run(row.id);
      return res.status(400).json({ error: 'Too many wrong guesses — that code is now void. Request a new code and try again.' });
    }
    return res.status(400).json({ error: 'That code is incorrect. Please check the email and try again.' });
  }
  // Code is correct: set the new password, void this code and any others.
  const hash = bcrypt.hashSync(newPassword, 10);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, user.id);
  db.prepare('UPDATE password_resets SET used = 1 WHERE user_id = ?').run(user.id);
  res.json({ message: 'Password updated. You can now log in with your new password.' });
});

// --------------------------------------------------------------- settings
app.get('/api/settings', auth, (req, res) => {
  res.json({ settings: getSettings(req.user.id), steps: STEPS });
});

app.put('/api/settings', auth, (req, res) => {
  const incoming = req.body.settings || {};
  const settings = getSettings(req.user.id);
  const upsert = db.prepare(
    'INSERT INTO settings (user_id, step_key, enabled) VALUES (?, ?, ?) ' +
    'ON CONFLICT(user_id, step_key) DO UPDATE SET enabled = excluded.enabled',
  );
  for (const [key, value] of Object.entries(incoming)) {
    if (STEP_KEYS.has(key) && typeof value === 'boolean') {
      settings[key] = value;
      upsert.run(req.user.id, key, value ? 1 : 0);
    }
  }
  res.json({ settings });
});

// ---------------------------------------------------------------- entries
app.get('/api/entries', auth, (req, res) => {
  const rows = db.prepare(
    'SELECT * FROM entries WHERE user_id = ? ORDER BY entry_date DESC, id DESC',
  ).all(req.user.id);
  res.json({ entries: rows.map(publicEntry) });
});

// ------------------------------------------------------------ CSV export
function csvEscape(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
}
function entriesToCsv(rows) {
  const headers = ['Date', 'Body Weight (lb)', 'Sleep (1-10)', 'Feeling (1-10)',
    'Whoop Sleep %', 'Whoop Recovery %',
    'Warm-ups + Mobility', 'Strength training', 'Rehab', 'Sprinting & conditioning',
    'Pre-Throwing Arm Care', 'Throwing',
    'Pulse Total Throws', 'Pulse Workload',
    'Post-Throwing Arm Care', 'Notes'];
  const lines = [headers.map(csvEscape).join(',')];
  for (const r of rows) {
    lines.push([
      r.entry_date, r.body_weight ?? '', r.sleep_rating ?? '', r.feeling_rating ?? '',
      r.whoop_sleep_pct ?? '', r.whoop_recovery_pct ?? '',
      r.warmups_mobility || '', r.strength_training || '', r.rehab || '',
      r.sprinting_conditioning || '', r.pre_throwing_arm_care || '', r.throwing || '',
      r.pulse_total_throws ?? '', r.pulse_workload ?? '',
      r.post_throwing_arm_care || '', r.notes || '',
    ].map(csvEscape).join(','));
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

// GET /api/entries/export?start=YYYY-MM-DD&end=YYYY-MM-DD
// Returns { csv, filename, count, start, end }. The client downloads the
// CSV from a direct user tap (Blob + anchor click in the tap handler),
// which is reliable in browsers; it also offers a Copy CSV fallback.
app.get('/api/entries/export', auth, (req, res) => {
  const start = req.query.start, end = req.query.end;
  if (start && !isValidDate(start)) return res.status(400).json({ error: 'Please pick a valid start date.' });
  if (end && !isValidDate(end)) return res.status(400).json({ error: 'Please pick a valid end date.' });
  if (start && end && start > end) return res.status(400).json({ error: 'Start date must be on or before the end date.' });
  const rows = db.prepare(
    'SELECT * FROM entries WHERE user_id = ? AND (? IS NULL OR entry_date >= ?) AND (? IS NULL OR entry_date <= ?) ORDER BY entry_date ASC, id ASC',
  ).all(req.user.id, start || null, start || null, end || null, end || null);
  const csv = entriesToCsv(rows);
  const filename = `throwers-journal-${start || 'all'}-to-${end || 'all'}.csv`;
  res.json({ csv, filename, count: rows.length, start: start || null, end: end || null });
});

app.get('/api/entries/:id', auth, (req, res) => {
  const row = db.prepare('SELECT * FROM entries WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!row) return res.status(404).json({ error: 'Entry not found.' });
  res.json({ entry: publicEntry(row) });
});

function snakeToCamel(k) { return k.replace(/_([a-z])/g, (_, c) => c.toUpperCase()); }

function parseNewFields(body) {
  // Returns { values } or { error }. Accepts snake_case and camelCase.
  const sleepRating = parseRating(fieldValue(body, 'sleep_rating', 'sleepRating'));
  if (sleepRating === undefined) return { error: 'Sleep rating must be a whole number from 1 to 10, or left blank.' };
  const feelingRating = parseRating(fieldValue(body, 'feeling_rating', 'feelingRating'));
  if (feelingRating === undefined) return { error: 'Feeling rating must be a whole number from 1 to 10, or left blank.' };
  const whoopSleepPct = parsePct(fieldValue(body, 'whoop_sleep_pct', 'whoopSleepPct'));
  if (whoopSleepPct === undefined) return { error: 'Whoop sleep % must be a whole percentage from 0 to 100, or left blank.' };
  const whoopRecoveryPct = parsePct(fieldValue(body, 'whoop_recovery_pct', 'whoopRecoveryPct'));
  if (whoopRecoveryPct === undefined) return { error: 'Whoop recovery % must be a whole percentage from 0 to 100, or left blank.' };
  const pulseTotalThrows = parseWhole(fieldValue(body, 'pulse_total_throws', 'pulseTotalThrows'));
  if (pulseTotalThrows === undefined) return { error: 'Pulse total throws must be a whole number, or left blank.' };
  const pulseWorkload = parseDecimal(fieldValue(body, 'pulse_workload', 'pulseWorkload'));
  if (pulseWorkload === undefined) return { error: 'Pulse workload must be a number, or left blank.' };
  return { values: { sleepRating, feelingRating, whoopSleepPct, whoopRecoveryPct, pulseTotalThrows, pulseWorkload } };
}

app.post('/api/entries', auth, (req, res) => {
  const entryDate = req.body.entryDate;
  if (!isValidDate(entryDate)) return res.status(400).json({ error: 'Please pick a valid date.' });
  const bodyWeight = parseBodyWeight(req.body.bodyWeight);
  const parsed = parseNewFields(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const values = { body_weight: bodyWeight, ...parsed.values };
  for (const s of TEXT_STEPS) values[s.key] = cleanText(req.body[s.key] ?? req.body[snakeToCamel(s.key)]);
  try {
    const info = db.prepare(
      `INSERT INTO entries (user_id, entry_date, body_weight, sleep_rating, feeling_rating,
        whoop_sleep_pct, whoop_recovery_pct, pulse_total_throws, pulse_workload,
        warmups_mobility, strength_training,
        rehab, sprinting_conditioning, pre_throwing_arm_care, throwing, post_throwing_arm_care, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(req.user.id, entryDate, values.body_weight, values.sleepRating, values.feelingRating,
      values.whoopSleepPct, values.whoopRecoveryPct, values.pulseTotalThrows, values.pulseWorkload,
      values.warmups_mobility, values.strength_training,
      values.rehab, values.sprinting_conditioning, values.pre_throwing_arm_care, values.throwing,
      values.post_throwing_arm_care, values.notes);
    const row = db.prepare('SELECT * FROM entries WHERE id = ?').get(info.lastInsertRowid);
    res.status(201).json({ entry: publicEntry(row) });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) {
      return res.status(409).json({ error: 'You already have an entry for that date. Open it in History to edit it.' });
    }
    throw e;
  }
});

app.put('/api/entries/:id', auth, (req, res) => {
  const existing = db.prepare('SELECT * FROM entries WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!existing) return res.status(404).json({ error: 'Entry not found.' });
  const entryDate = req.body.entryDate || existing.entry_date;
  if (!isValidDate(entryDate)) return res.status(400).json({ error: 'Please pick a valid date.' });
  const bodyWeight = req.body.bodyWeight === undefined ? existing.body_weight : parseBodyWeight(req.body.bodyWeight);
  const merged = {};
  for (const s of TEXT_STEPS) {
    const camel = s.key.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
    merged[s.key] = req.body[s.key] !== undefined ? cleanText(req.body[s.key])
      : req.body[camel] !== undefined ? cleanText(req.body[camel])
      : existing[s.key];
  }
  // New numeric fields: only overwrite when the client sent them.
  const numCols = [
    ['sleep_rating', 'sleepRating', parseRating, existing.sleep_rating],
    ['feeling_rating', 'feelingRating', parseRating, existing.feeling_rating],
    ['whoop_sleep_pct', 'whoopSleepPct', parsePct, existing.whoop_sleep_pct],
    ['whoop_recovery_pct', 'whoopRecoveryPct', parsePct, existing.whoop_recovery_pct],
    ['pulse_total_throws', 'pulseTotalThrows', parseWhole, existing.pulse_total_throws],
    ['pulse_workload', 'pulseWorkload', parseDecimal, existing.pulse_workload],
  ];
  const numVals = {};
  for (const [snake, camel, fn, current] of numCols) {
    const raw = fieldValue(req.body, snake, camel);
    if (raw === undefined) { numVals[snake] = current; continue; }
    const parsed = fn(raw);
    if (parsed === undefined) return res.status(400).json({ error: `Invalid value for ${snake.replaceAll('_', ' ')}.` });
    numVals[snake] = parsed;
  }
  try {
    db.prepare(
      `UPDATE entries SET entry_date = ?, body_weight = ?, sleep_rating = ?, feeling_rating = ?,
        whoop_sleep_pct = ?, whoop_recovery_pct = ?, pulse_total_throws = ?, pulse_workload = ?,
        warmups_mobility = ?, strength_training = ?,
        rehab = ?, sprinting_conditioning = ?, pre_throwing_arm_care = ?, throwing = ?,
        post_throwing_arm_care = ?, notes = ?, updated_at = datetime('now') WHERE id = ? AND user_id = ?`,
    ).run(entryDate, bodyWeight, numVals.sleep_rating, numVals.feeling_rating,
      numVals.whoop_sleep_pct, numVals.whoop_recovery_pct, numVals.pulse_total_throws, numVals.pulse_workload,
      merged.warmups_mobility, merged.strength_training, merged.rehab,
      merged.sprinting_conditioning, merged.pre_throwing_arm_care, merged.throwing,
      merged.post_throwing_arm_care, merged.notes, req.params.id, req.user.id);
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) {
      return res.status(409).json({ error: 'You already have another entry for that date.' });
    }
    throw e;
  }
  const row = db.prepare('SELECT * FROM entries WHERE id = ?').get(req.params.id);
  res.json({ entry: publicEntry(row) });
});

app.delete('/api/entries/:id', auth, (req, res) => {
  const info = db.prepare('DELETE FROM entries WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  if (info.changes === 0) return res.status(404).json({ error: 'Entry not found.' });
  res.json({ ok: true });
});


// ----------------------------------------------------------------- Ask AI
// Local only: no API key, no external calls. It searches the user's own
// entries (keywords, dates, numbers) and summarises what it finds.
const FIELD_LABELS = {
  whoop: 'Whoop', pulse: 'Pulse',
  warmups_mobility: 'Warm-ups + Mobility', strength_training: 'Strength training',
  rehab: 'Rehab', sprinting_conditioning: 'Sprinting & conditioning',
  pre_throwing_arm_care: 'Pre-Throwing Arm Care', throwing: 'Throwing',
  post_throwing_arm_care: 'Post-Throwing Arm Care', notes: 'Notes',
};

function extractVelos(text) {
  const out = [];
  for (const m of text.matchAll(/(\d{2,3}(?:\.\d)?)\s*(?:mph|MPH)/g)) out.push(parseFloat(m[1]));
  return out;
}
function extractCounts(text) {
  const out = [];
  for (const m of text.matchAll(/(\d+)\s*(?:throws?|pitches?)/gi)) out.push(parseInt(m[1], 10));
  return out;
}
function daysAgo(dateStr, refStr) {
  return Math.round((Date.parse(refStr) - Date.parse(dateStr)) / 86400000);
}
function fmtDate(dateStr) {
  const d = new Date(dateStr + 'T12:00:00');
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

// --- Gemini (free tier) for Ask AI -------------------------------------
// Sends only the logged-in user's own entries, as compact text, with the
// question. Returns null on any failure so the caller falls back to the
// local answers. No SDK needed — plain fetch to the REST endpoint.
function compactEntriesForAI(rows) {
  return rows.map((r) => {
    const parts = [r.entry_date];
    if (r.body_weight != null) parts.push(`weight ${r.body_weight}lb`);
    if (r.sleep_rating != null) parts.push(`sleep ${r.sleep_rating}/10`);
    if (r.feeling_rating != null) parts.push(`feeling ${r.feeling_rating}/10`);
    if (r.whoop_sleep_pct != null) parts.push(`whoop sleep ${r.whoop_sleep_pct}%`);
    if (r.whoop_recovery_pct != null) parts.push(`whoop recovery ${r.whoop_recovery_pct}%`);
    if (r.pulse_total_throws != null) parts.push(`pulse ${r.pulse_total_throws} throws`);
    if (r.pulse_workload != null) parts.push(`workload ${r.pulse_workload}`);
    for (const st of TEXT_STEPS) {
      const t = cleanText(r[st.key]);
      if (t) parts.push(`${FIELD_LABELS[st.key]}: ${t}`);
    }
    return parts.join(' | ');
  }).join('\n');
}
async function askGemini(question, rows) {
  if (!GEMINI_API_KEY) return null;
  const prompt = `You are the Ask AI feature in The Thrower's Journal, a baseball pitcher's daily training journal. Answer using ONLY the journal entries below. If the entries don't contain the answer, say so plainly. Keep answers short and specific, with dates. Do not invent numbers.\n\nJournal entries (newest first):\n${compactEntriesForAI(rows)}\n\nQuestion: ${question}`;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;
  const body = JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { maxOutputTokens: 2000, thinkingConfig: { thinkingLevel: 'low' } } });
  for (let attempt = 0; attempt < 2; attempt++) {
    let resp;
    try {
      resp = await fetch(url, { method: 'POST', headers: { 'x-goog-api-key': GEMINI_API_KEY, 'Content-Type': 'application/json' }, body });
    } catch (e) {
      console.error('Gemini ask failed:', e.message);
      return null;
    }
    if (resp.ok) {
      const data = await resp.json();
      const text = data?.candidates?.[0]?.content?.parts?.map((pp) => pp.text || '').join('').trim();
          if (!text) console.error('Gemini ask returned no text:', JSON.stringify(data).slice(0, 500));
      return text || null;
    }
    const errText = await resp.text().catch(() => '');
    console.error('Gemini ask failed:', resp.status, errText.slice(0, 500));
      if ((resp.status === 503 || resp.status === 429) && attempt === 0) {
        await new Promise((r) => setTimeout(r, 5000));
        continue;
    }
        return null;
  }
return null;
}

// --- Ask AI helpers: the old handler answered almost every question
// with the same generic throwing summary. These helpers let it actually
// answer the question asked: a specific day, a hardest-velo ranking,
// a throw count, or a keyword search through the notes.
function snippet(text, max) {
  const t = cleanText(text);
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > max / 2 ? cut.slice(0, lastSpace) : cut) + '…';
}
function entryText(r) {
  return [...TEXT_STEPS.map((s) => r[s.key] || '')].join(' ');
}
// Velos in Ethan's notes are often written without "mph"
// ("92.5. Top 94.1", "Best average velo ever. 92.5"), so look for
// mph-suffixed numbers, "Top X", and numbers near avg/average.
function extractVelosAny(text) {
  const out = [];
  const t = cleanText(text);
  for (const re of [/\b(\d{2,3}(?:\.\d)?)\s*mph/gi, /\btop\s*(\d{2,3}(?:\.\d)?)/gi,
    /\b(?:avg|average)\b[^0-9]{0,25}(\d{2,3}(?:\.\d)?)/gi,
    /(\d{2,3}(?:\.\d)?)\s*(?:avg|average)\b/gi]) {
    for (const m of t.matchAll(re)) {
      const v = parseFloat(m[1]);
      if (v >= 80 && v <= 105) out.push(v);
    }
  }
  return out;
}
function extractAvgVelo(text) {
  const t = cleanText(text);
  const m = t.match(/(?:avg|average)\b[^0-9]{0,25}(\d{2,3}(?:\.\d)?)/i)
    || t.match(/(\d{2,3}(?:\.\d)?)\s*(?:avg|average)\b/i);
  if (!m) return null;
  const v = parseFloat(m[1]);
  return v >= 80 && v <= 105 ? v : null;
}
function parseQuestionDate(q, latest) {
  const months = { january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4,
    may: 5, june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8, september: 9, sep: 9, sept: 9,
    october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12 };
  if (/\btoday\b/.test(q)) return latest;
  if (/\byesterday\b/.test(q)) {
    const d = new Date(latest + 'T12:00:00'); d.setDate(d.getDate() - 1);
    return d.toISOString().slice(0, 10);
  }
  const m = q.match(/\b(january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sep|sept|october|oct|november|nov|december|dec)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/);
  if (m) {
    const year = m[3] ? parseInt(m[3], 10) : parseInt(latest.slice(0, 4), 10);
    return `${year}-${String(months[m[1]]).padStart(2, '0')}-${String(parseInt(m[2], 10)).padStart(2, '0')}`;
  }
  const n = q.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\b/);
  if (n) {
    const year = n[3] ? parseInt(n[3], 10) : parseInt(latest.slice(0, 4), 10);
    return `${year}-${String(parseInt(n[1], 10)).padStart(2, '0')}-${String(parseInt(n[2], 10)).padStart(2, '0')}`;
  }
  return null;
}

app.post('/api/ask', auth, async (req, res) => {
  const question = cleanText(req.body.question);
  if (!question) return res.status(400).json({ error: 'Ask a question about your training history.' });
  const rows = db.prepare('SELECT * FROM entries WHERE user_id = ? ORDER BY entry_date DESC').all(req.user.id);
  if (rows.length === 0) {
    return res.json({ answer: 'You don’t have any saved entries yet, so I have nothing to look at. Log a day first, then ask me about it.' });
  }
  const latest = rows[0].entry_date;
  const q = question.toLowerCase();
  const isThrowingQ = /throw|velo|pitch|bullpen|mound/.test(q);
  const isWeightQ = /weight|weigh|lb|lbs|pound/.test(q);
  const isStrengthQ = /lift|strength|gym|workout/.test(q);
  const isSleepQ = /sleep|slept|rested/.test(q);
  const isFeelingQ = /feel|feeling|mood|energy/.test(q);
  const isWhoopQ = /whoop|recovery/.test(q);
  const isPulseQ = /pulse|workload/.test(q);

  // Window: "this week" / "last week" / "this month" / "recently", else all.
  let windowDays = null;
  if (/this week|past week|last week|last 7|recent/.test(q)) windowDays = 7;
  else if (/this month|last month|past month|last 30/.test(q)) windowDays = 30;
  else if (/last (\d+) days/.test(q)) windowDays = parseInt(q.match(/last (\d+) days/)[1], 10);
  const inWindow = windowDays === null
    ? rows
    : rows.filter((r) => daysAgo(r.entry_date, latest) >= 0 && daysAgo(r.entry_date, latest) < windowDays);
  const scope = windowDays === null ? 'all of your saved entries' : `the last ${windowDays} days (up to ${fmtDate(latest)})`;
  const footer = (n) => `\n\n(Based only on your ${n} saved ${n === 1 ? 'entry' : 'entries'}${windowDays === null ? '' : ' in that window'}.)`;

  if (inWindow.length === 0) {
    return res.json({ answer: `I looked through ${scope} and found no entries in that window. Your most recent entry is ${fmtDate(latest)}.` });
  }
  // Real AI first when a key is set; any failure falls back to the local
  // answers below, so Ask AI never breaks because the AI is down.
  // The AI gets the entries in the question's window (e.g. "last month"
  // is 30 entries). With no window asked for, it gets all of them, so
  // older entries like a game from months ago are still visible to it.
  if (GEMINI_API_KEY) {
    try {
      const aiAnswer = await askGemini(question, inWindow);
      if (aiAnswer) return res.json({ answer: aiAnswer });
    } catch (e) {
      console.error('Gemini ask failed, using local answers:', e.message);
    }
  }
  // 1. A specific day ("on November 30, 2026", "Nov 30", "yesterday").
  const day = parseQuestionDate(q, latest);
  if (day) {
    const r = rows.find((x) => x.entry_date === day);
    if (!r) {
      return res.json({ answer: `You didn’t log anything on ${fmtDate(day)} — there’s no entry for that day.` });
    }
    const lines = [`${fmtDate(day)}:`];
    if (/how many|throws|throw count/.test(q) && r.pulse_total_throws != null) {
      lines.push(`You logged ${r.pulse_total_throws} total throws${r.pulse_workload != null ? `, workload ${r.pulse_workload}` : ''}.`);
    }
    if (r.body_weight != null) lines.push(`Body weight: ${r.body_weight} lb.`);
    if (r.sleep_rating != null) lines.push(`Sleep: ${r.sleep_rating}/10.`);
    if (r.feeling_rating != null) lines.push(`Feeling: ${r.feeling_rating}/10.`);
    if (r.whoop_sleep_pct != null || r.whoop_recovery_pct != null) {
      lines.push(`Whoop: ${r.whoop_sleep_pct != null ? `sleep ${r.whoop_sleep_pct}%` : ''}${r.whoop_sleep_pct != null && r.whoop_recovery_pct != null ? ', ' : ''}${r.whoop_recovery_pct != null ? `recovery ${r.whoop_recovery_pct}%` : ''}.`);
    }
    if (r.pulse_total_throws != null && !/how many|throws|throw count/.test(q)) {
      lines.push(`Pulse: ${r.pulse_total_throws} total throws${r.pulse_workload != null ? `, workload ${r.pulse_workload}` : ''}.`);
    }
    if (cleanText(r.throwing)) lines.push(`Throwing: ${snippet(r.throwing, 200)}`);
    if (cleanText(r.notes)) lines.push(`Notes: ${snippet(r.notes, 200)}`);
    if (lines.length === 1) lines.push('Nothing else logged that day.');
    return res.json({ answer: lines.join('\n') });
  }

  // 2. Hardest / fastest velo — rank actual entries instead of the
  // generic throwing summary.
  if (/hardest|fastest|best|highest|top velo|average velo|avg velo|most velo/.test(q) && (isThrowingQ || /velo/.test(q))) {
    const gameOnly = /game/.test(q);
    const avgQ = /average|avg/.test(q);
    const cands = rows.map((r) => {
      const text = entryText(r);
      return { r, avg: extractAvgVelo(text), top: Math.max(0, ...extractVelosAny(text)), text };
    }).filter((c) => c.avg != null || c.top > 0)
      .filter((c) => !gameOnly || /inning|game|out of the (bull)?pen|pitching|start/i.test(c.text));
    if (!cands.length) {
      return res.json({ answer: `I searched ${scope} and couldn’t find any velos written down to rank.` });
    }
    const key = avgQ ? 'avg' : 'top';
    const ranked = cands.filter((c) => c[key] != null && c[key] > 0).sort((a, b) => b[key] - a[key]);
    if (!ranked.length) {
      return res.json({ answer: `I searched ${scope} and couldn’t find any ${avgQ ? 'average' : 'top'} velos written down to rank.` });
    }
    const lines = [avgQ
      ? `Your hardest average velo${gameOnly ? ' in a game' : ''}:`
      : `Your hardest velo${gameOnly ? ' in a game' : ''}:`];
    for (const c of ranked.slice(0, 3)) {
      lines.push(`• ${fmtDate(c.r.entry_date)} — ${avgQ ? `average ${c.avg} mph` : `top ${c.top} mph`}${c.avg != null && !avgQ ? ` (average ${c.avg} mph)` : ''}${c.top > 0 && avgQ ? `, top ${c.top} mph` : ''} — ${snippet(c.r.notes || c.r.throwing, 140)}`);
    }
    return res.json({ answer: lines.join('\n') + footer(rows.length) });
  }

  // 3. Throw counts — use Pulse numbers first, then counts in the text.
  if (/how many|total throws|throw count|throws did/.test(q)) {
    const p = inWindow.filter((r) => r.pulse_total_throws != null);
    const lines = [];
    if (p.length) {
      const total = p.reduce((a, r) => a + r.pulse_total_throws, 0);
      lines.push(`Pulse logged ${total} total throws across ${p.length} day${p.length === 1 ? '' : 's'}${windowDays === null ? '' : ` in the last ${windowDays} days`}, most in one day: ${Math.max(...p.map((r) => r.pulse_total_throws))} on ${fmtDate(p.find((r) => r.pulse_total_throws === Math.max(...p.map((x) => x.pulse_total_throws))).entry_date)}.`);
    } else {
      const counts = inWindow.flatMap((r) => extractCounts(cleanText(r.throwing)));
      lines.push(counts.length
        ? `Throw/pitch counts you wrote down add up to about ${counts.reduce((a, b) => a + b, 0)} across those days. (Pulse throw totals weren’t logged in that window.)`
        : `You didn’t log any throw counts in that window — no Pulse totals and no counts written in your throwing notes.`);
    }
    return res.json({ answer: lines.join('\n') + footer(inWindow.length) });
  }

  // 4. Everything else: the window summary for the topic asked about.
  const lines = [];
  if (isWeightQ) {
    const weighed = inWindow.filter((r) => r.body_weight != null);
    if (weighed.length === 0) lines.push('You didn’t log a body weight in that window.');
    else {
      const ws = weighed.map((r) => r.body_weight);
      lines.push(`You logged your weight on ${weighed.length} day${weighed.length === 1 ? '' : 's'}: most recently ${ws[0]} lb on ${fmtDate(weighed[0].entry_date)}, and the range was ${Math.min(...ws)}–${Math.max(...ws)} lb.`);
    }
  }
  if (isThrowingQ) {
    const throwingDays = inWindow.filter((r) => cleanText(r.throwing));
    if (throwingDays.length === 0) {
      lines.push('You didn’t log any throwing in that window.');
    } else {
      const velos = throwingDays.flatMap((r) => extractVelosAny(entryText(r)));
      const counts = throwingDays.flatMap((r) => extractCounts(cleanText(r.throwing)));
      lines.push(`You threw on ${throwingDays.length} of ${inWindow.length} day${inWindow.length === 1 ? '' : 's'} in that window.`);
      if (velos.length) {
        const fastest = Math.max(...velos);
        const fastestDay = throwingDays.find((r) => extractVelosAny(entryText(r)).includes(fastest));
        lines.push(`The fastest velo you wrote down was ${fastest} mph${fastestDay ? ` on ${fmtDate(fastestDay.entry_date)}` : ''}.`);
      }
      if (counts.length) lines.push(`Throw/pitch counts you wrote down add up to about ${counts.reduce((a, b) => a + b, 0)} across those days.`);
      const recent = throwingDays.slice(0, 3).map((r) => `${fmtDate(r.entry_date)}: ${snippet(r.throwing, 160)}`);
      lines.push('Most recent throwing:');
      lines.push(...recent.map((s) => `• ${s}`));
    }
  }
  if (isSleepQ || isFeelingQ) {
    const slept = inWindow.filter((r) => r.sleep_rating != null);
    const felt = inWindow.filter((r) => r.feeling_rating != null);
    if (isSleepQ) {
      lines.push(slept.length
        ? `You rated your sleep on ${slept.length} day${slept.length === 1 ? '' : 's'}: average ${(slept.reduce((a, r) => a + r.sleep_rating, 0) / slept.length).toFixed(1)}/10, most recently ${slept[0].sleep_rating}/10 on ${fmtDate(slept[0].entry_date)}.`
        : 'You didn’t rate your sleep in that window.');
    }
    if (isFeelingQ) {
      lines.push(felt.length
        ? `You rated how you felt on ${felt.length} day${felt.length === 1 ? '' : 's'}: average ${(felt.reduce((a, r) => a + r.feeling_rating, 0) / felt.length).toFixed(1)}/10, most recently ${felt[0].feeling_rating}/10 on ${fmtDate(felt[0].entry_date)}.`
        : 'You didn’t rate how you felt in that window.');
    }
  }
  if (isWhoopQ) {
    const w = inWindow.filter((r) => r.whoop_sleep_pct != null || r.whoop_recovery_pct != null);
    if (!w.length) lines.push('You didn’t log any Whoop data in that window.');
    else {
      const sp = w.filter((r) => r.whoop_sleep_pct != null).map((r) => r.whoop_sleep_pct);
      const rp = w.filter((r) => r.whoop_recovery_pct != null).map((r) => r.whoop_recovery_pct);
      if (sp.length) lines.push(`Whoop sleep averaged ${Math.round(sp.reduce((a, b) => a + b, 0) / sp.length)}% over ${sp.length} day${sp.length === 1 ? '' : 's'} (range ${Math.min(...sp)}–${Math.max(...sp)}%).`);
      if (rp.length) lines.push(`Whoop recovery averaged ${Math.round(rp.reduce((a, b) => a + b, 0) / rp.length)}% over ${rp.length} day${rp.length === 1 ? '' : 's'} (range ${Math.min(...rp)}–${Math.max(...rp)}%).`);
    }
  }
  if (isPulseQ) {
    const p = inWindow.filter((r) => r.pulse_total_throws != null || r.pulse_workload != null);
    if (!p.length) lines.push('You didn’t log any Pulse data in that window.');
    else {
      const th = p.filter((r) => r.pulse_total_throws != null).map((r) => r.pulse_total_throws);
      const wl = p.filter((r) => r.pulse_workload != null).map((r) => r.pulse_workload);
      if (th.length) lines.push(`Pulse total throws: ${th.reduce((a, b) => a + b, 0)} across ${th.length} day${th.length === 1 ? '' : 's'} (most in one day: ${Math.max(...th)}).`);
      if (wl.length) lines.push(`Pulse workload: most recent ${wl[0]} on ${fmtDate(p.find((r) => r.pulse_workload != null).entry_date)}, highest ${Math.max(...wl)}.`);
    }
  }
  if (isStrengthQ) {
    const days = inWindow.filter((r) => cleanText(r.strength_training));
    lines.push(days.length
      ? `You logged strength training on ${days.length} day${days.length === 1 ? '' : 's'} in that window. Most recent: ${fmtDate(days[0].entry_date)} — ${snippet(days[0].strength_training, 200)}`
      : 'You didn’t log any strength training in that window.');
  }
  if (!isThrowingQ && !isWeightQ && !isStrengthQ && !isSleepQ && !isFeelingQ && !isWhoopQ && !isPulseQ) {
    // Generic question: keyword search across every text field.
    const keywords = q.replace(/[^a-z0-9 ]/g, '').split(/\s+/).filter((w) => w.length > 3 && !['what', 'when', 'where', 'how', 'did', 'have', 'your', 'about', 'this', 'that'].includes(w));
    const hits = [];
    for (const r of inWindow) {
      const hay = [...TEXT_STEPS.map((s) => r[s.key] || ''),
        r.sleep_rating != null ? `sleep ${r.sleep_rating}` : '',
        r.feeling_rating != null ? `feeling ${r.feeling_rating}` : '',
        r.whoop_sleep_pct != null ? `whoop sleep ${r.whoop_sleep_pct}%` : '',
        r.whoop_recovery_pct != null ? `whoop recovery ${r.whoop_recovery_pct}%` : '',
        r.pulse_total_throws != null ? `pulse ${r.pulse_total_throws} throws` : '',
        r.pulse_workload != null ? `pulse workload ${r.pulse_workload}` : ''].join(' ').toLowerCase();
      if (keywords.length && keywords.some((k) => hay.includes(k))) hits.push(r);
    }
    if (hits.length) {
      lines.push(`I found ${hits.length} entr${hits.length === 1 ? 'y' : 'ies'} mentioning that:`);
      lines.push(...hits.slice(0, 5).map((r) => {
        const hit = STEPS.map((s) => ({ label: FIELD_LABELS[s.key], text: cleanText(r[s.key]) }))
          .find((f) => f.text && keywords.some((k) => f.text.toLowerCase().includes(k)));
        return `• ${fmtDate(r.entry_date)} — ${hit ? `${hit.label}: ${snippet(hit.text, 160)}` : 'logged'}`;
      }));
    } else {
      lines.push(`I searched ${scope} (${inWindow.length} entries) and didn’t find anything matching that. Try asking about throwing, strength, or weight, or “How was throwing this week?”`);
    }
  }
  lines.push('');
  lines.push(`(Based only on your ${inWindow.length} saved ${inWindow.length === 1 ? 'entry' : 'entries'} in that window.)`);
  res.json({ answer: lines.join('\n') });
});

// Fallback: serve the app for any non-API route.
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Something went wrong on the server.' });
});

app.listen(PORT, () => console.log(`The Thrower's Journal running at http://localhost:${PORT}`));
