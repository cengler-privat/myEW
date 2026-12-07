/**
 * Silber EW & Fibo Pilot – Cloudflare Worker
 *
 * Endpoints:
 *   GET    /health       – Öffentlicher Status-Check
 *   POST   /analyze      – XAGUSD Chart-Analyse (1..N Bilder + optional previousContext) via Gemini Vision + deterministische Fibos + KV-Speicherung
 *   GET    /history      – Gespeicherte Analysen abrufen (neueste zuerst)
 *   DELETE /history/:id  – Einzelnen Eintrag aus KV löschen
 *
 * Sicherheit:
 *   Alle geschützten Endpunkte erfordern den Header `X-App-Token` (Secret: APP_TOKEN).
 *   Gemini API Key wird als Secret `GEMINI_API_KEY` bereitgestellt.
 */

const HISTORY_KEY = "history:items";
const FAVORITES_KEY = "settings:favorites_v1";
const MT_STATE_KEY = "mt:state_v1";
const FF_CALENDAR_CACHE_KEY = "meta:ff_calendar_v2";
const MODELS_CACHE_KEY = "meta:gemini_models_v2";
const MODEL_HEALTH_KEY = "meta:gemini_model_health_v1";
const LAST_MODEL_KEY_FAST = "meta:gemini_last_model_fast_v3";
const LAST_MODEL_KEY_DEEP = "meta:gemini_last_model_deep_v4";

const DEFAULT_FAVORITES = [
  { symbol: "XAGUSD", name: "Silber", badge: "Ag", tvSymbol: "OANDA:XAGUSD" },
  { symbol: "XAUUSD", name: "Gold", badge: "Au", tvSymbol: "OANDA:XAUUSD" },
  { symbol: "BTCUSD", name: "Bitcoin", badge: "₿", tvSymbol: "BINANCE:BTCUSDT" },
  { symbol: "EURUSD", name: "EUR/USD", badge: "€", tvSymbol: "OANDA:EURUSD" },
  { symbol: "NVDA", name: "NVIDIA", badge: "NV", tvSymbol: "NASDAQ:NVDA" },
  { symbol: "AAPL", name: "Apple", badge: "AP", tvSymbol: "NASDAQ:AAPL" },
];

const MAX_HISTORY_ITEMS = 60;
const MAX_FAVORITES = 24;
const MAX_IMAGES_PER_REQUEST = 6;
const MAX_BASE64_BYTES_PER_IMAGE = 6 * 1024 * 1024; // ~6 MB pro Bild
const GEMINI_TIMEOUT_MS = 28_000;
const GEMINI_DEEP_TIMEOUT_MS = 45_000;
const MODELS_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 Stunden

const RETRACEMENT_RATIOS = [0.236, 0.382, 0.5, 0.618, 0.786, 0.886];
const EXTENSION_RATIOS = [0.618, 1.0, 1.272, 1.618, 2.0, 2.618];

// In-Memory-Cache pro Worker-Isolate (reduziert KV-Reads und Discovery-Calls)
let memoryModelsCache = { fetchedAt: 0, rawList: [] };
let memoryLastWorkingModel = { fast: null, deep: null };
let memoryModelHealth = null; // { [modelName]: { blockedUntil, reason, fails, avgMs, okCount } }
const DEAD_MODEL_COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24h bei HTTP 404 / Location-Block
const QUOTA_COOLDOWN_MS = 2 * 60 * 1000;           // 2 Min bei HTTP 429 (adaptiv bis 10 Min)
const OVERLOAD_COOLDOWN_MS = 2 * 60 * 1000;        // 2 Min bei HTTP 503 / Timeout
const memoryOhlcCache = new Map();  // `${symbol}:${interval}:${limit}` -> { fetchedAt, bars, provider }
const memoryPriceCache = new Map(); // symbol -> { fetchedAt, data }
let memoryCryptoTickerCache = { fetchedAt: 0, data: null };
let memoryIndexIndicationsCache = { fetchedAt: 0, data: null };
let memoryMtState = { data: null, structureSig: "", lastKvWriteAt: 0, lastPushAt: 0, lastEdgeReadAt: 0 };
let memoryMtRefreshRequestedAt = 0; // schnelles RAM-Signal im selben Isolate
let memoryMtActiveLeaseUntil = 0;   // Edge-Cache-geteiltes App-Aktiv-Lease (0 KV-Vorgänge!)
let memoryMtActiveLeaseReadAt = 0;
const MT_EDGE_LEASE_URL = "https://mt-internal.silber-ew.local/active-until";
const MT_EDGE_STATE_URL = "https://mt-internal.silber-ew.local/state";
const MT_ACTIVE_LEASE_TTL_MS = 4 * 60 * 1000;      // 4 Min Lease im kostenlosen Edge-Cache (0 KV-Writes)
const MT_KV_WRITE_INTERVAL_MS = 60 * 60 * 1000;    // KV-Write max. 1x pro Stunde (außer bei echter Trade-/SL-/TP-Änderung)
let memoryFfCalendarCache = { fetchedAt: 0, data: null };
const FF_CALENDAR_TTL_MS = 30 * 60 * 1000; // 30 Minuten Cache für ForexFactory-Kalender
const OHLC_CACHE_TTL_MS = 20_000;   // 20 Sekunden Cache pro Timeframe
const PRICE_CACHE_TTL_MS = 5_000;   // 5 Sekunden Cache für 8s-Live-Ticker im Header
const LIVE_COOLDOWN_MS = 0;         // Keine künstliche Sperre nach Analyse
const LIVE_FEED_TIMEOUT_MS = 12_000;
const DEFAULT_LIVE_TIMEFRAMES = ["1m", "5m", "15m", "1h", "4h", "1d"];

// ---------------------------------------------------------------------------
// CORS & HTTP Helpers
// ---------------------------------------------------------------------------

function buildCorsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowedRaw = (env.ALLOWED_ORIGINS || "*").trim();

  let allowOrigin = "*";
  if (allowedRaw !== "*") {
    const allowedList = allowedRaw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (origin && allowedList.includes(origin)) {
      allowOrigin = origin;
    } else if (allowedList.length > 0) {
      allowOrigin = allowedList[0];
    }
  }

  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-App-Token",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function jsonResponse(data, status, request, env) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...buildCorsHeaders(request, env),
    },
  });
}

function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const enc = new TextEncoder();
  const bufA = enc.encode(a);
  const bufB = enc.encode(b);
  if (bufA.length !== bufB.length) return false;
  let diff = 0;
  for (let i = 0; i < bufA.length; i++) {
    diff |= bufA[i] ^ bufB[i];
  }
  return diff === 0;
}

