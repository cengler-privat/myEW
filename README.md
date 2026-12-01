# Silber EW & Fibo Pilot (XAGUSD)

Installierbare Dark-Mode-PWA für **GitHub Pages** mit **Cloudflare Worker + KV-Sync** (nahtloser Verlauf zwischen MacBook und Smartphone) sowie einem **TradingView-Userscript-Button** – exklusiv fokussiert auf **Silber (`XAGUSD`)**.

## Features

- **100 % Fokus auf Silber (`XAGUSD`)**: Top-3 Elliott-Wellen-Zählungen (Wahrscheinlichkeit in %, Bias, Wellenphase, Grad, Begründung, Invalidierung & Kursziele).
- **Deterministische Fibonacci-Berechnung im Worker**: Retracements (`23.6%`, `38.2%`, `50.0%`, `61.8%`, `78.6%`, `88.6%`) und Trend-Extensions (`61.8%`, `100.0%`, `127.2%`, `161.8%`, `200.0%`, `261.8%`) werden serverseitig exakt aus den abgelesenen Swing-Pivots (`A`, `B`, optional `C`) berechnet.
- **Dynamische Gemini-Modell-Erkennung & Failover**: Ermittelt verfügbare `generateContent`-Modelle dynamisch über die Gemini API, nutzt schnelles `thinkingConfig` (`thinkingLevel: "minimal"` bei Gemini 3.x+, `thinkingBudget: 0` bei Gemini 2.5) und schaltet bei `404`/`429`/`503`/Timeout automatisch auf das nächste Modell um.
- **Alle Chart-Eingänge**:
  - Datei-/Galerie-Upload (Mehrfachauswahl, 1–6 Charts) & Mobile-Kamera
  - Drag & Drop
  - Clipboard-Paste (`Strg+V` / `⌘+V` sowie Button)
  - **PWA Share-Target** (`manifest.json` + `sw.js`): Auf dem Smartphone Screenshots/Charts direkt über das Teilen-Menü an *Silber EW* senden.
- **Cloud-Verlauf & Kontext-Übernahme**: Sync über Cloudflare KV (`GET /history`, `DELETE /history/:id`), geschützt via `X-App-Token` und CORS; automatische Übernahme des letzten XAGUSD-Kontexts per Checkbox steuerbar.
- **TradingView One-Click Button (Browser):** `userscript/tv-ew-button.user.js` erfasst sichtbare Chart-Canvases, sendet sie an `POST /analyze` und öffnet die PWA direkt auf dem neuen Eintrag.
- **TradingView Desktop App (macOS Kurzbefehl):** `scripts/send-tv-silver.sh` (verlinkt nach `~/bin/send-tv-silver.sh`) greift per `screencapture -x -R` interaktionsfrei den 15m- & 1h-Dual-Chart (inkl. Croc 3.0 Lochstreifen & Preisachse) ab, komprimiert beide Bilder per `sips` und sendet sie gemeinsam an `POST /analyze`.

---

## Projektstruktur

```text
myEW/
├── index.html                   # PWA Hauptseite (GitHub Pages)
├── styles.css                   # Dunkles, mobile-first Theme
├── app.js                       # Frontend-Logik, Bildkomprimierung, Share-Target, KV-Sync
├── manifest.json                # PWA Manifest inkl. share_target
├── sw.js                        # Service Worker (App-Shell Cache + Share-Target POST Handler)
├── icons/                       # PWA Icons (SVG & PNG 192/512)
├── worker/
│   ├── package.json             # Wrangler Dev-Abhängigkeit
│   ├── wrangler.toml            # Cloudflare Worker & KV Konfiguration
│   └── src/index.js             # Worker API (/health, /analyze, /history, /history/:id)
├── userscript/
│   └── tv-ew-button.user.js     # TradingView Browser-Userscript (Tampermonkey/Violentmonkey)
└── scripts/
    └── send-tv-silver.sh        # macOS Dual-Chart Capture (15m + 1h) für TradingView Desktop App
```

---

