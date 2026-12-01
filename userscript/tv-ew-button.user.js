// ==UserScript==
// @name         Silber EW & Fibo Pilot – TradingView Button
// @namespace    https://github.com/silber-ew-fibo-pilot
// @version      1.0.0
// @description  Sendet sichtbare TradingView Chart-Canvases (XAGUSD) direkt an den Cloudflare Worker (/analyze) und öffnet die Silber EW & Fibo Pilot PWA.
// @match        https://*.tradingview.com/chart/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_openInTab
// @connect      *
// @run-at       document-idle
// ==/UserScript==

(function () {
  "use strict";

  const CFG_KEYS = {
    workerUrl: "silber_ew_worker_url",
    appToken: "silber_ew_app_token",
    pwaUrl: "silber_ew_pwa_url",
    useContext: "silber_ew_use_context",
  };

  const MAX_EXPORT_DIM = 1600;
  const JPEG_QUALITY = 0.86;

  // -------------------------------------------------------------------------
  // Config Helpers
  // -------------------------------------------------------------------------

  function getConfig() {
    return {
      workerUrl: String(GM_getValue(CFG_KEYS.workerUrl, "")).trim().replace(/\/+$/, ""),
      appToken: String(GM_getValue(CFG_KEYS.appToken, "")).trim(),
      pwaUrl: String(GM_getValue(CFG_KEYS.pwaUrl, "")).trim().replace(/\/+$/, ""),
      useContext: GM_getValue(CFG_KEYS.useContext, true) !== false,
    };
  }

  function promptConfig() {
    const cur = getConfig();
    const workerUrl = window.prompt(
      "Cloudflare Worker URL (z. B. https://silber-ew-fibo-pilot.DEINNAME.workers.dev):",
      cur.workerUrl
    );
    if (workerUrl === null) return false;

    const appToken = window.prompt("App-Token (X-App-Token Secret):", cur.appToken);
    if (appToken === null) return false;

    const pwaUrl = window.prompt(
      "PWA URL auf GitHub Pages (z. B. https://DEINNAME.github.io/myEW):",
      cur.pwaUrl
    );
    if (pwaUrl === null) return false;

    const useContext = window.confirm(
      "Soll automatisch der letzte XAGUSD-Kontext aus Cloudflare KV mitgesendet werden?\n(OK = Ja, Abbrechen = Nein)"
    );

    GM_setValue(CFG_KEYS.workerUrl, workerUrl.trim().replace(/\/+$/, ""));
    GM_setValue(CFG_KEYS.appToken, appToken.trim());
    GM_setValue(CFG_KEYS.pwaUrl, pwaUrl.trim().replace(/\/+$/, ""));
    GM_setValue(CFG_KEYS.useContext, useContext);

    showToast("Konfiguration gespeichert.", "ok");
    return true;
  }

  if (typeof GM_registerMenuCommand === "function") {
    GM_registerMenuCommand("Silber EW: Worker & PWA konfigurieren", promptConfig);
  }

  // -------------------------------------------------------------------------
  // Toast UI
  // -------------------------------------------------------------------------

  function showToast(message, type = "info") {
    let el = document.getElementById("silber-ew-tv-toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "silber-ew-tv-toast";
      Object.assign(el.style, {
        position: "fixed",
        bottom: "74px",
        right: "18px",
        zIndex: "999999",
        maxWidth: "340px",
        padding: "10px 14px",
        borderRadius: "10px",
        fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
        fontSize: "13px",
        fontWeight: "600",
        color: "#f1f5f9",
        background: "#131c2e",
        border: "1px solid #334563",
        boxShadow: "0 10px 28px rgba(0,0,0,0.45)",
        transition: "opacity 0.25s ease",
      });
      document.body.appendChild(el);
    }

    el.textContent = message;
    el.style.borderColor =
      type === "ok" ? "#10b981" : type === "err" ? "#f43f5e" : "#38bdf8";
    el.style.opacity = "1";

    clearTimeout(el._timer);
    el._timer = setTimeout(() => {
      el.style.opacity = "0";
    }, 4200);
  }

  // -------------------------------------------------------------------------
  // TradingView Chart Canvas Capture
  // -------------------------------------------------------------------------

  function captureVisibleChartCanvases() {
    const container =
      document.querySelector(".layout__area--center") ||
      document.querySelector(".chart-markup-table") ||
      document.body;

    const allCanvases = Array.from(container.querySelectorAll("canvas"));
    const visible = allCanvases
      .map((canvas) => {
        const rect = canvas.getBoundingClientRect();
        const style = window.getComputedStyle(canvas);
        return { canvas, rect, style };
      })
      .filter(({ canvas, rect, style }) => {
        if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
          return false;
        }
        return (
          canvas.width > 0 &&
          canvas.height > 0 &&
          rect.width >= 20 &&
          rect.height >= 20 &&
          rect.bottom > 0 &&
          rect.right > 0 &&
          rect.top < window.innerHeight &&
          rect.left < window.innerWidth
        );
      });

    if (visible.length === 0) {
      throw new Error("Keine sichtbaren Chart-Canvases auf TradingView gefunden.");
    }

    // Gesamt-Bounding-Box aller sichtbaren Chart-Canvases ermitteln
    const minLeft = Math.min(...visible.map((v) => v.rect.left));
    const minTop = Math.min(...visible.map((v) => v.rect.top));
    const maxRight = Math.max(...visible.map((v) => v.rect.right));
    const maxBottom = Math.max(...visible.map((v) => v.rect.bottom));

    const totalW = Math.max(1, Math.round(maxRight - minLeft));
    const totalH = Math.max(1, Math.round(maxBottom - minTop));

    const scale =
      Math.max(totalW, totalH) > MAX_EXPORT_DIM
        ? MAX_EXPORT_DIM / Math.max(totalW, totalH)
        : 1;

    const outCanvas = document.createElement("canvas");
    outCanvas.width = Math.max(1, Math.round(totalW * scale));
    outCanvas.height = Math.max(1, Math.round(totalH * scale));

    const ctx = outCanvas.getContext("2d");
    ctx.fillStyle = "#131722";
    ctx.fillRect(0, 0, outCanvas.width, outCanvas.height);

    for (const { canvas, rect } of visible) {
      const dx = (rect.left - minLeft) * scale;
      const dy = (rect.top - minTop) * scale;
      const dw = rect.width * scale;
      const dh = rect.height * scale;
      try {
        ctx.drawImage(canvas, dx, dy, dw, dh);
      } catch (err) {
        console.warn("[Silber EW] Canvas übersprungen:", err);
      }
    }

    const dataUrl = outCanvas.toDataURL("image/jpeg", JPEG_QUALITY);
    const base64 = dataUrl.split(",")[1];
    if (!base64 || base64.length < 200) {
      throw new Error("Chart-Export ergab ein leeres Bild.");
    }

    // Aktuelle Zeitebene/Symbol aus Seitentitel ableiten (z. B. "XAGUSD 31.42 · 4h")
    const pageTitle = document.title || "TradingView Chart";
    return {
      mimeType: "image/jpeg",
      data: base64,
      label: pageTitle.slice(0, 48),
    };
  }

  // -------------------------------------------------------------------------
  // Worker HTTP Calls via GM_xmlhttpRequest (umgeht Browser-CORS zuverlässig)
  // -------------------------------------------------------------------------

  function gmRequest({ method, url, headers, body }) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method,
        url,
        headers,
        data: body ? JSON.stringify(body) : undefined,
        timeout: 60000,
        onload: (res) => {
          let json = null;
          try {
            json = JSON.parse(res.responseText);
          } catch {
            json = null;
          }
          if (res.status >= 200 && res.status < 300 && (!json || json.ok !== false)) {
            resolve(json);
          } else {
            reject(new Error(json?.error || `HTTP ${res.status} (${res.statusText || "Fehler"})`));
          }
        },
        onerror: () => reject(new Error("Netzwerkfehler beim Aufruf des Cloudflare Workers.")),
        ontimeout: () => reject(new Error("Zeitüberschreitung beim Worker-Aufruf.")),
      });
    });
  }

  async function fetchLatestContext(cfg) {
    if (!cfg.useContext) return null;
    try {
      const res = await gmRequest({
        method: "GET",
        url: `${cfg.workerUrl}/history`,
        headers: { "X-App-Token": cfg.appToken },
      });
      const latest = res?.items?.[0];
      if (!latest?.analysis) return null;
      const primary = latest.analysis.counts?.[0];
      return {
        previousTimestamp: latest.createdAt,
        detectedPrice: latest.analysis.detectedPrice,
        marketBias: latest.analysis.marketBias,
        primaryWavePhase: primary?.wavePhase || "",
        primaryProbability: primary?.probability || null,
        primaryInvalidation: primary?.invalidation || null,
        contextUpdate: latest.analysis.contextUpdate || latest.analysis.summary || "",
      };
    } catch {
      return null;
    }
  }

  // -------------------------------------------------------------------------
  // Floating Button Injection
  // -------------------------------------------------------------------------

  function injectButton() {
    if (document.getElementById("silber-ew-tv-wrap")) return;

    const wrap = document.createElement("div");
    wrap.id = "silber-ew-tv-wrap";
    Object.assign(wrap.style, {
      position: "fixed",
      bottom: "18px",
      right: "18px",
      zIndex: "999998",
      display: "flex",
      alignItems: "center",
      gap: "6px",
      fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
    });

    const mainBtn = document.createElement("button");
    mainBtn.id = "silber-ew-tv-btn";
    mainBtn.type = "button";
    mainBtn.textContent = "Ag · EW-Analyse";
    Object.assign(mainBtn.style, {
      background: "linear-gradient(135deg, #0ea5e9, #0284c7)",
      color: "#f8fafc",
      border: "1px solid rgba(56,189,248,0.6)",
      borderRadius: "999px",
      padding: "9px 15px",
      fontSize: "13px",
      fontWeight: "700",
      cursor: "pointer",
      boxShadow: "0 8px 24px rgba(2,132,199,0.42)",
      letterSpacing: "0.01em",
    });

    const cfgBtn = document.createElement("button");
    cfgBtn.type = "button";
    cfgBtn.title = "Silber EW Worker & PWA konfigurieren";
    cfgBtn.textContent = "⚙";
    Object.assign(cfgBtn.style, {
      width: "34px",
      height: "34px",
      borderRadius: "50%",
      background: "#131c2e",
      color: "#cbd5e1",
      border: "1px solid #334563",
      fontSize: "14px",
      cursor: "pointer",
      boxShadow: "0 6px 18px rgba(0,0,0,0.4)",
    });

    cfgBtn.addEventListener("click", promptConfig);

    mainBtn.addEventListener("click", async () => {
      let cfg = getConfig();
      if (!cfg.workerUrl || !cfg.appToken) {
        const saved = promptConfig();
        if (!saved) return;
        cfg = getConfig();
        if (!cfg.workerUrl || !cfg.appToken) return;
      }

      if (mainBtn.disabled) return;
      mainBtn.disabled = true;
      const prevText = mainBtn.textContent;
      mainBtn.textContent = "⏳ Analysiere XAGUSD…";
      mainBtn.style.opacity = "0.75";

      try {
        const captured = captureVisibleChartCanvases();
        const previousContext = await fetchLatestContext(cfg);

        const result = await gmRequest({
          method: "POST",
          url: `${cfg.workerUrl}/analyze`,
          headers: {
            "Content-Type": "application/json",
            "X-App-Token": cfg.appToken,
          },
          body: {
            images: [captured],
            previousContext,
            note: `TradingView Capture (${document.title || "XAGUSD"})`,
            source: "tradingview",
          },
        });

        const entryId = result?.entry?.id;
        showToast("XAGUSD-Analyse fertig! Öffne Silber EW & Fibo Pilot…", "ok");

        if (cfg.pwaUrl) {
          const targetUrl = entryId
            ? `${cfg.pwaUrl}/?entry=${encodeURIComponent(entryId)}`
            : `${cfg.pwaUrl}/`;
          if (typeof GM_openInTab === "function") {
            GM_openInTab(targetUrl, { active: true, insert: true });
          } else {
            window.open(targetUrl, "_blank", "noopener");
          }
        }
      } catch (err) {
        console.error("[Silber EW] Fehler:", err);
        showToast(`Fehler: ${err.message}`, "err");
      } finally {
        mainBtn.disabled = false;
        mainBtn.textContent = prevText;
        mainBtn.style.opacity = "1";
      }
    });

    wrap.appendChild(mainBtn);
    wrap.appendChild(cfgBtn);
    document.body.appendChild(wrap);
  }

  injectButton();
  // Falls TradingView die DOM-Struktur neu aufbaut, Button sicherstellen
  const observer = new MutationObserver(() => {
    if (!document.getElementById("silber-ew-tv-wrap")) {
      injectButton();
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
})();