function verifyAuth(request, env) {
  if (!env.APP_TOKEN) {
    return {
      ok: false,
      status: 500,
      error: "Server-Konfigurationsfehler: Secret APP_TOKEN ist nicht gesetzt.",
    };
  }
  const provided = request.headers.get("X-App-Token") || "";
  if (!provided || !timingSafeEqual(provided, env.APP_TOKEN)) {
    return {
      ok: false,
      status: 401,
      error: "Nicht autorisiert: Ungültiger oder fehlender X-App-Token.",
    };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Symbol-Normalisierung, dynamische Präzision & deterministische Fibonaccis
// ---------------------------------------------------------------------------

export function sanitizeSymbol(raw) {
  const cleaned = String(raw || "XAGUSD")
    .toUpperCase()
    .trim()
    .replace(/\//g, "")
    .replace(/[^A-Z0-9._:-]/g, "")
    .slice(0, 24);
  return cleaned || "XAGUSD";
}

export function getDecimalsForSymbol(symbol, samplePrice = null) {
  const sym = String(symbol || "").toUpperCase();
  if (sym === "XAGUSD" || sym === "XAG/USD") return 3;
  if (/^[A-Z]{6}$/.test(sym) && !sym.startsWith("XA") && !sym.startsWith("BTC") && !sym.startsWith("ETH")) {
    if (sym.endsWith("JPY")) return 3;
    return 5;
  }
  if (Number.isFinite(samplePrice) && samplePrice > 0 && samplePrice < 3) {
    return 5;
  }
  return 2;
}

function roundPrice(value, decimals = 3) {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

function roundSilver(value) {
  return Math.round(value * 1000) / 1000;
}

export function calculateFibonacciLevels(pivots, decimals = 3) {
  if (!pivots || typeof pivots !== "object") {
    return null;
  }

  const swingA = Number(pivots.swingA);
  const swingB = Number(pivots.swingB);
  const hasC =
    pivots.swingC !== null &&
    pivots.swingC !== undefined &&
    pivots.swingC !== "" &&
    Number.isFinite(Number(pivots.swingC));
  const swingC = hasC ? Number(pivots.swingC) : null;

  if (!Number.isFinite(swingA) || !Number.isFinite(swingB) || swingA <= 0 || swingB <= 0) {
    return null;
  }

  const range = Math.abs(swingB - swingA);
  if (range < 0.00001) {
    return null;
  }

  const direction = swingB > swingA ? "up" : "down";

  const retracements = RETRACEMENT_RATIOS.map((ratio) => {
    const price = direction === "up" ? swingB - range * ratio : swingB + range * ratio;
    return {
      ratio,
      label: `${(ratio * 100).toFixed(1)}%`,
      price: roundPrice(Math.max(0, price), decimals),
      highlight: ratio === 0.618 || ratio === 0.786,
    };
  });

  // Trend-basierte Extensions ab Swing C (falls vorhanden), sonst ab Swing A
  const extensionBase = swingC !== null && swingC > 0 ? swingC : swingA;
  const extensions = EXTENSION_RATIOS.map((ratio) => {
    const price =
      direction === "up" ? extensionBase + range * ratio : extensionBase - range * ratio;
    return {
      ratio,
      label: `${(ratio * 100).toFixed(1)}%`,
      price: roundPrice(Math.max(0, price), decimals),
      highlight: ratio === 1.0 || ratio === 1.618,
    };
  });

  return {
    direction,
    swingA: roundPrice(swingA, decimals),
    swingB: roundPrice(swingB, decimals),
    swingC: swingC !== null ? roundPrice(swingC, decimals) : null,
    range: roundPrice(range, decimals),
    extensionBase: roundPrice(extensionBase, decimals),
    pivotDescription:
      typeof pivots.pivotDescription === "string" ? pivots.pivotDescription.trim() : "",
    retracements,
    extensions,
  };
}

// ---------------------------------------------------------------------------
// Dynamische Gemini Modell-Erkennung, Sortierung & Multi-Modell-Failover
// ---------------------------------------------------------------------------

const MODEL_INCLUDE_RE = /^gemini-(\d+(?:\.\d+)?)-(flash|pro)(.*)$/i;
const MODEL_EXCLUDE_RE = /(omni|live|tts|image|audio|embedding|exp|customtools)/i;

export function parseAndSortGeminiModels(rawModels, lastWorkingModel = null, tier = "fast") {
  const candidates = [];

  for (const m of rawModels || []) {
    if (!m) continue;
    const rawName = typeof m === "string" ? m : m.name;
    if (typeof rawName !== "string") continue;

    if (typeof m !== "string") {
      const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
      if (!methods.includes("generateContent")) continue;
    }

    const shortName = rawName.replace(/^models\//, "").trim();
    if (MODEL_EXCLUDE_RE.test(shortName)) continue;

    const match = shortName.match(MODEL_INCLUDE_RE);
    if (!match) continue;

    const version = parseFloat(match[1]);
    const family = match[2].toLowerCase(); // "flash" | "pro"
    const suffix = (match[3] || "").toLowerCase();
    const isLite = suffix.includes("lite");
    const isPreview = suffix.includes("preview");

    candidates.push({
      name: shortName,
      version,
      family,
      isLite,
      isPreview,
    });
  }

  const familyRank = (item) => {
    if (tier === "deep") {
      // Tief / Pro: Pro-Modelle zuerst, dann Standard-Flash, erst zuletzt Flash-Lite
      if (item.family === "pro") return 0;
      if (item.family === "flash" && !item.isLite) return 1;
      return 2;
    }
    // Schnell: Standard-Flash (ohne Lite) zuerst, dann Pro, erst zuletzt Flash-Lite als Failover
    if (item.family === "flash" && !item.isLite) return 0;
    if (item.family === "pro") return 1;
    return 2;
  };

  candidates.sort((a, b) => {
    // 1. Modellklasse gemäß Tier (Standard-Flash bzw. Pro vor Flash-Lite)
    const rankDiff = familyRank(a) - familyRank(b);
    if (rankDiff !== 0) return rankDiff;
    // 2. Höhere numerische Version zuerst
    if (b.version !== a.version) return b.version - a.version;
    // 3. Stabile Releases vor Preview
    if (a.isPreview !== b.isPreview) return a.isPreview ? 1 : -1;
    // 4. Kürzerer kanonischer Name (z. B. gemini-2.5-flash vor datierten Snapshots)
    return a.name.length - b.name.length;
  });

  const ordered = [...new Set(candidates.map((c) => c.name))];

  // Niemals ein Flash-Lite-Modell als primäres Cache-Modell vor stärkere Modelle ziehen!
  const validLast =
    lastWorkingModel &&
    ordered.includes(lastWorkingModel) &&
    !/lite/i.test(lastWorkingModel) &&
    (tier !== "deep" || /-pro\b/i.test(lastWorkingModel));

  if (validLast) {
    return [lastWorkingModel, ...ordered.filter((n) => n !== lastWorkingModel)];
  }
  return ordered;
}

function getThinkingConfigForModel(modelName, aiDepth = "fast") {
  const match = modelName.match(/^gemini-(\d+(?:\.\d+)?)-/i);
  if (!match) return null;
  const major = parseFloat(match[1]);
  const isPro = /-pro\b/i.test(modelName);
  if (aiDepth === "deep") {
    if (major >= 3) return { thinkingLevel: isPro ? "medium" : "low" };
    if (major >= 2.5) return { thinkingBudget: isPro ? 2048 : 1024 };
    return null;
  }
  if (major >= 3) {
    return { thinkingLevel: "minimal" };
  }
  if (major >= 2.5) {
    return { thinkingBudget: 0 };
  }
  return null;
}

async function discoverGeminiModels(env, tier = "fast") {
  const now = Date.now();
  const safeTier = tier === "deep" ? "deep" : "fast";
  const lastKey = safeTier === "deep" ? LAST_MODEL_KEY_DEEP : LAST_MODEL_KEY_FAST;

  if (!memoryLastWorkingModel[safeTier] && env.EW_HISTORY) {
    try {
      memoryLastWorkingModel[safeTier] = await env.EW_HISTORY.get(lastKey);
    } catch {
      // ignore cache read error
    }
  }

  if (
    memoryModelsCache.rawList.length > 0 &&
    now - memoryModelsCache.fetchedAt < MODELS_CACHE_TTL_MS
  ) {
    return parseAndSortGeminiModels(
      memoryModelsCache.rawList,
      memoryLastWorkingModel[safeTier],
      safeTier
    );
  }

  if (env.EW_HISTORY) {
    try {
      const cached = await env.EW_HISTORY.get(MODELS_CACHE_KEY, "json");
      if (cached && Array.isArray(cached.rawList) && now - cached.fetchedAt < MODELS_CACHE_TTL_MS) {
        memoryModelsCache = cached;
        return parseAndSortGeminiModels(
          cached.rawList,
          memoryLastWorkingModel[safeTier],
          safeTier
        );
      }
    } catch {
      // ignore cache read error
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(
        env.GEMINI_API_KEY
      )}`,
      { signal: controller.signal }
    );
    if (!res.ok) {
      throw new Error(`Model-Discovery HTTP ${res.status}`);
    }
    const data = await res.json();
    const validNames = parseAndSortGeminiModels(data.models, null, "fast");
    if (validNames.length > 0) {
      memoryModelsCache = { fetchedAt: now, rawList: validNames };
      if (env.EW_HISTORY) {
        await env.EW_HISTORY.put(MODELS_CACHE_KEY, JSON.stringify(memoryModelsCache)).catch(
          () => {}
        );
      }
      return parseAndSortGeminiModels(validNames, memoryLastWorkingModel[safeTier], safeTier);
    }
  } catch (err) {
    console.warn("Gemini model discovery failed, using fallback:", err.message);
  } finally {
    clearTimeout(timer);
  }

  // Fallback nur falls Discovery-Endpoint temporär nicht erreichbar ist
  const fallback =
    safeTier === "deep"
      ? ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.5-flash-lite"]
      : ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.5-flash-lite"];
  return prioritizeLastModel(fallback, memoryLastWorkingModel[safeTier]);
}

function prioritizeLastModel(models, lastWorking) {
  if (lastWorking && models.includes(lastWorking)) {
    return [lastWorking, ...models.filter((m) => m !== lastWorking)];
  }
  return models;
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function callGeminiSingleAttempt(modelName, apiKey, contents, includeThinking, options = {}) {
  const generationConfig = {
    temperature: typeof options.temperature === "number" ? options.temperature : 0.2,
  };
  if (options.responseMimeType !== null) {
    generationConfig.responseMimeType = options.responseMimeType || "application/json";
  }

  const aiDepth = options.aiDepth === "deep" ? "deep" : "fast";
  if (includeThinking) {
    const thinkingCfg = getThinkingConfigForModel(modelName, aiDepth);
    if (thinkingCfg) {
      generationConfig.thinkingConfig = thinkingCfg;
    }
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    modelName
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const payload = {
    contents,
    generationConfig,
  };

  if (options.systemInstruction) {
    payload.systemInstruction = {
      parts: [{ text: options.systemInstruction }],
    };
  }

  const timeoutMs = aiDepth === "deep" ? GEMINI_DEEP_TIMEOUT_MS : GEMINI_TIMEOUT_MS;
  return fetchWithTimeout(
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    timeoutMs
  );
}

async function loadModelHealth(env) {
  if (memoryModelHealth) return memoryModelHealth;
  if (env?.EW_HISTORY) {
    try {
      const stored = await env.EW_HISTORY.get(MODEL_HEALTH_KEY, "json");
      if (stored && typeof stored === "object") {
        memoryModelHealth = stored;
        return memoryModelHealth;
      }
    } catch {
      // ignore
    }
  }
  memoryModelHealth = {};
  return memoryModelHealth;
}

async function saveModelHealth(env, health) {
  memoryModelHealth = health;
  if (env?.EW_HISTORY) {
    await env.EW_HISTORY.put(MODEL_HEALTH_KEY, JSON.stringify(health)).catch(() => {});
  }
}

function recordModelHealthFailure(health, modelName, status) {
  const prev = health[modelName] || { fails: 0, okCount: 0 };
  const fails = (prev.fails || 0) + 1;
  const now = Date.now();
  let cooldown = OVERLOAD_COOLDOWN_MS;
  if (status === 404) {
    cooldown = DEAD_MODEL_COOLDOWN_MS;
  } else if (status === 429) {
    cooldown = Math.min(60 * 60 * 1000, QUOTA_COOLDOWN_MS * Math.min(4, fails));
  }
  health[modelName] = {
    ...prev,
    fails,
    lastStatus: status,
    blockedUntil: now + cooldown,
    updatedAt: now,
  };
}

function recordModelHealthSuccess(health, modelName, durationMs) {
  const prev = health[modelName] || { fails: 0, okCount: 0, avgMs: durationMs };
  const okCount = (prev.okCount || 0) + 1;
  const avgMs = prev.avgMs ? Math.round(prev.avgMs * 0.7 + durationMs * 0.3) : durationMs;
  health[modelName] = {
    fails: 0,
    okCount,
    avgMs,
    lastStatus: 200,
    blockedUntil: 0,
    updatedAt: Date.now(),
  };
}

async function callGeminiWithFailover(env, contents, options = {}) {
  const aiDepth = options.aiDepth === "deep" ? "deep" : "fast";
  const lastKey = aiDepth === "deep" ? LAST_MODEL_KEY_DEEP : LAST_MODEL_KEY_FAST;
  const allModels = await discoverGeminiModels(env, aiDepth);
  const health = await loadModelHealth(env);
  const nowMs = Date.now();
  const activeModels = allModels.filter((m) => {
    const h = health[m];
    return !h || !h.blockedUntil || h.blockedUntil <= nowMs;
  });
  const cooledDownModels = allModels.filter((m) => {
    const h = health[m];
    return h && h.blockedUntil && h.blockedUntil > nowMs && h.lastStatus !== 404;
  });
  // Erst aktive Modelle, dann im Notfall abgekühlte Nicht-404-Modelle versuchen
  const models = [...activeModels, ...cooledDownModels];
  const errors = [];
  const attempts = [];
  let healthDirty = false;

  for (const modelName of models) {
    const t0 = Date.now();
    const thinkingCfg = getThinkingConfigForModel(modelName, aiDepth);
    try {
      let usedThinking = Boolean(thinkingCfg);
      let res = await callGeminiSingleAttempt(modelName, env.GEMINI_API_KEY, contents, true, options);

      let errBodyCached = null;
      // Bei HTTP 400 nur dann ohne thinkingConfig wiederholen, wenn es kein Standort-/Precondition-Block ist
      if (res.status === 400 && thinkingCfg) {
        errBodyCached = await res.text().catch(() => "");
        const isLocationBlocked = /location is not supported|FAILED_PRECONDITION/i.test(errBodyCached);
        if (!isLocationBlocked) {
          attempts.push({
            model: modelName,
            thinkingConfig: thinkingCfg,
            status: 400,
            durationMs: Date.now() - t0,
            ok: false,
            note: "Retry ohne thinkingConfig",
          });
          usedThinking = false;
          errBodyCached = null;
          res = await callGeminiSingleAttempt(modelName, env.GEMINI_API_KEY, contents, false, options);
        }
      }

      if (res.ok) {
        const payload = await res.json();
        const text =
          payload?.candidates?.[0]?.content?.parts
            ?.map((p) => p.text || "")
            .join("")
            .trim() || "";

        if (!text) {
          const msg = "Leere Antwort von Gemini";
          errors.push(`${modelName}: ${msg}`);
          attempts.push({
            model: modelName,
            thinkingConfig: usedThinking ? thinkingCfg : null,
            status: res.status,
            durationMs: Date.now() - t0,
            ok: false,
            error: msg,
          });
          continue;
        }

        const durMs = Date.now() - t0;
        attempts.push({
          model: modelName,
          thinkingConfig: usedThinking ? thinkingCfg : null,
          status: res.status,
          durationMs: durMs,
          ok: true,
        });

        const hadFailure = (health[modelName]?.fails || 0) > 0 || (health[modelName]?.blockedUntil || 0) > 0;
        recordModelHealthSuccess(health, modelName, durMs);
        if (hadFailure || healthDirty) {
          await saveModelHealth(env, health);
        }

        // Letztes funktionierendes Modell pro Tier cachen – niemals Flash-Lite als Primär-Cache festnageln
        const isLiteModel = /lite/i.test(modelName);
        const shouldCacheModel =
          !isLiteModel && (aiDepth !== "deep" || /-pro\b/i.test(modelName));
        if (shouldCacheModel && memoryLastWorkingModel[aiDepth] !== modelName) {
          memoryLastWorkingModel[aiDepth] = modelName;
          if (env.EW_HISTORY) {
            await env.EW_HISTORY.put(lastKey, modelName).catch(() => {});
          }
        }

        const failoverNote =
          errors.length > 0
            ? `Fallback auf ${modelName} (zuvor: ${errors.slice(0, 2).join(" | ")})`
            : null;

        return {
          modelUsed: modelName,
          rawText: text,
          failoverNote,
          trace: {
            aiDepth,
            discoveredModels: models,
            cachedLastModel: memoryLastWorkingModel[aiDepth],
            attempts,
          },
        };
      }

      const errBody = errBodyCached !== null ? errBodyCached : await res.text().catch(() => "");
      const shortErr = errBody.slice(0, 180);
      errors.push(`${modelName}: HTTP ${res.status} ${shortErr}`);
      attempts.push({
        model: modelName,
        thinkingConfig: usedThinking ? thinkingCfg : null,
        status: res.status,
        durationMs: Date.now() - t0,
        ok: false,
        error: shortErr,
      });

      // Standort-Block (HTTP 400 FAILED_PRECONDITION) wie 404 für 24h sperren
      if (res.status === 400 && /location is not supported|FAILED_PRECONDITION/i.test(errBody)) {
        recordModelHealthFailure(health, modelName, 404);
        healthDirty = true;
        continue;
      }

      // Failover bei 404 (deprecated), 429 (Rate Limit), 503 (High Demand) oder 5xx -> Health persistieren
      if ([404, 429, 500, 502, 503, 504].includes(res.status)) {
        recordModelHealthFailure(health, modelName, res.status);
        healthDirty = true;
        continue;
      }

      // Bei Auth-Fehlern (401/403) sofort abbrechen
      if (res.status === 401 || res.status === 403) {
        const authErr = new Error(`Gemini API Auth-Fehler (HTTP ${res.status}): Bitte GEMINI_API_KEY prüfen.`);
        authErr.trace = { aiDepth, discoveredModels: models, attempts };
        throw authErr;
      }
    } catch (err) {
      if (err.name === "AbortError") {
        const timeoutSec = Math.round(
          (aiDepth === "deep" ? GEMINI_DEEP_TIMEOUT_MS : GEMINI_TIMEOUT_MS) / 1000
        );
        errors.push(`${modelName}: Timeout nach ${timeoutSec}s`);
        attempts.push({
          model: modelName,
          thinkingConfig: thinkingCfg,
          status: "TIMEOUT",
          durationMs: Date.now() - t0,
          ok: false,
          error: `Timeout nach ${timeoutSec}s`,
        });
        recordModelHealthFailure(health, modelName, "TIMEOUT");
        healthDirty = true;
        continue;
      }
      if (err.message.includes("Auth-Fehler")) {
        throw err;
      }
      errors.push(`${modelName}: ${err.message}`);
      attempts.push({
        model: modelName,
        thinkingConfig: thinkingCfg,
        status: "ERR",
        durationMs: Date.now() - t0,
        ok: false,
        error: err.message,
      });
    }
  }

  if (healthDirty) {
    await saveModelHealth(env, health);
  }
  const finalErr = new Error(`Alle Gemini-Modelle fehlgeschlagen: ${errors.join(" | ")}`);
  finalErr.trace = { aiDepth, discoveredModels: models, attempts };
  throw finalErr;
}

// ---------------------------------------------------------------------------
// Prompt & Response-Normalisierung für Multi-Asset Elliott-Wellen
// ---------------------------------------------------------------------------

function buildElliottWavePrompt(previousContext, note, imageMetas, symbol = "XAGUSD") {
  const sym = sanitizeSymbol(symbol);
  const contextBlock = previousContext
    ? `\nBISHERIGER ${sym}-KONTEXT (aus vorheriger Analyse – bitte konsistent fortführen oder begründet invalidieren, falls der neue Chart eine Schlüsselmarke gebrochen hat):\n${
        typeof previousContext === "string"
          ? previousContext
          : JSON.stringify(previousContext, null, 2)
      }\n`
    : "\nKein vorheriger Kontext übergeben – erstelle eine frische Erstzählung.\n";

  const noteBlock = note ? `\nNOTIZ DES TRADERS:\n${note}\n` : "";
  const imagesBlock =
    Array.isArray(imageMetas) && imageMetas.length > 0
      ? `\nÜBERGEBENE CHART-BILDER (in genau dieser Reihenfolge):\n${imageMetas
          .map(
            (m, i) =>
              `- Bild ${i + 1}: Timeframe="${m.timeframe || m.label}" · Titel="${m.title || m.label}"`
          )
          .join("\n")}\n`
      : "";

  return `Du bist ein hochspezialisierter technischer Analyst für **${sym}** nach der **Elliott-Wellen-Theorie** (Impulse 1-2-3-4-5, Diagonalen, Korrekturen ABC / WXY / Triangle) und Fibonacci-Strukturen.

AUFGABE:
Analysiere ausschließlich den Kurs von **${sym}** anhand der beigefügten Chart-Bilder. Falls im Chart ein anderes Asset als ${sym} erkennbar ist, weise im Feld "summary" deutlich darauf hin.
Liefere exakt die **Top-3 Elliott-Wellen-Zählungen** (Rank 1 = Primärszenario, Rank 2 = Hauptalternative, Rank 3 = Sekundäralternative) mit realistischen Wahrscheinlichkeiten (Summe = 100%).

MULTI-TIMEFRAME & CROC 3.0 LOCHSTREIFEN / INDIKATOR-SYNTHESE:
- Wenn mehrere Zeitebenen (z. B. **1h** und **15m**) übergeben werden, führe zwingend eine **Top-Down-Synthese** durch: Nutze das höhere Timeframe (z. B. 1h) für übergeordnete Struktur, Haupttrend und maßgebliche Swing-Pivots, und das niedrigere Timeframe (z. B. 15m) für Sub-Wellen, präzises Einstiegs-/Trigger-Timing und enge Invalidierungsmarken.
- Berücksichtige alle sichtbaren **Indikator- und Croc 3.0 Lochstreifen-Signale** (Farbwechsel/Trendstreifen, Lochstreifen-Bänder, Momentum-/Filterzustände, Divergenzen, dynamische Support-/Resistanz-Zonen) explizit in der Wahrscheinlichkeitsbewertung der Top-3-Zählungen, in der Begründung ("reasoning") sowie bei der Einordnung der Fibonacci-Schlüsselzonen.

WICHTIG FÜR FIBONACCI-BERECHNUNG:
Lies für jede der 3 Zählungen die exakten Preis-Pivots (${sym}-Kurse aus der Preisachse des Charts) als reine Zahlen ab:
- "swingA": Startpunkt des relevanten Impuls-/Bezugs-Swings (z. B. Start Welle 1 oder A)
- "swingB": Endpunkt dieses Bezugs-Swings (z. B. Ende Welle 1 oder A)
- "swingC": Optionaler Endpunkt der nachfolgenden Korrektur (z. B. Ende Welle 2 oder B) für Extensions, sonst null.
Unser Server berechnet daraus deterministisch alle Fibonacci-Retracements und -Extensions.
${contextBlock}${noteBlock}${imagesBlock}
ANTWORTE AUSSCHLIESSLICH MIT VALIDEM JSON (keine Markdown-Fences, kein Fließtext außerhalb des JSON) nach exakt diesem Schema:
{
  "symbol": "${sym}",
  "detectedPrice": 31.45,
  "detectedTimeframes": ["15m", "1h"],
  "marketBias": "bullish" | "bearish" | "neutral",
  "summary": "Prägnante deutsche Gesamteinschätzung (2-4 Sätze) zur aktuellen ${sym}-Wellenlage inkl. Multi-Timeframe-Abgleich.",
  "indicatorSignals": {
    "crocSummary": "Kurze deutsche Auswertung der sichtbaren Croc 3.0 Lochstreifen- & Indikatorsignale über die übergebenen Zeitebenen (z. B. 15m vs. 1h).",
    "timeframeAlignment": "z. B. 1h bullish + 15m Pullback in Croc-Unterstützung (konfluent)",
    "fiboConfluence": "Konkrete Konfluenz zwischen sichtbaren Indikator-/Lochstreifen-Zonen und den Fibonacci-Retracements/-Extensions."
  },
  "counts": [
    {
      "rank": 1,
      "probability": 55,
      "bias": "bullish" | "bearish" | "neutral",
      "wavePhase": "z. B. Welle (iii) von 3 im Aufwärtsimpuls",
      "degree": "z. B. Minor / Intermediate",
      "reasoning": "Konkrete technische Begründung auf Deutsch (Wellenregeln, Überlappungen, Struktur, 15m/1h-Abgleich und Croc 3.0 Lochstreifen-Signale).",
      "invalidation": 29.85,
      "invalidationReason": "Kurze Begründung der Invalidierungsmarke.",
      "targets": [
        { "label": "Ziel 1 (Welle iii)", "price": 32.90 },
        { "label": "Ziel 2 (Welle v)", "price": 34.20 }
      ],
      "pivots": {
        "swingA": 28.40,
        "swingB": 31.80,
        "swingC": 30.10,
        "pivotDescription": "A = Tief Welle 1 (28.40), B = Hoch Welle 1 (31.80), C = Tief Welle 2 (30.10)"
      }
    }
  ],
  "contextUpdate": "Kompakter deutscher Übergabe-Kontext (3-5 Zeilen) für die nächste ${sym}-Analyse inkl. Primärzählung, aktuellem Kurs, Schlüssel-Pivots, Croc-Status und Invalidierung."
}`;
}

function repairJsonString(str) {
  let out = "";
  let inString = false;
  let escaped = false;
  const len = str.length;

  for (let i = 0; i < len; i++) {
    const ch = str[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === "\\") {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else if (ch === "\n") {
        out += "\\n";
      } else if (ch === "\r") {
        out += "\\r";
      } else if (ch === "\t") {
        out += "\\t";
      } else {
        out += ch;
      }
      continue;
    }

    if (ch === '"') {
      out += ch;
      inString = true;
      continue;
    }
    // JS-Kommentare außerhalb von Strings entfernen
    if (ch === "/" && str[i + 1] === "/") {
      while (i < len && str[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    if (ch === "/" && str[i + 1] === "*") {
      i += 2;
      while (i < len && !(str[i] === "*" && str[i + 1] === "/")) i++;
      i++;
      continue;
    }
    // Trailing Comma vor } oder ] entfernen
    if (ch === ",") {
      let j = i + 1;
      while (j < len && /\s/.test(str[j])) j++;
      if (str[j] === "}" || str[j] === "]") {
        continue;
      }
    }
    out += ch;
  }
  return out;
}

export function extractJsonObject(rawText) {
  const cleaned = String(rawText || "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    const candidate = start !== -1 && end > start ? cleaned.slice(start, end + 1) : cleaned;
    try {
      return JSON.parse(candidate);
    } catch {
      try {
        return JSON.parse(repairJsonString(candidate));
      } catch (err) {
        throw new Error(`Gemini-Antwort enthielt kein gültiges JSON (${err.message}).`);
      }
    }
  }
}

export function normalizeAnalysis(raw, symbolOverride = null) {
  const symbol = sanitizeSymbol(symbolOverride || raw?.symbol || "XAGUSD");
  const detectedPriceNum = Number(raw?.detectedPrice);
  const decimals = getDecimalsForSymbol(
    symbol,
    Number.isFinite(detectedPriceNum) && detectedPriceNum > 0 ? detectedPriceNum : null
  );

  const biasSet = new Set(["bullish", "bearish", "neutral"]);
  const normalizeBias = (b) => {
    const v = String(b || "neutral").toLowerCase();
    return biasSet.has(v) ? v : "neutral";
  };

  const rawCounts = Array.isArray(raw.counts) ? raw.counts.slice(0, 3) : [];
  if (rawCounts.length === 0) {
    throw new Error("Keine Elliott-Wellen-Zählungen in der Antwort enthalten.");
  }

  let counts = rawCounts.map((c, idx) => {
    const prob = Number.isFinite(Number(c.probability)) ? Math.max(1, Math.round(Number(c.probability))) : 33;
    const inv = Number(c.invalidation);
    const targets = Array.isArray(c.targets)
      ? c.targets
          .map((t) => ({
            label: String(t?.label || "Ziel").trim(),
            price: Number.isFinite(Number(t?.price)) ? roundPrice(Number(t.price), decimals) : null,
          }))
          .filter((t) => t.price !== null && t.price > 0)
      : [];

    const fibonacci = calculateFibonacciLevels(c.pivots, decimals);
    const wavePoints = Array.isArray(c.wavePoints)
      ? c.wavePoints
          .map((wp) => {
            const label = String(wp?.label || "").trim().slice(0, 12);
            const price = Number(wp?.price);
            const rawTime = String(wp?.time || "").trim();
            const parsedMs = rawTime ? Date.parse(rawTime.includes("T") ? rawTime : rawTime.replace(" ", "T") + "Z") : NaN;
            const ts = Number.isFinite(parsedMs) ? Math.floor(parsedMs / 1000) : null;
            const rawType = String(wp?.type || wp?.pos || "").toLowerCase();
            const type = rawType === "high" || rawType === "top" || rawType === "above" ? "high" : "low";
            if (!label || !Number.isFinite(price) || price <= 0) return null;
            return { label, time: rawTime, ts, price: roundPrice(price, decimals), type };
          })
          .filter(Boolean)
          .slice(0, 8)
      : [];

    return {
      rank: idx + 1,
      probability: prob,
      bias: normalizeBias(c.bias),
      wavePhase: String(c.wavePhase || `Szenario ${idx + 1}`).trim(),
      degree: String(c.degree || "Unbekannt").trim(),
      reasoning: String(c.reasoning || "").trim(),
      invalidation: Number.isFinite(inv) && inv > 0 ? roundPrice(inv, decimals) : null,
      invalidationReason: String(c.invalidationReason || "").trim(),
      targets,
      pivots: c.pivots || null,
      fibonacci,
      wavePoints,
    };
  });

  // Wahrscheinlichkeiten sauber auf 100 % normalisieren
  const totalProb = counts.reduce((sum, c) => sum + c.probability, 0);
  if (totalProb > 0 && totalProb !== 100) {
    let running = 0;
    counts = counts.map((c, idx) => {
      if (idx === counts.length - 1) {
        return { ...c, probability: Math.max(1, 100 - running) };
      }
      const scaled = Math.max(1, Math.round((c.probability / totalProb) * 100));
      running += scaled;
      return { ...c, probability: scaled };
    });
  }

  const detectedTimeframes = Array.isArray(raw.detectedTimeframes)
    ? raw.detectedTimeframes.map((tf) => String(tf).trim()).filter(Boolean)
    : [];

  let indicatorSignals = null;
  if (raw.indicatorSignals && typeof raw.indicatorSignals === "object") {
    const crocSummary = String(raw.indicatorSignals.crocSummary || "").trim();
    const timeframeAlignment = String(raw.indicatorSignals.timeframeAlignment || "").trim();
    const fiboConfluence = String(raw.indicatorSignals.fiboConfluence || "").trim();
    if (crocSummary || timeframeAlignment || fiboConfluence) {
      indicatorSignals = { crocSummary, timeframeAlignment, fiboConfluence };
    }
  }

  return {
    symbol,
    decimals,
    detectedPrice:
      Number.isFinite(detectedPriceNum) && detectedPriceNum > 0
        ? roundPrice(detectedPriceNum, decimals)
        : null,
    detectedTimeframes,
    marketBias: normalizeBias(raw.marketBias || counts[0]?.bias),
    summary: String(raw.summary || "").trim(),
    indicatorSignals,
    counts,
    contextUpdate: String(raw.contextUpdate || raw.summary || "").trim(),
  };
}

// ---------------------------------------------------------------------------
// Image Input Sanitization
// ---------------------------------------------------------------------------

const MAX_THUMBNAIL_CHARS = 260_000; // ~190 KB scharfes Popup-Bild für KV-Sync (auch für Hochkant-Dual-Charts)

export function parseIncomingImages(rawImages) {
  if (!Array.isArray(rawImages) || rawImages.length === 0) {
    throw new Error("Mindestens 1 Chart-Bild im Feld 'images' erforderlich.");
  }
  if (rawImages.length > MAX_IMAGES_PER_REQUEST) {
    throw new Error(`Maximal ${MAX_IMAGES_PER_REQUEST} Bilder pro Analyse erlaubt.`);
  }

  const allowedMime = new Set(["image/png", "image/jpeg", "image/jpg", "image/webp"]);

  return rawImages.map((item, idx) => {
    let mimeType = typeof item?.mimeType === "string" ? item.mimeType.toLowerCase().trim() : "";
    let data = typeof item === "string" ? item : String(item?.data || "");
    const rawTimeframe =
      typeof item?.timeframe === "string" ? item.timeframe.trim().slice(0, 24) : "";
    const rawLabel = typeof item?.label === "string" ? item.label.trim().slice(0, 64) : "";
    const rawTitle = typeof item?.title === "string" ? item.title.trim().slice(0, 120) : "";

    const timeframe = rawTimeframe || rawLabel || `Chart ${idx + 1}`;
    const label = rawLabel || timeframe;
    const title = rawTitle || (rawTimeframe && rawLabel && rawLabel !== rawTimeframe ? `${rawTimeframe} · ${rawLabel}` : label);

    const dataUrlMatch = data.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s);
    if (dataUrlMatch) {
      mimeType = dataUrlMatch[1].toLowerCase();
      data = dataUrlMatch[2];
    }

    data = data.replace(/\s+/g, "");
    if (!data || data.length < 100) {
      throw new Error(`Bild #${idx + 1} ist leer oder ungültig.`);
    }
    if (data.length > MAX_BASE64_BYTES_PER_IMAGE * 1.4) {
      throw new Error(`Bild #${idx + 1} überschreitet die maximale Größe (6 MB).`);
    }

    if (!mimeType) mimeType = "image/jpeg";
    if (mimeType === "image/jpg") mimeType = "image/jpeg";
    if (!allowedMime.has(mimeType)) {
      throw new Error(`Nicht unterstütztes Bildformat bei Bild #${idx + 1}: ${mimeType}`);
    }

    // Optionales kompaktes Thumbnail für KV-Vorschau validieren
    let thumbnail = null;
    if (typeof item?.thumbnail === "string") {
      const cleanedThumb = item.thumbnail.trim();
      if (
        cleanedThumb.length > 50 &&
        cleanedThumb.length <= MAX_THUMBNAIL_CHARS &&
        /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(cleanedThumb)
      ) {
        thumbnail = cleanedThumb;
      }
    }

    return { mimeType, data, timeframe, title, label, thumbnail };
  });
}

// ---------------------------------------------------------------------------
// KV History Helpers
// ---------------------------------------------------------------------------

async function loadHistory(env) {
  if (!env.EW_HISTORY) return [];
  const data = await env.EW_HISTORY.get(HISTORY_KEY, "json");
  return Array.isArray(data) ? data : [];
}

async function saveHistory(env, items) {
  if (!env.EW_HISTORY) {
    throw new Error("KV-Namespace EW_HISTORY ist nicht gebunden.");
  }
  const trimmed = items.slice(0, MAX_HISTORY_ITEMS);
  await env.EW_HISTORY.put(HISTORY_KEY, JSON.stringify(trimmed));
  return trimmed;
}

function generateEntryId() {
  const rand = crypto.randomUUID().split("-")[0];
  return `xag-${Date.now()}-${rand}`;
}

// ---------------------------------------------------------------------------
// Route Handlers
// ---------------------------------------------------------------------------

async function handleAnalyze(request, env) {
  if (!env.GEMINI_API_KEY) {
    return jsonResponse(
      { ok: false, error: "Server-Konfigurationsfehler: Secret GEMINI_API_KEY ist nicht gesetzt." },
      500,
      request,
      env
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: "Ungültiger JSON-Body." }, 400, request, env);
  }

  let images;
  try {
    images = parseIncomingImages(body?.images);
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message }, 400, request, env);
  }

  const symbol = sanitizeSymbol(body?.symbol || "XAGUSD");
  const previousContext = body?.previousContext || null;
  const note = typeof body?.note === "string" ? body.note.trim().slice(0, 1000) : "";
  const source = typeof body?.source === "string" ? body.source.trim().slice(0, 40) : "pwa";
  const aiDepth = body?.aiDepth === "deep" ? "deep" : "fast";
  const includeDebug = body?.debug === true;

  const promptText = buildElliottWavePrompt(previousContext, note, images, symbol);

  const parts = [{ text: promptText }];
  for (const img of images) {
    parts.push({
      inlineData: {
        mimeType: img.mimeType,
        data: img.data,
      },
    });
  }

  try {
    const tStart = Date.now();
    const { modelUsed, rawText, failoverNote, trace } = await callGeminiWithFailover(
      env,
      [{ role: "user", parts }],
      { aiDepth }
    );
    const durationMs = Date.now() - tStart;

    const parsedJson = extractJsonObject(rawText);
    const analysis = normalizeAnalysis(parsedJson, symbol);

    // Falls Gemini keine Timeframes liefert, aus den übergebenen Chart-Metadaten ergänzen
    if (analysis.detectedTimeframes.length === 0) {
      const uniqueTfs = [...new Set(images.map((i) => i.timeframe).filter(Boolean))];
      analysis.detectedTimeframes = uniqueTfs;
    }

    const entry = {
      id: generateEntryId(),
      createdAt: new Date().toISOString(),
      symbol,
      source,
      modelUsed,
      aiDepth,
      durationMs,
      failoverNote: failoverNote || null,
      imageCount: images.length,
      imageLabels: images.map((i) => i.label),
      images: images.map(({ timeframe, title, label, thumbnail }) => ({
        timeframe,
        title,
        label,
        thumbnail: thumbnail || null,
      })),
      note,
      usedPreviousContext: Boolean(previousContext),
      analysis,
    };

    const existing = await loadHistory(env);
    await saveHistory(env, [entry, ...existing]);

    return jsonResponse(
      { ok: true, entry, ...(includeDebug ? { debug: trace } : {}) },
      200,
      request,
      env
    );
  } catch (err) {
    console.error("Analyze error:", err);
    return jsonResponse(
      {
        ok: false,
        error: err.message || "Analyse fehlgeschlagen.",
        ...(includeDebug && err.trace ? { debug: err.trace } : {}),
      },
      502,
      request,
      env
    );
  }
}

