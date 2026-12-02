# The Thrower's Journal

A multi-user daily training journal for baseball pitchers — built to be
shared and sold to other pitchers, not just used by one person.

Each pitcher creates their own account, logs their day in 9 steps, looks
back through their history, and asks questions about their own training.
Every user only ever sees their own entries and settings.

## What it does

- **Auth** — Sign up with name, email, and password (minimum 7 characters),
  or log in with email and password. Passwords are hashed with bcrypt and
  never stored in plain text. Sessions are JWTs stored in the browser's
  localStorage, so you stay logged in until you tap Log out.
  Forgot your password? Tap "Forgot password?" on the log-in screen and
  the site emails you a 6-digit code (see "Forgot password" below).
- **Log tab** — Opens on a Start screen. Tap Start to begin a new daily
  entry, then step through 11 steps, one page at a time, with Next / Back
  and a progress bar:
  1. Check-in — date, optional body weight, plus two optional 1–10 sliders:
     "How did you sleep?" and "How are you feeling today?" (1 = Poor,
     10 = Good; either can be left unrated with Clear). No text box on
     this step.
  2. Whoop — Sleep % and Recovery %, whole percentages 0–100 only
  3. Warm-ups + Mobility
  4. Strength training
  5. Rehab
  6. Sprinting & conditioning
  7. Pre-Throwing Arm Care
  8. Throwing — one text box for whatever you threw that day, velos, throw counts
  9. Pulse — total throws (whole number) and today's workload (number, decimals allowed)
  10. Post-Throwing Arm Care
  11. Notes

  Every step except Check-in, Whoop, and Pulse is free-text entry. No checkbox lists.
  Whoop and Pulse can be toggled off in Settings like the other steps.
- **Settings** — Toggle steps on/off. A step that's off disappears from the
  form entirely and stays off until you change it. Check-in is always on.
  Settings are saved per user.
- **History tab** — Saved entries in chronological order, newest first.
  Tap a day to see its full entry, edit it, or delete it. Sleep / feeling
  ratings, Whoop, and Pulse show as chips and in the entry detail.