## Deployment-Anleitung (Schritt für Schritt)

### 1. Cloudflare Worker & KV deployen

1. **Abhängigkeiten im Worker-Ordner installieren & bei Cloudflare anmelden:**
   ```bash
   cd worker
   npm install
   npx wrangler login
   ```
2. **KV-Namespace für den Cloud-Verlauf anlegen:**
   ```bash
   npx wrangler kv namespace create EW_HISTORY
   ```
   Kopiere die ausgegebene `id` und trage sie in `worker/wrangler.toml` bei `id = "REPLACE_WITH_YOUR_KV_NAMESPACE_ID"` ein.
3. **Secrets setzen (werden verschlüsselt in Cloudflare gespeichert, niemals im Repo):**
   ```bash
   npx wrangler secret put GEMINI_API_KEY
   npx wrangler secret put APP_TOKEN
   ```
   - `GEMINI_API_KEY`: Dein Google AI Studio API-Schlüssel.
   - `APP_TOKEN`: Ein selbst gewähltes, starkes Passwort/Token (z. B. via `openssl rand -hex 24`).
4. **Worker deployen:**
   ```bash
   npx wrangler deploy
   ```
   Notiere dir die ausgegebene Worker-URL, z. B.:
   `https://silber-ew-fibo-pilot.<dein-subdomain>.workers.dev`
5. *(Optional)* CORS auf deine GitHub-Pages-Domain einschränken: In `worker/wrangler.toml` unter `[vars]` `ALLOWED_ORIGINS = "https://DEINNAME.github.io,https://www.tradingview.com"` setzen und erneut `npx wrangler deploy` ausführen.

### 2. PWA auf GitHub Pages veröffentlichen

1. Neues GitHub-Repository anlegen (z. B. `myEW`) und dieses Projekt pushen:
   ```bash
   git init
   git add .
   git commit -m "Initial commit: Silber EW & Fibo Pilot"
   git branch -M main
   git remote add origin https://github.com/DEINNAME/myEW.git
   git push -u origin main
   ```
2. Auf GitHub im Repository unter **Settings → Pages**:
   - **Source**: *Deploy from a branch*
   - **Branch**: `main` und Ordner `/ (root)` wählen → **Save**.
3. Nach ~1 Minute ist deine PWA erreichbar unter:
   `https://DEINNAME.github.io/myEW/`

### 3. PWA auf MacBook & Smartphone einrichten

1. Öffne `https://DEINNAME.github.io/myEW/`.
2. Klicke oben rechts auf **⚙ Setup**, trage deine **Worker-URL** und dein **App-Token** ein, klicke auf **Verbindung testen** und dann **Speichern & Sync**.
3. **Als PWA installieren:**
   - **Android (Chrome):** Menü → *App installieren* (danach erscheint *Silber EW* automatisch im Android-Teilen-Menü für Bilder!).
   - **iOS (Safari):** Teilen-Symbol → *Zum Home-Bildschirm* (Hinweis: iOS unterstützt Web Share Target eingeschränkt; Kamera-, Galerie- und Clipboard-Einfügen funktionieren direkt in der App).
   - **MacBook (Chrome/Edge/Safari):** In der Adressleiste auf das Installieren-Icon oder oben auf *Installieren* klicken.

### 4. TradingView Userscript installieren

1. Browser-Erweiterung **Tampermonkey** (oder Violentmonkey) installieren.
2. Neues Script erstellen und den Inhalt von `userscript/tv-ew-button.user.js` einfügen → Speichern.
3. TradingView (`https://www.tradingview.com/chart/...`) öffnen, unten rechts auf das kleine **⚙**-Symbol neben `Ag · EW-Analyse` klicken und **Worker-URL**, **App-Token** sowie **PWA-URL** eintragen.
4. Ab sofort sendet ein Klick auf **Ag · EW-Analyse** den aktuellen XAGUSD-Chart direkt an den Worker und öffnet die fertige Analyse in deiner PWA.