async function handleGetHistory(request, env) {
  try {
    const items = await loadHistory(env);
    return jsonResponse({ ok: true, count: items.length, items }, 200, request, env);
  } catch (err) {
    return jsonResponse(
      { ok: false, error: err.message || "Verlauf konnte nicht geladen werden." },
      500,
      request,
      env
    );
  }
}

async function handleDeleteHistory(request, env, id) {
  if (!id) {
    return jsonResponse({ ok: false, error: "Fehlende Eintrags-ID." }, 400, request, env);
  }

  try {
    const items = await loadHistory(env);
    const next = items.filter((item) => item.id !== id);
    if (next.length === items.length) {
      return jsonResponse({ ok: false, error: "Eintrag nicht gefunden." }, 404, request, env);
    }
    await saveHistory(env, next);
    return jsonResponse(
      { ok: true, deletedId: id, remaining: next.length },
      200,
      request,
      env
    );
  } catch (err) {
    return jsonResponse(
      { ok: false, error: err.message || "Löschen fehlgeschlagen." },
      500,
      request,
      env
    );
  }
}

async function handleClearHistory(request, env) {
  const url = new URL(request.url);
  const rawSymbol = url.searchParams.get("symbol");
  const targetSymbol = rawSymbol ? sanitizeSymbol(rawSymbol) : null;

  try {
    const items = await loadHistory(env);
    const next = targetSymbol
      ? items.filter((item) => sanitizeSymbol(item.symbol || "XAGUSD") !== targetSymbol)
      : [];
    const deletedCount = items.length - next.length;
    await saveHistory(env, next);
    return jsonResponse(
      {
        ok: true,
        scope: targetSymbol || "all",
        deletedCount,
        remaining: next.length,
      },
      200,
      request,
      env
    );
  } catch (err) {
    return jsonResponse(
      { ok: false, error: err.message || "Verlauf konnte nicht geleert werden." },
      500,
      request,
      env
    );
  }
}

async function handleChat(request, env) {
  if (!env.GEMINI_API_KEY) {
    return jsonResponse(
      { ok: false, error: "Server-Konfigurationsfehler: Secret GEMINI_API_KEY ist nicht gesetzt." },
      500,
      request,
      env
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: "Ungültiger JSON-Body." }, 400, request, env);
  }

  const message = typeof body?.message === "string" ? body.message.trim().slice(0, 4000) : "";
  if (!message) {
    return jsonResponse({ ok: false, error: "Bitte eine Frage im Feld 'message' übergeben." }, 400, request, env);
  }

  const includeContext = body?.includeContext !== false;
  const symbol = sanitizeSymbol(
    body?.symbol || body?.activeAnalysis?.symbol || body?.activeAnalysis?.analysis?.symbol || "XAGUSD"
  );
  const decimals = getDecimalsForSymbol(symbol);
  let contextSection = `Kein spezifischer Chart-Kontext angehängt – beantworte die Frage allgemein fundiert mit Fokus auf **${symbol}**, Elliott-Wellen, Fibonacci & Risikomanagement.`;

  if (includeContext) {
    let activeEntry = body?.activeAnalysis || null;
    let recentItems = [];

    try {
      const kvItems = await loadHistory(env);
      const symbolItems = kvItems.filter((it) => sanitizeSymbol(it.symbol || "XAGUSD") === symbol);
      if (!activeEntry && symbolItems.length > 0) {
        activeEntry = symbolItems[0];
      }
      recentItems = symbolItems.slice(0, 5).map((it) => ({
        id: it.id,
        symbol: sanitizeSymbol(it.symbol || "XAGUSD"),
        createdAt: it.createdAt,
        source: it.source,
        detectedPrice: it.analysis?.detectedPrice ?? null,
        marketBias: it.analysis?.marketBias ?? null,
        timeframes: it.analysis?.detectedTimeframes ?? [],
        primaryWave: it.analysis?.counts?.[0]?.wavePhase ?? "",
        primaryProb: it.analysis?.counts?.[0]?.probability ?? null,
        primaryInvalidation: it.analysis?.counts?.[0]?.invalidation ?? null,
        contextUpdate: it.analysis?.contextUpdate ?? "",
      }));
    } catch {
      // KV-Fehler blockiert Chat nicht
    }

    const sanitizedActive = activeEntry
      ? {
          symbol: sanitizeSymbol(activeEntry.symbol || symbol),
          createdAt: activeEntry.createdAt,
          source: activeEntry.source,
          note: activeEntry.note,
          analysis: activeEntry.analysis || activeEntry,
        }
      : null;

    if (sanitizedActive || recentItems.length > 0) {
      contextSection = `AKTIVE ${symbol}-ANALYSE:\n${JSON.stringify(
        sanitizedActive,
        null,
        2
      )}\n\nLETZTE ${symbol}-VERLAUFSEINTRÄGE (max. 5):\n${JSON.stringify(recentItems, null, 2)}`;
    }
  }

  const mtContext = body?.includeMt5 === false ? "" : await formatMtContextForSymbol(env, symbol);
  const systemInstruction = `Du bist der zentrale KI-Trading-Co-Pilot der App „EW & Fibo Pilot“ für **${symbol}**.
Du antwortest präzise, strukturiert und praxisnah auf **Deutsch** (kompakte Absätze, klare Bulletpoints, exakte ${symbol}-Kurse mit ${decimals} Nachkommastellen).
Du kannst sowohl Rückfragen zur aktuellen/letzten ${symbol}-Analyse (Top-3 Elliott-Wellen-Zählungen, deterministische Fibonacci-Level, Invalidierungen, Multi-Timeframe-Konfluenz, Croc 3.0 Lochstreifen) beantworten als auch darüber hinausgehende Fragen zu ${symbol}, Elliott-Wellen-Regeln, Fibonacci-Strategien, Trade-Management, CRV/Stop-Loss-Szenarien und Makro-Einflüssen.
Erfinde keine falschen Live-Kurse außerhalb des Kontexts; weise kurz darauf hin, wenn ein aktueller Chart-Snapshot hilfreich wäre.

${contextSection}${mtContext}`;

  const rawHistory = Array.isArray(body?.history) ? body.history.slice(-14) : [];
  const contents = [];
  for (const turn of rawHistory) {
    const role = turn?.role === "model" ? "model" : "user";
    const text = typeof turn?.text === "string" ? turn.text.trim().slice(0, 3000) : "";
    if (text) {
      contents.push({ role, parts: [{ text }] });
    }
  }
  contents.push({ role: "user", parts: [{ text: message }] });

  try {
    const { modelUsed, rawText } = await callGeminiWithFailover(env, contents, {
      responseMimeType: null,
      temperature: 0.35,
      systemInstruction,
    });

    return jsonResponse(
      {
        ok: true,
        reply: rawText,
        modelUsed,
        usedContext: includeContext,
        timestamp: new Date().toISOString(),
      },
      200,
      request,
      env
    );
  } catch (err) {
    console.error("Chat error:", err);
    return jsonResponse(
      { ok: false, error: err.message || "Chat-Antwort fehlgeschlagen." },
      502,
      request,
      env
    );
  }
}

