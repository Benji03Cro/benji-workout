# FitClips — Functional Workout & Video Tracker

A mobile-first, offline-capable Progressive Web App (PWA) inspired by **FitNotes**, built specifically for functional training with exercise video clips and multi-muscle categorization.

## Features (v1)

- **FitNotes-Style Workout Log**: Log weight, reps, and notes per set for any date. Shows your previous session for each exercise and highlights Personal Records (PRs).
- **Exercise Videos (Offline + Links)**: Attach screen recordings straight from your phone gallery (stored locally in IndexedDB with auto-generated thumbnails and inline looping playback) and/or paste Instagram / YouTube / video URLs.
- **Multi-Muscle Categories**: Tag any functional exercise with **multiple muscle groups** at once (e.g., *Core + Glutes + Shoulders*), filter by one or multiple muscles, and create custom categories.
- **Workout Calendar**: Monthly calendar with color-coded muscle dots for every workout day, daily summaries, and one-tap navigation to any date.
- **Gym Rest Timer**: Built-in countdown timer with quick presets (`30s`, `45s`, `60s`, `90s`, `2m`, `3m`), live `-15s / +15s` controls, optional auto-start after logging a set, Web Audio chime, and vibration.
- **Zero-Backend & Private**: All workouts and video clips live on your device. Includes JSON backup export/import in Settings.

## Running Locally or on Mobile

- **Live (GitHub Pages)**: Open the GitHub Pages URL on your phone and tap **"Add to Home Screen"** to install it like a native app.
- **Local dev**: Serve the folder with any static server (e.g. `npx serve .` or `python -m http.server 8080`) and open `http://localhost:8080`.

## Project Structure (AI-Friendly)

Zero build step, zero dependencies — clean ES modules so you can drop this repo straight into any AI assistant and iterate fast:

```text
├── index.html          # App shell, navigation & modals
├── manifest.json       # PWA manifest for mobile installation
├── sw.js               # Service worker for offline app shell caching
├── css/
│   └── styles.css      # Dark gym-ready mobile-first theme
├── js/
│   ├── core.js         # Pure business logic (muscle filtering, PRs, calendar math, timer formatting)
│   ├── db.js           # IndexedDB storage (exercises, workouts, categories, video blobs, settings)
│   ├── timer.js        # Rest timer controller with Web Audio beep & vibration
│   └── app.js          # UI rendering & event handlers (Workout, Calendar, Exercises, Settings)
└── tests/
    └── verify.mjs      # Automated Node.js test suite (run with `node tests/verify.mjs`)
```

## Testing

```bash
node tests/verify.mjs
```
