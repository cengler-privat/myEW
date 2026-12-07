#!/usr/bin/env bash
# =============================================================================
# Silber EW & Fibo Pilot – macOS Dual-Chart Capture für TradingView Desktop App
# =============================================================================
# Nimmt den 15m- und 1h-XAGUSD-Chart (inkl. Croc 3.0 Lochstreifen & Preisachse)
# auf dem externen DELL S3423DWC (3440x1440, oberhalb des Built-in Displays)
# ohne Benutzerinteraktion auf, komprimiert beide Bilder per sips, sendet sie
# an POST /analyze des Cloudflare Workers und öffnet anschließend die PWA.
#
# Konfiguration über Umgebungsvariablen (oder ~/.config/silber-ew/env):
#   EW_WORKER_URL   (erforderlich) z. B. https://silber-ew-fibo-pilot.DEINNAME.workers.dev
#   EW_APP_TOKEN    (erforderlich) dein APP_TOKEN Secret (Header X-App-Token)
#   EW_PWA_URL      (erforderlich) z. B. https://DEINNAME.github.io/myEW
#   EW_USE_CONTEXT  (optional)     "1" (Standard) = letzten KV-Kontext übernehmen, "0" = neutral
#   EW_NOTE         (optional)     Zusatznotiz für die Analyse
#   EW_RECT_15M     (optional)     Standard: 725,-1325,665,1285
#   EW_RECT_1H      (optional)     Standard: 1390,-1325,665,1285
# =============================================================================

set -euo pipefail

# Minimal-PATH aus macOS Shortcuts.app absichern
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"