// ---------------------------------------------------------------------------
// Live-OHLC (Twelve Data) & deterministische Indikatoren (EMA, RSI, MACD, ATR)
// ---------------------------------------------------------------------------

function normalizeLiveTfLabel(interval) {
  if (interval === "15min") return "15m";
  if (interval === "5min") return "5m";
  if (interval === "1min") return "1m";
  return interval;
}

function calcEmaSeries(values, period) {
  if (!Array.isArray(values) || values.length < period) return [];
  const k = 2 / (period + 1);
  let ema = values.slice(0, period).reduce((s, v) => s + v, 0) / period;
  const out = new Array(values.length).fill(null);
  out[period - 1] = ema;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

function calcRsi14(closes) {
  const period = 14;
  if (!Array.isArray(closes) || closes.length <= period) return null;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum -= diff;
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return Math.round((100 - 100 / (1 + rs)) * 10) / 10;
}

function calcMacd(closes, decimals = 3) {
  if (!Array.isArray(closes) || closes.length < 35) return null;
  const ema12 = calcEmaSeries(closes, 12);
  const ema26 = calcEmaSeries(closes, 26);
  const macdLine = [];
  for (let i = 0; i < closes.length; i++) {
    if (ema12[i] !== null && ema26[i] !== null) {
      macdLine.push(ema12[i] - ema26[i]);
    }
  }
  if (macdLine.length < 9) return null;
  const signalSeries = calcEmaSeries(macdLine, 9);
  const lastMacd = macdLine[macdLine.length - 1];
  const lastSignal = signalSeries[signalSeries.length - 1];
  if (lastSignal === null) return null;
  return {
    macd: roundPrice(lastMacd, decimals),
    signal: roundPrice(lastSignal, decimals),
    histogram: roundPrice(lastMacd - lastSignal, decimals),
  };
}

function calcAtr14(bars, decimals = 3) {
  const period = 14;
  if (!Array.isArray(bars) || bars.length <= period) return null;
  const trs = [];
  for (let i = 1; i < bars.length; i++) {
    const cur = bars[i];
    const prevClose = bars[i - 1].close;
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prevClose),
      Math.abs(cur.low - prevClose)
    );
    trs.push(tr);
  }
  let atr = trs.slice(0, period).reduce((s, v) => s + v, 0) / period;
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }
  return roundPrice(atr, decimals);
}

export function computeZigZagPivots(bars, decimals = 3, atrMultiplier = 1.15) {
  if (!Array.isArray(bars) || bars.length < 10) return [];
  const atr = calcAtr14(bars, decimals);
  const lastPrice = bars[bars.length - 1].close || 1;
  const threshold = Math.max(
    Number.isFinite(atr) && atr > 0 ? atr * atrMultiplier : lastPrice * 0.004,
    lastPrice * 0.0015
  );

  // Streng alternierendes ATR-ZigZag (low <-> high)
  let trend = 0; // 1 = up (suche Hoch), -1 = down (suche Tief)
  let extIdx = 0;
  let extPrice = bars[0].close;
  const rawSwings = [];

  for (let i = 1; i < bars.length; i++) {
    const b = bars[i];
    if (trend === 0) {
      if (b.high - extPrice >= threshold) {
        rawSwings.push({ type: "low", idx: extIdx, time: bars[extIdx].datetime, price: roundPrice(bars[extIdx].low, decimals) });
        trend = 1;
        extIdx = i;
        extPrice = b.high;
      } else if (extPrice - b.low >= threshold) {
        rawSwings.push({ type: "high", idx: extIdx, time: bars[extIdx].datetime, price: roundPrice(bars[extIdx].high, decimals) });
        trend = -1;
        extIdx = i;
        extPrice = b.low;
      }
    } else if (trend === 1) {
      if (b.high >= extPrice) {
        extIdx = i;
        extPrice = b.high;
      } else if (extPrice - b.low >= threshold) {
        rawSwings.push({ type: "high", idx: extIdx, time: bars[extIdx].datetime, price: roundPrice(extPrice, decimals) });
        trend = -1;
        extIdx = i;
        extPrice = b.low;
      }
    } else {
      if (b.low <= extPrice) {
        extIdx = i;
        extPrice = b.low;
      } else if (b.high - extPrice >= threshold) {
        rawSwings.push({ type: "low", idx: extIdx, time: bars[extIdx].datetime, price: roundPrice(extPrice, decimals) });
        trend = 1;
        extIdx = i;
        extPrice = b.high;
      }
    }
  }

  // Letzten laufenden Extrempunkt anhängen
  if (trend === 1) {
    rawSwings.push({ type: "high", idx: extIdx, time: bars[extIdx].datetime, price: roundPrice(extPrice, decimals) });
  } else if (trend === -1) {
    rawSwings.push({ type: "low", idx: extIdx, time: bars[extIdx].datetime, price: roundPrice(extPrice, decimals) });
  }

  // Sicherheits-Filter: strikt alternierend & dedupliziert nach Zeit
  const clean = [];
  for (const s of rawSwings) {
    const prev = clean[clean.length - 1];
    if (prev && prev.type === s.type) {
      if ((s.type === "high" && s.price >= prev.price) || (s.type === "low" && s.price <= prev.price)) {
        clean[clean.length - 1] = s;
      }
      continue;
    }
    if (prev && prev.time === s.time) continue;
    clean.push(s);
  }

  return clean.slice(-10).map((s, i) => ({
    id: `P${i + 1}`,
    type: s.type,
    time: s.time,
    price: s.price,
  }));
}

function normalizeEwLabelToken(rawLabel) {
  const s = String(rawLabel || "")
    .trim()
    .replace(/[()[\]{}]/g, "")
    .toLowerCase();
  const map = {
    "1": { group: "imp", idx: 1 }, i: { group: "imp", idx: 1 },
    "2": { group: "imp", idx: 2 }, ii: { group: "imp", idx: 2 },
    "3": { group: "imp", idx: 3 }, iii: { group: "imp", idx: 3 },
    "4": { group: "imp", idx: 4 }, iv: { group: "imp", idx: 4 },
    "5": { group: "imp", idx: 5 }, v: { group: "imp", idx: 5 },
    a: { group: "corr", idx: 1 },
    b: { group: "corr", idx: 2 },
    c: { group: "corr", idx: 3 },
    d: { group: "corr", idx: 4 },
    e: { group: "corr", idx: 5 },
    w: { group: "wxy", idx: 1 },
    x: { group: "wxy", idx: 2 },
    y: { group: "wxy", idx: 3 },
  };
  return map[s] || null;
}

export function validateElliottWaveCount(count, scaleKey = "standard") {
  const issues = [];
  const pts = Array.isArray(count?.wavePoints) ? count.wavePoints : [];
  const tag = `[${scaleKey} #${count?.rank || "?"}]`;

  if (pts.length < 3) {
    issues.push(`${tag} Zu wenige wavePoints (${pts.length}, mindestens 3 lückenlose Swings nötig).`);
    return issues;
  }

  // 1. Chronologie, streng alternierende low/high-Typen & Preisrichtung prüfen
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1];
    const cur = pts[i];
    if (!Number.isFinite(prev.ts) || !Number.isFinite(cur.ts) || cur.ts <= prev.ts) {
      issues.push(`${tag} Zeitstempel nicht streng chronologisch (${prev.label}@${prev.time} -> ${cur.label}@${cur.time}).`);
    }
    if (prev.type === cur.type) {
      issues.push(`${tag} Nicht alternierend: ${prev.label} (${prev.type}) gefolgt von ${cur.label} (${cur.type}).`);
    } else if (cur.type === "high" && cur.price <= prev.price) {
      issues.push(`${tag} Ungültige Wellenrichtung: High ${cur.label} (${cur.price}) liegt nicht über Low ${prev.label} (${prev.price}).`);
    } else if (cur.type === "low" && cur.price >= prev.price) {
      issues.push(`${tag} Ungültige Wellenrichtung: Low ${cur.label} (${cur.price}) liegt nicht unter High ${prev.label} (${prev.price}).`);
    }
  }

  // 2. Startpunkt & lückenlose Label-Folge prüfen (immer mit 1/A starten; kein 1->3 ohne 2, kein A->C ohne B!)
  const tokens = pts
    .map((p) => ({ pt: p, tok: normalizeEwLabelToken(p.label) }))
    .filter((x) => !/^\(?0\)?$/.test(String(x.pt.label || "").trim()));
  if (tokens.length > 0 && tokens[0].tok && tokens[0].tok.idx > 1) {
    issues.push(
      `${tag} Zählung startet mit "${tokens[0].pt.label}" statt mit "0" (Startpunkt ohne Zahl) -> "1" bzw. "A" am ersten Wendepunkt.`
    );
  }
  for (let i = 1; i < tokens.length; i++) {
    const a = tokens[i - 1];
    const b = tokens[i];
    if (a.tok && b.tok && a.tok.group === b.tok.group) {
      if (b.tok.idx !== a.tok.idx + 1) {
        issues.push(`${tag} Lücke/Reihenfolge in Wellenzählung: "${a.pt.label}" -> "${b.pt.label}" (Zwischenwelle fehlt).`);
      }
    }
  }

  // 3. Harte EW-Impulsregeln (sofern kein Diagonal)
  const isDiagonal = /diagon/i.test(`${count?.wavePhase || ""} ${count?.reasoning || ""}`);
  if (!isDiagonal) {
    const byImp = new Map();
    for (const { pt, tok } of tokens) {
      if (tok && tok.group === "imp" && !byImp.has(tok.idx)) {
        byImp.set(tok.idx, pt);
      }
    }
    const p1 = byImp.get(1);
    const p2 = byImp.get(2);
    const p3 = byImp.get(3);
    const p4 = byImp.get(4);
    if (p1 && p2 && p3 && p4) {
      const isUp = p1.price > p2.price; // Aufwärtsimpuls: 1=High, 2=Low, 3=High, 4=Low
      if (isUp && p4.price < p1.price) {
        issues.push(`${tag} Regelverstoß: Welle 4 (${p4.price}) überlappt Welle 1 (${p1.price}) im Aufwärtsimpuls.`);
      } else if (!isUp && p4.price > p1.price) {
        issues.push(`${tag} Regelverstoß: Welle 4 (${p4.price}) überlappt Welle 1 (${p1.price}) im Abwärtsimpuls.`);
      }
    }
  }

  return issues;
}

export function validateMultiScaleAnalysis(analysis) {
  const issues = [];
  const scales = analysis?.scales;
  if (scales && typeof scales === "object") {
    for (const key of ["macro", "standard", "intraday"]) {
      const counts = scales[key]?.counts || [];
      for (const c of counts) {
        issues.push(...validateElliottWaveCount(c, key));
      }
    }
  } else if (Array.isArray(analysis?.counts)) {
    for (const c of analysis.counts) {
      issues.push(...validateElliottWaveCount(c, "standard"));
    }
  }
  return issues;
}

export function computeIndicatorsForSeries(bars, decimals = 3) {
  if (!Array.isArray(bars) || bars.length === 0) return null;
  const closes = bars.map((b) => b.close);
  const last = bars[bars.length - 1];
  const ema20Arr = calcEmaSeries(closes, 20);
  const ema50Arr = calcEmaSeries(closes, 50);
  const ema200Arr = calcEmaSeries(closes, 200);

  const ema20 = ema20Arr.length ? roundPrice(ema20Arr[ema20Arr.length - 1], decimals) : null;
  const ema50 = ema50Arr.length ? roundPrice(ema50Arr[ema50Arr.length - 1], decimals) : null;
  const ema200 = ema200Arr.length ? roundPrice(ema200Arr[ema200Arr.length - 1], decimals) : null;
  const rsi14 = calcRsi14(closes);
  const macd = calcMacd(closes, decimals);
  const atr14 = calcAtr14(bars, decimals);

  let emaTrend = "neutral";
  if (ema20 !== null && ema50 !== null) {
    if (last.close > ema20 && ema20 > ema50) emaTrend = "bullish";
    else if (last.close < ema20 && ema20 < ema50) emaTrend = "bearish";
    else emaTrend = "mixed";
  }

  const periodHigh = roundPrice(Math.max(...bars.map((b) => b.high)), decimals);
  const periodLow = roundPrice(Math.min(...bars.map((b) => b.low)), decimals);
  const zigZag = computeZigZagPivots(bars, decimals, 1.15);

  return {
    lastClose: roundPrice(last.close, decimals),
    lastTime: last.datetime,
    barCount: bars.length,
    periodHigh,
    periodLow,
    ema20,
    ema50,
    ema200,
    emaTrend,
    rsi14,
    macd,
    atr14,
    pivots: zigZag,
    recentCandles: bars.slice(-28).map((b) => ({
      t: b.datetime,
      o: roundPrice(b.open, decimals),
      h: roundPrice(b.high, decimals),
      l: roundPrice(b.low, decimals),
      c: roundPrice(b.close, decimals),
    })),
  };
}

function toTwelveDataSymbol(symbol) {
  const clean = sanitizeSymbol(symbol);
  if (clean.includes("/")) return clean;
  // 6-stellige Forex-/Metall-/Crypto-Paare wie EURUSD, XAUUSD, BTCUSD -> EUR/USD
  if (/^(EUR|GBP|USD|AUD|NZD|CAD|CHF|JPY|XAG|XAU|XPT|XPD|BTC|ETH|SOL|XRP)(USD|EUR|GBP|JPY|CHF|CAD|AUD|NZD|USDT)$/.test(clean)) {
    return `${clean.slice(0, 3)}/${clean.slice(3)}`;
  }
  return clean;
}

function toTwelveDataInterval(interval) {
  const norm = normalizeLiveTfLabel(interval);
  if (norm === "1m") return "1min";
  if (norm === "5m") return "5min";
  if (norm === "15m") return "15min";
  if (norm === "30m") return "30min";
  if (norm === "1d") return "1day";
  return norm; // 1h, 4h
}

async function fetchBiquoteSeries(symbol, interval, limit = 90) {
  const sym = sanitizeSymbol(symbol);
  const normInterval = normalizeLiveTfLabel(interval);
  const safeLimit = Math.min(250, Math.max(30, Math.round(Number(limit) || 90)));
  const cacheKey = `bq:${sym}:${normInterval}:${safeLimit}`;
  const now = Date.now();
  const cached = memoryOhlcCache.get(cacheKey);
  if (cached && now - cached.fetchedAt < OHLC_CACHE_TTL_MS) {
    return cached.bars;
  }

  const url = `https://biquote.io/api/${encodeURIComponent(sym)}/ohlc?interval=${encodeURIComponent(
    normInterval
  )}&limit=${safeLimit}`;

  const res = await fetchWithTimeout(
    url,
    {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": "EWFiboPilot/2.0",
      },
    },
    LIVE_FEED_TIMEOUT_MS
  );

  const rawBody = await res.text().catch(() => "");
  let data = null;
  try {
    data = JSON.parse(rawBody);
  } catch {
    data = null;
  }

  if (!res.ok) {
    const detail = data?.message || data?.error || rawBody.slice(0, 180) || `HTTP ${res.status}`;
    throw new Error(`Biquote ${sym} (${normInterval}, HTTP ${res.status}): ${detail}`);
  }
  if (!Array.isArray(data?.bars) || data.bars.length === 0) {
    throw new Error(`Keine OHLC-Daten von Biquote für ${sym} (${normInterval}) erhalten.`);
  }

  // Biquote liefert neueste zuerst -> chronologisch umkehren (älteste -> neueste) & deduplizieren
  const seenTimes = new Set();
  const bars = data.bars
    .map((v) => {
      const iso = String(v.openTime || "");
      const ms = Date.parse(iso);
      const time = Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
      return {
        time,
        datetime: iso.replace("T", " ").replace("Z", ""),
        open: Number(v.open),
        high: Number(v.high),
        low: Number(v.low),
        close: Number(v.close),
      };
    })
    .filter(
      (b) =>
        b.time !== null &&
        Number.isFinite(b.open) &&
        Number.isFinite(b.high) &&
        Number.isFinite(b.low) &&
        Number.isFinite(b.close) &&
        b.close > 0
    )
    .reverse()
    .filter((b) => {
      if (seenTimes.has(b.time)) return false;
      seenTimes.add(b.time);
      return true;
    });

  if (bars.length < 15) {
    throw new Error(`Zu wenige gültige ${sym}-Kerzen für ${normInterval} (${bars.length}).`);
  }

  memoryOhlcCache.set(cacheKey, { fetchedAt: now, bars });
  return bars;
}