- **Export to spreadsheet** — In History, pick a From and To date, tap
  Prepare CSV, then Download CSV to save one row per day in that window
  (date, body weight, sleep and feeling ratings, Whoop %, Pulse throws
  and workload, and every step's text) in chronological order, ready for
  Google Sheets or Excel. Copy CSV is a fallback if a download is blocked.
- **Ask AI tab** — Ask questions about your training history. The first
  suggested question is "How was throwing this week?" Answers come only
  from your own saved entries.

## Forgot password

On the log-in screen, "Forgot password?" starts a two-step reset:

1. Enter your email. If an account exists for it, the server generates a
   random 6-digit code and emails it to you. The response is always the
   same generic message whether or not the email is registered, so nobody
   can use the form to find out which emails have accounts.
2. Enter the code plus a new password (minimum 7 characters, typed twice).
   If the code matches, the password is updated and you go back to log in.

Rules: codes expire after **15 minutes**, are **single-use**, and only the
SHA-256 hash of a code is stored in the `password_resets` table — never
the code itself. A code is voided after **5 wrong guesses**, and requests
are rate-limited (5 code requests per email per hour, 10 reset attempts
per email per 15 minutes).

### Email setup (Resend

Reset codes are sent with [Resend](https://resend.com) (free tier:
100 emails/day, 3,000/month — plenty to start). Set these in `.env`:
```
RESEND_API_KEY=re_xxxxxxxxxxxxxxxxxxxxxxxxxxxx
FROM_EMAIL=The Thrower's Journal <noreply@yourdomain.com>
```

Get the key at resend.com → API Keys, and use a verified sender domain
for `FROM_EMAIL` (Resend's onboarding domain works for testing, but use
your own domain before sharing the site widely).

**No key configured?** The flow still works locally for testing: the code
is printed to the server console, clearly marked `DEV ONLY`, instead of
being emailed. The code is never returned in an API response, in either
mode. Set the key before sharing the site publicly, or users will never
receive their codes.

## Ask AI

Ask AI answers questions about your training history. Without any key it uses built-in local answers (specific days, hardest velos, throw counts, keyword search) — no key, no cost. With a free Google Gemini API key set (`GEMINI_API_KEY`, model `gemini-3.8-flash` by default via `GEMINI_MODEL`), questions are answered by Gemini from that user's own entries instead, so it can answer open questions the local answers can't; if the AI call fails for any reason it falls back to the local answers. Get a free key at Google AI Studio (https://aistudio.google.com/apikey) — free tier, no card — and set it as an environment variable in Railway (Variables tab). The key is never committed to the repo.

Every answer says it is based only on
your saved entries. If you have no entries, it says so instead of
inventing an answer.

## Stack

- Node.js + Express (backend, `server.js`)
- SQLite via Node's built-in `node:sqlite` (one file, `data/journal.db` by default — no native build needed)
- `bcryptjs` for password hashing, `jsonwebtoken` for sessions
- Vanilla HTML / CSS / JS frontend (`public/`) — no build step

## Run it locally

```bash
cd throwers-journal-website
npm install
npm start
```

Then open http://localhost:3000 — create an account and log your first day.
The site starts empty: no seed data, no demo entries.

For development with auto-restart:

```bash
npm run dev
```

### Configuration

Copy `.env.example` to `.env` and set a real secret:

```
JWT_SECRET=a-long-random-secret-only-you-know
PORT=3000
DATABASE_PATH=./data/journal.db
# For forgot-password emails (see "Forgot password" above):
RESEND_API_KEY=re_xxxxxxxxxxxxxxxxxxxxxxxxxxxx
FROM_EMAIL=The Thrower's Journal <noreply@yourdomain.com>
```

## Deploy it

This is a **persistent Node server with a SQLite file**, so it needs a host
that runs a long-lived server and keeps a disk:

- **Railway** (easiest): create a project from this repo, add a volume
  mounted at `/app/data`, set `JWT_SECRET` and `DATABASE_PATH=/app/data/journal.db`,
  deploy. Railway gives you a public URL.
- **Render**: create a Web Service from this repo, add a persistent disk
  mounted at `/app/data`, set the same environment variables, deploy.
- **A VPS / DigitalOcean droplet**: `git clone`, `npm install`, set `.env`,
  run with `pm2` or `systemd`, put it behind Caddy/nginx with HTTPS.

**Not Vercel serverless alone:** Vercel's serverless functions have no
persistent disk, so the SQLite file would be wiped between requests.
If you want Vercel, you would need to swap SQLite for a hosted database
(e.g. Turso / Neon) — the SQL in `server.js` is plain SQLite and would
need a small adapter change.

### Before you share it publicly

1. Set a strong, random `JWT_SECRET`.
2. Serve it over HTTPS (Railway and Render do this automatically).
3. Back up `data/journal.db` regularly — it holds every user's entries.
4. If you start charging for it, add a payment provider (e.g. Stripe)
   and a plan/subscription field on the user — that part is not built in yet.

## Project layout

```
throwers-journal-website/
  server.js          Express API + auth + entries + settings + Ask AI
  public/
    index.html       App shell (auth, Log, History, Ask AI, Settings)
    styles.css       Mobile-first styling
    app.js           Frontend logic, talks to /api/*
  data/              SQLite database file (created on first run, git-ignored)
  package.json
  .env.example
  README.md
```

## API (all under `/api`, auth routes except signup/login need a Bearer JWT)

| Method | Route | What it does |
| --- | --- | --- |
| POST | `/api/auth/signup` | Create account (name, email, password ≥ 7 chars) |
| POST | `/api/auth/login` | Log in, returns JWT + user |
| POST | `/api/auth/forgot-password` | Request a 6-digit reset code by email (generic response either way) |
| POST | `/api/auth/reset-password` | Reset password with email + code + new password (≥ 7 chars) |
| GET | `/api/auth/me` | Current user |
| GET / PUT | `/api/settings` | Get / update step toggles |
| GET | `/api/entries` | List my entries, newest first |
| GET | `/api/entries/export?start=YYYY-MM-DD&end=YYYY-MM-DD` | Export entries in a date window as CSV (JSON: csv, filename, count) |
| POST | `/api/entries` | Save a new entry (one per date per user) |
| GET / PUT / DELETE | `/api/entries/:id` | One entry: view, edit, delete |
| POST | `/api/ask` | Ask AI about my entries |