# Optional: Zentrale Konfigurationsdatei laden (nur fehlende Env-Vars auffüllen)
CONFIG_FILE="${EW_CONFIG_FILE:-$HOME/.config/silber-ew/env}"
if [[ -f "$CONFIG_FILE" ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line#"${line%%[![:space:]]*}"}"
    [[ -z "$line" || "$line" == \#* ]] && continue
    if [[ "$line" =~ ^(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]]; then
      key="${BASH_REMATCH[2]}"
      val="${BASH_REMATCH[3]}"
      # Anführungszeichen außen entfernen
      val="${val%\"}"
      val="${val#\"}"
      val="${val%\'}"
      val="${val#\'}"
      if [[ -z "${!key:-}" ]]; then
        export "$key=$val"
      fi
    fi
  done < "$CONFIG_FILE"
fi

EW_WORKER_URL="${EW_WORKER_URL:-}"
EW_APP_TOKEN="${EW_APP_TOKEN:-}"
EW_PWA_URL="${EW_PWA_URL:-}"
EW_USE_CONTEXT="${EW_USE_CONTEXT:-1}"
EW_NOTE="${EW_NOTE:-TradingView Desktop Dual-Chart (15m + 1h inkl. Croc 3.0 Lochstreifen)}"

# Multi-Asset Symbol & AI-Tiefe ermitteln (Format: "SYMBOL" oder "SYMBOL|deep" aus PWA)
RAW_INPUT="${1:-}"
if [[ -z "$RAW_INPUT" && ! -t 0 ]]; then
  IFS= read -r RAW_INPUT || true
fi
if [[ "$RAW_INPUT" == *"|"* ]]; then
  RAW_SYMBOL="${RAW_INPUT%%|*}"
  RAW_DEPTH="${RAW_INPUT#*|}"
else
  RAW_SYMBOL="$RAW_INPUT"
  RAW_DEPTH=""
fi
RAW_SYMBOL="${RAW_SYMBOL:-${EW_SYMBOL:-XAGUSD}}"
EW_SYMBOL="$(printf '%s' "$RAW_SYMBOL" | tr '[:lower:]' '[:upper:]' | tr -d '/' | sed 's/[^A-Z0-9._:-]//g' | cut -c1-24)"
EW_SYMBOL="${EW_SYMBOL:-XAGUSD}"
if [[ "$RAW_DEPTH" == "deep" || "$RAW_DEPTH" == "fast" ]]; then
  export EW_AI_DEPTH="$RAW_DEPTH"
else
  export EW_AI_DEPTH="${EW_AI_DEPTH:-deep}"
fi

# Koordinaten für DELL S3423DWC (3440x1440) oberhalb des Built-in Displays
EW_RECT_15M="${EW_RECT_15M:-725,-1325,665,1285}"
EW_RECT_1H="${EW_RECT_1H:-1390,-1325,665,1285}"

# Abschließende Slashes entfernen
EW_WORKER_URL="${EW_WORKER_URL%/}"
EW_PWA_URL="${EW_PWA_URL%/}"

notify() {
  local title="$1"
  local message="$2"
  if command -v osascript >/dev/null 2>&1; then
    /usr/bin/osascript -e "display notification \"${message//\"/\\\"}\" with title \"${title//\"/\\\"}\"" >/dev/null 2>&1 || true
  fi
}

fail() {
  local msg="$1"
  echo "[Silber EW] FEHLER: $msg" >&2
  notify "Silber EW & Fibo Pilot" "Fehler: $msg"
  exit 1
}

# Pflichtvariablen prüfen
[[ -n "$EW_WORKER_URL" ]] || fail "EW_WORKER_URL ist nicht gesetzt (Env oder ~/.config/silber-ew/env)."
[[ -n "$EW_APP_TOKEN" ]]  || fail "EW_APP_TOKEN ist nicht gesetzt (Env oder ~/.config/silber-ew/env)."
[[ -n "$EW_PWA_URL" ]]    || fail "EW_PWA_URL ist nicht gesetzt (Env oder ~/.config/silber-ew/env)."

for bin in screencapture sips curl python3 open; do
  command -v "$bin" >/dev/null 2>&1 || fail "Benötigtes macOS-Tool fehlt: $bin"
done

# Temporäres Arbeitsverzeichnis mit garantiertem Cleanup
TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/silber-ew-tv.XXXXXX")"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

RAW_15M="$TMP_DIR/chart-15m.png"
RAW_1H="$TMP_DIR/chart-1h.png"
JPG_15M="$TMP_DIR/chart-15m.jpg"
JPG_1H="$TMP_DIR/chart-1h.jpg"
THUMB_15M="$TMP_DIR/thumb-15m.jpg"
THUMB_1H="$TMP_DIR/thumb-1h.jpg"
HIST_JSON="$TMP_DIR/history.json"
PAYLOAD_JSON="$TMP_DIR/payload.json"
RESPONSE_JSON="$TMP_DIR/response.json"

# ---------------------------------------------------------------------------
# 1. Dual-Chart-Abgriff via screencapture -x -R (lautlos & interaktionsfrei)
# ---------------------------------------------------------------------------
screencapture -x -R "$EW_RECT_15M" "$RAW_15M" \
  || fail "screencapture (15m) fehlgeschlagen. Bildschirmaufnahme-Freigabe in macOS Datenschutz prüfen."
screencapture -x -R "$EW_RECT_1H" "$RAW_1H" \
  || fail "screencapture (1h) fehlgeschlagen. Bildschirmaufnahme-Freigabe in macOS Datenschutz prüfen."

[[ -s "$RAW_15M" ]] || fail "15m-Screenshot ist leer – Bildschirmaufnahme-Freigabe prüfen."
[[ -s "$RAW_1H" ]]  || fail "1h-Screenshot ist leer – Bildschirmaufnahme-Freigabe prüfen."

# ---------------------------------------------------------------------------
# 2. Komprimierung via sips (JPEG, max. Breite 1600px, Qualität 82) + Thumbnails
# ---------------------------------------------------------------------------
compress_chart() {
  local src="$1"
  local dst="$2"
  local thumb="$3"

  local width
  width="$(sips -g pixelWidth "$src" 2>/dev/null | awk '/pixelWidth:/ {print $2}')"
  if [[ -n "$width" && "$width" -gt 1600 ]]; then
    sips -s format jpeg -s formatOptions 82 --resampleWidth 1600 "$src" --out "$dst" >/dev/null
  else
    sips -s format jpeg -s formatOptions 82 "$src" --out "$dst" >/dev/null
  fi

  # Scharfe, aber kompakte Vorschau (max. 900px längste Kante, Qualität 62 -> sicher < 180 KB Base64)
  sips -s format jpeg -s formatOptions 62 -Z 900 "$dst" --out "$thumb" >/dev/null
}

compress_chart "$RAW_15M" "$JPG_15M" "$THUMB_15M"
compress_chart "$RAW_1H"  "$JPG_1H"  "$THUMB_1H"

# ---------------------------------------------------------------------------
# 3. Optional: Letzten XAGUSD-Kontext aus Cloudflare KV laden
# ---------------------------------------------------------------------------
if [[ "$EW_USE_CONTEXT" != "0" ]]; then
  curl -sS --max-time 10 \
    -H "X-App-Token: $EW_APP_TOKEN" \
    "$EW_WORKER_URL/history" \
    -o "$HIST_JSON" 2>/dev/null || rm -f "$HIST_JSON"
fi

# ---------------------------------------------------------------------------
# 4. JSON-Payload erzeugen (Base64 + Metadaten + optional previousContext)
# ---------------------------------------------------------------------------
python3 - "$JPG_15M" "$THUMB_15M" "$JPG_1H" "$THUMB_1H" "$HIST_JSON" "$PAYLOAD_JSON" "$EW_NOTE" "$EW_SYMBOL" <<'PY'
import base64
import json
import os
import sys

jpg_15m, thumb_15m, jpg_1h, thumb_1h, hist_path, out_path, note, symbol = sys.argv[1:9]

def b64_file(path):
    with open(path, "rb") as f:
        return base64.b64encode(f.read()).decode("ascii")

previous_context = None
if hist_path and os.path.isfile(hist_path):
    try:
        with open(hist_path, "r", encoding="utf-8") as f:
            hist = json.load(f)
        items = hist.get("items") if isinstance(hist, dict) else None
        if isinstance(items, list) and len(items) > 0:
            matching = [
                it for it in items
                if str(it.get("symbol") or "XAGUSD").upper().replace("/", "") == symbol
            ]
            if matching:
                latest = matching[0]
                analysis = latest.get("analysis") or {}
                counts = analysis.get("counts") or []
                primary = counts[0] if counts else {}
                previous_context = {
                    "previousTimestamp": latest.get("createdAt"),
                    "detectedPrice": analysis.get("detectedPrice"),
                    "marketBias": analysis.get("marketBias"),
                    "primaryWavePhase": primary.get("wavePhase", ""),
                    "primaryProbability": primary.get("probability"),
                    "primaryInvalidation": primary.get("invalidation"),
                    "contextUpdate": analysis.get("contextUpdate") or analysis.get("summary") or "",
                }
    except Exception:
        previous_context = None

payload = {
    "symbol": symbol,
    "analysisMode": "all",
    "aiDepth": os.environ.get("EW_AI_DEPTH", "fast"),
    "timeframes": ["1m", "5m", "15m", "1h", "4h", "1d"],
    "images": [
        {
            "mimeType": "image/jpeg",
            "timeframe": "15m",
            "title": f"{symbol} 15m · Croc 3.0 Lochstreifen & Preisachse",
            "label": "15m",
            "data": b64_file(jpg_15m),
            "thumbnail": "data:image/jpeg;base64," + b64_file(thumb_15m),
        },
        {
            "mimeType": "image/jpeg",
            "timeframe": "1h",
            "title": f"{symbol} 1h · Croc 3.0 Lochstreifen & Preisachse",
            "label": "1h",
            "data": b64_file(jpg_1h),
            "thumbnail": "data:image/jpeg;base64," + b64_file(thumb_1h),
        },
    ],
    "previousContext": previous_context,
    "note": note,
    "source": "macos-shortcut",
}

with open(out_path, "w", encoding="utf-8") as f:
    json.dump(payload, f, ensure_ascii=False)
PY

# ---------------------------------------------------------------------------
# 5. An Cloudflare Worker POST /analyze-live (Hybrid: 15m+1h Screenshots + 6x Live-OHLC) senden
# ---------------------------------------------------------------------------
HTTP_CODE="$(
  curl -sS --max-time 140 \
    -o "$RESPONSE_JSON" \
    -w "%{http_code}" \
    -X POST "$EW_WORKER_URL/analyze-live" \
    -H "Content-Type: application/json" \
    -H "X-App-Token: $EW_APP_TOKEN" \
    --data-binary @"$PAYLOAD_JSON"
)" || fail "Netzwerkfehler beim Senden an $EW_WORKER_URL/analyze-live"

if [[ "$HTTP_CODE" -lt 200 || "$HTTP_CODE" -ge 300 ]]; then
  ERR_DETAIL="$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(d.get("error",""))' "$RESPONSE_JSON" 2>/dev/null || head -c 200 "$RESPONSE_JSON")"
  fail "Worker antwortete mit HTTP $HTTP_CODE${ERR_DETAIL:+ – $ERR_DETAIL}"
fi

ENTRY_ID="$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print((d.get("entry") or {}).get("id",""))' "$RESPONSE_JSON" 2>/dev/null || true)"

if [[ -n "$ENTRY_ID" ]]; then
  TARGET_URL="${EW_PWA_URL}/?entry=${ENTRY_ID}"
else
  TARGET_URL="${EW_PWA_URL}/"
fi

echo "[EW Pilot · $EW_SYMBOL] Hybrid-Analyse erfolgreich gespeichert (${ENTRY_ID:-OK}). Öffne PWA: $TARGET_URL"
notify "EW & Fibo Pilot · $EW_SYMBOL" "Hybrid-Analyse (${EW_SYMBOL}: 15m+1h Croc + 6x Live-OHLC) fertig!"

# Bestehendes Chrome-Tab der PWA wiederverwenden (statt jedes Mal ein neues Tab zu öffnen)
REUSED_TAB="$(osascript - "$EW_PWA_URL" "$TARGET_URL" <<'APPLESCRIPT' 2>/dev/null || true
on run argv
  set baseUrl to item 1 of argv
  set targetUrl to item 2 of argv
  if application "Google Chrome" is running then
    tell application "Google Chrome"
      repeat with w in windows
        set idx to 0
        repeat with t in tabs of w
          set idx to idx + 1
          if (URL of t as text) starts with baseUrl then
            set URL of t to targetUrl
            set active tab index of w to idx
            set index of w to 1
            activate
            return "REUSED"
          end if
        end repeat
      end repeat
    end tell
  end if
  return ""
end run
APPLESCRIPT
)"

if [[ "$REUSED_TAB" != "REUSED" ]]; then
  open "$TARGET_URL"
fi
