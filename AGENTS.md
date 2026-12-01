# Projekt-Regeln: Silber EW & Fibo Pilot (`myEW`)

## Automatisches Deployment nach Änderungen
Nach abgeschlossenen und geprüften Code-Änderungen in diesem Projekt soll der Agent **direkt selbst deployen**, ohne dass der Benutzer die Befehle manuell ausführen muss:

1. **Cloudflare Worker deployen** (wenn Dateien unter `worker/` geändert wurden):
   ```bash
   cd /Users/christoph/Projekte/myEW/worker && npx wrangler deploy
   ```
   *(Hinweis: Node/npm/npx liegen auf diesem Mac unter `/opt/homebrew/bin`.)*

2. **GitHub Pages aktualisieren** (bei allen Änderungen an Frontend, Worker oder Skripten):
   ```bash
   cd /Users/christoph/Projekte/myEW && git add . && git commit -m "<prägnante Commit-Nachricht>" && git push
   ```
   - Repository: `https://github.com/cengler-privat/myEW.git` (Branch `main`)
   - Live PWA: `https://cengler-privat.github.io/myEW/`
   - Live Worker: `https://silber-ew-fibo-pilot.cf-5a7.workers.dev`