### 5. macOS Kurzbefehl für die TradingView Desktop App (Dual-Chart 15m + 1h)

Da Browser-Userscripts in der eigenständigen **TradingView Desktop App** unter macOS nicht greifen, übernimmt `scripts/send-tv-silver.sh` (verlinkt als `~/bin/send-tv-silver.sh`) den automatischen Dual-Chart-Abgriff per `screencapture -x -R` auf dem externen **DELL S3423DWC (3440×1440)** oberhalb des Built-in Displays:

- **15m-Chart (inkl. Croc 3.0 Lochstreifen & Preisachse):** `725,-1325,665,1285`
- **1h-Chart (inkl. Croc 3.0 Lochstreifen & Preisachse):** `1390,-1325,665,1285`

#### A) Skript verlinken & Zugangsdaten hinterlegen

1. Symlink nach `~/bin` prüfen bzw. anlegen:
   ```bash
   mkdir -p ~/bin
   ln -sf /Users/christoph/Projekte/myEW/scripts/send-tv-silver.sh ~/bin/send-tv-silver.sh
   chmod +x /Users/christoph/Projekte/myEW/scripts/send-tv-silver.sh
   ```
2. Empfohlen: Lege einmalig `~/.config/silber-ew/env` an (wird automatisch gelesen; direkte Umgebungsvariablen überschreiben die Datei bei Bedarf):
   ```bash
   mkdir -p ~/.config/silber-ew
   cat <<'EOF' > ~/.config/silber-ew/env
   EW_WORKER_URL="https://silber-ew-fibo-pilot.DEINNAME.workers.dev"
   EW_APP_TOKEN="DEIN_APP_TOKEN"
   EW_PWA_URL="https://DEINNAME.github.io/myEW"
   EW_USE_CONTEXT="1"
   EOF
   chmod 600 ~/.config/silber-ew/env
   ```
3. Funktionstest im Terminal:
   ```bash
   ~/bin/send-tv-silver.sh
   ```

#### B) In macOS Kurzbefehle (`Shortcuts.app`) einrichten (Menüleiste & Tastenkürzel)

1. Öffne die App **Kurzbefehle (Shortcuts)** auf dem MacBook und klicke auf **+** (*Neuer Kurzbefehl*).
2. Benenne ihn z. B. **Silber EW Analyse (15m + 1h)**.
3. Füge die Aktion **Shell-Skript ausführen** (*Run Shell Script*) hinzu:
   - **Shell:** `/bin/zsh` oder `/bin/bash`
   - **Skript-Inhalt** (entweder mit `~/.config/silber-ew/env` oder direkt mit Umgebungsvariablen):
     ```bash
     "$HOME/bin/send-tv-silver.sh"
     ```
     *(Alternativ ohne Config-Datei: `EW_WORKER_URL="..." EW_APP_TOKEN="..." EW_PWA_URL="..." "$HOME/bin/send-tv-silver.sh"`)*
4. Klicke oben rechts im Kurzbefehl-Fenster auf das **ⓘ (Details)**-Symbol:
   - Aktiviere **In Menüleiste anheften** (1-Klick-Auslösung jederzeit aus der macOS-Menüleiste).
   - Klicke auf **Tastaturkurzbefehl hinzufügen** und wähle z. B. `⌃⌥⌘S` (Control + Option + Command + S).

#### C) macOS Datenschutz & Bildschirmaufnahme-Freigabe

Damit `screencapture -x -R` ohne Rückfrage den TradingView-Inhalt (und nicht nur den leeren Schreibtischhintergrund) aufnimmt:

1. Öffne **Systemeinstellungen → Datenschutz & Sicherheit → Bildschirm- & Systemaudioaufnahme**.
2. Aktiviere den Schalter für **Kurzbefehle** (und für Tests aus dem Terminal auch für **Terminal** bzw. deinen Terminal-Emulator).
3. Falls macOS dazu auffordert, starte **Kurzbefehle** einmal neu – danach läuft der Dual-Chart-Abgriff komplett lautlos und interaktionsfrei.