async function fetchTwelveDataSeries(apiKey, symbol, interval, limit = 90) {
  const sym = sanitizeSymbol(symbol);
  const tdSym = toTwelveDataSymbol(sym);
  const normInterval = normalizeLiveTfLabel(interval);
  const tdInterval = toTwelveDataInterval(normInterval);
  const safeLimit = Math.min(250, Math.max(30, Math.round(Number(limit) || 90)));
  const cacheKey = `td:${sym}:${normInterval}:${safeLimit}`;
  const now = Date.now();
  const cached = memoryOhlcCache.get(cacheKey);
  if (cached && now - cached.fetchedAt < OHLC_CACHE_TTL_MS * 2) {
    return cached.bars;
  }

  const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(
    tdSym
  )}&interval=${encodeURIComponent(tdInterval)}&outputsize=${safeLimit}&apikey=${encodeURIComponent(apiKey)}`;

  const res = await fetchWithTimeout(
    url,
    {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": "EWFiboPilot/2.0",
      },
    },
    LIVE_FEED_TIMEOUT_MS
  );

  const data = await res.json().catch(() => null);
  if (!res.ok || data?.status === "error" || !Array.isArray(data?.values)) {
    const detail = data?.message || `HTTP ${res.status}`;
    throw new Error(`Twelve Data ${tdSym} (${tdInterval}): ${detail}`);
  }

  const seenTimes = new Set();
  const bars = data.values
    .map((v) => {
      const dt = String(v.datetime || "").trim();
      const iso = dt.includes(" ") ? dt.replace(" ", "T") + "Z" : dt + "T00:00:00Z";
      const ms = Date.parse(iso);
      const time = Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
      return {
        time,
        datetime: dt,
        open: Number(v.open),
        high: Number(v.high),
        low: Number(v.low),
        close: Number(v.close),
      };
    })
    .filter(
      (b) =>
        b.time !== null &&
        Number.isFinite(b.open) &&
        Number.isFinite(b.high) &&
        Number.isFinite(b.low) &&
        Number.isFinite(b.close) &&
        b.close > 0
    )
    .reverse()
    .filter((b) => {
      if (seenTimes.has(b.time)) return false;
      seenTimes.add(b.time);
      return true;
    });

  if (bars.length < 15) {
    throw new Error(`Zu wenige gültige Twelve-Data-Kerzen für ${tdSym} (${tdInterval}: ${bars.length}).`);
  }

  memoryOhlcCache.set(cacheKey, { fetchedAt: now, bars });
  return bars;
}

async function fetchAssetSeries(env, symbol, interval, limit = 90) {
  const sym = sanitizeSymbol(symbol);
  try {
    const bars = await fetchBiquoteSeries(sym, interval, limit);
    return { bars, provider: `Biquote (${sym})` };
  } catch (bqErr) {
    if (env?.TWELVEDATA_API_KEY) {
      try {
        const bars = await fetchTwelveDataSeries(env.TWELVEDATA_API_KEY, sym, interval, limit);
        return { bars, provider: `Twelve Data (${sym})` };
      } catch (tdErr) {
        throw new Error(`${bqErr.message} · Fallback: ${tdErr.message}`);
      }
    }
    throw bqErr;
  }
}

async function fetchLiveAssetSnapshot(env, symbol, requestedTimeframes) {
  const sym = sanitizeSymbol(symbol);
  const allowed = new Set(["1m", "5m", "15m", "30m", "1h", "4h", "1d"]);
  const normalized = Array.isArray(requestedTimeframes)
    ? requestedTimeframes.map((tf) => normalizeLiveTfLabel(tf)).filter((tf) => allowed.has(tf))
    : [];

  const finalIntervals = normalized.length > 0 ? normalized.slice(0, 6) : DEFAULT_LIVE_TIMEFRAMES;

  const rawResults = await Promise.all(
    finalIntervals.map(async (interval) => {
      const { bars, provider } = await fetchAssetSeries(env, sym, interval, 90);
      return { interval, bars, provider };
    })
  );

  const sampleClose = rawResults[0]?.bars?.[rawResults[0].bars.length - 1]?.close ?? null;
  const decimals = getDecimalsForSymbol(sym, sampleClose);

  const results = rawResults.map(({ interval, bars }) => ({
    interval,
    label: interval,
    metrics: computeIndicatorsForSeries(bars, decimals),
  }));

  return {
    fetchedAt: new Date().toISOString(),
    symbol: sym,
    decimals,
    provider: rawResults[0]?.provider || `Live OHLC (${sym})`,
    livePrice: results[0]?.metrics?.lastClose ?? null,
    series: results,
  };
}

function buildLiveElliottWavePrompt(liveSnapshot, previousContext, note, imageMetas) {
  const sym = sanitizeSymbol(liveSnapshot?.symbol || "XAGUSD");
  const contextBlock = previousContext
    ? `\nBISHERIGER ${sym}-KONTEXT (aus vorheriger Analyse – bitte konsistent fortführen oder begründet invalidieren, falls der Kurs eine Schlüsselmarke gebrochen hat):\n${
        typeof previousContext === "string"
          ? previousContext
          : JSON.stringify(previousContext, null, 2)
      }\n`
    : "\nKein vorheriger Kontext übergeben – erstelle eine frische Erstzählung.\n";

  const noteBlock = note ? `\nNOTIZ DES TRADERS:\n${note}\n` : "";

  const hasImages = Array.isArray(imageMetas) && imageMetas.length > 0;
  const imagesBlock = hasImages
    ? `\nZUSÄTZLICH ANGEHÄNGTE TRADINGVIEW-CHARTS (inkl. ggf. Croc 3.0 Lochstreifen):\n${imageMetas
        .map((m, i) => `- Bild ${i + 1}: Timeframe="${m.timeframe || m.label}" · Titel="${m.title || m.label}"`)
        .join("\n")}\nKombiniere die 100 % exakten Live-OHLC-Preise/Pivots mit den visuellen Croc 3.0 Lochstreifen-Signalen aus den angehängten Charts!\n`
    : "";

  const compactSeries = liveSnapshot.series.map((s) => ({
    timeframe: s.label,
    lastClose: s.metrics.lastClose,
    lastTime: s.metrics.lastTime,
    periodHigh: s.metrics.periodHigh,
    periodLow: s.metrics.periodLow,
    ema20: s.metrics.ema20,
    ema50: s.metrics.ema50,
    emaTrend: s.metrics.emaTrend,
    rsi14: s.metrics.rsi14,
    macd: s.metrics.macd,
    atr14: s.metrics.atr14,
    detectedSwingPivots: s.metrics.pivots,
    last16Candles: s.metrics.recentCandles.slice(-16),
  }));

  return `Du bist ein hochspezialisierter technischer Analyst für **${sym}** nach der **Elliott-Wellen-Theorie** (Impulse 1-2-3-4-5, Diagonalen, Korrekturen ABC / WXY / Triangle) und Fibonacci-Strukturen.

AUFGABE – KONSISTENTE MULTI-SCALE TOP-DOWN-ANALYSE (ALLE 3 EBENEN IN EINEM JSON):
Analysiere den aktuellen Kurs von **${sym}** (exakter Live-Kurs: **${liveSnapshot.livePrice}**) anhand der nachfolgenden **exakten Live-OHLC-Kerzendaten, Swing-Pivots und deterministischen Indikatoren (EMA 20/50, RSI 14, MACD, ATR 14)** über alle ${liveSnapshot.series.length} Zeitebenen (${liveSnapshot.series
    .map((s) => s.label)
    .join(", ")}).

Erstelle **3 in sich konsistente Zoom-Ebenen** (Top-Down von groß nach klein):
1. **"macro" (Big Picture: 1h · 4h · 1d):** Übergeordnete Tages-/Mehrtages-Struktur (Primary / Intermediate), große Haupt-Swings (A, B, C).
2. **"standard" (Standard: 15m · 1h · 4h):** Mittlere Swing-Struktur (Intermediate / Minor) innerhalb der Makro-Welle.
3. **"intraday" (Intraday / Sub-Wellen: 1m · 5m · 15m):** Feine Unterwellenzählung (Minute / Minuette / Subminuette) innerhalb der Standard-Welle mit **engen Pivots (A, B, C), enger Invalidierung & konkretem Einstiegs-Trigger**.

Für **jede** der 3 Ebenen liefere exakt die **Top-3 Elliott-Wellen-Zählungen** (Summe der Wahrscheinlichkeiten je Ebene = 100%), exakte Swing-Pivots ("swingA", "swingB", "swingC") für unsere deterministische Fibonacci-Berechnung **sowie 3–6 chronologische "wavePoints"** zum Einzeichnen direkt an den Chart-Kerzen!

HARTE ELLIOTT-WELLEN- & ZIGZAG-PFLICHTREGELN (WERDEN SERVERSEITIG GEPRÜFT):
1. **Strikte ZigZag-Quelle je Ebene:** Wähle die "wavePoints" für **"intraday"** ausschließlich aus den **15m**-ZigZag-Pivots ("detectedSwingPivots"), für **"standard"** ausschließlich aus den **1h**-ZigZag-Pivots, und für **"macro"** ausschließlich aus den **4h/1d**-ZigZag-Pivots!
2. **Startpunkt "0" & lückenlose Label-Folge:** Setze als ersten Punkt in "wavePoints" immer den **Startpunkt "0"** (wird im Chart ohne Zahl als reiner Linien-Anker gezeichnet), und erst am **ersten Wendepunkt** die **"1"** bzw. **"A"** (oder "i"/"a"). Überspringe NIEMALS eine Zwischenwelle (kein "1" → "3" ohne "2", kein "A" → "C" ohne "B") und beginne NIEMALS mit "2", "3", "B" oder "C"!
3. **Streng alternierend & chronologisch:** Nach "low" MUSS zwingend "high" folgen (und umgekehrt), mit streng ansteigenden Zeitstempeln "time".
4. **Impuls-Regeln:** Im regulären Impuls darf Welle 4 niemals in das Preisgebiet von Welle 1 überlappen, und Welle 3 darf niemals die kürzeste Antriebswelle sein.

