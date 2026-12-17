# FitClips — Centralni podsjetnik projekta (`PROJECT_NOTES`)

## 1. Kratki pregled projekta
- **Naziv:** FitClips — Functional Workout & Video Tracker
- **Arhitektura:** Zero-build Progressive Web App (PWA) bez vanjskih ovisnosti i build koraka (čisti HTML, CSS i ES moduli u `js/`).
- **Lokalna pohrana:** Podaci o treninzima, vježbama, kategorijama mišića, postavkama i lokalnim video zapisima spremaju se na uređaju u **IndexedDB** (`fitclips_db`), dok se izbor zvuka tajmera sprema i u **localStorage** (`fitclips_timer_sound`).
- **Offline rad:** `sw.js` koristi *network-first* strategiju s cache fallbackom za offline rad.
- **Hosting i repozitorij:** GitHub Pages s repozitorija `Benji03Cro/benji-workout` (grana `main`).

### Glavna struktura datoteka
- `index.html` — struktura sučelja, navigacija i modali
- `css/styles.css` — tamna tema prilagođena mobitelu
- `js/core.js` — čista poslovna logika (datumi, kalendar, PR izračun, filtriranje, sanitizacija backupa)
- `js/db.js` — IndexedDB sloj (`categories`, `exercises`, `workouts`, `videos`, `meta`)
- `js/timer.js` — `RestTimer` (točnost po timestampu, audio reprodukcija, Web Audio fallback, vibracija)
- `js/app.js` — renderiranje prikaza i rukovanje događajima
- `sw.js` — Service Worker za offline cache
- `tests/verify.mjs` — automatizirane Node.js provjere

---

## 2. Provjere i objava izmjena

### Pokretanje testova
Prije svakog commita pokrenuti automatizirani paket provjera:
```bash
node tests/verify.mjs
```
Suite provjerava logiku aplikacije, `RestTimer`, sanitizaciju backupa, postojanje svih DOM ID-jeva iz `js/app.js` u `index.html`, JS sintaksu i postojanje potrebnih PWA datoteka.

### Objava nove verzije (GitHub Pages + PWA cache)
1. **Obavezno povećati `CACHE_NAME`** u `sw.js` (npr. `fitclips-v3` → `fitclips-v4`) kako bi mobitel preuzeo novu verziju umjesto starog cachea. Ako su dodani novi resursi, dodati ih i u `ASSETS` listu u `sw.js`.
2. Pokrenuti `node tests/verify.mjs` i potvrditi da sve provjere prolaze.
3. Napraviti commit i push na `main` granu:
   ```bash
   git add -A
   git commit -m "Jasan opis izmjene"
   git push origin main
   ```
4. Pričekati 1–2 minute za GitHub Pages deploy, zatim na mobitelu zatvoriti pa ponovno otvoriti PWA aplikaciju (ili osvježiti dvaput).

---

## 3. Ključne izmjene napravljene do sada
- **Ukinuto automatsko pokretanje tajmera nakon logiranja serije (`+ Set`):**
  - Spremanje serije više ne pokreće tajmer automatski i uklonjena je postavka `Auto-start Rest Timer`; tajmer se pokreće isključivo ručno.
- **Dodan prekidač `Mute / Sound On` uz tajmer:**
  - Gumb je dostupan odmah pored tajmera u zaglavlju (`#btn-timer-sound-pill`) i unutar modala tajmera (`#btn-timer-sound`), sinkroniziran s postavkama i spremljen u `localStorage` (`fitclips_timer_sound`).
- **Pripremljena zvučna datoteka `assets/bipzatajmer.mp3` za kraj tajmera:**
  - Na disku i u `sw.js` spremljena je kao `assets/bipzatajmer.mp3.mp4` (MP4 audio format), otključava se na korisničku interakciju za pouzdan rad na mobitelima, dodana je u offline cache (`fitclips-v3`), a ako datoteka ne uspije svirati, kao rezerva se aktivira sintetizirani Web Audio bip.

---

## 4. Plan / sljedeći koraci (Roadmap)
- **Full Backup (JSON + ZIP s videima):**
  - Riješiti opciju potpunog izvoza i uvoza podataka koja uz JSON (kategorije, vježbe, treninzi, postavke) pakira i lokalne video klipove iz IndexedDB-a u ZIP arhivu radi jednostavnog prebacivanja cijele arhive klipova između uređaja.

---

## 5. Važno sigurnosno pravilo
- Repozitorij `Benji03Cro/benji-workout` je **javan** (GitHub Pages).
- **NIKAD** u repozitorij ne spremati ni commitati:
  - osobne JSON backup datoteke s treninzima,
  - lozinke, API ključeve ili tokene,
  - privatne video zapise ili osobne snimke.