LIVE-MARKTDATEN (${sym}):
${JSON.stringify(compactSeries)}
${contextBlock}${noteBlock}${imagesBlock}
ANTWORTE AUSSCHLIESSLICH MIT VALIDEM JSON (keine Markdown-Fences, kein Fließtext außerhalb des JSON) nach exakt diesem Schema:
{
  "symbol": "${sym}",
  "detectedPrice": ${liveSnapshot.livePrice || 31.45},
  "scales": {
    "macro": {
      "marketBias": "bullish" | "bearish" | "neutral",
      "summary": "2-3 prägnante Sätze zur Big-Picture-Lage (1h/4h/1d).",
      "indicatorSignals": {
        "crocSummary": "Kurze Auswertung EMA/RSI/MACD/ATR (und ggf. Croc 3.0) auf 4h/1d.",
        "timeframeAlignment": "z. B. 1d/4h bullish, 1h konsolidiert",
        "fiboConfluence": "Schlüssel-Fibo-Konfluenz auf Big-Picture-Ebene."
      },
      "counts": [
        {
          "rank": 1,
          "probability": 55,
          "bias": "bullish" | "bearish" | "neutral",
          "wavePhase": "z. B. Welle 3 (Primary)",
          "degree": "Primary / Intermediate",
          "reasoning": "Prägnante technische Begründung auf Deutsch.",
          "invalidation": 38.20,
          "invalidationReason": "Kurze Begründung.",
          "targets": [{ "label": "Ziel 1", "price": 46.80 }, { "label": "Ziel 2", "price": 49.40 }],
          "pivots": { "swingA": 38.19, "swingB": 45.01, "swingC": 42.58, "pivotDescription": "A=Tief, B=Hoch, C=Korrektur" },
          "wavePoints": [
            { "label": "0", "time": "2026-11-25 15:00", "price": 38.194, "type": "low" },
            { "label": "1", "time": "2026-11-28 12:00", "price": 43.200, "type": "high" },
            { "label": "2", "time": "2026-11-29 04:00", "price": 40.900, "type": "low" },
            { "label": "3", "time": "2026-11-30 01:00", "price": 45.006, "type": "high" },
            { "label": "4", "time": "2026-12-01 02:00", "price": 42.577, "type": "low" }
          ]
        }
      ]
    },
    "standard": {
      "marketBias": "bullish" | "bearish" | "neutral",
      "summary": "2-3 prägnante Sätze zur Standard-Lage (15m/1h/4h).",
      "indicatorSignals": { "crocSummary": "...", "timeframeAlignment": "...", "fiboConfluence": "..." },
      "counts": [ /* exakt 3 Zählungen, Summe = 100% */ ]
    },
    "intraday": {
      "marketBias": "bullish" | "bearish" | "neutral",
      "summary": "2-3 prägnante Sätze zur feinen Intraday-Sub-Wellenlage (1m/5m/15m).",
      "indicatorSignals": { "crocSummary": "...", "timeframeAlignment": "...", "fiboConfluence": "..." },
      "counts": [ /* exakt 3 Zählungen mit engen Intraday-Pivots & enger Invalidierung, Summe = 100% */ ]
    }
  },
  "contextUpdate": "Kompakter deutscher Übergabe-Kontext (3-5 Zeilen) über alle 3 Ebenen für die nächste ${sym}-Analyse."
}`;
}

export function normalizeMultiScaleAnalysis(raw, liveSnapshot) {
  const sym = sanitizeSymbol(liveSnapshot?.symbol || raw?.symbol || "XAGUSD");
  const scalesRaw = raw?.scales && typeof raw.scales === "object" ? raw.scales : null;
  if (!scalesRaw) {
    return normalizeAnalysis(raw, sym);
  }

  const tfMap = {
    intraday: ["1m", "5m", "15m"],
    standard: ["15m", "1h", "4h"],
    macro: ["1h", "4h", "1d"],
  };

  const scales = {};
  for (const key of ["macro", "standard", "intraday"]) {
    const block = scalesRaw[key];
    if (block && Array.isArray(block.counts) && block.counts.length > 0) {
      scales[key] = normalizeAnalysis(
        {
          symbol: sym,
          detectedPrice: liveSnapshot?.livePrice ?? raw.detectedPrice,
          detectedTimeframes: tfMap[key],
          marketBias: block.marketBias,
          summary: block.summary,
          indicatorSignals: block.indicatorSignals,
          counts: block.counts,
          contextUpdate: raw.contextUpdate || block.summary || "",
        },
        sym
      );
    }
  }

  const base = scales.standard || scales.macro || scales.intraday;
  if (!base) {
    throw new Error("Keine gültigen Multi-Scale-Zählungen in der Antwort enthalten.");
  }

  return {
    ...base,
    symbol: sym,
    decimals: liveSnapshot?.decimals ?? base.decimals,
    detectedPrice: liveSnapshot?.livePrice ?? base.detectedPrice,
    detectedTimeframes: liveSnapshot?.series?.map((s) => s.label) || base.detectedTimeframes,
    contextUpdate: String(raw.contextUpdate || base.contextUpdate || "").trim(),
    scales,
  };
}

async function handleAnalyzeLive(request, env) {
  if (!env.GEMINI_API_KEY) {
    return jsonResponse(
      { ok: false, error: "Server-Konfigurationsfehler: Secret GEMINI_API_KEY ist nicht gesetzt." },
      500,
      request,
      env
    );
  }

  let body = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }

  // Optionale Croc-3.0-Screenshots für Hybrid-Analyse
  let images = [];
  if (Array.isArray(body?.images) && body.images.length > 0) {
    try {
      images = parseIncomingImages(body.images);
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 400, request, env);
    }
  }

  const symbol = sanitizeSymbol(body?.symbol || "XAGUSD");
  const previousContext = body?.previousContext || null;
  const note = typeof body?.note === "string" ? body.note.trim().slice(0, 1000) : "";
  const rawMode = String(body?.analysisMode || "standard").toLowerCase();
  const analysisMode = ["intraday", "standard", "macro"].includes(rawMode) ? rawMode : "standard";
  const aiDepth = body?.aiDepth === "deep" ? "deep" : "fast";
  const includeDebug = body?.debug === true;

  try {
    const tLive0 = Date.now();
    const liveSnapshot = await fetchLiveAssetSnapshot(
      env,
      symbol,
      body?.timeframes || DEFAULT_LIVE_TIMEFRAMES
    );
    const ohlcMs = Date.now() - tLive0;
    const mtContext = body?.includeMt5 === false ? "" : await formatMtContextForSymbol(env, symbol);
    const promptText =
      buildLiveElliottWavePrompt(liveSnapshot, previousContext, note, images) + mtContext;

    const parts = [{ text: promptText }];
    for (const img of images) {
      parts.push({
        inlineData: {
          mimeType: img.mimeType,
          data: img.data,
        },
      });
    }

    const { modelUsed, rawText, failoverNote, trace } = await callGeminiWithFailover(
      env,
      [{ role: "user", parts }],
      { aiDepth }
    );
    let parsedJson;
    try {
      parsedJson = extractJsonObject(rawText);
    } catch {
      const jsonFixRes = await callGeminiWithFailover(
        env,
        [
          {
            role: "user",
            parts: [
              {
                text: `Korrigiere ausschließlich die JSON-Syntax des folgenden Texts und gib NUR valides JSON ohne Markdown oder Zusatztext zurück:\n\n${rawText}`,
              },
            ],
          },
        ],
        { aiDepth: "fast" }
      );
      parsedJson = extractJsonObject(jsonFixRes.rawText);
    }
    let analysis = normalizeMultiScaleAnalysis(parsedJson, liveSnapshot);

    // Deterministische EW-Regelprüfung + automatische 1-Pass Self-Correction bei Verstößen
    let ewIssues = validateMultiScaleAnalysis(analysis);
    let autoCorrected = false;
    if (ewIssues.length > 0) {
      try {
        const fixPrompt = `Dein vorheriges Elliott-Wellen-JSON hat folgende harte Regelverstöße:\n- ${ewIssues
          .slice(0, 12)
          .join("\n- ")}\n\nKorrigiere NUR die betroffenen wavePoints/Zählungen, sodass ALLE Regeln (lückenlose Label-Folge wie 1-2-3 oder A-B-C ohne fehlende Zwischenwellen, streng alternierende low/high, streng chronologische Zeitstempel aus den jeweiligen 15m/1h/4h-ZigZag-Pivots, keine Welle-4/1-Überlappung) 100 % erfüllt sind. Antworte ausschließlich mit dem vollständigen, korrigierten JSON.`;
        const fixRes = await callGeminiWithFailover(
          env,
          [
            { role: "user", parts: [{ text: promptText }] },
            { role: "model", parts: [{ text: rawText }] },
            { role: "user", parts: [{ text: fixPrompt }] },
          ],
          { aiDepth: "fast" }
        );
        const fixedJson = extractJsonObject(fixRes.rawText);
        const fixedAnalysis = normalizeMultiScaleAnalysis(fixedJson, liveSnapshot);
        const fixedIssues = validateMultiScaleAnalysis(fixedAnalysis);
        if (fixedIssues.length < ewIssues.length) {
          analysis = fixedAnalysis;
          ewIssues = fixedIssues;
          autoCorrected = true;
        }
      } catch (fixErr) {
        console.warn("EW self-correction skipped:", fixErr.message);
      }
    }
    const durationMs = Date.now() - tLive0;
    analysis.ewValidation = {
      passed: ewIssues.length === 0,
      autoCorrected,
      issueCount: ewIssues.length,
      issues: ewIssues.slice(0, 6),
    };

    // Exakten Live-Kurs übernehmen
    if (liveSnapshot.livePrice) {
      analysis.detectedPrice = liveSnapshot.livePrice;
    }
    if (analysis.detectedTimeframes.length === 0) {
      analysis.detectedTimeframes = liveSnapshot.series.map((s) => s.label);
    }

    const liveMetrics = liveSnapshot.series.map((s) => ({
      timeframe: s.label,
      lastClose: s.metrics.lastClose,
      ema20: s.metrics.ema20,
      ema50: s.metrics.ema50,
      emaTrend: s.metrics.emaTrend,
      rsi14: s.metrics.rsi14,
      macdHist: s.metrics.macd?.histogram ?? null,
      atr14: s.metrics.atr14,
    }));

    const entry = {
      id: generateEntryId(),
      createdAt: new Date().toISOString(),
      symbol,
      decimals: liveSnapshot.decimals,
      source: images.length > 0 ? "live-hybrid" : "live-ohlc",
      modelUsed,
      imageCount: images.length,
      imageLabels: images.map((i) => i.label),
      images: images.map(({ timeframe, title, label, thumbnail }) => ({
        timeframe,
        title,
        label,
        thumbnail: thumbnail || null,
      })),
      liveMetrics,
      analysisMode,
      aiDepth,
      durationMs,
      failoverNote: failoverNote || null,
      dataProvider: liveSnapshot.provider || "Live OHLC",
      note,
      usedPreviousContext: Boolean(previousContext),
      analysis,
    };

    const existing = await loadHistory(env);
    await saveHistory(env, [entry, ...existing]);

    const nextLiveAvailableAt = Date.now() + LIVE_COOLDOWN_MS;
    return jsonResponse(
      {
        ok: true,
        entry,
        cooldownSec: Math.round(LIVE_COOLDOWN_MS / 1000),
        nextLiveAvailableAt,
        ...(includeDebug
          ? {
              debug: {
                symbol,
                provider: liveSnapshot.provider,
                ohlcMs,
                timeframes: liveSnapshot.series.map((s) => s.label),
                analysisMode,
                ...trace,
              },
            }
          : {}),
      },
      200,
      request,
      env
    );
  } catch (err) {
    console.error("AnalyzeLive error:", err);
    const msg = err.message || "Live-Analyse fehlgeschlagen.";
    const isRateLimit = /429|credit|limit|minute/i.test(msg);
    const retryAfterSec = isRateLimit ? Math.round(LIVE_COOLDOWN_MS / 1000) : 0;
    return jsonResponse(
      {
        ok: false,
        error: msg,
        retryAfterSec,
        nextLiveAvailableAt: isRateLimit ? Date.now() + LIVE_COOLDOWN_MS : null,
        ...(includeDebug && err.trace ? { debug: err.trace } : {}),
      },
      isRateLimit ? 429 : 502,
      request,
      env
    );
  }
}

async function fetchSilverFutureIndication() {
  try {
    const res = await fetchWithTimeout(
      "https://scanner.tradingview.com/futures/scan",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "EWFiboPilot/2.0",
        },
        body: JSON.stringify({
          symbols: { tickers: ["COMEX:SIC1!"], query: { types: [] } },
          columns: ["name", "close", "change", "change_abs", "update_mode", "time", "volume", "description"],
        }),
      },
      5_000
    );
    if (!res.ok) return null;
    const json = await res.json().catch(() => null);
    const row = Array.isArray(json?.data) ? json.data[0] : null;
    const cols = Array.isArray(row?.d) ? row.d : null;
    if (!cols) return null;
    const price = Number(cols[1]);
    if (!Number.isFinite(price) || price <= 0) return null;
    const changePct = Number(cols[2]);
    const changeAbs = Number(cols[3]);
    const prevCloseRaw = Number.isFinite(changeAbs)
      ? price - changeAbs
      : Number.isFinite(changePct) && changePct !== -100
      ? price / (1 + changePct / 100)
      : null;
    const updateMode = String(cols[4] || "");
    let delaySeconds = 0;
    const delayMatch = updateMode.match(/delayed_streaming_(\d+)/i);
    if (delayMatch) {
      delaySeconds = Number(delayMatch[1]) || 0;
    } else if (/delayed/i.test(updateMode)) {
      delaySeconds = 600;
    }
    return {
      symbol: "SIC1!",
      exchange: "COMEX",
      description: String(cols[7] || "100-Ounce Silver Futures"),
      price: roundPrice(price, 3),
      prevClose: Number.isFinite(prevCloseRaw) && prevCloseRaw > 0 ? roundPrice(prevCloseRaw, 3) : null,
      changeAbs: Number.isFinite(changeAbs) ? roundPrice(changeAbs, 3) : null,
      decimals: 3,
      changePct: Number.isFinite(changePct) ? Number(changePct.toFixed(2)) : null,
      updateMode,
      delaySeconds,
      volume: Number.isFinite(Number(cols[6])) ? Number(cols[6]) : null,
      fetchedAt: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

function parseBiquoteBarTimeMs(rawTime) {
  if (Number.isFinite(Number(rawTime)) && Number(rawTime) > 0) {
    const n = Number(rawTime);
    return n > 1e12 ? n : n * 1000;
  }
  if (typeof rawTime === "string" && rawTime.trim()) {
    const parsed = Date.parse(rawTime.includes("T") ? rawTime : `${rawTime.replace(" ", "T")}Z`);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

async function fetchIgWeekendIndex(item) {
  try {
    const res = await fetchWithTimeout(
      item.url,
      {
        method: "GET",
        headers: {
          Accept: "text/html,application/xhtml+xml",
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        },
      },
      5_000
    );
    if (!res.ok) return null;
    const html = await res.text();
    const pickField = (field) => {
      const m = html.match(new RegExp(`data-field="${field}"[^>]*>\\s*([-+]?[0-9.,]+)\\s*<`, "i"));
      if (!m) return null;
      const num = Number(m[1].replace(/,/g, ""));
      return Number.isFinite(num) ? num : null;
    };
    const bid = pickField("BID");
    const ofr = pickField("OFR");
    if (!Number.isFinite(bid) || bid <= 0) return null;
    const mid = Number.isFinite(ofr) && ofr > 0 ? (bid + ofr) / 2 : bid;
    const changeAbs = pickField("CPT");
    const changePct = pickField("CPC");
    return {
      key: item.key,
      name: item.name,
      symbol: "IG Weekend",
      price: Math.round(mid),
      exactPrice: roundPrice(mid, 1),
      changePct: Number.isFinite(changePct) ? Number(changePct.toFixed(2)) : null,
      changeAbs: Number.isFinite(changeAbs) ? roundPrice(changeAbs, 1) : null,
      delaySeconds: 0,
      description: item.description,
    };
  } catch {
    return null;
  }
}

async function fetchIndexFutureIndications() {
  const now = Date.now();
  if (memoryIndexIndicationsCache.data && now - memoryIndexIndicationsCache.fetchedAt < 30_000) {
    return memoryIndexIndicationsCache.data;
  }
  const igTargets = [
    {
      key: "dow",
      name: "Dow Jones",
      description: "IG Weekend Wall Street",
      url: "https://www.ig.com/de/indizes/maerkte-indizes/weekend-wall-street",
    },
    {
      key: "dax",
      name: "DAX",
      description: "IG Weekend Germany 40",
      url: "https://www.ig.com/de/indizes/maerkte-indizes/weekend-germany-40",
    },
    {
      key: "ndx",
      name: "Nasdaq 100",
      description: "IG Weekend US Tech 100",
      url: "https://www.ig.com/de/indizes/maerkte-indizes/weekend-us-tech-100-e1",
    },
  ];

  // 1. Primär: IG Weekend Indizes (echte Wochenend-Kurse Sa/So)
  const igResults = await Promise.all(igTargets.map(fetchIgWeekendIndex));
  const igValid = igResults.filter(Boolean);
  if (igValid.length === 3) {
    memoryIndexIndicationsCache = { fetchedAt: now, data: igValid };
    return igValid;
  }

  // 2. Fallback: TradingView Futures (werktags außerhalb der Handelszeiten)
  try {
    const res = await fetchWithTimeout(
      "https://scanner.tradingview.com/futures/scan",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "EWFiboPilot/2.0",
        },
        body: JSON.stringify({
          symbols: {
            tickers: ["CBOT_MINI:YM1!", "EUREX:FDAX1!", "CME_MINI:NQ1!"],
            query: { types: [] },
          },
          columns: ["name", "close", "change", "change_abs", "update_mode", "description"],
        }),
      },
      5_000
    );
    if (!res.ok) return igValid.length > 0 ? igValid : memoryIndexIndicationsCache.data || [];
    const json = await res.json().catch(() => null);
    const rows = Array.isArray(json?.data) ? json.data : [];
    const metaMap = {
      "CBOT_MINI:YM1!": { key: "dow", name: "Dow Jones", symbol: "YM1!" },
      "EUREX:FDAX1!": { key: "dax", name: "DAX", symbol: "FDAX1!" },
      "CME_MINI:NQ1!": { key: "ndx", name: "Nasdaq 100", symbol: "NQ1!" },
    };
    const items = [];
    for (const ticker of ["CBOT_MINI:YM1!", "EUREX:FDAX1!", "CME_MINI:NQ1!"]) {
      const meta = metaMap[ticker];
      const igMatch = igValid.find((x) => x.key === meta.key);
      if (igMatch) {
        items.push(igMatch);
        continue;
      }
      const row = rows.find((r) => r?.s === ticker);
      const cols = Array.isArray(row?.d) ? row.d : null;
      if (!cols) continue;
      const price = Number(cols[1]);
      if (!Number.isFinite(price) || price <= 0) continue;
      const changePct = Number(cols[2]);
      const changeAbs = Number(cols[3]);
      const updateMode = String(cols[4] || "");
      const m = updateMode.match(/delayed_streaming_(\d+)/i);
      const delaySeconds = m ? Number(m[1]) || 0 : /delayed/i.test(updateMode) ? 600 : 0;
      items.push({
        ...meta,
        price: Math.round(price),
        exactPrice: roundPrice(price, 2),
        changePct: Number.isFinite(changePct) ? Number(changePct.toFixed(2)) : null,
        changeAbs: Number.isFinite(changeAbs) ? roundPrice(changeAbs, 2) : null,
        delaySeconds,
        description: String(cols[5] || meta.name),
      });
    }
    memoryIndexIndicationsCache = { fetchedAt: now, data: items };
    return items;
  } catch {
    return igValid.length > 0 ? igValid : memoryIndexIndicationsCache.data || [];
  }
}

async function handleGetCryptoTicker(request, env) {
  const now = Date.now();
  if (memoryCryptoTickerCache.data && now - memoryCryptoTickerCache.fetchedAt < 8_000) {
    return jsonResponse(memoryCryptoTickerCache.data, 200, request, env);
  }
  try {
    const res = await fetchWithTimeout(
      "https://scanner.tradingview.com/crypto/scan",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "EWFiboPilot/2.0",
        },
        body: JSON.stringify({
          symbols: {
            tickers: ["BINANCE:BTCUSDT", "BINANCE:ETHUSDT"],
            query: { types: [] },
          },
          columns: ["name", "close", "change", "change_abs"],
        }),
      },
      5_000
    );
    if (!res.ok) {
      throw new Error(`Crypto Ticker HTTP ${res.status}`);
    }
    const json = await res.json().catch(() => null);
    const rows = Array.isArray(json?.data) ? json.data : [];
    const pick = (ticker, dec) => {
      const row = rows.find((r) => r?.s === ticker);
      const cols = Array.isArray(row?.d) ? row.d : null;
      if (!cols) return null;
      const price = Number(cols[1]);
      if (!Number.isFinite(price) || price <= 0) return null;
      const changePct = Number(cols[2]);
      const changeAbs = Number(cols[3]);
      return {
        price: roundPrice(price, dec),
        changePct: Number.isFinite(changePct) ? Number(changePct.toFixed(2)) : null,
        changeAbs: Number.isFinite(changeAbs) ? roundPrice(changeAbs, dec) : null,
      };
    };
    const payload = {
      ok: true,
      btc: pick("BINANCE:BTCUSDT", 0),
      eth: pick("BINANCE:ETHUSDT", 2),
      timestamp: new Date().toISOString(),
    };
    memoryCryptoTickerCache = { fetchedAt: now, data: payload };
    return jsonResponse(payload, 200, request, env);
  } catch (err) {
    if (memoryCryptoTickerCache.data) {
      return jsonResponse(memoryCryptoTickerCache.data, 200, request, env);
    }
    return jsonResponse({ ok: false, error: err.message || "Crypto-Ticker nicht erreichbar." }, 502, request, env);
  }
}

async function handleGetPrice(request, env) {
  const reqUrl = new URL(request.url);
  const symbol = sanitizeSymbol(reqUrl.searchParams.get("symbol") || "XAGUSD");
  const now = Date.now();
  const cached = memoryPriceCache.get(symbol);
  if (cached && now - cached.fetchedAt < cached.ttlMs) {
    return jsonResponse(cached.data, 200, request, env);
  }

  // 1. Primär: Biquote (kostenlos, ohne Rate-Limit, 5s Cache)
  try {
    const url = `https://biquote.io/api/${encodeURIComponent(symbol)}/ohlc?interval=1m&limit=2`;
    const res = await fetchWithTimeout(
      url,
      {
        method: "GET",
        headers: { Accept: "application/json", "User-Agent": "EWFiboPilot/2.0" },
      },
      8_000
    );
    if (!res.ok) {
      throw new Error(`Biquote Price ${symbol} HTTP ${res.status}`);
    }
    const data = await res.json();
    const latest = Array.isArray(data?.bars) ? data.bars[0] : null;
    const prev = Array.isArray(data?.bars) ? data.bars[1] : null;
    const price = Number(latest?.close);
    if (!Number.isFinite(price) || price <= 0) {
      throw new Error(`Kein gültiger ${symbol}-Kurs von Biquote erhalten.`);
    }
    const decimals = getDecimalsForSymbol(symbol, price);
    const prevClose = Number(prev?.close);
    const latestBarMs = parseBiquoteBarTimeMs(latest?.openTime ?? latest?.time ?? latest?.timestamp);
    const barAgeSec = latestBarMs > 0 ? Math.max(0, Math.round((now - latestBarMs) / 1000)) : 0;
    const marketClosed = latestBarMs > 0 && barAgeSec > 240; // > 4 Min kein neuer 1m-Bar = außerhalb der Handelszeiten
    let indication = null;
    let indexIndications = [];
    if (marketClosed) {
      const [silInd, idxInds] = await Promise.all([
        symbol === "XAGUSD" ? fetchSilverFutureIndication() : Promise.resolve(null),
        fetchIndexFutureIndications(),
      ]);
      indication = silInd;
      indexIndications = idxInds;
    }
    const payload = {
      ok: true,
      symbol,
      decimals,
      provider: `Biquote (${symbol})`,
      price: roundPrice(price, decimals),
      open: Number.isFinite(Number(latest?.open)) ? roundPrice(Number(latest.open), decimals) : roundPrice(price, decimals),
      high: Number.isFinite(Number(latest?.high)) ? roundPrice(Number(latest.high), decimals) : roundPrice(price, decimals),
      low: Number.isFinite(Number(latest?.low)) ? roundPrice(Number(latest.low), decimals) : roundPrice(price, decimals),
      prevClose: Number.isFinite(prevClose) && prevClose > 0 ? roundPrice(prevClose, decimals) : null,
      marketClosed,
      barAgeSec,
      barTimestamp: latestBarMs > 0 ? new Date(latestBarMs).toISOString() : null,
      indication,
      indexIndications,
      timestamp: new Date().toISOString(),
    };
    memoryPriceCache.set(symbol, { fetchedAt: now, ttlMs: marketClosed ? 15_000 : PRICE_CACHE_TTL_MS, data: payload });
    return jsonResponse(payload, 200, request, env);
  } catch (bqErr) {
    // 2. Fallback: Twelve Data /quote (für Aktien/EU-Ticker, 20s Cache wegen 8 req/min Free-Limit)
    if (env?.TWELVEDATA_API_KEY) {
      try {
        const tdSym = toTwelveDataSymbol(symbol);
        const tdUrl = `https://api.twelvedata.com/quote?symbol=${encodeURIComponent(
          tdSym
        )}&apikey=${encodeURIComponent(env.TWELVEDATA_API_KEY)}`;
        const tdRes = await fetchWithTimeout(
          tdUrl,
          { method: "GET", headers: { Accept: "application/json", "User-Agent": "EWFiboPilot/2.0" } },
          9_000
        );
        const tdData = await tdRes.json().catch(() => null);
        const price = Number(tdData?.close);
        if (!tdRes.ok || tdData?.status === "error" || !Number.isFinite(price) || price <= 0) {
          throw new Error(tdData?.message || `Twelve Data HTTP ${tdRes.status}`);
        }
        const decimals = getDecimalsForSymbol(symbol, price);
        const prevClose = Number(tdData?.previous_close);
        const payload = {
          ok: true,
          symbol,
          name: typeof tdData?.name === "string" ? tdData.name.trim() : null,
          decimals,
          provider: `Twelve Data (${tdSym})`,
          price: roundPrice(price, decimals),
          open: Number.isFinite(Number(tdData?.open)) ? roundPrice(Number(tdData.open), decimals) : roundPrice(price, decimals),
          high: Number.isFinite(Number(tdData?.high)) ? roundPrice(Number(tdData.high), decimals) : roundPrice(price, decimals),
          low: Number.isFinite(Number(tdData?.low)) ? roundPrice(Number(tdData.low), decimals) : roundPrice(price, decimals),
          prevClose: Number.isFinite(prevClose) && prevClose > 0 ? roundPrice(prevClose, decimals) : null,
          timestamp: new Date().toISOString(),
        };
        memoryPriceCache.set(symbol, { fetchedAt: now, ttlMs: 20_000, data: payload });
        return jsonResponse(payload, 200, request, env);
      } catch (tdErr) {
        return jsonResponse(
          {
            ok: false,
            error: `Symbol "${symbol}" nicht gefunden (${bqErr.message} · Twelve Data: ${tdErr.message})`,
          },
          502,
          request,
          env
        );
      }
    }

    return jsonResponse(
      { ok: false, error: bqErr.message || "Live-Kurs konnte nicht geladen werden." },
      502,
      request,
      env
    );
  }
}

async function handleGetOhlc(request, env) {
  const url = new URL(request.url);
  const symbol = sanitizeSymbol(url.searchParams.get("symbol") || "XAGUSD");
  const rawInterval = url.searchParams.get("interval") || "1h";
  const intervalMap = { "1": "1m", "15": "15m", "60": "1h", "240": "4h", D: "1d" };
  const mapped = intervalMap[rawInterval] || normalizeLiveTfLabel(rawInterval);
  const allowed = new Set(["1m", "5m", "15m", "30m", "1h", "4h", "1d"]);
  const interval = allowed.has(mapped) ? mapped : "1h";
  const limit = Math.min(250, Math.max(40, Number(url.searchParams.get("limit")) || 180));

  try {
    const { bars, provider } = await fetchAssetSeries(env, symbol, interval, limit);
    const last = bars[bars.length - 1];
    const decimals = getDecimalsForSymbol(symbol, last.close);
    const closes = bars.map((b) => b.close);
    const ema20Arr = calcEmaSeries(closes, 20);
    const ema50Arr = calcEmaSeries(closes, 50);

    const ema20 = [];
    const ema50 = [];
    for (let i = 0; i < bars.length; i++) {
      if (ema20Arr[i] !== null && ema20Arr[i] !== undefined) {
        ema20.push({ time: bars[i].time, value: roundPrice(ema20Arr[i], decimals) });
      }
      if (ema50Arr[i] !== null && ema50Arr[i] !== undefined) {
        ema50.push({ time: bars[i].time, value: roundPrice(ema50Arr[i], decimals) });
      }
    }

    return jsonResponse(
      {
        ok: true,
        symbol,
        decimals,
        provider,
        interval,
        livePrice: roundPrice(last.close, decimals),
        bars: bars.map((b) => ({
          time: b.time,
          open: roundPrice(b.open, decimals),
          high: roundPrice(b.high, decimals),
          low: roundPrice(b.low, decimals),
          close: roundPrice(b.close, decimals),
        })),
        ema20,
        ema50,
      },
      200,
      request,
      env
    );
  } catch (err) {
    return jsonResponse(
      { ok: false, error: err.message || "OHLC-Daten konnten nicht geladen werden." },
      502,
      request,
      env
    );
  }
}

// ---------------------------------------------------------------------------
// KV Favorites Helpers & Route Handlers (Geräteübergreifender Sync)
// ---------------------------------------------------------------------------

export function sanitizeFavoritesList(rawList) {
  if (!Array.isArray(rawList)) return DEFAULT_FAVORITES;
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    const symbol = sanitizeSymbol(typeof item === "string" ? item : item?.symbol);
    if (!symbol || seen.has(symbol)) continue;
    seen.add(symbol);
    const name = String(item?.name || symbol).trim().slice(0, 40) || symbol;
    const rawBadge = String(item?.badge || "").trim();
    const badge = (rawBadge || symbol.slice(0, 2)).slice(0, 4);
    const tvSymbol = String(item?.tvSymbol || symbol)
      .trim()
      .replace(/[^A-Za-z0-9:._/-]/g, "")
      .slice(0, 32) || symbol;
    out.push({ symbol, name, badge, tvSymbol });
    if (out.length >= MAX_FAVORITES) break;
  }
  return out.length > 0 ? out : DEFAULT_FAVORITES;
}

async function loadFavorites(env) {
  if (!env?.EW_HISTORY) return DEFAULT_FAVORITES;
  try {
    const stored = await env.EW_HISTORY.get(FAVORITES_KEY, "json");
    if (Array.isArray(stored) && stored.length > 0) {
      return sanitizeFavoritesList(stored);
    }
  } catch {
    // Fallback auf Defaults
  }
  return DEFAULT_FAVORITES;
}

async function handleGetFavorites(request, env) {
  try {
    const favorites = await loadFavorites(env);
    return jsonResponse({ ok: true, count: favorites.length, favorites }, 200, request, env);
  } catch (err) {
    return jsonResponse(
      { ok: false, error: err.message || "Favoriten konnten nicht geladen werden." },
      500,
      request,
      env
    );
  }
}

async function handlePutFavorites(request, env) {
  if (!env?.EW_HISTORY) {
    return jsonResponse(
      { ok: false, error: "KV-Namespace EW_HISTORY ist nicht gebunden." },
      500,
      request,
      env
    );
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: "Ungültiger JSON-Body." }, 400, request, env);
  }
  const list = Array.isArray(body?.favorites) ? body.favorites : Array.isArray(body) ? body : null;
  if (!list || list.length === 0) {
    return jsonResponse({ ok: false, error: "Mindestens 1 Favorit erforderlich." }, 400, request, env);
  }

  const favorites = sanitizeFavoritesList(list);
  try {
    await env.EW_HISTORY.put(FAVORITES_KEY, JSON.stringify(favorites));
    return jsonResponse({ ok: true, count: favorites.length, favorites }, 200, request, env);
  } catch (err) {
    return jsonResponse(
      { ok: false, error: err.message || "Favoriten konnten nicht gespeichert werden." },
      500,
      request,
      env
    );
  }
}

export function normalizeMtSymbol(raw) {
  let sym = String(raw || "")
    .toUpperCase()
    .trim()
    .replace(/\//g, "")
    .replace(/[+#]+$/g, "")
    .replace(/(\.M|\.PRO|\.RAW|\.ECN|\.C|\.STD|\.MICRO|_I|_SB|-ECN)$/i, "");
  if (sym === "SILVER" || sym === "XAG") sym = "XAGUSD";
  if (sym === "GOLD" || sym === "XAU") sym = "XAUUSD";
  return sanitizeSymbol(sym);
}

function buildMtStructureSignature(positions, orders) {
  const pSig = (positions || [])
    .map((p) => `${p.ticket}:${p.symbol}:${p.type}:${p.volume}:${p.sl ?? ""}:${p.tp ?? ""}`)
    .sort()
    .join("|");
  const oSig = (orders || [])
    .map((o) => `${o.ticket}:${o.symbol}:${o.type}:${o.volume}:${o.price}:${o.sl ?? ""}:${o.tp ?? ""}`)
    .sort()
    .join("|");
  return `${pSig}#${oSig}`;
}

function getEdgeCache() {
  return typeof caches !== "undefined" && caches?.default ? caches.default : null;
}

async function isMtAppActive() {
  const now = Date.now();
  if (memoryMtActiveLeaseUntil > now) return true;
  const cache = getEdgeCache();
  if (!cache || now - memoryMtActiveLeaseReadAt < 4_000) return false;
  memoryMtActiveLeaseReadAt = now;
  try {
    const res = await cache.match(MT_EDGE_LEASE_URL);
    if (!res) return false;
    const until = Number((await res.text()) || 0);
    if (Number.isFinite(until) && until > memoryMtActiveLeaseUntil) {
      memoryMtActiveLeaseUntil = until;
    }
    return memoryMtActiveLeaseUntil > now;
  } catch {
    return false;
  }
}

async function touchMtActiveLease() {
  const now = Date.now();
  memoryMtRefreshRequestedAt = now;
  if (memoryMtActiveLeaseUntil - now >= 60_000) return;
  const nextUntil = now + MT_ACTIVE_LEASE_TTL_MS;
  memoryMtActiveLeaseUntil = nextUntil;
  memoryMtActiveLeaseReadAt = now;
  const cache = getEdgeCache();
  if (!cache) return;
  try {
    await cache.put(
      MT_EDGE_LEASE_URL,
      new Response(String(nextUntil), {
        headers: { "Content-Type": "text/plain", "Cache-Control": "public, max-age=300" },
      })
    );
  } catch {
    // ignore
  }
}

async function loadMtState(env) {
  const now = Date.now();
  // 1. Frischer RAM-Stand (< 12s) direkt ausliefern
  if (memoryMtState.data && now - Math.max(memoryMtState.lastPushAt || 0, memoryMtState.lastEdgeReadAt || 0) < 12_000) {
    return memoryMtState.data;
  }
  // 2. Kostenloser Cloudflare Edge-Cache (Isolate-übergreifend, 0 KV-Vorgänge!)
  const cache = getEdgeCache();
  if (cache) {
    try {
      memoryMtState.lastEdgeReadAt = now;
      const edgeRes = await cache.match(MT_EDGE_STATE_URL);
      if (edgeRes) {
        const edgeData = await edgeRes.json();
        if (edgeData && typeof edgeData === "object") {
          const memTs = memoryMtState.data?.updatedAt ? Date.parse(memoryMtState.data.updatedAt) : 0;
          const edgeTs = edgeData.updatedAt ? Date.parse(edgeData.updatedAt) : 0;
          if (!memoryMtState.data || edgeTs >= memTs) {
            memoryMtState.data = edgeData;
            memoryMtState.structureSig = buildMtStructureSignature(edgeData.positions, edgeData.orders);
          }
          return memoryMtState.data;
        }
      }
    } catch {
      // ignore edge cache read error
    }
  }
  // 3. KV-Fallback nur bei kaltem Edge-Cache
  if (!env?.EW_HISTORY) return memoryMtState.data || null;
  try {
    const data = await env.EW_HISTORY.get(MT_STATE_KEY, "json");
    if (data && typeof data === "object") {
      const memTs = memoryMtState.data?.updatedAt ? Date.parse(memoryMtState.data.updatedAt) : 0;
      const kvTs = data.updatedAt ? Date.parse(data.updatedAt) : 0;
      if (!memoryMtState.data || kvTs >= memTs) {
        memoryMtState.data = data;
        memoryMtState.structureSig = buildMtStructureSignature(data.positions, data.orders);
      }
      return memoryMtState.data;
    }
    return memoryMtState.data || null;
  } catch {
    return memoryMtState.data || null;
  }
}

async function formatMtContextForSymbol(env, symbol) {
  const mt = await loadMtState(env);
  if (!mt) return "";
  const sym = sanitizeSymbol(symbol);
  const pos = (mt.positions || []).filter((p) => sanitizeSymbol(p.symbol) === sym);
  const ord = (mt.orders || []).filter((o) => sanitizeSymbol(o.symbol) === sym);
  if (pos.length === 0 && ord.length === 0) return "";
  return `\nAKTIVE METATRADER-5 POSITIONEN / ORDERS FÜR ${sym} (Stand: ${mt.updatedAt || "aktuell"}):\n${JSON.stringify(
    { positions: pos, orders: ord },
    null,
    2
  )}\nBerücksichtige diese echten offenen Positionen (Entry, SL, TP) kurz bei Invalidierungs- und Risiko-Hinweisen.\n`;
}

async function handleGetMtPing(request, env) {
  const now = Date.now();
  const ramRequested = memoryMtRefreshRequestedAt > (memoryMtState.lastPushAt || 0);
  const leaseActive = await isMtAppActive();
  const pushAgeMs = now - (memoryMtState.lastPushAt || 0);
  const refreshNeeded = ramRequested || (leaseActive && pushAgeMs >= 20_000);
  return jsonResponse({ ok: true, refreshNeeded, leaseActive }, 200, request, env);
}

async function handleGetMtState(request, env) {
  // App ist aktiv -> RAM-Signal + kostenloses Edge-Cache-Lease setzen (0 KV-Writes!)
  const reqUrl = new URL(request.url);
  if (reqUrl.searchParams.get("refresh") === "1" || !memoryMtState.data) {
    await touchMtActiveLease();
  }
  try {
    const state = await loadMtState(env);
    if (!state) {
      return jsonResponse(
        { ok: true, connected: false, updatedAt: null, account: null, positions: [], orders: [] },
        200,
        request,
        env
      );
    }
    return jsonResponse({ ok: true, connected: true, ...state }, 200, request, env);
  } catch (err) {
    return jsonResponse(
      { ok: false, error: err.message || "MT5-Status konnte nicht geladen werden." },
      500,
      request,
      env
    );
  }
}

async function handlePostMtState(request, env) {
  if (!env?.EW_HISTORY) {
    return jsonResponse(
      { ok: false, error: "KV-Namespace EW_HISTORY ist nicht gebunden." },
      500,
      request,
      env
    );
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: "Ungültiger JSON-Body von MT5." }, 400, request, env);
  }

  const numOrNull = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const posPriceOrNull = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };

  const positions = Array.isArray(body?.positions)
    ? body.positions
        .slice(0, 60)
        .map((p) => {
          const rawSymbol = String(p?.rawSymbol || p?.symbol || "").trim().slice(0, 32);
          const symbol = normalizeMtSymbol(rawSymbol);
          const type = String(p?.type || "BUY").toUpperCase().includes("SELL") ? "SELL" : "BUY";
          return {
            ticket: String(p?.ticket ?? "").slice(0, 32),
            symbol,
            rawSymbol: rawSymbol || symbol,
            type,
            volume: numOrNull(p?.volume) ?? 0,
            openPrice: posPriceOrNull(p?.openPrice),
            currentPrice: posPriceOrNull(p?.currentPrice),
            sl: posPriceOrNull(p?.sl),
            tp: posPriceOrNull(p?.tp),
            profit: numOrNull(p?.profit) ?? 0,
            swap: numOrNull(p?.swap) ?? 0,
            openTime: String(p?.openTime || "").slice(0, 32),
            comment: String(p?.comment || "").slice(0, 60),
          };
        })
        .filter((p) => p.symbol && p.openPrice !== null)
    : [];

  const orders = Array.isArray(body?.orders)
    ? body.orders
        .slice(0, 60)
        .map((o) => {
          const rawSymbol = String(o?.rawSymbol || o?.symbol || "").trim().slice(0, 32);
          const symbol = normalizeMtSymbol(rawSymbol);
          return {
            ticket: String(o?.ticket ?? "").slice(0, 32),
            symbol,
            rawSymbol: rawSymbol || symbol,
            type: String(o?.type || "LIMIT").toUpperCase().slice(0, 20),
            volume: numOrNull(o?.volume) ?? 0,
            price: posPriceOrNull(o?.price),
            sl: posPriceOrNull(o?.sl),
            tp: posPriceOrNull(o?.tp),
            comment: String(o?.comment || "").slice(0, 60),
          };
        })
        .filter((o) => o.symbol && o.price !== null)
    : [];

  let account = null;
  if (body?.account && typeof body.account === "object") {
    account = {
      currency: String(body.account.currency || "").trim().slice(0, 8),
      balance: numOrNull(body.account.balance),
      equity: numOrNull(body.account.equity),
      profit: numOrNull(body.account.profit),
      freeMargin: numOrNull(body.account.freeMargin),
      marginLevel: numOrNull(body.account.marginLevel),
    };
  }

  const payload = {
    updatedAt: new Date().toISOString(),
    source: "mt5-ea",
    account,
    positions,
    orders,
  };

  const nextSig = buildMtStructureSignature(positions, orders);
  const now = Date.now();
  const structureChanged = nextSig !== memoryMtState.structureSig;
  const shouldPersistKv =
    structureChanged ||
    !memoryMtState.lastKvWriteAt ||
    now - memoryMtState.lastKvWriteAt >= MT_KV_WRITE_INTERVAL_MS;

  memoryMtState.data = payload;
  memoryMtState.structureSig = nextSig;
  memoryMtState.lastPushAt = now;

  // Live-Stand sofort in den kostenlosen Cloudflare Edge-Cache schreiben (Isolate-übergreifend, 0 KV-Writes!)
  const cache = getEdgeCache();
  if (cache) {
    await cache
      .put(
        MT_EDGE_STATE_URL,
        new Response(JSON.stringify(payload), {
          headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" },
        })
      )
      .catch(() => {});
  }

  try {
    if (shouldPersistKv) {
      await env.EW_HISTORY.put(MT_STATE_KEY, JSON.stringify(payload));
      memoryMtState.lastKvWriteAt = now;
    }
    return jsonResponse(
      {
        ok: true,
        updatedAt: payload.updatedAt,
        positionsCount: positions.length,
        ordersCount: orders.length,
        kvPersisted: shouldPersistKv,
      },
      200,
      request,
      env
    );
  } catch (err) {
    return jsonResponse(
      { ok: false, error: err.message || "MT5-Status konnte nicht gespeichert werden." },
      500,
      request,
      env
    );
  }
}

// ---------------------------------------------------------------------------
// Info-Block: ForexFactory USD High-Impact Kalender (aktuelle + nächste Woche)
// ---------------------------------------------------------------------------

const FF_MONTH_SLUGS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function buildForexFactoryDayUrl(isoDate) {
  if (!isoDate) return "https://www.forexfactory.com/calendar";
  const m = String(isoDate).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return "https://www.forexfactory.com/calendar";
  const year = m[1];
  const monthIdx = Number(m[2]) - 1;
  const day = Number(m[3]);
  const mon = FF_MONTH_SLUGS[monthIdx];
  if (!mon || !day) return "https://www.forexfactory.com/calendar";
  return `https://www.forexfactory.com/calendar?day=${mon}${day}.${year}`;
}

async function fetchFfWeekJson(url) {
  try {
    const res = await fetchWithTimeout(
      url,
      {
        method: "GET",
        headers: {
          Accept: "application/json,text/plain,*/*",
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        },
        cf: { cacheTtl: 1800, cacheEverything: true },
      },
      8_000
    );
    if (!res.ok) return { ok: false, status: res.status, items: null };
    const data = await res.json();
    return { ok: Array.isArray(data), status: res.status, items: Array.isArray(data) ? data : null };
  } catch (err) {
    return { ok: false, status: err.message || "ERR", items: null };
  }
}

function parseFfXmlEvents(xmlText) {
  const out = [];
  const blocks = String(xmlText || "").match(/<event>[\s\S]*?<\/event>/gi) || [];
  const tag = (b, name) => {
    const m = b.match(new RegExp(`<${name}>\\s*(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?\\s*</${name}>`, "i"));
    return m ? m[1].trim() : "";
  };
  for (const b of blocks) {
    const country = tag(b, "country");
    const impact = tag(b, "impact");
    const title = tag(b, "title");
    const dateRaw = tag(b, "date"); // MM-DD-YYYY
    const timeRaw = tag(b, "time"); // z. B. 1:30pm (UTC/GMT im XML)
    const forecast = tag(b, "forecast");
    const previous = tag(b, "previous");
    const url = tag(b, "url");

    let isoDate = "";
    const dm = dateRaw.match(/^(\d{2})-(\d{2})-(\d{4})$/);
    if (dm) {
      let hh = 12;
      let mm = 0;
      const tm = timeRaw.match(/^(\d{1,2}):(\d{2})(am|pm)$/i);
      if (tm) {
        hh = Number(tm[1]) % 12;
        if (tm[3].toLowerCase() === "pm") hh += 12;
        mm = Number(tm[2]);
      }
      isoDate = `${dm[3]}-${dm[1]}-${dm[2]}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00Z`;
    }
    out.push({ title, country, impact, date: isoDate, forecast, previous, url });
  }
  return out;
}

async function fetchFfWeekXml(url) {
  try {
    const res = await fetchWithTimeout(
      url,
      {
        method: "GET",
        headers: {
          Accept: "application/xml,text/xml,*/*",
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        },
        cf: { cacheTtl: 1800, cacheEverything: true },
      },
      8_000
    );
    if (!res.ok) return { ok: false, status: res.status, items: null };
    const xml = await res.text();
    const items = parseFfXmlEvents(xml);
    return { ok: items.length > 0, status: res.status, items };
  } catch (err) {
    return { ok: false, status: err.message || "ERR", items: null };
  }
}

function getThisAndNextWeekRangeUtc(nowMs) {
  const d = new Date(nowMs);
  const utcDay = d.getUTCDay(); // 0=So..6=Sa
  const diffToMonday = utcDay === 0 ? -6 : 1 - utcDay;
  const mondayThis = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + diffToMonday, 0, 0, 0));
  const mondayNext = new Date(mondayThis.getTime() + 7 * 86_400_000);
  const sundayNext = new Date(mondayThis.getTime() + 14 * 86_400_000 - 1000);
  return {
    fromIso: mondayThis.toISOString(),
    toIso: sundayNext.toISOString(),
    nextWeekStartMs: mondayNext.getTime(),
  };
}

function formatTvEventVal(val, unit, scale) {
  if (val === null || val === undefined || val === "") return "";
  const num = Number(val);
  const s = Number.isFinite(num) ? String(num) : String(val);
  const u = String(unit || "").trim();
  const sc = String(scale || "").trim();
  return `${s}${sc}${u}`;
}

// Strikt die echten ForexFactory-Rot-Termine für USD (ohne orange Events wie ISM, Michigan, JOLTs, Home Sales)
const FF_RED_USD_EVENT_RE =
  /\b(non[- ]?farm|payroll|unemployment rate|average hourly earnings|inflation rate|cpi|core pce|pce price|ppi|interest rate|fed chair|powell|fomc|gdp|retail sales)\b/i;

async function fetchTradingViewUsdHighEvents(nowMs) {
  const { fromIso, toIso, nextWeekStartMs } = getThisAndNextWeekRangeUtc(nowMs);
  const url = `https://economic-calendar.tradingview.com/events?from=${encodeURIComponent(
    fromIso
  )}&to=${encodeURIComponent(toIso)}&countries=US`;
  try {
    const res = await fetchWithTimeout(
      url,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          Origin: "https://www.tradingview.com",
          Referer: "https://www.tradingview.com/",
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        },
      },
      9_000
    );
    if (!res.ok) return { ok: false, status: res.status, events: [] };
    const data = await res.json();
    const list = Array.isArray(data?.result) ? data.result : [];
    const events = list
      .filter((ev) => {
        if (String(ev?.country || "").toUpperCase() !== "US") return false;
        const title = String(ev?.title || "").trim();
        if (!FF_RED_USD_EVENT_RE.test(title)) return false;
        // Average Hourly Earnings hat bei TV manchmal importance=0, ist aber bei FF Rot
        return Number(ev?.importance) === 1 || /average hourly earnings/i.test(title);
      })
      .map((ev) => {
        const iso = String(ev.date || "").trim();
        const ms = Date.parse(iso) || 0;
        return {
          title: String(ev.title || "").trim(),
          country: "USD",
          impact: "High",
          date: iso,
          actual: formatTvEventVal(ev.actual, ev.unit, ev.scale),
          forecast: formatTvEventVal(ev.forecast, ev.unit, ev.scale),
          previous: formatTvEventVal(ev.previous, ev.unit, ev.scale),
          week: ms >= nextWeekStartMs ? "next" : "this",
          url: buildForexFactoryDayUrl(iso),
        };
      })
      .sort((a, b) => (Date.parse(a.date) || 0) - (Date.parse(b.date) || 0));
    return { ok: true, status: res.status, events };
  } catch (err) {
    return { ok: false, status: err.message || "ERR", events: [] };
  }
}

async function handleGetMarketInfo(request, env) {
  const now = Date.now();
  if (
    memoryFfCalendarCache.data &&
    Array.isArray(memoryFfCalendarCache.data.events) &&
    memoryFfCalendarCache.data.events.length > 0 &&
    now - memoryFfCalendarCache.fetchedAt < FF_CALENDAR_TTL_MS
  ) {
    return jsonResponse(memoryFfCalendarCache.data, 200, request, env);
  }

  if (env?.EW_HISTORY) {
    try {
      const stored = await env.EW_HISTORY.get(FF_CALENDAR_CACHE_KEY, "json");
      if (
        stored &&
        Array.isArray(stored.events) &&
        stored.events.length > 0 &&
        stored.fetchedAtMs &&
        now - stored.fetchedAtMs < FF_CALENDAR_TTL_MS
      ) {
        memoryFfCalendarCache = { fetchedAt: stored.fetchedAtMs, data: stored };
        return jsonResponse(stored, 200, request, env);
      }
    } catch {
      // ignore cache read error
    }
  }

  // Primär: TradingView Economic Calendar (aktuelle + nächste Woche, kein Cloudflare-429)
  const tvRes = await fetchTradingViewUsdHighEvents(now);
  let events = tvRes.ok ? tvRes.events : [];
  let source = "TradingView / ForexFactory";
  let nextWeekFeedAvailable = tvRes.ok;

  // Fallback: Faireconomy / ForexFactory JSON/XML
  if (events.length === 0) {
    let thisRes = await fetchFfWeekJson("https://nfs.faireconomy.media/ff_calendar_thisweek.json");
    if (!thisRes.ok) {
      const xmlRes = await fetchFfWeekXml("https://nfs.faireconomy.media/ff_calendar_thisweek.xml");
      if (xmlRes.ok) thisRes = xmlRes;
    }
    const nextRes = await fetchFfWeekJson("https://nfs.faireconomy.media/ff_calendar_nextweek.json");
    const mapWeek = (arr, weekTag) =>
      (Array.isArray(arr) ? arr : [])
        .filter(
          (ev) =>
            String(ev?.country || "").toUpperCase() === "USD" &&
            String(ev?.impact || "").toLowerCase() === "high"
        )
        .map((ev) => ({
          title: String(ev.title || "").trim(),
          country: "USD",
          impact: "High",
          date: String(ev.date || "").trim(),
          actual: "",
          forecast: String(ev.forecast || "").trim(),
          previous: String(ev.previous || "").trim(),
          week: weekTag,
          url: ev.url && String(ev.url).startsWith("http") ? ev.url : buildForexFactoryDayUrl(ev.date),
        }));
    events = [...mapWeek(thisRes.items, "this"), ...mapWeek(nextRes.items, "next")].sort(
      (a, b) => (Date.parse(a.date) || 0) - (Date.parse(b.date) || 0)
    );
    source = "ForexFactory";
    nextWeekFeedAvailable = Boolean(nextRes.ok);
  }

  const payload = {
    ok: true,
    source,
    fetchedAt: new Date(now).toISOString(),
    fetchedAtMs: now,
    nextWeekFeedAvailable,
    links: {
      thisWeek: "https://www.forexfactory.com/calendar?week=this",
      nextWeek: "https://www.forexfactory.com/calendar?week=next",
    },
    events,
  };

  if (events.length > 0) {
    memoryFfCalendarCache = { fetchedAt: now, data: payload };
    if (env?.EW_HISTORY) {
      await env.EW_HISTORY.put(FF_CALENDAR_CACHE_KEY, JSON.stringify(payload)).catch(() => {});
    }
  }

  return jsonResponse(payload, 200, request, env);
}

// ---------------------------------------------------------------------------
// Worker Entrypoint
// ---------------------------------------------------------------------------

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: buildCorsHeaders(request, env),
      });
    }

    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, "") || "/";

    if (request.method === "GET" && (pathname === "/" || pathname === "/health")) {
      return jsonResponse(
        {
          ok: true,
          service: "EW & Fibo Pilot Worker",
          multiAsset: true,
          kvBound: Boolean(env.EW_HISTORY),
          twelveDataConfigured: Boolean(env.TWELVEDATA_API_KEY),
          timestamp: new Date().toISOString(),
        },
        200,
        request,
        env
      );
    }

    // Alle übrigen Endpunkte sind per X-App-Token geschützt
    const auth = verifyAuth(request, env);
    if (!auth.ok) {
      return jsonResponse({ ok: false, error: auth.error }, auth.status, request, env);
    }

    if (request.method === "POST" && pathname === "/analyze") {
      return handleAnalyze(request, env);
    }

    if (request.method === "POST" && pathname === "/analyze-live") {
      return handleAnalyzeLive(request, env);
    }

    if (request.method === "POST" && pathname === "/chat") {
      return handleChat(request, env);
    }

    if (request.method === "GET" && pathname === "/history") {
      return handleGetHistory(request, env);
    }

    if (request.method === "DELETE" && pathname === "/history") {
      return handleClearHistory(request, env);
    }

    if (request.method === "GET" && pathname === "/favorites") {
      return handleGetFavorites(request, env);
    }

    if (request.method === "PUT" && pathname === "/favorites") {
      return handlePutFavorites(request, env);
    }

    if (request.method === "GET" && pathname === "/mt-ping") {
      return handleGetMtPing(request, env);
    }

    if (request.method === "GET" && pathname === "/mt-state") {
      return handleGetMtState(request, env);
    }

    if ((request.method === "POST" || request.method === "PUT") && pathname === "/mt-state") {
      return handlePostMtState(request, env);
    }

    if (request.method === "GET" && pathname === "/market-info") {
      return handleGetMarketInfo(request, env);
    }

    if (request.method === "GET" && pathname === "/ohlc") {
      return handleGetOhlc(request, env);
    }

    if (request.method === "GET" && pathname === "/price") {
      return handleGetPrice(request, env);
    }

    if (request.method === "GET" && pathname === "/crypto-ticker") {
      return handleGetCryptoTicker(request, env);
    }

    const deleteMatch = pathname.match(/^\/history\/([^/]+)$/);
    if (request.method === "DELETE" && deleteMatch) {
      const id = decodeURIComponent(deleteMatch[1]);
      return handleDeleteHistory(request, env, id);
    }

    return jsonResponse({ ok: false, error: "Route nicht gefunden." }, 404, request, env);
  },
};
