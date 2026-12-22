/**
 * EW & Fibo Pilot – Multi-Asset PWA Frontend
 * Fokus: Elliott-Wellen Top-3 & deterministische Fibonacci-Level für Rohstoffe, Forex, Krypto & Aktien
 */

const STORAGE_KEY = "silber_ew_settings_v1";
const CHAT_STORAGE_KEY = "silber_ew_chat_v1";
const LIVE_COOLDOWN_KEY = "silber_ew_live_cooldown_v1";
const DEFAULT_LIVE_COOLDOWN_MS = 30_000;
const MAX_CHAT_MESSAGES = 30;
const SHARE_DB_NAME = "silber-ew-share-db";
const SHARE_STORE_NAME = "shared-payload";
const MAX_QUEUE_IMAGES = 6;
const MAX_IMAGE_DIM = 1600;
const JPEG_QUALITY = 0.86;
const LABEL_OPTIONS = ["Chart", "Weekly", "Daily", "4H", "1H", "15m", "5m"];
const ALL_LIVE_TIMEFRAMES = ["1m", "5m", "15m", "1h", "4h", "1d"];
const DEFAULT_FAVORITES = [
  { symbol: "XAGUSD", name: "Silber", badge: "Ag", tvSymbol: "OANDA:XAGUSD" },
  { symbol: "XAUUSD", name: "Gold", badge: "Au", tvSymbol: "OANDA:XAUUSD" },
  { symbol: "BTCUSD", name: "Bitcoin", badge: "₿", tvSymbol: "BINANCE:BTCUSDT" },
  { symbol: "EURUSD", name: "EUR/USD", badge: "€", tvSymbol: "OANDA:EURUSD" },
  { symbol: "NVDA", name: "NVIDIA", badge: "NV", tvSymbol: "NASDAQ:NVDA" },
  { symbol: "AAPL", name: "Apple", badge: "AP", tvSymbol: "NASDAQ:AAPL" },
];
const DEFAULT_BLOCK_ORDER = ["mt5", "result", "chart", "info"];
const LIVE_MODES = {
  intraday: { label: "Intraday", short: "1m–15m", timeframes: ["1m", "5m", "15m"], chartInterval: "15" },
  standard: { label: "Standard", short: "15m–4h", timeframes: ["15m", "1h", "4h"], chartInterval: "60" },
  macro: { label: "Big Picture", short: "1h–1d", timeframes: ["1h", "4h", "1d"], chartInterval: "240" },
};

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const state = {
  workerUrl: "",
  appToken: "",
  activeSymbol: "XAGUSD",
  activeDecimals: 3,
  favorites: [...DEFAULT_FAVORITES],
  historyFilter: "current", // "current" | "all"
  useContext: true,
  chatIncludeContext: true,
  tvSymbol: "OANDA:XAGUSD",
  tvInterval: "60",
  tvHeight: 600,
  tvCollapsed: false,
  intakeCollapsed: true,
  resultCollapsed: false,
  mt5Collapsed: true,
  infoCollapsed: true,
  marketInfo: null,
  mt5OpenSymbols: new Set(),
  mt5Sort: { key: "time", dir: "desc" }, // Default: neueste oben
  blockOrder: [...DEFAULT_BLOCK_ORDER],
  navMode: "pills", // "pills" (1) | "dock" (2) | "tabs" (3) | "off"
  navFocusBlock: "all", // "all" | "mt5" | "result" | "chart" | "info"
  activeVisibleBlock: null,
  chartMode: "ew", // "ew" (Lightweight Charts + Overlays) | "tv" (TradingView Embed)
  liveMode: "standard", // "intraday" | "standard" | "macro"
  aiDepth: "fast", // "fast" (Standard-Flash) | "deep" (Pro + Reasoning)
  macShortcutName: "Silber EW Analyse (15m + 1h)",
  debugMode: false,
  debugLogs: [],
  ewScenarioRank: 1,
  ewShowWaves: true,
  ewShowFibos: true,
  ewShowEma: true,
  ewShowMt5: true,
  mt5Enabled: true,
  mt5State: null,
  mt5TimerId: null,
  ewChart: null,
  ewCandleSeries: null,
  ewWaveLineSeries: null,
  ewProjectionSeries: null,
  ewEma20Series: null,
  ewEma50Series: null,
  ewPriceLines: [],
  ewResizeObserver: null,
  ewLivePrice: null,
  ewLiveTimestamp: null,
  ewLastOhlc: null,
  ewRefreshTimerId: null,
  headerPriceTimerId: null,
  cryptoTickerTimerId: null,
  lastHeaderPrice: null,
  lightboxZoom: 100,
  chatMessages: [], // { role: "user" | "model", text, createdAt, modelUsed? }
  isChatting: false,
  isRecording: false,
  recognition: null,
  voiceBaseText: "",
  queue: [], // { id, dataUrl, base64, mimeType, label, source }
  history: [],
  activeEntryId: null,
  isAnalyzing: false,
  isShortcutRunning: false,
  shortcutStartedAt: 0,
  shortcutPollTimerId: null,
  shortcutBaselineEntryId: null,
  analyzeAbortController: null,
  analyzeStartedAt: 0,
  analyzeElapsedTimerId: null,
  favoritePrices: new Map(), // symbol -> { price, decimals, fetchedAt }
  draggedFavIndex: null,
  isSyncing: false,
  nextLiveAvailableAt: 0,
  liveCooldownTimerId: null,
  mt5CycleStartedAt: 0,
  mt5FollowupTimerIds: [],
  mt5Refreshing: false,
  deferredInstallPrompt: null,
};

// ---------------------------------------------------------------------------
// DOM References
// ---------------------------------------------------------------------------

const el = {
  brandBadge: document.getElementById("brandBadge"),
  symbolSwitcherWrap: document.getElementById("symbolSwitcherWrap"),
  symbolSwitcherBtn: document.getElementById("symbolSwitcherBtn"),
  activeSymbolText: document.getElementById("activeSymbolText"),
  symbolDropdown: document.getElementById("symbolDropdown"),
  symbolDropdownList: document.getElementById("symbolDropdownList"),
  openFavoritesBtn: document.getElementById("openFavoritesBtn"),
  headerLiveTicker: document.getElementById("headerLiveTicker"),
  headerLiveStaleDot: document.getElementById("headerLiveStaleDot"),
  headerLivePrice: document.getElementById("headerLivePrice"),
  headerIndicationPill: document.getElementById("headerIndicationPill"),
  headerIndicationPrice: document.getElementById("headerIndicationPrice"),
  headerIndicationChange: document.getElementById("headerIndicationChange"),
  headerIndicationAbs: document.getElementById("headerIndicationAbs"),
  headerIndicationPct: document.getElementById("headerIndicationPct"),
  headerIndexIndications: document.getElementById("headerIndexIndications"),
  headerIndexIndicationsInner: document.getElementById("headerIndexIndicationsInner"),
  headerCryptoPill: document.getElementById("headerCryptoPill"),
  headerBtcPrice: document.getElementById("headerBtcPrice"),
  headerBtcPct: document.getElementById("headerBtcPct"),
  headerEthPrice: document.getElementById("headerEthPrice"),
  headerEthPct: document.getElementById("headerEthPct"),
  openChatModalBtn: document.getElementById("openChatModalBtn"),
  menuBtn: document.getElementById("menuBtn"),
  appMenuDropdown: document.getElementById("appMenuDropdown"),
  menuFavoritesBtn: document.getElementById("menuFavoritesBtn"),
  favoritesCountBadge: document.getElementById("favoritesCountBadge"),
  menuHistoryBtn: document.getElementById("menuHistoryBtn"),
  installPwaBtn: document.getElementById("installPwaBtn"),
  syncBtn: document.getElementById("syncBtn"),
  syncIcon: document.getElementById("syncIcon"),
  openSettingsBtn: document.getElementById("openSettingsBtn"),
  navTopbarPills: document.getElementById("navTopbarPills"),
  navFloatingDock: document.getElementById("navFloatingDock"),
  navFocusTabs: document.getElementById("navFocusTabs"),
  menuNavModeGroup: document.getElementById("menuNavModeGroup"),
  navModeSelect: document.getElementById("navModeSelect"),
  setupBanner: document.getElementById("setupBanner"),
  bannerSetupBtn: document.getElementById("bannerSetupBtn"),
  primaryCol: document.getElementById("primaryCol"),

  liveChartSection: document.getElementById("liveChartSection"),
  liveChartHeading: document.getElementById("liveChartHeading"),
  chartModeGroup: document.getElementById("chartModeGroup"),
  tvSymbolSelect: document.getElementById("tvSymbolSelect"),
  tvTimeframeGroup: document.getElementById("tvTimeframeGroup"),
  tvSizeGroup: document.getElementById("tvSizeGroup"),
  toggleLiveChartBtn: document.getElementById("toggleLiveChartBtn"),
  ewOverlayBar: document.getElementById("ewOverlayBar"),
  ewScenarioGroup: document.getElementById("ewScenarioGroup"),
  ewShowWaves: document.getElementById("ewShowWaves"),
  ewShowFibos: document.getElementById("ewShowFibos"),
  ewShowEma: document.getElementById("ewShowEma"),
  ewShowMt5Wrap: document.getElementById("ewShowMt5Wrap"),
  ewShowMt5: document.getElementById("ewShowMt5"),
  mt5Section: document.getElementById("mt5Section"),
  toggleMt5Btn: document.getElementById("toggleMt5Btn"),
  mt5HeaderSummary: document.getElementById("mt5HeaderSummary"),
  mt5Body: document.getElementById("mt5Body"),
  infoSection: document.getElementById("infoSection"),
  toggleInfoBtn: document.getElementById("toggleInfoBtn"),
  infoHeaderSummary: document.getElementById("infoHeaderSummary"),
  infoBody: document.getElementById("infoBody"),
  ewLiveDistance: document.getElementById("ewLiveDistance"),
  tvWidgetWrap: document.getElementById("tvWidgetWrap"),
  ewChartContainer: document.getElementById("ewChartContainer"),
  tvWidgetContainer: document.getElementById("tvWidgetContainer"),
  tvResizeHandle: document.getElementById("tvResizeHandle"),

  tvShortcutRing: document.getElementById("tvShortcutRing"),
  runMacShortcutBtn: document.getElementById("runMacShortcutBtn"),
  tvShortcutSpinner: document.getElementById("tvShortcutSpinner"),
  tvShortcutLabel: document.getElementById("tvShortcutLabel"),
  useContextCheckbox: document.getElementById("useContextCheckbox"),
  contextTooltipWrap: document.getElementById("contextTooltipWrap"),
  contextPreviewText: document.getElementById("contextPreviewText"),
  aiDepthGroup: document.getElementById("aiDepthGroup"),
  liveModeGroup: document.getElementById("liveModeGroup"),
  liveAnalyzeRing: document.getElementById("liveAnalyzeRing"),
  liveAnalyzeBtn: document.getElementById("liveAnalyzeBtn"),
  liveAnalyzeSpinner: document.getElementById("liveAnalyzeSpinner"),
  liveAnalyzeLabel: document.getElementById("liveAnalyzeLabel"),
  stopAnalyzeBtn: document.getElementById("stopAnalyzeBtn"),
  liveErrorBox: document.getElementById("liveErrorBox"),

  resultSection: document.getElementById("resultSection"),
  toggleResultBtn: document.getElementById("toggleResultBtn"),
  resultBody: document.getElementById("resultBody"),
  emptyResultState: document.getElementById("emptyResultState"),
  emptyResultTitle: document.getElementById("emptyResultTitle"),
  resultBadges: document.getElementById("resultBadges"),
  resultTitle: document.getElementById("resultTitle"),
  resultMeta: document.getElementById("resultMeta"),
  resultPriceSymbol: document.getElementById("resultPriceSymbol"),
  resultPrice: document.getElementById("resultPrice"),
  resultPriceTime: document.getElementById("resultPriceTime"),
  resultSummary: document.getElementById("resultSummary"),
  resultLiveMetrics: document.getElementById("resultLiveMetrics"),
  resultIndicators: document.getElementById("resultIndicators"),
  countsContainer: document.getElementById("countsContainer"),
  resultContextUpdate: document.getElementById("resultContextUpdate"),

  historyModal: document.getElementById("historyModal"),
  closeHistoryModalBtn: document.getElementById("closeHistoryModalBtn"),
  historyFilterGroup: document.getElementById("historyFilterGroup"),
  historyFilterCurrentBtn: document.getElementById("historyFilterCurrentBtn"),
  clearSymbolHistoryBtn: document.getElementById("clearSymbolHistoryBtn"),
  clearSymbolHistoryLabel: document.getElementById("clearSymbolHistoryLabel"),
  clearAllHistoryBtn: document.getElementById("clearAllHistoryBtn"),
  historyCountBadge: document.getElementById("historyCountBadge"),
  historyList: document.getElementById("historyList"),

  favoritesModal: document.getElementById("favoritesModal"),
  closeFavoritesModalBtn: document.getElementById("closeFavoritesModalBtn"),
  addFavoriteForm: document.getElementById("addFavoriteForm"),
  favSymbolInput: document.getElementById("favSymbolInput"),
  favNameInput: document.getElementById("favNameInput"),
  addFavoriteBtn: document.getElementById("addFavoriteBtn"),
  addFavoriteSpinner: document.getElementById("addFavoriteSpinner"),
  addFavoriteBtnLabel: document.getElementById("addFavoriteBtnLabel"),
  favoriteFormStatus: document.getElementById("favoriteFormStatus"),
  favoritesList: document.getElementById("favoritesList"),

  settingsModal: document.getElementById("settingsModal"),
  closeSettingsBtn: document.getElementById("closeSettingsBtn"),
  settingsForm: document.getElementById("settingsForm"),
  workerUrlInput: document.getElementById("workerUrlInput"),
  appTokenInput: document.getElementById("appTokenInput"),
  toggleTokenBtn: document.getElementById("toggleTokenBtn"),
  macShortcutNameInput: document.getElementById("macShortcutNameInput"),
  debugModeCheckbox: document.getElementById("debugModeCheckbox"),
  mt5EnabledCheckbox: document.getElementById("mt5EnabledCheckbox"),
  testConnectionBtn: document.getElementById("testConnectionBtn"),
  testConnectionStatus: document.getElementById("testConnectionStatus"),

  debugLogPanel: document.getElementById("debugLogPanel"),
  debugLogOutput: document.getElementById("debugLogOutput"),
  copyDebugLogBtn: document.getElementById("copyDebugLogBtn"),
  clearDebugLogBtn: document.getElementById("clearDebugLogBtn"),

  lightboxModal: document.getElementById("lightboxModal"),
  lightboxDialog: document.getElementById("lightboxDialog"),
  lightboxTitle: document.getElementById("lightboxTitle"),
  lightboxImg: document.getElementById("lightboxImg"),
  lightboxZoomOutBtn: document.getElementById("lightboxZoomOutBtn"),
  lightboxZoomLabel: document.getElementById("lightboxZoomLabel"),
  lightboxZoomInBtn: document.getElementById("lightboxZoomInBtn"),
  lightboxZoomResetBtn: document.getElementById("lightboxZoomResetBtn"),
  closeLightboxBtn: document.getElementById("closeLightboxBtn"),

  chatModal: document.getElementById("chatModal"),
  chatHeading: document.getElementById("chatHeading"),
  closeChatModalBtn: document.getElementById("closeChatModalBtn"),
  chatContextTooltipWrap: document.getElementById("chatContextTooltipWrap"),
  chatContextBadge: document.getElementById("chatContextBadge"),
  clearChatBtn: document.getElementById("clearChatBtn"),
  chatIncludeContext: document.getElementById("chatIncludeContext"),
  chatContextHint: document.getElementById("chatContextHint"),
  chatQuickPrompts: document.getElementById("chatQuickPrompts"),
  chatMessages: document.getElementById("chatMessages"),
  chatVoiceStatus: document.getElementById("chatVoiceStatus"),
  chatVoiceStatusText: document.getElementById("chatVoiceStatusText"),
  chatForm: document.getElementById("chatForm"),
  chatInput: document.getElementById("chatInput"),
  chatMicBtn: document.getElementById("chatMicBtn"),
  chatMicLabel: document.getElementById("chatMicLabel"),
  chatSendBtn: document.getElementById("chatSendBtn"),
  chatSendSpinner: document.getElementById("chatSendSpinner"),
  chatSendLabel: document.getElementById("chatSendLabel"),

  toastContainer: document.getElementById("toastContainer"),
};

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizeUrl(url) {
  return String(url || "").trim().replace(/\/+$/, "");
}

function sanitizeSymbol(raw) {
  const cleaned = String(raw || "XAGUSD")
    .toUpperCase()
    .trim()
    .replace(/\//g, "")
    .replace(/[^A-Z0-9._:-]/g, "")
    .slice(0, 24);
  return cleaned || "XAGUSD";
}

function getDecimalsForSymbol(symbol, samplePrice = null) {
  const sym = sanitizeSymbol(symbol);
  if (sym === "XAGUSD") return 3;
  if (/^[A-Z]{6}$/.test(sym) && !sym.startsWith("XA") && !sym.startsWith("BTC") && !sym.startsWith("ETH")) {
    if (sym.endsWith("JPY")) return 3;
    return 5;
  }
  if (Number.isFinite(samplePrice) && samplePrice > 0 && samplePrice < 3) {
    return 5;
  }
  return 2;
}

function formatPrice(value, decimals = state.activeDecimals) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return "—";
  const dec = Number.isFinite(decimals) ? decimals : 2;
  return num.toFixed(dec);
}

function getActiveFavorite() {
  return (
    state.favorites.find((f) => f.symbol === state.activeSymbol) || {
      symbol: state.activeSymbol,
      name: state.activeSymbol,
      badge: state.activeSymbol.slice(0, 2),
      tvSymbol: state.activeSymbol,
    }
  );
}

function getSymbolHistory(symbol = state.activeSymbol) {
  const sym = sanitizeSymbol(symbol);
  return state.history.filter((i) => sanitizeSymbol(i.symbol || "XAGUSD") === sym);
}

function formatDateTime(isoString) {
  if (!isoString) return "";
  try {
    const d = new Date(isoString);
    return new Intl.DateTimeFormat("de-DE", {
      day: "2-digit",
      month: "2-digit",
      year: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(d);
  } catch {
    return isoString;
  }
}

function formatTimeHms(isoOrDate) {
  if (!isoOrDate) return "";
  try {
    const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
    if (Number.isNaN(d.getTime())) return "";
    return new Intl.DateTimeFormat("de-DE", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).format(d);
  } catch {
    return "";
  }
}

function formatRelativeAge(isoString) {
  if (!isoString) return "";
  const ts = Date.parse(isoString);
  if (!Number.isFinite(ts)) return "";
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60_000));
  if (diffMin < 1) return "gerade eben";
  if (diffMin < 60) return `vor ${diffMin} Min`;
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 24) return `vor ${diffH} h`;
  const diffD = Math.floor(diffH / 24);
  return diffD === 1 ? "vor 1 Tag" : `vor ${diffD} Tagen`;
}

function biasLabel(bias) {
  if (bias === "bullish") return "Bullish";
  if (bias === "bearish") return "Bearish";
  return "Neutral";
}

function biasPillClass(bias) {
  if (bias === "bullish") return "pill-bull";
  if (bias === "bearish") return "pill-bear";
  return "pill-neutral";
}

function sourceLabel(source) {
  if (source === "live-hybrid") return "Live + Croc";
  if (source === "live-ohlc") return "Live OHLC";
  if (source === "macos-shortcut") return "macOS Kurzbefehl";
  if (source === "tradingview") return "TradingView";
  if (source === "share-target") return "Share-Target";
  return "PWA";
}

const EW_DEGREE_INFO = [
  ["grand supercycle", "Grand Supercycle: Jahrzehnte–Jahrhunderte (Jahres-/Monatschart)"],
  ["supercycle", "Supercycle: Jahre–Jahrzehnte (Monats-/Wochenchart)"],
  ["cycle", "Cycle: Monate–Jahre (Wochen-/Tageschart)"],
  ["primary", "Primary: Wochen–Monate (Tages-/Wochenchart)"],
  ["intermediate", "Intermediate: Tage–Wochen (4h–1D Chart)"],
  ["minor", "Minor: Stunden–Tage (1h–4h Chart)"],
  ["subminuette", "Subminuette: Sekunden–Minuten (1m–5m Chart)"],
  ["minuette", "Minuette: Minuten (5m–15m Chart)"],
  ["minute", "Minute: Minuten–Stunden (15m–1h Chart)"],
  ["micro", "Micro: Ultrakurzfristig (1m Chart)"],
];

function getDegreeTooltip(degreeRaw) {
  const lower = String(degreeRaw || "").toLowerCase();
  const matches = [];
  for (const [key, desc] of EW_DEGREE_INFO) {
    if (lower.includes(key)) {
      // Verhindern, dass "supercycle" doppelt bei "grand supercycle" oder "minute" bei "minuette" matcht
      if (key === "supercycle" && lower.includes("grand supercycle")) continue;
      if (key === "cycle" && lower.includes("supercycle")) continue;
      if (key === "minuette" && lower.includes("subminuette")) continue;
      matches.push(desc);
    }
  }
  if (matches.length > 0) {
    return matches.join(" · ");
  }
  return `Elliott-Wellen-Grad (${degreeRaw || "n/a"}): zeitliche Einordnung der aktuellen Wellenstruktur.`;
}

function showToast(message, type = "info") {
  const toast = document.createElement("div");
  toast.className = `toast ${type}`;
  toast.textContent = message;
  el.toastContainer.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = "0";
    toast.style.transition = "opacity 0.25s ease";
    setTimeout(() => toast.remove(), 260);
  }, 3600);
}

function setSyncPill() {
  // Verbunden-Badge wurde aus dem Header entfernt
}

// ---------------------------------------------------------------------------
// Settings Persistence
// ---------------------------------------------------------------------------

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    state.workerUrl = normalizeUrl(parsed.workerUrl || "");
    state.appToken = String(parsed.appToken || "").trim();
    if (typeof parsed.activeSymbol === "string" && parsed.activeSymbol.trim()) {
      state.activeSymbol = sanitizeSymbol(parsed.activeSymbol);
      state.activeDecimals = getDecimalsForSymbol(state.activeSymbol);
    }
    if (Array.isArray(parsed.favorites) && parsed.favorites.length > 0) {
      state.favorites = parsed.favorites;
    }
    state.useContext = parsed.useContext !== false;
    if (typeof parsed.tvSymbol === "string" && parsed.tvSymbol.trim()) {
      state.tvSymbol = parsed.tvSymbol.trim();
    }
    if (typeof parsed.tvInterval === "string" && parsed.tvInterval.trim()) {
      state.tvInterval = parsed.tvInterval.trim();
    }
    if (Number.isFinite(Number(parsed.tvHeight))) {
      state.tvHeight = Math.min(960, Math.max(280, Math.round(Number(parsed.tvHeight))));
    }
    if (typeof parsed.tvCollapsed === "boolean") {
      state.tvCollapsed = parsed.tvCollapsed;
    }
    if (typeof parsed.intakeCollapsed === "boolean") {
      state.intakeCollapsed = parsed.intakeCollapsed;
    }
    if (typeof parsed.resultCollapsed === "boolean") {
      state.resultCollapsed = parsed.resultCollapsed;
    }
    if (typeof parsed.mt5Collapsed === "boolean") {
      state.mt5Collapsed = parsed.mt5Collapsed;
    }
    if (typeof parsed.infoCollapsed === "boolean") {
      state.infoCollapsed = parsed.infoCollapsed;
    }
    if (Array.isArray(parsed.blockOrder)) {
      const valid = parsed.blockOrder.filter((id) => DEFAULT_BLOCK_ORDER.includes(id));
      for (const id of DEFAULT_BLOCK_ORDER) {
        if (!valid.includes(id)) valid.push(id);
      }
      state.blockOrder = valid;
    }
    if (parsed.chartMode === "ew" || parsed.chartMode === "tv") {
      state.chartMode = parsed.chartMode;
    }
    if (LIVE_MODES[parsed.liveMode]) {
      state.liveMode = parsed.liveMode;
    }
    if (parsed.aiDepth === "fast" || parsed.aiDepth === "deep") {
      state.aiDepth = parsed.aiDepth;
    }
    if (typeof parsed.macShortcutName === "string" && parsed.macShortcutName.trim()) {
      state.macShortcutName = parsed.macShortcutName.trim();
    }
    if (typeof parsed.debugMode === "boolean") {
      state.debugMode = parsed.debugMode;
    }
    if (typeof parsed.ewShowWaves === "boolean") {
      state.ewShowWaves = parsed.ewShowWaves;
    }
    if (typeof parsed.ewShowFibos === "boolean") {
      state.ewShowFibos = parsed.ewShowFibos;
    }
    if (typeof parsed.ewShowEma === "boolean") {
      state.ewShowEma = parsed.ewShowEma;
    }
    if (typeof parsed.ewShowMt5 === "boolean") {
      state.ewShowMt5 = parsed.ewShowMt5;
    }
    if (typeof parsed.mt5Enabled === "boolean") {
      state.mt5Enabled = parsed.mt5Enabled;
    }
    if (["pills", "dock", "tabs", "off"].includes(parsed.navMode)) {
      state.navMode = parsed.navMode;
    }
  } catch {
    // ignore corrupt storage
  }
}

function saveSettings() {
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      workerUrl: state.workerUrl,
      appToken: state.appToken,
      activeSymbol: state.activeSymbol,
      favorites: state.favorites,
      useContext: state.useContext,
      tvSymbol: state.tvSymbol,
      tvInterval: state.tvInterval,
      tvHeight: state.tvHeight,
      tvCollapsed: state.tvCollapsed,
      intakeCollapsed: state.intakeCollapsed,
      resultCollapsed: state.resultCollapsed,
      mt5Collapsed: state.mt5Collapsed,
      infoCollapsed: state.infoCollapsed,
      blockOrder: state.blockOrder,
      chartMode: state.chartMode,
      liveMode: state.liveMode,
      aiDepth: state.aiDepth,
      macShortcutName: state.macShortcutName,
      debugMode: state.debugMode,
      ewShowWaves: state.ewShowWaves,
      ewShowFibos: state.ewShowFibos,
      ewShowEma: state.ewShowEma,
      ewShowMt5: state.ewShowMt5,
      mt5Enabled: state.mt5Enabled,
      navMode: state.navMode,
    })
  );
}

function updateDebugUI() {
  el.debugLogPanel.classList.toggle("hidden", !state.debugMode);
  if (state.debugLogs.length === 0) {
    el.debugLogOutput.textContent = "Debug-Logging aktiv. Starte eine Analyse, um Modell-Auswahl, Versuche & Zeiten zu sehen.";
  } else {
    el.debugLogOutput.textContent = state.debugLogs.join("\n\n");
    el.debugLogOutput.scrollTop = el.debugLogOutput.scrollHeight;
  }
}

function appendDebugLog(title, details) {
  if (!state.debugMode) return;
  const ts = formatTimeHms(new Date());
  const body =
    typeof details === "string" ? details : JSON.stringify(details, null, 2);
  state.debugLogs.push(`[${ts}] ${title}\n${body}`);
  if (state.debugLogs.length > 25) {
    state.debugLogs = state.debugLogs.slice(-25);
  }
  updateDebugUI();
}

function isConfigured() {
  return Boolean(state.workerUrl && state.appToken);
}

function applyBlockOrder() {
  if (!el.primaryCol) return;
  const blocks = new Map();
  el.primaryCol.querySelectorAll(":scope > .layout-block[data-block-id]").forEach((node) => {
    blocks.set(node.getAttribute("data-block-id"), node);
  });
  for (const id of state.blockOrder) {
    const node = blocks.get(id);
    if (node) el.primaryCol.appendChild(node);
  }
  applyTvHeight();
  renderBlockNavigation();
}

// ---------------------------------------------------------------------------
// Block-Navigation (Varianten 1: Topbar-Pills · 2: Mini-Dock · 3: Fokus-Tabs)
// ---------------------------------------------------------------------------

const NAV_BLOCK_META = {
  mt5: { id: "mt5", label: "MT5", icon: "📊" },
  result: { id: "result", label: "Analyse", icon: "📐" },
  chart: { id: "chart", label: "Chart", icon: "📈" },
  info: { id: "info", label: "Makro", icon: "📅" },
};

function getVisibleNavBlocks() {
  const mt5Visible = Boolean(state.mt5Enabled && state.mt5State && state.mt5State.connected);
  return state.blockOrder
    .filter((id) => NAV_BLOCK_META[id] && (id !== "mt5" || mt5Visible))
    .map((id) => NAV_BLOCK_META[id]);
}

function getBlockElement(blockId) {
  return el.primaryCol?.querySelector(`:scope > .layout-block[data-block-id="${blockId}"]`) || null;
}

function expandBlockIfCollapsed(blockId) {
  let changed = false;
  if (blockId === "mt5" && state.mt5Collapsed) {
    state.mt5Collapsed = false;
    changed = true;
  } else if (blockId === "result" && state.resultCollapsed) {
    state.resultCollapsed = false;
    changed = true;
  } else if (blockId === "chart" && state.tvCollapsed) {
    state.tvCollapsed = false;
    changed = true;
  } else if (blockId === "info" && state.infoCollapsed) {
    state.infoCollapsed = false;
    changed = true;
  }
  if (changed) {
    saveSettings();
    applySectionCollapseUI();
    if (blockId === "chart") {
      renderTradingViewWidget();
    }
  }
}

function syncDesktopStickyChartOffset() {
  const sticky = document.querySelector(".sticky-chrome");
  if (!sticky) return;
  const topPx = Math.max(80, Math.round(sticky.offsetHeight + 10));
  document.documentElement.style.setProperty("--sticky-chart-top", `${topPx}px`);
}

function applyNavFocusVisibility() {
  if (!el.primaryCol) return;
  const isTabMode = state.navMode === "tabs";
  const focus = isTabMode ? state.navFocusBlock : "all";
  el.primaryCol.classList.toggle("nav-single-focus", isTabMode && focus !== "all");
  el.primaryCol.querySelectorAll(":scope > .layout-block[data-block-id]").forEach((node) => {
    const id = node.getAttribute("data-block-id");
    const hide = isTabMode && focus !== "all" && id !== focus;
    node.classList.toggle("nav-tab-hidden", hide);
  });
  syncDesktopStickyChartOffset();
  if (state.ewChart && el.ewChartContainer) {
    requestAnimationFrame(() => {
      if (state.ewChart && el.ewChartContainer) {
        state.ewChart.applyOptions({ width: Math.max(260, el.ewChartContainer.clientWidth) });
      }
    });
  }
}

function jumpToBlock(blockId) {
  if (blockId === "top") {
    window.scrollTo({ top: 0, behavior: "smooth" });
    return;
  }
  expandBlockIfCollapsed(blockId);
  const node = getBlockElement(blockId);
  if (!node) return;
  const sticky = document.querySelector(".sticky-chrome");
  const offset = (sticky ? sticky.offsetHeight : 0) + 10;
  const top = Math.max(0, window.scrollY + node.getBoundingClientRect().top - offset);
  window.scrollTo({ top, behavior: "smooth" });
  state.activeVisibleBlock = blockId;
  syncActiveNavHighlights();
}

function syncActiveNavHighlights() {
  const activeId = state.activeVisibleBlock;
  el.navTopbarPills?.querySelectorAll("[data-nav-target]").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-nav-target") === activeId);
  });
  el.navFloatingDock?.querySelectorAll("[data-nav-target]").forEach((btn) => {
    const target = btn.getAttribute("data-nav-target");
    btn.classList.toggle("active", target !== "top" && target === activeId);
  });
}

function updateActiveBlockFromScroll() {
  if (state.navMode !== "pills" && state.navMode !== "dock") return;
  const sticky = document.querySelector(".sticky-chrome");
  const threshold = (sticky ? sticky.offsetHeight : 0) + 40;
  const blocks = getVisibleNavBlocks();
  let bestId = blocks[0]?.id || null;
  for (const b of blocks) {
    const node = getBlockElement(b.id);
    if (!node || node.classList.contains("hidden")) continue;
    const rect = node.getBoundingClientRect();
    if (rect.top <= threshold) {
      bestId = b.id;
    }
  }
  if (bestId !== state.activeVisibleBlock) {
    state.activeVisibleBlock = bestId;
    syncActiveNavHighlights();
  }
}

function setNavMode(mode, notify = false) {
  if (!["pills", "dock", "tabs", "off"].includes(mode)) return;
  state.navMode = mode;
  if (mode !== "tabs") {
    state.navFocusBlock = "all";
  }
  saveSettings();
  renderBlockNavigation();
  if (notify) {
    const names = {
      pills: "Navigation 1: Topbar-Pills",
      dock: "Navigation 2: Mini-Dock",
      tabs: "Navigation 3: Fokus-Tabs",
      off: "Navigation ausgeblendet",
    };
    showToast(names[mode] || mode, "info");
  }
}

function renderBlockNavigation() {
  const mode = state.navMode || "pills";
  const blocks = getVisibleNavBlocks();

  if (mode === "tabs" && state.navFocusBlock !== "all" && !blocks.some((b) => b.id === state.navFocusBlock)) {
    state.navFocusBlock = "all";
  }

  document.body.classList.toggle("has-bottom-dock", mode === "dock");
  el.navTopbarPills?.classList.toggle("hidden", mode !== "pills");
  el.navFloatingDock?.classList.toggle("hidden", mode !== "dock");
  el.navFocusTabs?.classList.toggle("hidden", mode !== "tabs");

  el.menuNavModeGroup?.querySelectorAll("[data-nav-mode]").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-nav-mode") === mode);
  });
  if (el.navModeSelect) {
    el.navModeSelect.value = mode;
  }

  if (mode === "pills" && el.navTopbarPills) {
    el.navTopbarPills.innerHTML = blocks
      .map(
        (b) =>
          `<button type="button" class="nav-pill-btn${state.activeVisibleBlock === b.id ? " active" : ""}" data-nav-target="${b.id}" title="Zu ${b.label} springen">${b.label}</button>`
      )
      .join("");
  }

  if (mode === "dock" && el.navFloatingDock) {
    el.navFloatingDock.innerHTML =
      blocks
        .map(
          (b) =>
            `<button type="button" class="nav-dock-btn${state.activeVisibleBlock === b.id ? " active" : ""}" data-nav-target="${b.id}" title="Zu ${b.label} springen"><span class="nav-dock-ico">${b.icon}</span><span>${b.label}</span></button>`
        )
        .join("") +
      `<div class="nav-dock-sep" aria-hidden="true"></div>` +
      `<button type="button" class="nav-dock-btn" data-nav-target="top" title="Nach oben"><span class="nav-dock-ico">↑</span><span>Oben</span></button>`;
  }

  if (mode === "tabs" && el.navFocusTabs) {
    const tabItems = [{ id: "all", label: "Alle" }, ...blocks];
    el.navFocusTabs.innerHTML = tabItems
      .map(
        (t) =>
          `<button type="button" role="tab" aria-selected="${state.navFocusBlock === t.id ? "true" : "false"}" class="nav-tab-btn${state.navFocusBlock === t.id ? " active" : ""}" data-nav-tab="${t.id}">${t.label}</button>`
      )
      .join("");
  }

  applyNavFocusVisibility();
  if (mode === "pills" || mode === "dock") {
    updateActiveBlockFromScroll();
  }
}

function wireBlockDragAndDrop() {
  if (!el.primaryCol) return;
  let draggingId = null;
  let dropTargetId = null;
  let dropPosition = "after"; // "before" | "after"

  const clearIndicators = () => {
    el.primaryCol.querySelectorAll(":scope > .layout-block").forEach((n) => {
      n.classList.remove("block-dragging", "block-drop-before", "block-drop-after");
    });
  };

  el.primaryCol.addEventListener("pointerdown", (startEv) => {
    const handle = startEv.target.closest(".block-drag-handle[data-drag-block]");
    if (!handle) return;
    startEv.preventDefault();
    draggingId = handle.getAttribute("data-drag-block");
    const draggedEl = el.primaryCol.querySelector(`:scope > .layout-block[data-block-id="${draggingId}"]`);
    if (!draggedEl) {
      draggingId = null;
      return;
    }

    draggedEl.classList.add("block-dragging");
    document.body.style.cursor = "grabbing";
    try {
      handle.setPointerCapture(startEv.pointerId);
    } catch {
      // ignore
    }

    const onMove = (ev) => {
      if (!draggingId) return;
      const siblings = Array.from(el.primaryCol.querySelectorAll(":scope > .layout-block[data-block-id]")).filter(
        (n) => n.getAttribute("data-block-id") !== draggingId
      );
      siblings.forEach((n) => n.classList.remove("block-drop-before", "block-drop-after"));
      dropTargetId = null;

      for (const sib of siblings) {
        const rect = sib.getBoundingClientRect();
        if (ev.clientY >= rect.top - 24 && ev.clientY <= rect.bottom + 24) {
          dropTargetId = sib.getAttribute("data-block-id");
          dropPosition = ev.clientY < rect.top + rect.height / 2 ? "before" : "after";
          sib.classList.add(dropPosition === "before" ? "block-drop-before" : "block-drop-after");
          break;
        }
      }
    };

    const onEnd = () => {
      document.body.style.cursor = "";
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);

      if (draggingId && dropTargetId && draggingId !== dropTargetId) {
        const next = state.blockOrder.filter((id) => id !== draggingId);
        const targetIdx = next.indexOf(dropTargetId);
        if (targetIdx !== -1) {
          const insertIdx = dropPosition === "before" ? targetIdx : targetIdx + 1;
          next.splice(insertIdx, 0, draggingId);
          state.blockOrder = next;
          saveSettings();
          applyBlockOrder();
        }
      }
      clearIndicators();
      draggingId = null;
      dropTargetId = null;
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  });
}

function applySectionCollapseUI() {
  if (el.liveChartSection) {
    el.liveChartSection.classList.toggle("is-collapsed", state.tvCollapsed);
  }
  if (el.toggleLiveChartBtn) {
    el.toggleLiveChartBtn.setAttribute("aria-expanded", String(!state.tvCollapsed));
    el.toggleLiveChartBtn.title = state.tvCollapsed ? "Live-Chart ausklappen" : "Live-Chart einklappen";
  }

  if (el.resultSection && el.resultBody && el.toggleResultBtn) {
    el.resultSection.classList.toggle("is-collapsed", state.resultCollapsed);
    el.resultBody.classList.toggle("hidden", state.resultCollapsed);
    el.toggleResultBtn.setAttribute("aria-expanded", String(!state.resultCollapsed));
    el.toggleResultBtn.title = state.resultCollapsed ? "Analyse-Ergebnis ausklappen" : "Analyse-Ergebnis einklappen";
  }

  if (el.mt5Section && el.mt5Body && el.toggleMt5Btn) {
    el.mt5Section.classList.toggle("is-collapsed", state.mt5Collapsed);
    el.mt5Body.classList.toggle("hidden", state.mt5Collapsed);
    el.toggleMt5Btn.setAttribute("aria-expanded", String(!state.mt5Collapsed));
    el.toggleMt5Btn.title = state.mt5Collapsed ? "MT5-Details ausklappen" : "MT5-Details einklappen";
  }

  if (el.infoSection && el.infoBody && el.toggleInfoBtn) {
    el.infoSection.classList.toggle("is-collapsed", state.infoCollapsed);
    el.infoBody.classList.toggle("hidden", state.infoCollapsed);
    el.toggleInfoBtn.setAttribute("aria-expanded", String(!state.infoCollapsed));
    el.toggleInfoBtn.title = state.infoCollapsed ? "Info-Block ausklappen" : "Info-Block einklappen";
  }
}

function updateConfigurationUI() {
  const configured = isConfigured();
  el.setupBanner.classList.toggle("hidden", configured);
  if (!configured) {
    setSyncPill("Setup fehlt", "pill-gold");
  }
  updateAnalyzeButtonState();
}

// ---------------------------------------------------------------------------
// Image Processing (Client-Side Resize & Compression)
// ---------------------------------------------------------------------------

function readBlobAsImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Bild konnte nicht dekodiert werden."));
    };
    img.src = url;
  });
}

async function compressImageBlob(blob) {
  const img = await readBlobAsImage(blob);
  let { width, height } = img;

  if (width > MAX_IMAGE_DIM || height > MAX_IMAGE_DIM) {
    const scale = MAX_IMAGE_DIM / Math.max(width, height);
    width = Math.max(1, Math.round(width * scale));
    height = Math.max(1, Math.round(height * scale));
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  // Dunkler Hintergrund für transparente PNG-Charts
  ctx.fillStyle = "#0b1220";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);

  const mimeType = "image/jpeg";
  const dataUrl = canvas.toDataURL(mimeType, JPEG_QUALITY);
  const base64 = dataUrl.split(",")[1];

  // Scharfe Vorschau (max. 720px Breite) für das skalierbare Lightbox-Popup
  const thumbScale = width > 720 ? 720 / width : 1;
  const thumbCanvas = document.createElement("canvas");
  thumbCanvas.width = Math.max(1, Math.round(width * thumbScale));
  thumbCanvas.height = Math.max(1, Math.round(height * thumbScale));
  const tctx = thumbCanvas.getContext("2d");
  tctx.drawImage(canvas, 0, 0, thumbCanvas.width, thumbCanvas.height);
  const thumbnail = thumbCanvas.toDataURL("image/jpeg", 0.72);

  return { dataUrl, base64, mimeType, thumbnail };
}

function guessLabelFromFilename(filename) {
  const name = String(filename || "").toLowerCase();
  if (/\b(1w|weekly|woche)\b/.test(name)) return "Weekly";
  if (/\b(1d|daily|tag)\b/.test(name)) return "Daily";
  if (/\b(4h|240)\b/.test(name)) return "4H";
  if (/\b(1h|60)\b/.test(name)) return "1H";
  if (/\b(15m|m15)\b/.test(name)) return "15m";
  if (/\b(5m|m5)\b/.test(name)) return "5m";
  return "Chart";
}

async function addFilesToQueue(fileList, source = "pwa") {
  const files = Array.from(fileList || []).filter((f) => f && (!f.type || f.type.startsWith("image/")));
  if (files.length === 0) {
    showToast("Keine gültigen Bilddateien erkannt.", "err");
    return;
  }

  const remainingSlots = MAX_QUEUE_IMAGES - state.queue.length;
  if (remainingSlots <= 0) {
    showToast(`Maximal ${MAX_QUEUE_IMAGES} Chart-Bilder pro Analyse.`, "err");
    return;
  }

  const toProcess = files.slice(0, remainingSlots);
  let added = 0;

  for (const file of toProcess) {
    try {
      const { dataUrl, base64, mimeType, thumbnail } = await compressImageBlob(file);
      const guessed = guessLabelFromFilename(file.name);
      state.queue.push({
        id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        dataUrl,
        base64,
        mimeType,
        thumbnail,
        label: guessed,
        title: file.name ? `XAGUSD ${guessed} · ${file.name}` : `XAGUSD ${guessed}`,
        source,
      });
      added++;
    } catch (err) {
      console.error("Image processing failed:", err);
      showToast(`Bild übersprungen: ${err.message}`, "err");
    }
  }

  if (added > 0) {
    renderQueue();
    showToast(
      added === 1 ? "1 Chart-Bild hinzugefügt." : `${added} Chart-Bilder hinzugefügt.`,
      "ok"
    );
  }
}

function renderQueue() {
  updateAnalyzeButtonState();
}

function formatCountdown(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

function getLiveCooldownRemainingMs() {
  return 0;
}

function startLiveCooldown() {
  // Cooldown-Sperre entfernt – Analysen sind jederzeit sofort wieder möglich
}

function restoreLiveCooldown() {
  try {
    localStorage.removeItem(LIVE_COOLDOWN_KEY);
  } catch {
    // ignore
  }
}

function startAnalyzeStopwatch() {
  stopAnalyzeStopwatch();
  state.analyzeStartedAt = Date.now();
  state.analyzeElapsedTimerId = setInterval(() => {
    if (state.isAnalyzing || state.isShortcutRunning) {
      updateAnalyzeButtonState();
    }
  }, 1000);
}

function stopAnalyzeStopwatch() {
  if (state.analyzeElapsedTimerId) {
    clearInterval(state.analyzeElapsedTimerId);
    state.analyzeElapsedTimerId = null;
  }
  state.analyzeStartedAt = 0;
}

function formatElapsedMs(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

function updateAnalyzeButtonState() {
  const configured = isConfigured();
  const qLen = state.queue.length;
  const remainingMs = getLiveCooldownRemainingMs();
  const modeCfg = LIVE_MODES[state.liveMode] || LIVE_MODES.standard;

  el.liveModeGroup.querySelectorAll("[data-live-mode]").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-live-mode") === state.liveMode);
  });
  el.aiDepthGroup.querySelectorAll("[data-ai-depth]").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-ai-depth") === state.aiDepth);
  });

  const depthPrefix = state.aiDepth === "deep" ? "🧠" : "⚡";
  const busy = state.isAnalyzing || state.isShortcutRunning;
  // Symbol-Wechsler während laufender Analyse sperren & Stop-Button einblenden
  if (el.symbolSwitcherBtn) {
    el.symbolSwitcherBtn.disabled = busy;
    if (busy) closeSymbolDropdown();
  }
  if (el.stopAnalyzeBtn) {
    el.stopAnalyzeBtn.classList.toggle("hidden", !busy);
  }

  // TV-Hybrid Shortcut Status (mit Conic-Ring, Spinner & Stoppuhr)
  if (el.tvShortcutRing) {
    el.tvShortcutRing.classList.toggle("is-running", state.isShortcutRunning);
  }
  if (el.runMacShortcutBtn) {
    el.runMacShortcutBtn.disabled = !configured || busy;
  }
  if (el.tvShortcutSpinner) {
    el.tvShortcutSpinner.classList.toggle("hidden", !state.isShortcutRunning);
  }
  if (el.tvShortcutLabel) {
    if (state.isShortcutRunning) {
      const elapsed = state.shortcutStartedAt
        ? ` · ${formatElapsedMs(Date.now() - state.shortcutStartedAt)}`
        : "";
      el.tvShortcutLabel.textContent = `Croc 3.0 läuft${elapsed}`;
    } else {
      el.tvShortcutLabel.textContent = "🖥 Croc 3.0";
    }
  }

  // 1-Klick Live-Analyse (mit Conic-Gradient-Ring während Laufzeit)
  el.liveAnalyzeRing.classList.toggle("is-running", state.isAnalyzing);
  el.liveAnalyzeBtn.disabled = !configured || busy;
  el.liveAnalyzeSpinner.classList.toggle("hidden", !state.isAnalyzing);
  if (state.isAnalyzing) {
    const elapsed = state.analyzeStartedAt
      ? ` · ${formatElapsedMs(Date.now() - state.analyzeStartedAt)}`
      : "";
    el.liveAnalyzeLabel.textContent =
      qLen > 0
        ? `Hybrid läuft${elapsed}`
        : `OHLC läuft${elapsed}`;
  } else if (qLen > 0) {
    el.liveAnalyzeLabel.textContent = `${depthPrefix} Hybrid + ${qLen} Chart`;
  } else {
    el.liveAnalyzeLabel.textContent = `${depthPrefix} OHLC`;
  }
}

// ---------------------------------------------------------------------------
// Share-Target IndexedDB Handoff
// ---------------------------------------------------------------------------

function openShareDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SHARE_STORE_NAME)) {
        db.createObjectStore(SHARE_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function consumeSharedPayload() {
  try {
    const db = await openShareDb();
    const payload = await new Promise((resolve, reject) => {
      const tx = db.transaction(SHARE_STORE_NAME, "readwrite");
      const store = tx.objectStore(SHARE_STORE_NAME);
      const getReq = store.get("latest");
      getReq.onsuccess = () => {
        store.delete("latest");
        resolve(getReq.result || null);
      };
      getReq.onerror = () => reject(getReq.error);
      tx.oncomplete = () => db.close();
    });

    if (!payload) return false;

    if (Array.isArray(payload.files) && payload.files.length > 0) {
      const blobs = payload.files.map(
        (f) => new File([f.buffer], f.name || "shared-chart.jpg", { type: f.type || "image/jpeg" })
      );
      await addFilesToQueue(blobs, "share-target");
      return state.queue.length > 0;
    }
    return false;
  } catch (err) {
    console.error("Share-Target handoff failed:", err);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Worker API Client
// ---------------------------------------------------------------------------

async function apiFetch(path, options = {}) {
  if (!isConfigured()) {
    throw new Error("Bitte zuerst Worker-URL und App-Token im Setup hinterlegen.");
  }

  const url = `${state.workerUrl}${path}`;
  const headers = {
    "X-App-Token": state.appToken,
    ...(options.headers || {}),
  };

  const res = await fetch(url, { ...options, headers });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok || (data && data.ok === false)) {
    const msg = data?.error || `HTTP ${res.status} (${res.statusText})`;
    const err = new Error(msg);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

const WEEKDAY_2CHAR = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];

function formatFfDayLabel(dateObj) {
  const wd = WEEKDAY_2CHAR[dateObj.getDay()] || "";
  const dd = String(dateObj.getDate()).padStart(2, "0");
  const mm = String(dateObj.getMonth() + 1).padStart(2, "0");
  return `${wd} ${dd}.${mm}.`;
}

function formatFfTimeOnly(dateObj) {
  const hh = String(dateObj.getHours()).padStart(2, "0");
  const mi = String(dateObj.getMinutes()).padStart(2, "0");
  return `${hh}:${mi}`;
}

function getLocalDayKey(dateObj) {
  return `${dateObj.getFullYear()}-${String(dateObj.getMonth() + 1).padStart(2, "0")}-${String(
    dateObj.getDate()
  ).padStart(2, "0")}`;
}

function parseNumericMetric(raw) {
  if (raw === null || raw === undefined) return null;
  const m = String(raw).replace(",", ".").match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

function evaluateFfActualClass(ev) {
  const act = parseNumericMetric(ev.actual);
  if (act === null) return "";
  const ref = parseNumericMetric(ev.forecast) ?? parseNumericMetric(ev.previous);
  if (ref === null || act === ref) return "neutral";
  // Bei Arbeitslosenquote / Jobless Claims ist niedriger = besser (grün)
  const lowerIsBetter = /unemployment|jobless|claims/i.test(ev.title || "");
  const isBetter = lowerIsBetter ? act < ref : act > ref;
  return isBetter ? "good" : "bad";
}

async function loadMarketInfo() {
  if (!isConfigured() || !el.infoHeaderSummary || !el.infoBody) return;
  try {
    const data = await apiFetch("/market-info", { method: "GET" });
    if (data && data.ok) {
      state.marketInfo = data;
      renderMarketInfoBlock();
    }
  } catch {
    if (el.infoHeaderSummary) {
      el.infoHeaderSummary.innerHTML = `<span class="info-header-title">📅 Makro &amp; Info</span><span class="muted-sm">Kalender nicht erreichbar</span>`;
    }
  }
}

function renderMarketInfoBlock() {
  if (!el.infoHeaderSummary || !el.infoBody) return;
  const info = state.marketInfo;
  if (!info) return;

  const events = Array.isArray(info.events) ? info.events : [];
  const now = Date.now();
  const todayKey = getLocalDayKey(new Date(now));
  const upcoming = events.filter((ev) => (Date.parse(ev.date) || 0) >= now - 15 * 60_000);
  const nextEv = upcoming[0] || null;
  const thisUrl = info.links?.thisWeek || "https://www.forexfactory.com/calendar?week=this";
  const nextUrl = info.links?.nextWeek || "https://www.forexfactory.com/calendar?week=next";

  let nextTextHtml = `<span class="muted-sm">Keine anstehenden USD-Termine</span>`;
  if (nextEv) {
    const nd = new Date(Date.parse(nextEv.date));
    const wd = WEEKDAY_2CHAR[nd.getDay()] || "";
    nextTextHtml = `<a href="${escapeHtml(nextEv.url)}" target="_blank" rel="noopener noreferrer" class="info-next-link" title="Auf ForexFactory öffnen">Nächster: ${wd} ${formatFfTimeOnly(nd)} · ${escapeHtml(nextEv.title)} ↗</a>`;
  }

  el.infoHeaderSummary.innerHTML = `
    <div class="info-header-left">
      <span class="info-header-title">📅 Makro &amp; Info</span>
      ${nextTextHtml}
    </div>
    <div class="info-header-links">
      <a href="${escapeHtml(thisUrl)}" target="_blank" rel="noopener noreferrer" class="info-ext-link">Diese Woche ↗</a>
      <a href="${escapeHtml(nextUrl)}" target="_blank" rel="noopener noreferrer" class="info-ext-link">Nächste Woche ↗</a>
    </div>
  `;

  if (events.length === 0) {
    el.infoBody.innerHTML = `<div class="muted-sm">Aktuell keine USD High-Impact-Termine im Kalender.</div>`;
    return;
  }

  // Nach lokalem Tag gruppieren (Collapse pro Tag, nur heutiger Tag default offen)
  const dayGroups = new Map();
  for (const ev of events) {
    const ms = Date.parse(ev.date);
    if (!Number.isFinite(ms)) continue;
    const d = new Date(ms);
    const key = getLocalDayKey(d);
    if (!dayGroups.has(key)) {
      dayGroups.set(key, { key, dateObj: d, label: formatFfDayLabel(d), items: [] });
    }
    dayGroups.get(key).items.push({ ...ev, ms, dateObj: d });
  }

  const groupsHtml = Array.from(dayGroups.values())
    .map((grp) => {
      const isToday = grp.key === todayKey;
      const isPastDay = grp.key < todayKey;
      const firstTime = formatFfTimeOnly(grp.items[0].dateObj);

      const rowsHtml = grp.items
        .map((ev) => {
          const isPast = ev.ms < now - 15 * 60_000;
          const actCls = evaluateFfActualClass(ev);
          const aStr = ev.actual
            ? `<span>Erg: <span class="ff-actual ${actCls}">${escapeHtml(ev.actual)}</span></span>`
            : "";
          const fStr = ev.forecast ? `<span>Prog: <strong>${escapeHtml(ev.forecast)}</strong></span>` : "";
          const pStr = ev.previous ? `<span>Vorh: <strong>${escapeHtml(ev.previous)}</strong></span>` : "";
          return `
            <div class="ff-event-row ${isPast ? "past" : ""}">
              <div class="ff-event-main">
                <span class="ff-event-time">${formatFfTimeOnly(ev.dateObj)}</span>
                <a href="${escapeHtml(ev.url)}" target="_blank" rel="noopener noreferrer" class="ff-event-title">${escapeHtml(ev.title)} ↗</a>
              </div>
              <div class="ff-event-vals">
                ${aStr}${fStr}${pStr}
              </div>
            </div>
          `;
        })
        .join("");

      return `
        <details class="ff-day-group ${isPastDay ? "past-day" : ""}" ${isToday ? "open" : ""}>
          <summary class="ff-day-summary">
            <span class="ff-day-left">
              <span class="mt5-sym-caret" aria-hidden="true">▾</span>
              <span>${escapeHtml(grp.label)}</span>
              ${isToday ? `<span class="pill pill-accent">Heute</span>` : ""}
            </span>
            <span class="muted-sm">${grp.items.length} ${grp.items.length === 1 ? "Termin" : "Termine"} · ab ${firstTime}</span>
          </summary>
          <div class="ff-day-events">${rowsHtml}</div>
        </details>
      `;
    })
    .join("");

  el.infoBody.innerHTML = groupsHtml;
}

const MT5_ACTIVE_REFRESH_MS = 30_000;
const MT5_FOLLOWUP_MS = 12_000;
const MT5_OFFLINE_THRESHOLD_MS = 120_000;

function formatMt5SyncStamp(isoStr) {
  if (!isoStr) return "";
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return formatTimeHms(d);
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${dd}.${mm}. ${hh}:${min}`;
}

function checkMt5OfflineNotification(data) {
  const updatedMs = data?.updatedAt ? Date.parse(data.updatedAt) : 0;
  const isOffline = Boolean(data?.connected && updatedMs && Date.now() - updatedMs > MT5_OFFLINE_THRESHOLD_MS);
  if (!isOffline) {
    state.mt5OfflineWarned = false;
    return;
  }
  if (!state.mt5OfflineWarned) {
    state.mt5OfflineWarned = true;
    const stamp = formatMt5SyncStamp(data.updatedAt) || "unbekannt";
    showToast(`⚠️ MT5 offline (Stand ${stamp}) – Läuft MetaTrader 5 & Algo-Trading?`, "err");
  }
}

function getMt5RingDelayStyle() {
  if (!state.mt5CycleStartedAt) return "";
  const elapsedSec = Math.max(0, ((Date.now() - state.mt5CycleStartedAt) % MT5_ACTIVE_REFRESH_MS) / 1000);
  return `animation-delay: -${elapsedSec.toFixed(2)}s;`;
}

function restartMt5RingAnimation() {
  const btn = el.mt5HeaderSummary?.querySelector(".mt5-ring-btn");
  if (!btn) return;
  btn.classList.remove("paused");
  btn.style.animation = "none";
  void btn.offsetWidth;
  btn.style.animation = "";
  btn.style.animationDelay = "0s";
}

function clearMt5FollowupTimers() {
  if (Array.isArray(state.mt5FollowupTimerIds)) {
    state.mt5FollowupTimerIds.forEach((id) => clearTimeout(id));
  }
  state.mt5FollowupTimerIds = [];
}

async function syncMt5State(requestFresh = false) {
  if (!isConfigured() || !state.mt5Enabled) return;
  try {
    if (requestFresh) {
      clearMt5FollowupTimers();
      state.mt5Refreshing = true;
      state.mt5CycleStartedAt = Date.now();
      restartMt5RingAnimation();
    }
    const path = requestFresh ? "/mt-state?refresh=1" : "/mt-state";
    const data = await apiFetch(path, { method: "GET" });
    if (data && data.ok) {
      state.mt5State = data;
      renderMt5PositionsBar();
      updateEwChartOverlays();
      if (!requestFresh) {
        checkMt5OfflineNotification(data);
      }
    }
    // Kurz nach dem 30s-MT5-Ping die frisch gepushten Live-Werte aus dem Worker-RAM abholen (0 KV-Writes)
    if (requestFresh) {
      const t1 = setTimeout(() => {
        state.mt5Refreshing = false;
        if (!document.hidden && isConfigured() && state.mt5Enabled) {
          syncMt5State(false);
        }
      }, MT5_FOLLOWUP_MS);
      state.mt5FollowupTimerIds.push(t1);
    }
  } catch {
    state.mt5Refreshing = false;
    // MT5-Sync-Fehler blockiert die App nicht
  }
}

function getActiveMt5ForSymbol(symbol = state.activeSymbol) {
  if (!state.mt5Enabled) return { positions: [], orders: [], updatedAt: null, currency: "" };
  const mt = state.mt5State;
  if (!mt || !mt.connected) return { positions: [], orders: [], updatedAt: null, currency: "" };
  const sym = sanitizeSymbol(symbol);
  const positions = (mt.positions || []).filter((p) => sanitizeSymbol(p.symbol) === sym);
  const orders = (mt.orders || []).filter((o) => sanitizeSymbol(o.symbol) === sym);
  return {
    positions,
    orders,
    updatedAt: mt.updatedAt || null,
    currency: mt.account?.currency || "",
  };
}

function formatMoney(val, currency = "EUR", showSign = false) {
  const num = Number(val);
  if (!Number.isFinite(num)) return "—";
  const sign = showSign && num > 0 ? "+" : "";
  const formatted = new Intl.NumberFormat("de-DE", {
    minimumFractionDigits: 0,
    maximumFractionDigits: Math.abs(num) >= 1000 ? 0 : 2,
  }).format(num);
  const sym = currency === "EUR" ? "€" : currency === "USD" ? "$" : currency || "";
  return `${sign}${formatted}${sym ? ` ${sym}` : ""}`;
}

function parseMt5OpenTimeMs(openTimeStr) {
  if (!openTimeStr) return 0;
  const iso = String(openTimeStr).trim().replace(/^(\d{4})\.(\d{2})\.(\d{2})\s+/, "$1-$2-$3T") + "Z";
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function formatMt5Age(openTimeStr) {
  const ms = parseMt5OpenTimeMs(openTimeStr);
  if (!ms) return "—";
  const diffMin = Math.max(0, Math.floor((Date.now() - ms) / 60_000));
  if (diffMin < 60) return `${diffMin}m`;
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 48) return `${diffH}h`;
  const diffD = Math.floor(diffH / 24);
  return `${diffD}d`;
}

function sortMt5Positions(list) {
  const { key, dir } = state.mt5Sort || { key: "time", dir: "desc" };
  const mult = dir === "asc" ? 1 : -1;
  return [...list].sort((a, b) => {
    let va = 0;
    let vb = 0;
    switch (key) {
      case "dir":
        va = a.type === "BUY" ? 1 : 0;
        vb = b.type === "BUY" ? 1 : 0;
        break;
      case "vol":
        va = Number(a.volume || 0);
        vb = Number(b.volume || 0);
        break;
      case "price":
        va = Number(a.openPrice || 0);
        vb = Number(b.openPrice || 0);
        break;
      case "profit":
        va = Number(a.profit || 0);
        vb = Number(b.profit || 0);
        break;
      case "sl":
        va = Number(a.sl || 0);
        vb = Number(b.sl || 0);
        break;
      case "tp":
        va = Number(a.tp || 0);
        vb = Number(b.tp || 0);
        break;
      case "swap":
        va = Number(a.swap || 0);
        vb = Number(b.swap || 0);
        break;
      case "time":
      default:
        va = parseMt5OpenTimeMs(a.openTime);
        vb = parseMt5OpenTimeMs(b.openTime);
        break;
    }
    if (va === vb) return String(b.ticket || "").localeCompare(String(a.ticket || ""));
    return (va - vb) * mult;
  });
}

function shortOrderTypeLabel(typeRaw) {
  const t = String(typeRaw || "").toUpperCase();
  if (t.includes("STOP_LIMIT")) return "Stop-Lim";
  if (t.includes("LIMIT")) return "Limit";
  if (t.includes("STOP")) return "Stop";
  return "Order";
}

function computeMt5SymbolStats(symbol, positions) {
  let longVol = 0;
  let shortVol = 0;
  let totalProfit = 0;
  let totalSwap = 0;
  let kNum = 0;
  let kDen = 0;
  let curPrice = null;

  for (const p of positions) {
    const vol = Number(p.volume || 0);
    const isBuy = p.type === "BUY";
    if (isBuy) longVol += vol;
    else shortVol += vol;

    const prof = Number(p.profit || 0);
    const swap = Number(p.swap || 0);
    totalProfit += prof;
    totalSwap += swap;

    const op = Number(p.openPrice);
    const cp = Number(p.currentPrice);
    if (Number.isFinite(cp) && cp > 0) curPrice = cp;
    if (Number.isFinite(op) && Number.isFinite(cp) && vol > 0 && Math.abs(cp - op) > 1e-6) {
      kNum += Math.abs(prof);
      kDen += vol * Math.abs(cp - op);
    }
  }

  const totalVol = longVol + shortVol;
  const netVol = longVol - shortVol;
  const longPct = totalVol > 0 ? Math.round((longVol / totalVol) * 100) : 0;
  const shortPct = totalVol > 0 ? 100 - longPct : 0;
  const totalNet = totalProfit + totalSwap;
  const dec = getDecimalsForSymbol(symbol, curPrice);

  let breakEvenInclSwap = null;
  let breakEvenExclSwap = null;
  let breakEvenStatus = "ok"; // "ok" | "hedged" | "unreachable" | "unknown"

  if (Math.abs(netVol) < 1e-6) {
    breakEvenStatus = "hedged";
  } else if (curPrice !== null && kDen > 0 && kNum > 0) {
    const k = kNum / kDen; // Kontowährung pro 1.0 Lot pro 1.0 Kurseinheit
    const beIncl = curPrice - totalNet / (k * netVol);
    const beExcl = curPrice - totalProfit / (k * netVol);
    if (Number.isFinite(beIncl) && beIncl > 0) {
      breakEvenInclSwap = beIncl;
      breakEvenExclSwap = Number.isFinite(beExcl) && beExcl > 0 ? beExcl : null;
    } else {
      breakEvenStatus = "unreachable";
    }
  } else {
    breakEvenStatus = "unknown";
  }

  const beDistPct =
    breakEvenInclSwap !== null && curPrice > 0
      ? ((breakEvenInclSwap - curPrice) / curPrice) * 100
      : null;

  return {
    symbol,
    shortSym: sanitizeSymbol(symbol).slice(0, 3),
    decimals: dec,
    count: positions.length,
    longVol,
    shortVol,
    totalVol,
    netVol,
    longPct,
    shortPct,
    totalProfit,
    totalSwap,
    totalNet,
    curPrice,
    breakEvenInclSwap,
    breakEvenExclSwap,
    breakEvenStatus,
    beDistPct,
  };
}

function renderBreakEvenBadge(stats) {
  if (stats.breakEvenStatus === "hedged") {
    return `<span class="mt5-be-pill" title="Long- und Short-Volumen sind exakt gleich groß (Netto 0 Lot).">BE: Gehedged</span>`;
  }
  if (stats.breakEvenStatus === "unreachable") {
    return `<span class="mt5-be-pill" title="Break-Even liegt rechnerisch ≤ 0.">BE: n/a</span>`;
  }
  if (stats.breakEvenInclSwap === null) {
    return `<span class="mt5-be-pill">BE: —</span>`;
  }
  const beStr = formatPrice(stats.breakEvenInclSwap, stats.decimals);
  const distStr =
    stats.beDistPct !== null
      ? `${stats.beDistPct >= 0 ? "+" : ""}${stats.beDistPct.toFixed(1)}% vom akt. Kurs`
      : "";
  const exclStr =
    stats.breakEvenExclSwap !== null
      ? ` · ohne Swap: ${formatPrice(stats.breakEvenExclSwap, stats.decimals)}`
      : "";
  const tip = `Ab Kurs ${beStr} steht ${stats.symbol} inkl. Swap auf 0 (${distStr}${exclStr}).`;
  return `<span class="mt5-be-pill has-tooltip" data-tooltip="${escapeHtml(tip)}">@0: ${beStr}</span>`;
}

function applyMt5EnabledUI() {
  if (el.ewShowMt5Wrap) {
    el.ewShowMt5Wrap.classList.toggle("hidden", !state.mt5Enabled);
  }
  if (!state.mt5Enabled) {
    if (state.mt5TimerId) {
      clearInterval(state.mt5TimerId);
      state.mt5TimerId = null;
    }
    if (el.mt5Section) el.mt5Section.classList.add("hidden");
    updateEwChartOverlays();
  } else {
    startMt5Polling();
    renderMt5PositionsBar();
    updateEwChartOverlays();
  }
}

function estimateLiveMt5Account(mt) {
  const acc = mt?.account || {};
  const eq0 = Number(acc.equity);
  const fm0 = Number(acc.freeMargin);
  const ml0 = Number(acc.marginLevel);
  const fallback = { equity: eq0, freeMargin: fm0, marginLevel: ml0, isEstimated: false, estimatedSymbols: [] };

  if (!Number.isFinite(eq0) || !Number.isFinite(fm0)) return fallback;
  const snapshotMs = mt?.updatedAt ? Date.parse(mt.updatedAt) : 0;
  // Nur hochrechnen, wenn MT5-Snapshot > 45 s alt ist (z. B. Mac im Standby oder unterwegs am Handy)
  if (!snapshotMs || Date.now() - snapshotMs <= 45_000) return fallback;

  const positions = Array.isArray(mt?.positions) ? mt.positions : [];
  if (positions.length === 0) return fallback;

  // Exakten Broker-Multiplikator (Kontowährung pro 1 Lot & 1.00 Preisbewegung) aus offenen Positionen ableiten
  const factorBySym = new Map();
  const bySym = new Map();
  for (const p of positions) {
    const sym = sanitizeSymbol(p.symbol || "");
    if (!sym) continue;
    if (!bySym.has(sym)) bySym.set(sym, []);
    bySym.get(sym).push(p);
  }

  for (const [sym, list] of bySym.entries()) {
    let absProfitSum = 0;
    let absMoveVolSum = 0;
    for (const p of list) {
      const openP = Number(p.openPrice);
      const curP = Number(p.currentPrice);
      const vol = Number(p.volume);
      const prof = Number(p.profit);
      const dP = Math.abs(curP - openP);
      if (Number.isFinite(openP) && Number.isFinite(curP) && Number.isFinite(vol) && Number.isFinite(prof) && vol > 0 && dP > 0.0005 && Math.abs(prof) > 0.01) {
        absProfitSum += Math.abs(prof);
        absMoveVolSum += dP * vol;
      }
    }
    if (absMoveVolSum > 0) {
      factorBySym.set(sym, absProfitSum / absMoveVolSum);
    }
  }

  let totalDelta = 0;
  const usedSyms = new Set();
  for (const p of positions) {
    const sym = sanitizeSymbol(p.symbol || "");
    const liveEntry = state.favoritePrices?.get(sym);
    const factor = factorBySym.get(sym);
    if (!liveEntry || !factor || !(liveEntry.fetchedAt > snapshotMs)) continue;
    const curP = Number(p.currentPrice);
    const vol = Number(p.volume);
    if (!Number.isFinite(curP) || !Number.isFinite(vol) || vol <= 0) continue;
    const dir = String(p.type || "").toUpperCase() === "SELL" ? -1 : 1;
    totalDelta += (liveEntry.price - curP) * dir * vol * factor;
    usedSyms.add(sym);
  }

  if (usedSyms.size === 0 || !Number.isFinite(totalDelta)) return fallback;

  const usedMargin = eq0 - fm0;
  const liveEq = eq0 + totalDelta;
  const liveFm = fm0 + totalDelta;
  const liveMl = usedMargin > 0.01 ? (liveEq / usedMargin) * 100 : ml0;

  return {
    equity: liveEq,
    freeMargin: liveFm,
    marginLevel: liveMl,
    isEstimated: true,
    estimatedSymbols: Array.from(usedSyms),
  };
}

function csvCell(val) {
  const s = val === null || val === undefined ? "" : String(val);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function exportMt5PositionsCsv() {
  const mt = state.mt5State;
  if (!mt || !mt.connected) {
    showToast("Keine MT5-Daten zum Exportieren vorhanden.", "err");
    return;
  }
  const positions = Array.isArray(mt.positions) ? mt.positions : [];
  const orders = Array.isArray(mt.orders) ? mt.orders : [];
  if (positions.length === 0 && orders.length === 0) {
    showToast("Keine offenen Positionen oder Pending Orders vorhanden.", "info");
    return;
  }

  const header = [
    "Status",
    "Ticket",
    "Symbol",
    "Typ",
    "Lot",
    "Einstieg",
    "Aktuell",
    "SL",
    "TP",
    "Profit",
    "Swap",
    "Gesamt",
    "Zeit",
    "Kommentar",
  ];
  const rows = [header.map(csvCell).join(",")];

  for (const p of positions) {
    const prof = Number(p.profit || 0);
    const swap = Number(p.swap || 0);
    rows.push(
      [
        "POSITION",
        p.ticket || "",
        p.rawSymbol || p.symbol || "",
        p.type || "",
        Number.isFinite(Number(p.volume)) ? Number(p.volume).toFixed(2) : "",
        p.openPrice ?? "",
        p.currentPrice ?? "",
        p.sl ?? "",
        p.tp ?? "",
        Number.isFinite(prof) ? prof.toFixed(2) : "",
        Number.isFinite(swap) ? swap.toFixed(2) : "",
        Number.isFinite(prof + swap) ? (prof + swap).toFixed(2) : "",
        p.openTime || "",
        p.comment || "",
      ]
        .map(csvCell)
        .join(",")
    );
  }

  for (const o of orders) {
    rows.push(
      [
        "PENDING",
        o.ticket || "",
        o.rawSymbol || o.symbol || "",
        o.type || "",
        Number.isFinite(Number(o.volume)) ? Number(o.volume).toFixed(2) : "",
        o.price ?? "",
        "",
        o.sl ?? "",
        o.tp ?? "",
        "",
        "",
        "",
        "",
        o.comment || "",
      ]
        .map(csvCell)
        .join(",")
    );
  }

  const csvContent = `\uFEFF${rows.join("\r\n")}\r\n`;
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const now = new Date();
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}_${String(now.getHours()).padStart(2, "0")}-${String(now.getMinutes()).padStart(2, "0")}`;
  const a = document.createElement("a");
  a.href = url;
  a.download = `mt5-positions-${stamp}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`CSV exportiert (${positions.length} Pos, ${orders.length} Pending).`, "ok");
}

function renderMt5PositionsBar() {
  if (!el.mt5Section || !el.mt5HeaderSummary || !el.mt5Body) return;
  if (!state.mt5Enabled || !state.mt5State || !state.mt5State.connected) {
    el.mt5Section.classList.add("hidden");
    renderBlockNavigation();
    return;
  }

  el.mt5Section.classList.remove("hidden");
  renderBlockNavigation();
  const mt = state.mt5State;
  const acc = mt.account || {};
  const curr = acc.currency || "EUR";
  const allPositions = Array.isArray(mt.positions) ? mt.positions : [];
  const allOrders = Array.isArray(mt.orders) ? mt.orders : [];
  const liveAcc = estimateLiveMt5Account(mt);
  const estPrefix = liveAcc.isEstimated ? "~" : "";
  const ageStr = mt.updatedAt ? formatMt5SyncStamp(mt.updatedAt) : "";
  const updatedMs = mt.updatedAt ? Date.parse(mt.updatedAt) : 0;
  const isOffline = Boolean(updatedMs && Date.now() - updatedMs > MT5_OFFLINE_THRESHOLD_MS);
  const offlineBannerHtml = isOffline
    ? `<div class="mt5-offline-banner" role="status">⚠️ MT5 offline (Stand ${escapeHtml(ageStr || "unbekannt")}) – Bitte MetaTrader 5 auf dem Mac starten &amp; Algo-Trading aktivieren</div>`
    : "";
  const estTitleAttr = liveAcc.isEstimated
    ? ` title="${escapeHtml(`Live-Hochrechnung aus aktuellem Kurs (${liveAcc.estimatedSymbols.join(", ")}) · MT5-Basis: ${ageStr || "unbekannt"}`)}"`
    : "";

  // 1. Header Zeile 1: Equity, Margin Level (4-stufig), Freies Kapital, Summe Swaps, Anzahl Positionen
  const ml = Number(liveAcc.marginLevel);
  const mlClass =
    !Number.isFinite(ml) || ml <= 0
      ? ""
      : ml < 100
      ? "danger"
      : ml < 120
      ? "warn-orange"
      : ml < 150
      ? "warn-yellow"
      : "ok";
  const mlText = Number.isFinite(ml) && ml > 0 ? `${estPrefix}${ml.toFixed(1).replace(".", ",")}%` : "—";

  const fm = Number(liveAcc.freeMargin);
  const fmClass = !Number.isFinite(fm) ? "" : fm > 0 ? "ok" : "danger";
  const eq = Number(liveAcc.equity);
  const eqClass = !Number.isFinite(eq) ? "" : eq > 0 ? "" : "danger";
  const totalAllSwaps = allPositions.reduce((s, p) => s + Number(p.swap || 0), 0);
  const totalSwapClass = totalAllSwaps >= 0 ? "ok" : "danger";

  // 2. Header Zeile 2: Short/Long Ratio für Silber (XAGUSD) inkl. Summe Short, Summe Long & @0 Break-Even
  const silverPositions = allPositions.filter((p) => sanitizeSymbol(p.symbol) === "XAGUSD");
  let silverRowHtml = "";
  if (silverPositions.length > 0) {
    const sStats = computeMt5SymbolStats("XAGUSD", silverPositions);
    silverRowHtml = `
      <div class="mt5-ratio-row">
        <span class="mt5-kpi-label">Silber (XAG)</span>
        <div class="mt5-ratio-bar" title="Long ${sStats.longPct}% vs. Short ${sStats.shortPct}%">
          <div class="mt5-ratio-bar-long" style="width: ${sStats.longPct}%"></div>
        </div>
        <span class="mt5-ls-long">L ${sStats.longVol.toFixed(2)} (${sStats.longPct}%)</span>
        <span class="mt5-ls-short">S ${sStats.shortVol.toFixed(2)} (${sStats.shortPct}%)</span>
        ${renderBreakEvenBadge(sStats)}
      </div>
    `;
  }

  el.mt5HeaderSummary.innerHTML = `
    <div class="mt5-kpi-row">
      <span class="mt5-kpi"${estTitleAttr}><span class="mt5-kpi-label">Equity</span><strong class="mt5-kpi-val ${eqClass}">${escapeHtml(estPrefix + formatMoney(eq, curr))}</strong></span>
      <span class="mt5-kpi"${estTitleAttr}><span class="mt5-kpi-label">Margin</span><strong class="mt5-kpi-val ${mlClass}">${escapeHtml(mlText)}</strong></span>
      <span class="mt5-kpi"${estTitleAttr}><span class="mt5-kpi-label">Frei</span><strong class="mt5-kpi-val ${fmClass}">${escapeHtml(estPrefix + formatMoney(fm, curr))}</strong></span>
      <span class="mt5-kpi"><span class="mt5-kpi-label">Swap</span><strong class="mt5-kpi-val ${totalSwapClass}">${escapeHtml(formatMoney(totalAllSwaps, curr, true))}</strong></span>
      <span class="mt5-kpi"><span class="mt5-kpi-label">Pos</span><strong class="mt5-kpi-val">${allPositions.length}${allOrders.length ? ` <span class="muted-sm">(+${allOrders.length} Ord)</span>` : ""}</strong></span>
      <span class="mt5-sync-age">
        <button type="button" class="mt5-csv-btn" data-mt5-csv="1" title="Positionen &amp; Pending Orders als CSV herunterladen" aria-label="MT5 CSV herunterladen">⬇ CSV</button>
        <button type="button" class="mt5-ring-btn${document.hidden || isOffline ? " paused" : ""}${isOffline ? " is-offline" : ""}" data-mt5-refresh="1" style="${isOffline ? "" : getMt5RingDelayStyle()}" title="${escapeHtml(isOffline ? `MT5 offline (Stand ${ageStr || "unbekannt"}) – Klicken zum erneuten Prüfen` : "Klicken für sofortiges MT5-Update (Auto-Update alle 30 s)")}" aria-label="MT5 aktualisieren">
          <span class="mt5-ring-inner">${ageStr ? `MT5 ${escapeHtml(ageStr)}` : "MT5"}</span>
        </button>
      </span>
    </div>
    ${silverRowHtml}
    ${offlineBannerHtml}
  `;

  // 3. Body: Positionen + Pending Orders gruppiert je Symbol (jedes Symbol einzeln einklappbar)
  if (allPositions.length === 0 && allOrders.length === 0) {
    el.mt5Body.innerHTML = `<div class="muted-sm">Aktuell keine offenen MT5-Positionen oder Pending Orders.</div>`;
    return;
  }

  const bySymbol = new Map();
  const ordersBySymbol = new Map();
  for (const p of allPositions) {
    const sym = sanitizeSymbol(p.symbol || "XAGUSD");
    if (!bySymbol.has(sym)) bySymbol.set(sym, []);
    bySymbol.get(sym).push(p);
  }
  for (const o of allOrders) {
    const sym = sanitizeSymbol(o.symbol || "XAGUSD");
    if (!ordersBySymbol.has(sym)) ordersBySymbol.set(sym, []);
    ordersBySymbol.get(sym).push(o);
    if (!bySymbol.has(sym)) bySymbol.set(sym, []);
  }

  const sortedSymbols = Array.from(bySymbol.keys()).sort((a, b) => {
    if (a === "XAGUSD") return -1;
    if (b === "XAGUSD") return 1;
    const countDiff =
      bySymbol.get(b).length + (ordersBySymbol.get(b)?.length || 0) -
      (bySymbol.get(a).length + (ordersBySymbol.get(a)?.length || 0));
    return countDiff || a.localeCompare(b);
  });

  const renderTh = (key, label, isNum = false) => {
    const isActive = state.mt5Sort?.key === key;
    const arrow = isActive ? (state.mt5Sort.dir === "asc" ? "▲" : "▼") : "";
    return `<th data-mt5-sort="${key}" class="${isNum ? "num " : ""}${isActive ? "sorted" : ""}" title="Nach ${label} sortieren">${label}${
      arrow ? `<span class="mt5-sort-ind">${arrow}</span>` : ""
    }</th>`;
  };

  el.mt5Body.innerHTML = sortedSymbols
    .map((sym) => {
      const list = sortMt5Positions(bySymbol.get(sym) || []);
      const symOrders = ordersBySymbol.get(sym) || [];
      const stats = computeMt5SymbolStats(sym, list);
      const isOpen = state.mt5OpenSymbols.has(sym);

      const rowsHtml = list
        .map((p) => {
          const isBuy = p.type === "BUY";
          const val = Number(p.profit || 0);
          const swap = Number(p.swap || 0);
          const valCls = val >= 0 ? "pos" : "neg";
          const swapCls = swap >= 0 ? "pos" : "neg";
          const slStr = p.sl ? formatPrice(p.sl, stats.decimals) : "—";
          const tpStr = p.tp ? formatPrice(p.tp, stats.decimals) : "—";
          return `
            <tr>
              <td><span class="mt5-dir-badge ${isBuy ? "long" : "short"}">${isBuy ? "L" : "S"}</span></td>
              <td title="${escapeHtml(p.rawSymbol || sym)}">${escapeHtml(stats.shortSym)}</td>
              <td>${Number(p.volume || 0).toFixed(2)}@${formatPrice(p.openPrice, stats.decimals)}</td>
              <td class="num"><span class="mt5-pnl ${valCls}">${escapeHtml(formatMoney(val, curr, true))}</span></td>
              <td class="num">${escapeHtml(formatMt5Age(p.openTime))}</td>
              <td class="num">${slStr}</td>
              <td class="num">${tpStr}</td>
              <td class="num"><span class="mt5-pnl ${swapCls}">${escapeHtml(formatMoney(swap, curr, true))}</span></td>
            </tr>
          `;
        })
        .join("");

      const orderRowsHtml = symOrders
        .map((o) => {
          const isBuy = !String(o.type || "").toUpperCase().includes("SELL");
          const slStr = o.sl ? formatPrice(o.sl, stats.decimals) : "—";
          const tpStr = o.tp ? formatPrice(o.tp, stats.decimals) : "—";
          return `
            <tr class="mt5-order-row" title="Pending Order: ${escapeHtml(o.type)}">
              <td><span class="mt5-dir-badge ${isBuy ? "long" : "short"}">${isBuy ? "L" : "S"}</span></td>
              <td title="${escapeHtml(o.rawSymbol || sym)}">${escapeHtml(stats.shortSym)}</td>
              <td>${Number(o.volume || 0).toFixed(2)}@${formatPrice(o.price, stats.decimals)}</td>
              <td class="num"><span class="mt5-order-tag">${escapeHtml(shortOrderTypeLabel(o.type))}</span></td>
              <td class="num">Pending</td>
              <td class="num">${slStr}</td>
              <td class="num">${tpStr}</td>
              <td class="num">—</td>
            </tr>
          `;
        })
        .join("");

      const symSwapCls = stats.totalSwap >= 0 ? "pos" : "neg";
      return `
        <details class="mt5-sym-group" data-mt5-sym="${escapeHtml(sym)}" ${isOpen ? "open" : ""}>
          <summary class="mt5-sym-summary">
            <span class="mt5-sym-summary-left">
              <span class="mt5-sym-caret" aria-hidden="true">▾</span>
              <span class="mt5-sym-code" title="${escapeHtml(sym)}">${escapeHtml(stats.shortSym)}</span>
              <span class="pill pill-muted">${stats.count}${symOrders.length ? ` +${symOrders.length}` : ""}</span>
              ${stats.longVol > 0 ? `<span class="mt5-ls-long">L ${stats.longVol.toFixed(2)}</span>` : ""}
              ${stats.shortVol > 0 ? `<span class="mt5-ls-short">S ${stats.shortVol.toFixed(2)}</span>` : ""}
            </span>
            <span class="mt5-sym-summary-right">
              ${list.length > 0 ? renderBreakEvenBadge(stats) : ""}
              ${list.length > 0 ? `<span class="mt5-kpi-label">Swap</span><span class="mt5-pnl ${symSwapCls}">${escapeHtml(formatMoney(stats.totalSwap, curr, true))}</span>` : `<span class="mt5-order-tag">${symOrders.length} Pending</span>`}
            </span>
          </summary>
          <div class="mt5-pos-table-wrap">
            <table class="mt5-pos-table">
              <thead>
                <tr>
                  ${renderTh("dir", "L/S")}
                  <th>Sym</th>
                  ${renderTh("vol", "Lot@Kurs")}
                  ${renderTh("profit", "Wert", true)}
                  ${renderTh("time", "Alter", true)}
                  ${renderTh("sl", "SL", true)}
                  ${renderTh("tp", "TP", true)}
                  ${renderTh("swap", "Swap", true)}
                </tr>
              </thead>
              <tbody>${rowsHtml}${orderRowsHtml}</tbody>
            </table>
          </div>
        </details>
      `;
    })
    .join("");
}

function startMt5Polling() {
  if (state.mt5TimerId) {
    clearInterval(state.mt5TimerId);
    state.mt5TimerId = null;
  }
  clearMt5FollowupTimers();
  state.mt5Refreshing = false;
  if (!isConfigured() || !state.mt5Enabled) return;

  // Bei aktivem Tab alle 15 s frische Live-Daten (Equity/Margin/Frei) über Worker-RAM anfordern (0 KV-Writes)
  syncMt5State(true);
  state.mt5TimerId = setInterval(() => {
    if (!document.hidden && isConfigured() && state.mt5Enabled) {
      syncMt5State(true);
    }
  }, MT5_ACTIVE_REFRESH_MS);
}

async function syncFavorites() {
  if (!isConfigured()) return;
  try {
    const data = await apiFetch("/favorites", { method: "GET" });
    if (Array.isArray(data?.favorites) && data.favorites.length > 0) {
      state.favorites = data.favorites;
      saveSettings();
      updateSymbolUI();
      if (!el.favoritesModal.classList.contains("hidden")) {
        renderFavoritesList();
      }
    }
  } catch (err) {
    console.warn("Favorites sync failed:", err);
  }
}

async function saveFavoritesToCloud(nextList) {
  const data = await apiFetch("/favorites", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ favorites: nextList }),
  });
  if (Array.isArray(data?.favorites) && data.favorites.length > 0) {
    state.favorites = data.favorites;
    saveSettings();
    updateSymbolUI();
    renderFavoritesList();
  }
  return state.favorites;
}

function getAssetIconUrls(symbol) {
  const sym = sanitizeSymbol(symbol);
  if (sym === "XAGUSD") return ["https://s3-symbol-logo.tradingview.com/metal/silver--big.svg"];
  if (sym === "XAUUSD") return ["https://s3-symbol-logo.tradingview.com/metal/gold--big.svg"];
  if (sym === "XPTUSD") return ["https://s3-symbol-logo.tradingview.com/metal/platinum--big.svg"];
  if (sym === "XPDUSD") return ["https://s3-symbol-logo.tradingview.com/metal/palladium--big.svg"];

  const cryptoMatch = sym.match(/^(BTC|ETH|SOL|XRP|DOGE|ADA|AVAX|LTC|DOT|BNB|LINK|MATIC|UNI|ATOM)(USD|USDT|EUR)?$/);
  if (cryptoMatch) {
    const coin = cryptoMatch[1].toLowerCase();
    return [`https://assets.coincap.io/assets/icons/${coin}@2x.png`];
  }

  const forexFlagMap = {
    EUR: "eu",
    GBP: "gb",
    USD: "us",
    JPY: "jp",
    CHF: "ch",
    AUD: "au",
    CAD: "ca",
    NZD: "nz",
  };
  if (/^[A-Z]{6}$/.test(sym)) {
    const base = sym.slice(0, 3);
    const quote = sym.slice(3, 6);
    if (forexFlagMap[base] && forexFlagMap[quote]) {
      return [`https://flagcdn.com/w80/${forexFlagMap[base]}.png`];
    }
  }

  // Aktien-Ticker (Basis-Symbol vor evtl. Börsensuffix wie .DE)
  const baseTicker = sym.split(".")[0].replace(/[^A-Z0-9-]/g, "");
  if (baseTicker) {
    return [
      `https://cdn.jsdelivr.net/gh/nvstly/icons@main/ticker_icons/${encodeURIComponent(baseTicker)}.png`,
      `https://financialmodelingprep.com/image-stock/${encodeURIComponent(baseTicker)}.png`,
    ];
  }
  return [];
}

function hydrateAssetIconElement(badgeEl, symbol, fav, baseClass) {
  if (!badgeEl) return;
  const visual = getAssetVisual(symbol, fav);
  const urls = getAssetIconUrls(symbol);
  const token = `${symbol}-${Date.now()}-${Math.random()}`;
  badgeEl.dataset.iconToken = token;
  badgeEl.className = `${baseClass} ${visual.themeClass}`;
  badgeEl.textContent = visual.text;
  if (urls.length === 0) return;

  const img = new Image();
  img.className = "asset-icon-img";
  img.alt = symbol;
  img.referrerPolicy = "no-referrer";
  let idx = 0;

  img.onload = () => {
    if (badgeEl.dataset.iconToken !== token) return;
    if (!img.naturalWidth || !img.naturalHeight) {
      idx++;
      if (idx < urls.length) img.src = urls[idx];
      return;
    }
    badgeEl.className = `${baseClass} has-web-icon`;
    badgeEl.innerHTML = "";
    badgeEl.appendChild(img);
  };
  img.onerror = () => {
    if (badgeEl.dataset.iconToken !== token) return;
    idx++;
    if (idx < urls.length) {
      img.src = urls[idx];
    }
  };
  img.src = urls[0];
}

function formatCachedFavPrice(symbol) {
  const cached = state.favoritePrices.get(symbol);
  if (!cached || !Number.isFinite(cached.price)) return "—";
  return formatPrice(cached.price, cached.decimals);
}

async function refreshFavoritePrices() {
  if (!isConfigured() || state.favorites.length === 0) return;
  const now = Date.now();
  const stale = state.favorites.filter((fav) => {
    const c = state.favoritePrices.get(fav.symbol);
    return !c || now - c.fetchedAt > 20_000;
  });
  if (stale.length === 0) return;

  await Promise.allSettled(
    stale.map(async (fav) => {
      try {
        const data = await apiFetch(`/price?symbol=${encodeURIComponent(fav.symbol)}`, {
          method: "GET",
        });
        const price = Number(data?.price);
        if (Number.isFinite(price) && price > 0) {
          const decimals = Number.isFinite(Number(data.decimals))
            ? Number(data.decimals)
            : getDecimalsForSymbol(fav.symbol, price);
          state.favoritePrices.set(fav.symbol, { price, decimals, fetchedAt: Date.now() });
          // Live-Preis-Elemente im Modal & Dropdown direkt aktualisieren ohne kompletten Re-Render
          document
            .querySelectorAll(`[data-fav-price-sym="${CSS.escape(fav.symbol)}"]`)
            .forEach((node) => {
              node.textContent = formatPrice(price, decimals);
            });
        }
      } catch {
        // Einzelfehler stillschweigend ignorieren
      }
    })
  );
}

function renderSymbolDropdown() {
  if (!el.symbolDropdownList) return;
  el.symbolDropdownList.innerHTML = state.favorites
    .map((fav) => {
      const isActive = fav.symbol === state.activeSymbol;
      const visual = getAssetVisual(fav.symbol, fav);
      const priceText = formatCachedFavPrice(fav.symbol);
      return `
        <button type="button" class="symbol-opt-btn ${isActive ? "active" : ""}" data-select-symbol="${escapeHtml(
        fav.symbol
      )}" role="menuitem">
          <span class="symbol-opt-left">
            <span class="symbol-opt-badge ${visual.themeClass}" data-icon-sym="${escapeHtml(fav.symbol)}">${escapeHtml(
        visual.text
      )}</span>
            <span>
              <span class="symbol-opt-code">${escapeHtml(fav.symbol)}</span>
              <span class="symbol-opt-name"> · ${escapeHtml(fav.name || fav.symbol)}</span>
            </span>
          </span>
          <span class="fav-live-price" data-fav-price-sym="${escapeHtml(fav.symbol)}">${escapeHtml(priceText)}</span>
        </button>
      `;
    })
    .join("");

  el.symbolDropdownList.querySelectorAll("[data-icon-sym]").forEach((node) => {
    const sym = node.getAttribute("data-icon-sym");
    const fav = state.favorites.find((f) => f.symbol === sym);
    hydrateAssetIconElement(node, sym, fav, "symbol-opt-badge");
  });
}

function getAssetVisual(symbol, fav) {
  const sym = sanitizeSymbol(symbol);
  if (sym === "XAGUSD") return { text: "Ag", themeClass: "asset-silver" };
  if (sym === "XAUUSD") return { text: "Au", themeClass: "asset-gold" };
  if (sym.startsWith("BTC")) return { text: "₿", themeClass: "asset-crypto" };
  if (sym.startsWith("ETH")) return { text: "Ξ", themeClass: "asset-crypto" };
  if (/^(SOL|XRP|DOGE|ADA|AVAX|LTC|DOT)/.test(sym)) {
    return { text: sym.slice(0, 2), themeClass: "asset-crypto" };
  }
  if (/^EUR[A-Z]{3}$/.test(sym)) return { text: "€", themeClass: "asset-forex" };
  if (/^GBP[A-Z]{3}$/.test(sym)) return { text: "£", themeClass: "asset-forex" };
  if (/^[A-Z]{3}JPY$/.test(sym)) return { text: "¥", themeClass: "asset-forex" };
  if (/^(USD|AUD|NZD|CAD|CHF)[A-Z]{3}$/.test(sym)) return { text: "$", themeClass: "asset-forex" };
  return {
    text: (fav?.badge || sym.slice(0, 2)).slice(0, 3),
    themeClass: "asset-stock",
  };
}

function updateSymbolUI() {
  const fav = getActiveFavorite();
  const sym = state.activeSymbol;
  if (el.brandBadge) {
    el.brandBadge.title = fav.name ? `${fav.name} (${sym})` : sym;
    hydrateAssetIconElement(el.brandBadge, sym, fav, "brand-badge");
  }
  if (el.activeSymbolText) el.activeSymbolText.textContent = sym;
  document.title = `${sym} · EW & Fibo Pilot`;
  if (el.liveChartHeading) el.liveChartHeading.textContent = `Live-Chart (${sym})`;
  if (el.resultPriceSymbol) el.resultPriceSymbol.textContent = sym;
  if (el.emptyResultTitle) el.emptyResultTitle.textContent = `Bereit für deine ${sym}-Analyse`;
  if (el.chatHeading) el.chatHeading.textContent = `${sym} KI-Chat`;
  if (el.historyFilterCurrentBtn) el.historyFilterCurrentBtn.textContent = sym;
  if (el.clearSymbolHistoryLabel) el.clearSymbolHistoryLabel.textContent = sym;
  if (el.favoritesCountBadge) el.favoritesCountBadge.textContent = String(state.favorites.length);
  updateAnalyzeButtonState();
  renderSymbolDropdown();
  applyEwChartPrecision();
}

function closeSymbolDropdown() {
  if (!el.symbolDropdown) return;
  el.symbolDropdown.classList.add("hidden");
  el.symbolSwitcherBtn?.setAttribute("aria-expanded", "false");
}

function toggleSymbolDropdown() {
  if (!el.symbolDropdown || state.isAnalyzing) return;
  const isOpen = !el.symbolDropdown.classList.contains("hidden");
  el.symbolDropdown.classList.toggle("hidden", isOpen);
  el.symbolSwitcherBtn?.setAttribute("aria-expanded", String(!isOpen));
  if (!isOpen) {
    renderSymbolDropdown();
    refreshFavoritePrices();
  }
}

function selectSymbol(rawSymbol, { skipHistorySelect = false } = {}) {
  if (state.isAnalyzing) {
    showToast("Bitte laufende Analyse erst beenden oder stoppen.", "info");
    return;
  }
  const sym = sanitizeSymbol(rawSymbol);
  closeSymbolDropdown();
  const changed = sym !== state.activeSymbol;
  state.activeSymbol = sym;
  state.activeDecimals = getDecimalsForSymbol(sym);

  const fav = getActiveFavorite();
  if (fav.tvSymbol) {
    state.tvSymbol = fav.tvSymbol;
  }

  if (changed) {
    state.lastHeaderPrice = null;
    state.ewLivePrice = null;
    state.ewLiveTimestamp = null;
    state.ewLastOhlc = null;
    if (el.headerLivePrice) {
      el.headerLivePrice.textContent = "—";
      el.headerLivePrice.classList.remove("tick-up", "tick-down");
    }
  }

  if (!skipHistorySelect) {
    const symItems = getSymbolHistory(sym);
    state.activeEntryId = symItems[0]?.id || null;
  }

  saveSettings();
  updateSymbolUI();
  renderMt5PositionsBar();
  renderHistory();
  renderActiveEntry();
  updateContextPreview();

  if (isConfigured()) {
    fetchHeaderLivePrice();
    renderTradingViewWidget();
  }
}

function openFavoritesModal() {
  closeSymbolDropdown();
  closeAppMenu();
  el.favoriteFormStatus.classList.add("hidden");
  renderFavoritesList();
  el.favoritesModal.classList.remove("hidden");
  refreshFavoritePrices();
  setTimeout(() => el.favSymbolInput?.focus(), 60);
}

function closeFavoritesModal() {
  el.favoritesModal.classList.add("hidden");
}

async function moveFavorite(fromIdx, toIdx) {
  if (
    fromIdx === toIdx ||
    fromIdx < 0 ||
    toIdx < 0 ||
    fromIdx >= state.favorites.length ||
    toIdx >= state.favorites.length
  ) {
    return;
  }
  const next = [...state.favorites];
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved);
  state.favorites = next;
  saveSettings();
  renderFavoritesList();
  renderSymbolDropdown();
  try {
    await saveFavoritesToCloud(next);
  } catch (err) {
    showToast(`Reihenfolge konnte nicht synchronisiert werden: ${err.message}`, "err");
  }
}

function renderFavoritesList() {
  if (!el.favoritesList) return;
  const canDelete = state.favorites.length > 1;
  const total = state.favorites.length;
  el.favoritesList.innerHTML = state.favorites
    .map((fav, idx) => {
      const isActive = fav.symbol === state.activeSymbol;
      const visual = getAssetVisual(fav.symbol, fav);
      const priceText = formatCachedFavPrice(fav.symbol);
      return `
        <div class="fav-row ${isActive ? "active" : ""}" draggable="true" data-fav-idx="${idx}">
          <span class="fav-drag-handle" title="Ziehen zum Verschieben" aria-hidden="true">⠿</span>
          <button type="button" class="fav-row-main" data-fav-select="${escapeHtml(fav.symbol)}">
            <span class="symbol-opt-badge ${visual.themeClass}" data-fav-icon-sym="${escapeHtml(fav.symbol)}">${escapeHtml(
        visual.text
      )}</span>
            <span class="fav-row-info">
              <span class="fav-row-symbol">${escapeHtml(fav.symbol)}</span>
              <span class="fav-row-name">${escapeHtml(fav.name || fav.symbol)}</span>
            </span>
          </button>
          <div class="fav-row-actions">
            <span class="fav-live-price" data-fav-price-sym="${escapeHtml(fav.symbol)}">${escapeHtml(priceText)}</span>
            <button type="button" class="fav-move-btn" data-fav-move="-1" data-fav-idx="${idx}" ${
              idx === 0 ? "disabled" : ""
            } title="Nach oben" aria-label="Nach oben">↑</button>
            <button type="button" class="fav-move-btn" data-fav-move="1" data-fav-idx="${idx}" ${
              idx === total - 1 ? "disabled" : ""
            } title="Nach unten" aria-label="Nach unten">↓</button>
            ${
              canDelete
                ? `<button type="button" class="btn-icon" data-fav-delete="${escapeHtml(
                    fav.symbol
                  )}" title="Favorit entfernen" aria-label="Favorit entfernen">✕</button>`
                : ""
            }
          </div>
        </div>
      `;
    })
    .join("");

  el.favoritesList.querySelectorAll("[data-fav-icon-sym]").forEach((node) => {
    const sym = node.getAttribute("data-fav-icon-sym");
    const fav = state.favorites.find((f) => f.symbol === sym);
    hydrateAssetIconElement(node, sym, fav, "symbol-opt-badge");
  });
}

async function handleAddFavorite(e) {
  e.preventDefault();
  if (!isConfigured()) {
    showToast("Bitte zuerst Worker-URL & App-Token im Setup hinterlegen.", "err");
    return;
  }
  const symbol = sanitizeSymbol(el.favSymbolInput.value);
  const customName = el.favNameInput.value.trim();

  if (!symbol || symbol.length < 1) return;
  if (state.favorites.some((f) => f.symbol === symbol)) {
    el.favoriteFormStatus.textContent = `${symbol} ist bereits in deinen Favoriten.`;
    el.favoriteFormStatus.className = "status-box err";
    return;
  }

  el.addFavoriteBtn.disabled = true;
  el.addFavoriteSpinner.classList.remove("hidden");
  el.addFavoriteBtnLabel.textContent = "Prüfe Live-Kurs…";
  el.favoriteFormStatus.textContent = `Prüfe Live-Feed für ${symbol}…`;
  el.favoriteFormStatus.className = "status-box";

  try {
    const check = await apiFetch(`/price?symbol=${encodeURIComponent(symbol)}`, { method: "GET" });
    const dec = check.decimals ?? getDecimalsForSymbol(symbol, check.price);
    const displayName = customName || check.name || symbol;
    const badge = symbol.slice(0, 2);
    const newFav = {
      symbol,
      name: displayName.slice(0, 40),
      badge,
      tvSymbol: symbol,
    };
    const nextList = [...state.favorites, newFav];
    await saveFavoritesToCloud(nextList);

    el.favSymbolInput.value = "";
    el.favNameInput.value = "";
    el.favoriteFormStatus.textContent = `✓ ${symbol} (${formatPrice(check.price, dec)} · ${
      check.provider || "Live"
    }) hinzugefügt & in der Cloud synchronisiert!`;
    el.favoriteFormStatus.className = "status-box ok";
    showToast(`${symbol} zu Favoriten hinzugefügt.`, "ok");
  } catch (err) {
    el.favoriteFormStatus.textContent = `Symbol „${symbol}“ konnte nicht geladen werden: ${err.message}`;
    el.favoriteFormStatus.className = "status-box err";
  } finally {
    el.addFavoriteBtn.disabled = false;
    el.addFavoriteSpinner.classList.add("hidden");
    el.addFavoriteBtnLabel.textContent = "+ Prüfen & Hinzufügen";
  }
}

async function deleteFavorite(symbol) {
  if (state.favorites.length <= 1) {
    showToast("Mindestens 1 Favorit muss erhalten bleiben.", "err");
    return;
  }
  const nextList = state.favorites.filter((f) => f.symbol !== symbol);
  try {
    await saveFavoritesToCloud(nextList);
    if (state.activeSymbol === symbol && state.favorites.length > 0) {
      selectSymbol(state.favorites[0].symbol);
    }
    showToast(`${symbol} entfernt.`, "ok");
  } catch (err) {
    showToast(`Entfernen fehlgeschlagen: ${err.message}`, "err");
  }
}

async function syncHistory(selectEntryId = null) {
  if (!isConfigured() || state.isSyncing) return;

  state.isSyncing = true;
  el.syncIcon.classList.add("spinning");
  setSyncPill("Sync…", "pill-accent");

  try {
    const [data] = await Promise.all([
      apiFetch("/history", { method: "GET" }),
      syncFavorites(),
    ]);
    state.history = Array.isArray(data.items) ? data.items : [];
    setSyncPill("Verbunden", "pill-bull");

    if (selectEntryId) {
      const found = state.history.find((i) => i.id === selectEntryId);
      if (found) {
        const entrySym = sanitizeSymbol(found.symbol || "XAGUSD");
        if (entrySym !== state.activeSymbol) {
          selectSymbol(entrySym, { skipHistorySelect: true });
        }
        selectEntry(found.id);
      }
    } else {
      const symItems = getSymbolHistory(state.activeSymbol);
      const stillExistsForSym = symItems.some((i) => i.id === state.activeEntryId);
      if (!stillExistsForSym) {
        state.activeEntryId = symItems[0]?.id || null;
      }
      renderHistory();
      renderActiveEntry();
    }

    updateContextPreview();
  } catch (err) {
    console.error("Sync failed:", err);
    setSyncPill("Sync-Fehler", "pill-bear");
    showToast(`Sync fehlgeschlagen: ${err.message}`, "err");
  } finally {
    state.isSyncing = false;
    el.syncIcon.classList.remove("spinning");
  }
}

function getActiveContextSourceEntry() {
  const symItems = getSymbolHistory(state.activeSymbol);
  if (symItems.length === 0) return null;
  const active = symItems.find((i) => i.id === state.activeEntryId);
  return active || symItems[0];
}

function buildPreviousContextPayload() {
  if (!state.useContext) return null;
  const entry = getActiveContextSourceEntry();
  if (!entry || !entry.analysis) return null;

  const primary = entry.analysis.counts?.[0];
  return {
    previousTimestamp: entry.createdAt,
    detectedPrice: entry.analysis.detectedPrice,
    marketBias: entry.analysis.marketBias,
    primaryWavePhase: primary?.wavePhase || "",
    primaryProbability: primary?.probability || null,
    primaryInvalidation: primary?.invalidation || null,
    contextUpdate: entry.analysis.contextUpdate || entry.analysis.summary || "",
  };
}

function updateContextPreview() {
  updateChatContextUI();
  const entry = getActiveContextSourceEntry();
  let tipText = "";
  if (!entry) {
    tipText = "Kein vorheriger Verlauf vorhanden – es wird eine frische Erstzählung erstellt.";
  } else if (!state.useContext) {
    tipText = "Deaktiviert – die nächste Analyse startet neutral ohne Alt-Kontext.";
  } else {
    const primary = entry.analysis?.counts?.[0];
    const dt = formatDateTime(entry.createdAt);
    const phase = primary?.wavePhase || entry.analysis?.summary || "Vorherige Analyse";
    const inv = primary?.invalidation ? ` · Inv: ${formatPrice(primary.invalidation)}` : "";
    tipText = `Basis (${dt}): ${phase}${inv}`;
  }
  el.contextPreviewText.textContent = tipText;
  if (el.contextTooltipWrap) {
    el.contextTooltipWrap.setAttribute("data-tooltip", tipText);
  }
}

function stopShortcutWatch(showCancelToast = false) {
  if (state.shortcutPollTimerId) {
    clearInterval(state.shortcutPollTimerId);
    state.shortcutPollTimerId = null;
  }
  state.isShortcutRunning = false;
  state.shortcutStartedAt = 0;
  state.shortcutBaselineEntryId = null;
  if (!state.isAnalyzing) {
    stopAnalyzeStopwatch();
  }
  updateAnalyzeButtonState();
  if (showCancelToast) {
    showToast("Warten auf TV-Hybrid beendet.", "info");
  }
}

function startShortcutWatch() {
  stopShortcutWatch(false);
  state.isShortcutRunning = true;
  state.shortcutStartedAt = Date.now();
  state.shortcutBaselineEntryId = state.history[0]?.id || null;
  startAnalyzeStopwatch();
  updateAnalyzeButtonState();

  state.shortcutPollTimerId = setInterval(async () => {
    if (!state.isShortcutRunning) return;
    // Sicherheits-Timeout nach 75 Sekunden
    if (Date.now() - state.shortcutStartedAt > 75_000) {
      stopShortcutWatch(false);
      showToast("TV-Hybrid Timeout – bitte Verlauf synchronisieren.", "info");
      return;
    }
    try {
      const data = await apiFetch("/history", { method: "GET" });
      const items = Array.isArray(data?.items) ? data.items : [];
      const newest = items[0];
      if (
        newest &&
        newest.id !== state.shortcutBaselineEntryId &&
        Date.parse(newest.createdAt || "") >= state.shortcutStartedAt - 15_000
      ) {
        stopShortcutWatch(false);
        state.history = items;
        const entrySym = sanitizeSymbol(newest.symbol || "XAGUSD");
        if (entrySym !== state.activeSymbol) {
          selectSymbol(entrySym, { skipHistorySelect: true });
        }
        selectEntry(newest.id);
        showToast(`TV-Hybrid Analyse (${entrySym}) fertig!`, "ok");
      }
    } catch {
      // Polling-Fehler stillschweigend ignorieren
    }
  }, 3_000);
}

function abortCurrentAnalysis() {
  if (state.isShortcutRunning) {
    stopShortcutWatch(true);
    return;
  }
  if (!state.isAnalyzing || !state.analyzeAbortController) return;
  state.analyzeAbortController.abort();
}

async function runLiveAnalysis() {
  if (state.isAnalyzing || !isConfigured() || getLiveCooldownRemainingMs() > 0) return;

  el.liveErrorBox.classList.add("hidden");
  el.liveErrorBox.textContent = "";
  state.isAnalyzing = true;
  state.analyzeAbortController = new AbortController();
  startAnalyzeStopwatch();
  updateAnalyzeButtonState();

  try {
    const sym = state.activeSymbol;
    const payload = {
      symbol: sym,
      analysisMode: "all",
      aiDepth: state.aiDepth,
      includeMt5: state.mt5Enabled,
      debug: state.debugMode,
      timeframes: ALL_LIVE_TIMEFRAMES,
      images: state.queue.map((item) => ({
        mimeType: item.mimeType,
        data: item.base64,
        thumbnail: item.thumbnail || null,
        timeframe: item.label,
        title: item.title || `${sym} ${item.label}`,
        label: item.label,
      })),
      previousContext: buildPreviousContextPayload(),
      note: "",
    };

    appendDebugLog("POST /analyze-live → Request", {
      symbol: sym,
      analysisMode: payload.analysisMode,
      aiDepth: payload.aiDepth,
      timeframes: payload.timeframes,
      imageCount: payload.images.length,
      hasContext: Boolean(payload.previousContext),
    });

    const data = await apiFetch("/analyze-live", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: state.analyzeAbortController.signal,
    });

    appendDebugLog("POST /analyze-live ← OK", {
      modelUsed: data?.entry?.modelUsed,
      aiDepth: data?.entry?.aiDepth,
      failoverNote: data?.entry?.failoverNote,
      debug: data?.debug || null,
    });

    if (data?.entry) {
      state.history = [data.entry, ...state.history.filter((i) => i.id !== data.entry.id)];
      state.activeEntryId = data.entry.id;
      state.queue = [];
      renderQueue();
      renderHistory();
      renderActiveEntry();
      updateContextPreview();
      setSyncPill("Verbunden", "pill-bull");
      startLiveCooldown(data.nextLiveAvailableAt || Date.now() + DEFAULT_LIVE_COOLDOWN_MS);
      showToast(
        data.entry.source === "live-hybrid"
          ? `Hybrid-Analyse (${sym} Live + Croc-Chart) gespeichert.`
          : `${sym} Live-Analyse abgeschlossen.`,
        "ok"
      );
      el.resultSection.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  } catch (err) {
    if (err.name === "AbortError") {
      appendDebugLog("POST /analyze-live ← ABORTED", "Vom Benutzer abgebrochen.");
      showToast("Analyse abgebrochen.", "info");
      return;
    }
    console.error("Live analysis error:", err);
    appendDebugLog("POST /analyze-live ← ERROR", {
      status: err.status || null,
      error: err.message,
      debug: err.data?.debug || null,
    });
    el.liveErrorBox.textContent = `Live-Analyse fehlgeschlagen: ${err.message}`;
    el.liveErrorBox.classList.remove("hidden");
    if (err.data?.nextLiveAvailableAt) {
      startLiveCooldown(err.data.nextLiveAvailableAt);
    } else if (err.status === 429) {
      startLiveCooldown(Date.now() + DEFAULT_LIVE_COOLDOWN_MS);
    }
    showToast(`Live-Analyse fehlgeschlagen: ${err.message}`, "err");
  } finally {
    state.isAnalyzing = false;
    state.analyzeAbortController = null;
    stopAnalyzeStopwatch();
    updateAnalyzeButtonState();
  }
}

async function runAnalysis() {
  if (state.isAnalyzing || state.queue.length === 0) return;

  state.isAnalyzing = true;
  state.analyzeAbortController = new AbortController();
  startAnalyzeStopwatch();
  updateAnalyzeButtonState();

  try {
    const sym = state.activeSymbol;
    const hasShareTargetImage = state.queue.some((i) => i.source === "share-target");
    const payload = {
      symbol: sym,
      images: state.queue.map((item) => ({
        mimeType: item.mimeType,
        data: item.base64,
        thumbnail: item.thumbnail || null,
        timeframe: item.label,
        title: item.title || `${sym} ${item.label}`,
        label: item.label,
      })),
      previousContext: buildPreviousContextPayload(),
      note: "",
      aiDepth: state.aiDepth,
      debug: state.debugMode,
      source: hasShareTargetImage ? "share-target" : "pwa",
    };

    appendDebugLog("POST /analyze → Request", {
      symbol: sym,
      aiDepth: payload.aiDepth,
      imageCount: payload.images.length,
      hasContext: Boolean(payload.previousContext),
    });

    const data = await apiFetch("/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: state.analyzeAbortController.signal,
    });

    appendDebugLog("POST /analyze ← OK", {
      modelUsed: data?.entry?.modelUsed,
      aiDepth: data?.entry?.aiDepth,
      failoverNote: data?.entry?.failoverNote,
      debug: data?.debug || null,
    });

    if (data?.entry) {
      state.history = [data.entry, ...state.history.filter((i) => i.id !== data.entry.id)];
      state.activeEntryId = data.entry.id;
      state.queue = [];
      renderQueue();
      renderHistory();
      renderActiveEntry();
      updateContextPreview();
      setSyncPill("Verbunden", "pill-bull");
      showToast(`${sym}-Analyse abgeschlossen & in KV gespeichert.`, "ok");
      el.resultSection.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  } catch (err) {
    if (err.name === "AbortError") {
      appendDebugLog("POST /analyze ← ABORTED", "Vom Benutzer abgebrochen.");
      showToast("Analyse abgebrochen.", "info");
      return;
    }
    console.error("Analysis error:", err);
    showToast(`Analyse fehlgeschlagen: ${err.message}`, "err");
  } finally {
    state.isAnalyzing = false;
    state.analyzeAbortController = null;
    stopAnalyzeStopwatch();
    updateAnalyzeButtonState();
  }
}

async function deleteHistoryEntry(id) {
  const confirmed = window.confirm("Diesen Analyse-Eintrag wirklich aus dem Cloud-Verlauf löschen?");
  if (!confirmed) return;

  try {
    await apiFetch(`/history/${encodeURIComponent(id)}`, { method: "DELETE" });
    state.history = state.history.filter((i) => i.id !== id);
    if (state.activeEntryId === id) {
      const symItems = getSymbolHistory(state.activeSymbol);
      state.activeEntryId = symItems[0]?.id || null;
    }
    renderHistory();
    renderActiveEntry();
    updateContextPreview();
    showToast("Eintrag gelöscht.", "ok");
  } catch (err) {
    showToast(`Löschen fehlgeschlagen: ${err.message}`, "err");
  }
}

async function clearHistoryByScope(symbolOrNull) {
  const isSymbolScope = Boolean(symbolOrNull);
  const sym = isSymbolScope ? sanitizeSymbol(symbolOrNull) : null;
  const count = isSymbolScope ? getSymbolHistory(sym).length : state.history.length;
  if (count === 0) return;

  const msg = isSymbolScope
    ? `Alle ${count} gespeicherten Analysen für ${sym} wirklich aus dem Cloud-Verlauf löschen?`
    : `Wirklich den KOMPLETTEN Cloud-Verlauf (${count} Analysen über alle Werte) löschen?`;
  if (!window.confirm(msg)) return;

  try {
    const path = isSymbolScope ? `/history?symbol=${encodeURIComponent(sym)}` : "/history";
    await apiFetch(path, { method: "DELETE" });
    state.history = isSymbolScope
      ? state.history.filter((i) => sanitizeSymbol(i.symbol || "XAGUSD") !== sym)
      : [];
    const symItems = getSymbolHistory(state.activeSymbol);
    if (!symItems.some((i) => i.id === state.activeEntryId)) {
      state.activeEntryId = symItems[0]?.id || null;
    }
    renderHistory();
    renderActiveEntry();
    updateContextPreview();
    showToast(
      isSymbolScope ? `Verlauf für ${sym} geleert.` : "Kompletter Verlauf geleert.",
      "ok"
    );
  } catch (err) {
    showToast(`Löschen fehlgeschlagen: ${err.message}`, "err");
  }
}

// ---------------------------------------------------------------------------
// Rendering: Top-3 Elliott Wave Counts & Deterministic Fibos
// ---------------------------------------------------------------------------

function selectEntry(id) {
  const entry = state.history.find((i) => i.id === id);
  if (entry) {
    const entrySym = sanitizeSymbol(entry.symbol || "XAGUSD");
    if (entrySym !== state.activeSymbol) {
      selectSymbol(entrySym, { skipHistorySelect: true });
    }
  }
  state.activeEntryId = id;
  renderHistory();
  renderActiveEntry();
  updateContextPreview();
}

function renderFibonacciBlock(fibo) {
  if (!fibo) {
    return `<div class="fibo-block"><p class="muted-sm">Keine ausreichenden Preis-Pivots für deterministische Fibonacci-Level erkannt.</p></div>`;
  }

  const dirText = fibo.direction === "up" ? "Aufwärts-Swing (A→B)" : "Abwärts-Swing (A→B)";
  const pivotStr = `A: ${formatPrice(fibo.swingA)} · B: ${formatPrice(fibo.swingB)}${
    fibo.swingC !== null ? ` · C: ${formatPrice(fibo.swingC)}` : ""
  }`;

  const retrRows = (fibo.retracements || [])
    .map(
      (r) => `
      <tr class="${r.highlight ? "fibo-highlight" : ""}">
        <td>${escapeHtml(r.label)}</td>
        <td>${formatPrice(r.price)}</td>
      </tr>
    `
    )
    .join("");

  const extRows = (fibo.extensions || [])
    .map(
      (e) => `
      <tr class="${e.highlight ? "fibo-highlight" : ""}">
        <td>${escapeHtml(e.label)}</td>
        <td>${formatPrice(e.price)}</td>
      </tr>
    `
    )
    .join("");

  return `
    <div class="fibo-block">
      <div class="fibo-header">
        <strong>Deterministische Fibonacci-Level · ${escapeHtml(dirText)}</strong>
        <span class="fibo-pivots">${escapeHtml(pivotStr)}</span>
      </div>
      ${
        fibo.pivotDescription
          ? `<p class="muted-sm" style="margin-bottom:8px;">${escapeHtml(fibo.pivotDescription)}</p>`
          : ""
      }
      <div class="fibo-tables-grid">
        <div class="fibo-table-wrap">
          <div class="fibo-table-title">Retracements (ab B)</div>
          <table class="fibo-table">
            <tbody>${retrRows}</tbody>
          </table>
        </div>
        <div class="fibo-table-wrap">
          <div class="fibo-table-title">Extensions (ab ${fibo.swingC !== null ? "C" : "A"})</div>
          <table class="fibo-table">
            <tbody>${extRows}</tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

function getActiveScaleAnalysis(entry) {
  if (!entry || !entry.analysis) return null;
  const scales = entry.analysis.scales;
  if (scales && typeof scales === "object") {
    return scales[state.liveMode] || scales.standard || scales.macro || scales.intraday || entry.analysis;
  }
  return entry.analysis;
}

function updateStickyScenarioButtons(counts = []) {
  el.ewScenarioGroup.querySelectorAll("[data-ew-rank]").forEach((btn) => {
    const rank = Number(btn.getAttribute("data-ew-rank"));
    const count = counts.find((c) => c.rank === rank) || null;
    const probEl = btn.querySelector(".scen-prob");

    btn.classList.remove("bias-bull", "bias-bear", "bias-neutral");
    btn.classList.toggle("active", rank === state.ewScenarioRank);

    if (count) {
      btn.disabled = false;
      if (count.bias === "bullish") btn.classList.add("bias-bull");
      else if (count.bias === "bearish") btn.classList.add("bias-bear");
      else btn.classList.add("bias-neutral");
      if (probEl) probEl.textContent = `${count.probability}%`;
      btn.title = `${count.wavePhase} (${biasLabel(count.bias)}, ${count.probability}%)`;
    } else {
      btn.disabled = counts.length > 0;
      if (probEl) probEl.textContent = "—";
      btn.title = "";
    }
  });
}

function renderActiveEntry() {
  const entry = state.history.find((i) => i.id === state.activeEntryId);
  const a = getActiveScaleAnalysis(entry);
  if (!entry || !a) {
    updateStickyScenarioButtons([]);
    el.resultSection.classList.add("hidden");
    el.emptyResultState.classList.remove("hidden");
    return;
  }

  const counts = a.counts || [];
  const selectedCount = counts.find((c) => c.rank === state.ewScenarioRank) || counts[0] || null;
  if (selectedCount && selectedCount.rank !== state.ewScenarioRank) {
    state.ewScenarioRank = selectedCount.rank;
  }
  updateStickyScenarioButtons(counts);

  const modeCfg = LIVE_MODES[state.liveMode] || LIVE_MODES.standard;
  const isMultiScale = Boolean(entry.analysis?.scales);
  el.emptyResultState.classList.add("hidden");
  el.resultSection.classList.remove("hidden");

  const tfBadges = (a.detectedTimeframes || [])
    .map((tf) => `<span class="pill pill-muted">${escapeHtml(tf)}</span>`)
    .join("");

  const deepBadge =
    entry.aiDepth === "deep"
      ? `<span class="pill pill-gold ${entry.failoverNote ? "has-tooltip" : ""}" ${
          entry.failoverNote
            ? `tabindex="0" data-tooltip="${escapeHtml(entry.failoverNote)}"`
            : ""
        }>🧠 Tief${entry.failoverNote ? " (Fallback ⓘ)" : ""}</span>`
      : "";

  const entrySym = sanitizeSymbol(entry.symbol || a.symbol || state.activeSymbol);
  const entryDec = entry.decimals ?? a.decimals ?? getDecimalsForSymbol(entrySym, a.detectedPrice);

  const chartChips = (Array.isArray(entry.images) ? entry.images : [])
    .map((img, idx) => {
      if (!img || typeof img.thumbnail !== "string" || !img.thumbnail.startsWith("data:image/")) {
        return "";
      }
      const lbl = img.timeframe || img.label || `Chart ${idx + 1}`;
      return `<button type="button" class="pill pill-accent result-chart-chip" data-result-chart-idx="${idx}" title="Screenshot (${escapeHtml(lbl)}) in der Lightbox öffnen">🔍 ${escapeHtml(lbl)}</button>`;
    })
    .filter(Boolean)
    .join("");

  const ewVal = entry.analysis?.ewValidation;
  const ewBadge = ewVal
    ? ewVal.passed
      ? `<span class="pill pill-bull has-tooltip" tabindex="0" data-tooltip="${escapeHtml(
          ewVal.autoCorrected
            ? "Alle Elliott-Wellen-Regeln bestanden (automatisch vom Server korrigiert)."
            : "Alle Elliott-Wellen-Regeln (Sequenz, Alternierung, Impulsregeln) deterministisch bestanden."
        )}">✓ EW-Regeln</span>`
      : `<span class="pill pill-gold has-tooltip" tabindex="0" data-tooltip="${escapeHtml(
          (ewVal.issues || []).join(" · ")
        )}">⚠ EW-Hinweis (${ewVal.issueCount})</span>`
    : "";

  el.resultBadges.innerHTML = `
    ${isMultiScale ? `<span class="pill pill-accent">${escapeHtml(modeCfg.label)}</span>` : ""}
    <span class="pill ${biasPillClass(a.marketBias)}">${biasLabel(a.marketBias)}</span>
    <span class="pill pill-muted">${escapeHtml(sourceLabel(entry.source))}</span>
    ${ewBadge}
    ${deepBadge}
    ${entry.usedPreviousContext ? `<span class="pill pill-gold">Mit Kontext</span>` : ""}
    ${tfBadges}
    ${chartChips}
  `;

  const durationStr =
    Number.isFinite(Number(entry.durationMs)) && Number(entry.durationMs) > 0
      ? ` · Dauer: ${(Number(entry.durationMs) / 1000).toFixed(1).replace(".", ",")} s`
      : "";
  el.resultTitle.textContent = a.counts?.[0]?.wavePhase || `${entrySym} Elliott-Wellen-Analyse`;
  el.resultMeta.textContent = `${formatDateTime(entry.createdAt)} · Modell: ${
    entry.modelUsed || "Gemini"
  }${durationStr}${entry.note ? ` · Notiz: „${entry.note}“` : ""}`;
  if (el.resultPriceSymbol) el.resultPriceSymbol.textContent = entrySym;
  el.resultPrice.textContent = formatPrice(a.detectedPrice, entryDec);
  el.resultPriceTime.textContent = formatTimeHms(entry.createdAt);
  el.resultSummary.textContent = a.summary || "Keine Zusammenfassung vorhanden.";
  el.resultContextUpdate.textContent = a.contextUpdate || a.summary || "—";

  renderLiveMetrics(entry);
  renderIndicatorSignals(a.indicatorSignals);
  renderQueue();
  updateEwChartOverlays();

  const visibleCounts = selectedCount ? [selectedCount] : [];
  el.countsContainer.innerHTML = visibleCounts
    .map((count) => {
      const rankLabel =
        count.rank === 1 ? "Primär (#1)" : count.rank === 2 ? "Alternative #2" : "Alternative #3";
      const barClass =
        count.bias === "bullish" ? "bull" : count.bias === "bearish" ? "bear" : "";

      const targetsHtml =
        Array.isArray(count.targets) && count.targets.length > 0
          ? count.targets
              .map(
                (t) =>
                  `<span class="target-chip">${escapeHtml(t.label)}<strong>${formatPrice(
                    t.price
                  )}</strong></span>`
              )
              .join("")
          : `<span class="muted-sm">Keine konkreten Ziele angegeben</span>`;

      return `
        <article class="count-card rank-${count.rank}">
          <div class="count-top">
            <div>
              <div class="count-title-row">
                <span class="rank-badge">${rankLabel}</span>
                <span class="pill ${biasPillClass(count.bias)}">${biasLabel(count.bias)}</span>
                <span
                  class="pill pill-muted degree-pill has-tooltip"
                  tabindex="0"
                  data-tooltip="${escapeHtml(getDegreeTooltip(count.degree))}"
                >${escapeHtml(count.degree || "Grad n/a")}</span>
              </div>
              <h3 class="count-phase">${escapeHtml(count.wavePhase)}</h3>
            </div>
            <div class="count-prob">${count.probability}%</div>
          </div>

          <div class="prob-bar-track" aria-hidden="true">
            <div class="prob-bar-fill ${barClass}" style="width: ${Math.min(
              100,
              Math.max(4, count.probability)
            )}%"></div>
          </div>

          <p class="count-reasoning">${escapeHtml(count.reasoning)}</p>

          <div class="key-levels-grid">
            <div class="level-box invalidation">
              <div class="level-box-title has-tooltip" tabindex="0" data-tooltip="K.-o.-Marke: Bei Bruch ist diese Elliott-Wellen-Zählung ungültig.">Invalidierung ⓘ</div>
              <div class="invalidation-price">${formatPrice(count.invalidation)}</div>
              ${
                count.invalidationReason
                  ? `<div class="invalidation-reason">${escapeHtml(count.invalidationReason)}</div>`
                  : ""
              }
            </div>
            <div class="level-box targets">
              <div class="level-box-title has-tooltip" tabindex="0" data-tooltip="Erwartete Zielbereiche für diese Wellenphase.">Kursziele ⓘ</div>
              <div class="targets-list">${targetsHtml}</div>
            </div>
          </div>

          ${renderFibonacciBlock(count.fibonacci)}
        </article>
      `;
    })
    .join("");
}

function renderLiveMetrics(entry) {
  const allMetrics = Array.isArray(entry.liveMetrics) ? entry.liveMetrics : [];
  if (allMetrics.length === 0) {
    el.resultLiveMetrics.classList.add("hidden");
    el.resultLiveMetrics.innerHTML = "";
    return;
  }

  const modeCfg = LIVE_MODES[state.liveMode] || LIVE_MODES.standard;
  const filtered = allMetrics.filter((m) => modeCfg.timeframes.includes(m.timeframe));
  const metrics = filtered.length > 0 ? filtered : allMetrics;

  const cardsHtml = metrics
    .map((m) => {
      const trendClass =
        m.emaTrend === "bullish"
          ? "pill-bull"
          : m.emaTrend === "bearish"
          ? "pill-bear"
          : "pill-neutral";
      const macdStr =
        m.macdHist !== null && m.macdHist !== undefined
          ? `${m.macdHist >= 0 ? "+" : ""}${Number(m.macdHist).toFixed(3)}`
          : "—";
      return `
        <div class="live-metric-card">
          <div class="live-metric-top">
            <span class="pill pill-accent">${escapeHtml(m.timeframe)}</span>
            <span class="pill ${trendClass}">${escapeHtml(m.emaTrend || "neutral")}</span>
          </div>
          <div class="live-metric-rows">
            <span>EMA20: <strong>${formatPrice(m.ema20)}</strong></span>
            <span>EMA50: <strong>${formatPrice(m.ema50)}</strong></span>
            <span>RSI14: <strong>${m.rsi14 ?? "—"}</strong></span>
            <span>MACD: <strong>${macdStr}</strong></span>
            <span>ATR14: <strong>${m.atr14 ?? "—"}</strong></span>
            <span>Close: <strong>${formatPrice(m.lastClose)}</strong></span>
          </div>
        </div>
      `;
    })
    .join("");

  el.resultLiveMetrics.innerHTML = `
    <div class="snapshots-heading">Exakte Live-Marktdaten &amp; Indikatoren (${escapeHtml(
      entry.dataProvider || "Live OHLC"
    )})</div>
    <div class="live-metrics-grid">${cardsHtml}</div>
  `;
  el.resultLiveMetrics.classList.remove("hidden");
}

function renderSnapshots(entry) {
  const images =
    Array.isArray(entry.images) && entry.images.length > 0
      ? entry.images
      : (entry.imageLabels || []).map((lbl) => ({
          timeframe: lbl,
          title: `XAGUSD ${lbl}`,
          label: lbl,
          thumbnail: null,
        }));

  if (images.length === 0) {
    el.resultSnapshots.classList.add("hidden");
    el.resultSnapshots.innerHTML = "";
    return;
  }

  const chipsHtml = images
    .map((img, idx) => {
      const tf = img.timeframe || img.label || `Chart ${idx + 1}`;
      const title = img.title || img.label || tf;
      const hasThumb = typeof img.thumbnail === "string" && img.thumbnail.startsWith("data:image/");
      return `
        <button
          type="button"
          class="snapshot-chip-btn"
          ${hasThumb ? `data-snapshot-idx="${idx}"` : "disabled"}
          title="${escapeHtml(hasThumb ? `${title} im skalierbaren Popup öffnen` : `${title} (kein Bild gespeichert)`)}"
        >
          <span class="pill pill-accent">${escapeHtml(tf)}</span>
          <span>${hasThumb ? "🔍 Chart öffnen" : escapeHtml(title)}</span>
        </button>
      `;
    })
    .join("");

  el.resultSnapshots.innerHTML = `
    <div class="snapshots-heading">Angehängte Charts (${images.length})</div>
    <div class="snapshots-chips">${chipsHtml}</div>
  `;
  el.resultSnapshots.classList.remove("hidden");
}

function renderIndicatorSignals(signals) {
  if (!signals || typeof signals !== "object") {
    el.resultIndicators.classList.add("hidden");
    el.resultIndicators.innerHTML = "";
    return;
  }

  const { crocSummary, timeframeAlignment, fiboConfluence } = signals;
  if (!crocSummary && !timeframeAlignment && !fiboConfluence) {
    el.resultIndicators.classList.add("hidden");
    el.resultIndicators.innerHTML = "";
    return;
  }

  el.resultIndicators.innerHTML = `
    <div class="indicator-signals-header">
      <span class="indicator-signals-title">Croc 3.0 Lochstreifen &amp; Indikator-Konfluenz</span>
      ${
        timeframeAlignment
          ? `<span class="pill pill-gold">${escapeHtml(timeframeAlignment)}</span>`
          : ""
      }
    </div>
    <div class="indicator-signals-grid">
      ${
        crocSummary
          ? `<div class="indicator-signals-item"><strong>Croc 3.0 / Lochstreifen-Signal</strong>${escapeHtml(
              crocSummary
            )}</div>`
          : ""
      }
      ${
        fiboConfluence
          ? `<div class="indicator-signals-item"><strong>Fibonacci-Konfluenz</strong>${escapeHtml(
              fiboConfluence
            )}</div>`
          : ""
      }
    </div>
  `;
  el.resultIndicators.classList.remove("hidden");
}

function applyLightboxZoom(nextZoom) {
  state.lightboxZoom = Math.min(300, Math.max(50, Math.round(nextZoom)));
  const body = el.lightboxDialog.querySelector(".lightbox-body");
  el.lightboxZoomLabel.textContent = state.lightboxZoom === 100 ? "Fit" : `${state.lightboxZoom}%`;

  if (state.lightboxZoom === 100) {
    if (body) body.classList.remove("zoomed");
    el.lightboxImg.style.width = "";
    el.lightboxImg.style.height = "";
  } else {
    if (body) body.classList.add("zoomed");
    el.lightboxImg.style.width = `${state.lightboxZoom}%`;
    el.lightboxImg.style.height = "auto";
  }
}

function openLightbox(src, title) {
  el.lightboxImg.src = src;
  el.lightboxTitle.textContent = title || "Chart-Vorschau";
  applyLightboxZoom(100);
  el.lightboxModal.classList.remove("hidden");
}

function closeLightbox() {
  el.lightboxModal.classList.add("hidden");
  el.lightboxImg.src = "";
}

function renderHistory() {
  const symItems = getSymbolHistory(state.activeSymbol);
  el.historyCountBadge.textContent = String(state.history.length);

  if (el.historyFilterGroup) {
    el.historyFilterGroup.querySelectorAll("[data-history-filter]").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-history-filter") === state.historyFilter);
    });
  }

  const hasAny = state.history.length > 0;
  const hasSym = symItems.length > 0;
  if (el.clearSymbolHistoryBtn) {
    el.clearSymbolHistoryBtn.classList.toggle("hidden", !hasSym || state.historyFilter === "all");
    if (el.clearSymbolHistoryLabel) {
      el.clearSymbolHistoryLabel.textContent = `${state.activeSymbol} (${symItems.length})`;
    }
  }
  if (el.clearAllHistoryBtn) {
    el.clearAllHistoryBtn.classList.toggle("hidden", !hasAny);
    el.clearAllHistoryBtn.textContent = `🗑 Alle löschen (${state.history.length})`;
  }

  const list = state.historyFilter === "all" ? state.history : symItems;

  if (list.length === 0) {
    el.historyList.innerHTML = `<div class="history-empty muted-sm">${
      state.historyFilter === "all"
        ? "Noch keine synchronisierten Analysen."
        : `Noch keine Analysen für ${escapeHtml(state.activeSymbol)}.`
    }</div>`;
    return;
  }

  el.historyList.innerHTML = list
    .map((entry) => {
      const a = entry.analysis || {};
      const entrySym = sanitizeSymbol(entry.symbol || a.symbol || "XAGUSD");
      const entryDec = entry.decimals ?? a.decimals ?? getDecimalsForSymbol(entrySym, a.detectedPrice);
      const primary = a.counts?.[0];
      const isActive = entry.id === state.activeEntryId;
      const age = formatRelativeAge(entry.createdAt);
      const tfs =
        Array.isArray(entry.images) && entry.images.length > 0
          ? entry.images.map((i) => i.timeframe || i.label).filter(Boolean)
          : a.detectedTimeframes || [];
      const tfChip =
        tfs.length > 0 ? `<span class="pill pill-muted">${escapeHtml(tfs.join(" · "))}</span>` : "";

      return `
        <div class="history-item ${isActive ? "active" : ""}" data-entry-id="${escapeHtml(entry.id)}" role="button" tabindex="0">
          <div class="history-item-top">
            <span class="history-time">
              <span class="pill pill-silver" style="padding:1px 6px;font-size:0.7rem;">${escapeHtml(entrySym)}</span>
              <span class="history-age">${escapeHtml(age)}</span>
              <span>· ${escapeHtml(formatDateTime(entry.createdAt))} · ${escapeHtml(
        sourceLabel(entry.source)
      )}</span>
            </span>
            <button type="button" class="btn-icon" data-delete-id="${escapeHtml(
              entry.id
            )}" title="Eintrag löschen" aria-label="Eintrag löschen">✕</button>
          </div>
          <div class="history-phase">${escapeHtml(primary?.wavePhase || `${entrySym}-Analyse`)}</div>
          <div class="history-meta-row">
            <span class="pill ${biasPillClass(a.marketBias)}">${biasLabel(a.marketBias)}${
        primary?.probability ? ` · ${primary.probability}%` : ""
      }</span>
            ${tfChip}
            <span class="history-price">${formatPrice(a.detectedPrice, entryDec)}</span>
          </div>
        </div>
      `;
    })
    .join("");
}

// ---------------------------------------------------------------------------
// Settings Modal
// ---------------------------------------------------------------------------

function closeAppMenu() {
  el.appMenuDropdown.classList.add("hidden");
  el.menuBtn.setAttribute("aria-expanded", "false");
}

function toggleAppMenu() {
  const isOpen = !el.appMenuDropdown.classList.contains("hidden");
  el.appMenuDropdown.classList.toggle("hidden", isOpen);
  el.menuBtn.setAttribute("aria-expanded", String(!isOpen));
}

function openHistoryModal() {
  closeAppMenu();
  renderHistory();
  el.historyModal.classList.remove("hidden");
}

function closeHistoryModal() {
  el.historyModal.classList.add("hidden");
}

function bindBackdropClose(backdropEl, closeFn) {
  let startedOnBackdrop = false;
  backdropEl.addEventListener("pointerdown", (e) => {
    startedOnBackdrop = e.target === backdropEl;
  });
  backdropEl.addEventListener("click", (e) => {
    if (startedOnBackdrop && e.target === backdropEl) {
      closeFn();
    }
    startedOnBackdrop = false;
  });
}

function openChatModal() {
  closeAppMenu();
  el.chatModal.classList.remove("hidden");
  updateChatContextUI();
  renderChatMessages();
  setTimeout(() => el.chatInput.focus(), 80);
}

function closeChatModal() {
  el.chatModal.classList.add("hidden");
  if (state.isRecording && state.recognition) {
    state.recognition.stop();
  }
}

function openSettingsModal() {
  el.workerUrlInput.value = state.workerUrl;
  el.appTokenInput.value = state.appToken;
  el.macShortcutNameInput.value = state.macShortcutName;
  el.debugModeCheckbox.checked = state.debugMode;
  if (el.mt5EnabledCheckbox) el.mt5EnabledCheckbox.checked = state.mt5Enabled;
  if (el.navModeSelect) el.navModeSelect.value = state.navMode;
  el.testConnectionStatus.classList.add("hidden");
  el.settingsModal.classList.remove("hidden");
  el.workerUrlInput.focus();
}

function closeSettingsModal() {
  el.settingsModal.classList.add("hidden");
}

async function testConnection() {
  const url = normalizeUrl(el.workerUrlInput.value);
  const token = el.appTokenInput.value.trim();

  if (!url || !token) {
    el.testConnectionStatus.textContent = "Bitte Worker-URL und App-Token eingeben.";
    el.testConnectionStatus.className = "status-box err";
    return;
  }

  el.testConnectionStatus.textContent = "Teste Verbindung & Token…";
  el.testConnectionStatus.className = "status-box";

  try {
    const healthRes = await fetch(`${url}/health`);
    if (!healthRes.ok) {
      throw new Error(`Health-Check fehlgeschlagen (HTTP ${healthRes.status})`);
    }
    const histRes = await fetch(`${url}/history`, {
      headers: { "X-App-Token": token },
    });
    const histData = await histRes.json().catch(() => ({}));
    if (!histRes.ok || histData.ok === false) {
      throw new Error(histData.error || `Auth fehlgeschlagen (HTTP ${histRes.status})`);
    }
    el.testConnectionStatus.textContent = `Verbindung erfolgreich! (${histData.count ?? 0} Einträge im KV-Verlauf)`;
    el.testConnectionStatus.className = "status-box ok";
  } catch (err) {
    el.testConnectionStatus.textContent = `Fehler: ${err.message}`;
    el.testConnectionStatus.className = "status-box err";
  }
}

// ---------------------------------------------------------------------------
// Event Listeners
// ---------------------------------------------------------------------------

async function loadLatestClipboardScreenshot() {
  if (!navigator.clipboard || typeof navigator.clipboard.read !== "function") {
    if (state.queue.length > 0) return true;
    showToast("Bitte Screenshot erst per ⌘+V / Strg+V einfügen.", "info");
    return false;
  }
  try {
    const clipItems = await navigator.clipboard.read();
    const files = [];
    for (const item of clipItems) {
      const imgType = item.types.find((t) => t.startsWith("image/"));
      if (imgType) {
        const blob = await item.getType(imgType);
        files.push(new File([blob], `clipboard-${files.length + 1}.png`, { type: imgType }));
        break;
      }
    }
    if (files.length === 0) {
      if (state.queue.length > 0) return true;
      showToast("Kein Screenshot in der Zwischenablage gefunden.", "err");
      return false;
    }
    // Immer den neuesten Screenshot als aktiven Anhang setzen
    state.queue = [];
    await addFilesToQueue(files, "pwa");
    return state.queue.length > 0;
  } catch {
    if (state.queue.length > 0) return true;
    showToast("Zwischenablage blockiert – bitte erst ⌘+V drücken, dann erneut klicken.", "info");
    return false;
  }
}

function wireEventListeners() {
  // Global Clipboard Paste (Strg/Cmd+V) -> startet direkt Screenshot + Live-Analyse
  window.addEventListener("paste", async (e) => {
    const items = Array.from(e.clipboardData?.items || []);
    const imageFiles = items
      .filter((item) => item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter(Boolean);

    if (imageFiles.length > 0) {
      e.preventDefault();
      state.queue = [];
      await addFilesToQueue(imageFiles, "pwa");
      if (state.queue.length > 0 && isConfigured() && !state.isAnalyzing) {
        await runLiveAnalysis();
      }
    }
  });

  // macOS Kurzbefehl direkt über shortcuts:// URL-Scheme starten + Live-Fortschritt & Auto-Sync
  el.runMacShortcutBtn.addEventListener("click", () => {
    const name = String(state.macShortcutName || "").trim();
    if (!name) {
      showToast("Bitte zuerst den Kurzbefehl-Namen in ⚙ Einstellungen eintragen.", "err");
      openSettingsModal();
      return;
    }
    const sym = state.activeSymbol || "XAGUSD";
    const depth = state.aiDepth === "deep" ? "deep" : "fast";
    startShortcutWatch();
    const url = `shortcuts://run-shortcut?name=${encodeURIComponent(name)}&input=text&text=${encodeURIComponent(`${sym}|${depth}`)}`;
    window.location.href = url;
    showToast(`Starte Croc 3.0 (${sym} · ${depth === "deep" ? "Tief" : "Schnell"})…`, "info");
  });

  // Screenshot-Chips direkt in den Analyse-Badges -> Lightbox öffnen
  el.resultBadges.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-result-chart-idx]");
    if (!chip) return;
    const idx = Number(chip.getAttribute("data-result-chart-idx"));
    const activeEntry = state.history.find((i) => i.id === state.activeEntryId);
    const img = activeEntry?.images?.[idx];
    if (img?.thumbnail) {
      openLightbox(img.thumbnail, img.title || img.timeframe || img.label || "Screenshot");
    }
  });

  // Context Checkbox
  el.useContextCheckbox.addEventListener("change", () => {
    state.useContext = el.useContextCheckbox.checked;
    saveSettings();
    updateContextPreview();
  });

  // Analyze & Sync
  el.aiDepthGroup.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-ai-depth]");
    if (!btn) return;
    const nextDepth = btn.getAttribute("data-ai-depth");
    if (nextDepth !== "fast" && nextDepth !== "deep") return;
    state.aiDepth = nextDepth;
    saveSettings();
    updateAnalyzeButtonState();
  });

  el.liveModeGroup.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-live-mode]");
    if (!btn) return;
    const nextMode = btn.getAttribute("data-live-mode");
    if (!LIVE_MODES[nextMode]) return;
    state.liveMode = nextMode;
    state.tvInterval = LIVE_MODES[nextMode].chartInterval;
    saveSettings();
    updateAnalyzeButtonState();
    renderActiveEntry();
    renderTradingViewWidget();
  });

  el.liveAnalyzeBtn.addEventListener("click", runLiveAnalysis);
  el.stopAnalyzeBtn.addEventListener("click", abortCurrentAnalysis);
  el.syncBtn.addEventListener("click", () => {
    closeAppMenu();
    syncHistory();
  });

  // Symbol Switcher Dropdown
  el.symbolSwitcherBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    closeAppMenu();
    toggleSymbolDropdown();
  });
  el.symbolDropdownList.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-select-symbol]");
    if (!btn) return;
    selectSymbol(btn.getAttribute("data-select-symbol"));
  });
  el.openFavoritesBtn.addEventListener("click", openFavoritesModal);
  el.menuFavoritesBtn.addEventListener("click", openFavoritesModal);
  el.closeFavoritesModalBtn.addEventListener("click", closeFavoritesModal);
  bindBackdropClose(el.favoritesModal, closeFavoritesModal);
  el.addFavoriteForm.addEventListener("submit", handleAddFavorite);
  el.favoritesList.addEventListener("click", (e) => {
    const moveBtn = e.target.closest("[data-fav-move]");
    if (moveBtn) {
      e.stopPropagation();
      const idx = Number(moveBtn.getAttribute("data-fav-idx"));
      const delta = Number(moveBtn.getAttribute("data-fav-move"));
      if (Number.isFinite(idx) && Number.isFinite(delta)) {
        moveFavorite(idx, idx + delta);
      }
      return;
    }
    const delBtn = e.target.closest("[data-fav-delete]");
    if (delBtn) {
      e.stopPropagation();
      deleteFavorite(delBtn.getAttribute("data-fav-delete"));
      return;
    }
    const selBtn = e.target.closest("[data-fav-select]");
    if (selBtn) {
      selectSymbol(selBtn.getAttribute("data-fav-select"));
      closeFavoritesModal();
    }
  });

  // Drag & Drop Sortierung der Favoriten (Desktop/MacBook)
  el.favoritesList.addEventListener("dragstart", (e) => {
    const row = e.target.closest(".fav-row[data-fav-idx]");
    if (!row) return;
    state.draggedFavIndex = Number(row.getAttribute("data-fav-idx"));
    row.classList.add("dragging");
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", String(state.draggedFavIndex));
    }
  });
  el.favoritesList.addEventListener("dragover", (e) => {
    const row = e.target.closest(".fav-row[data-fav-idx]");
    if (!row || state.draggedFavIndex === null) return;
    e.preventDefault();
    el.favoritesList.querySelectorAll(".fav-row.drag-over").forEach((r) => r.classList.remove("drag-over"));
    row.classList.add("drag-over");
  });
  el.favoritesList.addEventListener("dragleave", (e) => {
    const row = e.target.closest(".fav-row[data-fav-idx]");
    if (row) row.classList.remove("drag-over");
  });
  el.favoritesList.addEventListener("drop", (e) => {
    const row = e.target.closest(".fav-row[data-fav-idx]");
    if (!row || state.draggedFavIndex === null) return;
    e.preventDefault();
    const targetIdx = Number(row.getAttribute("data-fav-idx"));
    const fromIdx = state.draggedFavIndex;
    state.draggedFavIndex = null;
    el.favoritesList.querySelectorAll(".fav-row").forEach((r) => r.classList.remove("dragging", "drag-over"));
    if (Number.isFinite(fromIdx) && Number.isFinite(targetIdx) && fromIdx !== targetIdx) {
      moveFavorite(fromIdx, targetIdx);
    }
  });
  el.favoritesList.addEventListener("dragend", () => {
    state.draggedFavIndex = null;
    el.favoritesList.querySelectorAll(".fav-row").forEach((r) => r.classList.remove("dragging", "drag-over"));
  });

  // Burger Menu
  el.menuBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    closeSymbolDropdown();
    toggleAppMenu();
  });
  document.addEventListener("click", (e) => {
    if (
      !el.appMenuDropdown.classList.contains("hidden") &&
      !e.target.closest(".menu-wrap")
    ) {
      closeAppMenu();
    }
    if (
      el.symbolDropdown &&
      !el.symbolDropdown.classList.contains("hidden") &&
      !e.target.closest("#symbolSwitcherWrap")
    ) {
      closeSymbolDropdown();
    }
  });
  el.menuHistoryBtn.addEventListener("click", openHistoryModal);
  el.closeHistoryModalBtn.addEventListener("click", closeHistoryModal);
  bindBackdropClose(el.historyModal, closeHistoryModal);
  el.historyFilterGroup.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-history-filter]");
    if (!btn) return;
    const next = btn.getAttribute("data-history-filter");
    if (next !== "current" && next !== "all") return;
    state.historyFilter = next;
    renderHistory();
  });
  el.clearSymbolHistoryBtn.addEventListener("click", () => clearHistoryByScope(state.activeSymbol));
  el.clearAllHistoryBtn.addEventListener("click", () => clearHistoryByScope(null));

  // History List (delegated – schließt Popup nach Auswahl)
  el.historyList.addEventListener("click", (e) => {
    const delBtn = e.target.closest("[data-delete-id]");
    if (delBtn) {
      e.stopPropagation();
      deleteHistoryEntry(delBtn.getAttribute("data-delete-id"));
      return;
    }
    const row = e.target.closest("[data-entry-id]");
    if (row) {
      selectEntry(row.getAttribute("data-entry-id"));
      closeHistoryModal();
    }
  });

  el.historyList.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      const row = e.target.closest("[data-entry-id]");
      if (row) {
        e.preventDefault();
        selectEntry(row.getAttribute("data-entry-id"));
        closeHistoryModal();
      }
    }
  });

  el.closeLightboxBtn.addEventListener("click", closeLightbox);
  el.lightboxZoomInBtn.addEventListener("click", () => applyLightboxZoom(state.lightboxZoom + 25));
  el.lightboxZoomOutBtn.addEventListener("click", () => applyLightboxZoom(state.lightboxZoom - 25));
  el.lightboxZoomResetBtn.addEventListener("click", () => applyLightboxZoom(100));
  bindBackdropClose(el.lightboxModal, closeLightbox);

  // KI-Chat Popup Modal
  el.openChatModalBtn.addEventListener("click", openChatModal);
  el.closeChatModalBtn.addEventListener("click", closeChatModal);
  bindBackdropClose(el.chatModal, closeChatModal);

  // Settings Modal
  el.openSettingsBtn.addEventListener("click", () => {
    closeAppMenu();
    openSettingsModal();
  });
  el.bannerSetupBtn.addEventListener("click", openSettingsModal);
  el.closeSettingsBtn.addEventListener("click", closeSettingsModal);
  bindBackdropClose(el.settingsModal, closeSettingsModal);
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeAppMenu();
      closeSymbolDropdown();
      if (!el.settingsModal.classList.contains("hidden")) closeSettingsModal();
      if (!el.lightboxModal.classList.contains("hidden")) closeLightbox();
      if (!el.chatModal.classList.contains("hidden")) closeChatModal();
      if (!el.historyModal.classList.contains("hidden")) closeHistoryModal();
      if (!el.favoritesModal.classList.contains("hidden")) closeFavoritesModal();
    }
  });

  el.toggleTokenBtn.addEventListener("click", () => {
    el.appTokenInput.type = el.appTokenInput.type === "password" ? "text" : "password";
  });

  el.testConnectionBtn.addEventListener("click", testConnection);

  el.settingsForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    state.workerUrl = normalizeUrl(el.workerUrlInput.value);
    state.appToken = el.appTokenInput.value.trim();
    state.macShortcutName = el.macShortcutNameInput.value.trim() || "Silber EW Analyse (15m + 1h)";
    state.debugMode = el.debugModeCheckbox.checked;
    state.mt5Enabled = el.mt5EnabledCheckbox ? el.mt5EnabledCheckbox.checked : true;
    if (el.navModeSelect) {
      state.navMode = el.navModeSelect.value || "pills";
      if (state.navMode !== "tabs") state.navFocusBlock = "all";
    }
    saveSettings();
    updateConfigurationUI();
    updateDebugUI();
    applyMt5EnabledUI();
    renderBlockNavigation();
    closeSettingsModal();
    showToast("Einstellungen gespeichert.", "ok");
    if (isConfigured()) {
      startHeaderPriceTicker();
      await syncHistory();
      if (state.chartMode === "ew" && !state.tvCollapsed) {
        loadEwChartData(true);
      }
    }
  });

  // Debug Log Panel Actions
  el.copyDebugLogBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(el.debugLogOutput.textContent || "");
      showToast("Debug-Log in Zwischenablage kopiert.", "ok");
    } catch {
      showToast("Kopieren fehlgeschlagen.", "err");
    }
  });

  el.clearDebugLogBtn.addEventListener("click", () => {
    state.debugLogs = [];
    updateDebugUI();
  });

  // PWA Install Prompt
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    el.installPwaBtn.classList.remove("hidden");
  });

  el.installPwaBtn.addEventListener("click", async () => {
    closeAppMenu();
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    el.installPwaBtn.classList.add("hidden");
  });

  // Central Chat & Voice Input (im Popup)
  el.chatIncludeContext.addEventListener("change", () => {
    state.chatIncludeContext = el.chatIncludeContext.checked;
    updateChatContextUI();
  });

  el.clearChatBtn.addEventListener("click", () => {
    if (state.chatMessages.length === 0) return;
    state.chatMessages = [];
    saveChatMessages();
    renderChatMessages();
    showToast("Chat-Verlauf geleert.", "ok");
  });

  el.chatQuickPrompts.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-prompt]");
    if (!chip) return;
    const prompt = chip.getAttribute("data-prompt") || "";
    if (!prompt) return;
    el.chatInput.value = prompt;
    sendChatMessage(prompt);
  });

  el.chatForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = el.chatInput.value.trim();
    if (text) sendChatMessage(text);
  });

  el.chatInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      const text = el.chatInput.value.trim();
      if (text) sendChatMessage(text);
    }
  });

  el.chatMicBtn.addEventListener("click", toggleVoiceInput);

  // Live Chart Mode & Controls (EW-Chart vs. TradingView)
  el.chartModeGroup.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-chart-mode]");
    if (!btn) return;
    const mode = btn.getAttribute("data-chart-mode");
    if (mode !== "ew" && mode !== "tv") return;
    state.chartMode = mode;
    saveSettings();
    renderTradingViewWidget();
  });

  el.ewScenarioGroup.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-ew-rank]");
    if (!btn || btn.disabled) return;
    state.ewScenarioRank = Number(btn.getAttribute("data-ew-rank")) || 1;
    renderActiveEntry();
    updateEwChartOverlays();
  });

  el.ewShowWaves.addEventListener("change", () => {
    state.ewShowWaves = el.ewShowWaves.checked;
    saveSettings();
    updateEwChartOverlays();
  });

  el.ewShowFibos.addEventListener("change", () => {
    state.ewShowFibos = el.ewShowFibos.checked;
    saveSettings();
    updateEwChartOverlays();
  });

  el.ewShowEma.addEventListener("change", () => {
    state.ewShowEma = el.ewShowEma.checked;
    saveSettings();
    applyEwEmaSeries();
  });

  el.ewShowMt5.addEventListener("change", () => {
    state.ewShowMt5 = el.ewShowMt5.checked;
    saveSettings();
    updateEwChartOverlays();
  });

  el.tvSymbolSelect.addEventListener("change", () => {
    state.tvSymbol = el.tvSymbolSelect.value;
    saveSettings();
    renderTradingViewWidget();
  });

  el.tvTimeframeGroup.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-tv-interval]");
    if (!btn) return;
    state.tvInterval = btn.getAttribute("data-tv-interval") || "60";
    saveSettings();
    renderTradingViewWidget();
  });

  el.toggleLiveChartBtn.addEventListener("click", () => {
    state.tvCollapsed = !state.tvCollapsed;
    saveSettings();
    applySectionCollapseUI();
    renderTradingViewWidget();
  });

  el.toggleResultBtn.addEventListener("click", () => {
    state.resultCollapsed = !state.resultCollapsed;
    saveSettings();
    applySectionCollapseUI();
  });

  el.toggleMt5Btn.addEventListener("click", () => {
    state.mt5Collapsed = !state.mt5Collapsed;
    saveSettings();
    applySectionCollapseUI();
  });

  // Manueller On-Demand Refresh & CSV-Export im MT5-Header
  el.mt5HeaderSummary.addEventListener("click", (e) => {
    const csvBtn = e.target.closest("[data-mt5-csv]");
    if (csvBtn) {
      e.stopPropagation();
      exportMt5PositionsCsv();
      return;
    }
    const btn = e.target.closest("[data-mt5-refresh]");
    if (!btn) return;
    e.stopPropagation();
    showToast("Fordere aktuelle MT5-Daten an…", "info");
    startMt5Polling();
  });

  // Beim Zurückkehren in die App sofort frische MT5-Daten anfordern & Zyklus neu starten
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && isConfigured() && state.mt5Enabled) {
      startMt5Polling();
    }
  });

  el.toggleInfoBtn.addEventListener("click", () => {
    state.infoCollapsed = !state.infoCollapsed;
    saveSettings();
    applySectionCollapseUI();
  });

  // Block-Navigation: 1-Klick Umschalter im ☰-Menü
  el.menuNavModeGroup?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-nav-mode]");
    if (!btn) return;
    e.stopPropagation();
    setNavMode(btn.getAttribute("data-nav-mode"), true);
    closeAppMenu();
  });

  // Variante 1 (Topbar-Pills) & Variante 2 (Mini-Dock)
  const onNavJumpClick = (e) => {
    const btn = e.target.closest("[data-nav-target]");
    if (!btn) return;
    jumpToBlock(btn.getAttribute("data-nav-target"));
  };
  el.navTopbarPills?.addEventListener("click", onNavJumpClick);
  el.navFloatingDock?.addEventListener("click", onNavJumpClick);

  // Variante 3 (Fokus-Tabs)
  el.navFocusTabs?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-nav-tab]");
    if (!btn) return;
    const target = btn.getAttribute("data-nav-tab") || "all";
    state.navFocusBlock = target;
    if (target !== "all") {
      expandBlockIfCollapsed(target);
    }
    renderBlockNavigation();
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  window.addEventListener(
    "resize",
    () => {
      syncDesktopStickyChartOffset();
    },
    { passive: true }
  );

  // Aktiven Block beim Scrollen automatisch markieren (rAF-throttled)
  let navScrollTicking = false;
  window.addEventListener(
    "scroll",
    () => {
      if (navScrollTicking) return;
      navScrollTicking = true;
      requestAnimationFrame(() => {
        navScrollTicking = false;
        updateActiveBlockFromScroll();
      });
    },
    { passive: true }
  );

  // Sortierung per Klick auf Spalten-Überschriften in MT5-Tabelle
  el.mt5Body.addEventListener("click", (e) => {
    const th = e.target.closest("th[data-mt5-sort]");
    if (!th) return;
    const key = th.getAttribute("data-mt5-sort");
    if (!key) return;
    if (state.mt5Sort.key === key) {
      state.mt5Sort.dir = state.mt5Sort.dir === "asc" ? "desc" : "asc";
    } else {
      state.mt5Sort = { key, dir: key === "time" || key === "profit" || key === "vol" ? "desc" : "asc" };
    }
    renderMt5PositionsBar();
  });

  // Geöffnete Symbol-Gruppen im MT5-Block beim 15s-Refresh offen halten
  el.mt5Body.addEventListener(
    "toggle",
    (e) => {
      const det = e.target;
      if (det && det.matches && det.matches("details.mt5-sym-group[data-mt5-sym]")) {
        const sym = det.getAttribute("data-mt5-sym");
        if (det.open) state.mt5OpenSymbols.add(sym);
        else state.mt5OpenSymbols.delete(sym);
      }
    },
    true
  );

  el.tvSizeGroup.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-tv-height]");
    if (!btn) return;
    const nextHeight = Number(btn.getAttribute("data-tv-height"));
    if (!Number.isFinite(nextHeight)) return;
    state.tvHeight = Math.min(960, Math.max(280, Math.round(nextHeight)));
    if (state.tvCollapsed) {
      state.tvCollapsed = false;
      saveSettings();
      renderTradingViewWidget();
    } else {
      applyTvHeight();
      saveSettings();
    }
  });

  // Stufenloses Ziehen der Chart-Höhe (Maus auf Mac & Touch auf Mobile)
  el.tvResizeHandle.addEventListener("pointerdown", (startEvent) => {
    startEvent.preventDefault();
    const startY = startEvent.clientY;
    const startHeight = state.tvHeight;
    el.tvWidgetWrap.classList.add("tv-resizing");
    document.body.style.cursor = "ns-resize";

    const onMove = (moveEvent) => {
      const deltaY = moveEvent.clientY - startY;
      state.tvHeight = Math.min(980, Math.max(320, Math.round(startHeight + deltaY)));
      applyTvHeight();
    };

    const onUp = () => {
      el.tvWidgetWrap.classList.remove("tv-resizing");
      document.body.style.cursor = "";
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      saveSettings();
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  });
}

// ---------------------------------------------------------------------------
// Live Chart: EW-Overlay-Chart (Lightweight Charts) & TradingView Embed
// ---------------------------------------------------------------------------

function applyTvHeight() {
  el.tvWidgetContainer.style.height = `${state.tvHeight}px`;
  el.ewChartContainer.style.height = `${state.tvHeight}px`;
  const innerWidget = el.tvWidgetContainer.querySelector(".tradingview-widget-container__widget");
  if (innerWidget) innerWidget.style.height = "100%";
  const iframe = el.tvWidgetContainer.querySelector("iframe");
  if (iframe) iframe.style.height = "100%";

  if (state.ewChart && el.ewChartContainer.clientWidth > 0) {
    state.ewChart.applyOptions({
      width: el.ewChartContainer.clientWidth,
      height: state.tvHeight,
    });
  }

  el.tvSizeGroup.querySelectorAll("[data-tv-height]").forEach((btn) => {
    const h = Number(btn.getAttribute("data-tv-height"));
    btn.classList.toggle("active", Math.abs(h - state.tvHeight) <= 25);
  });
}

function stopEwAutoRefresh() {
  if (state.ewRefreshTimerId) {
    clearInterval(state.ewRefreshTimerId);
    state.ewRefreshTimerId = null;
  }
}

function startEwAutoRefresh() {
  stopEwAutoRefresh();
  state.ewRefreshTimerId = setInterval(() => {
    if (!document.hidden && state.chartMode === "ew" && !state.tvCollapsed && isConfigured()) {
      loadEwChartData(false);
    }
  }, 25_000);
}

function ensureEwChart() {
  if (state.ewChart) return true;
  if (!window.LightweightCharts || typeof window.LightweightCharts.createChart !== "function") {
    el.ewLiveDistance.textContent = "Chart-Bibliothek nicht geladen – wechsle zu TradingView.";
    return false;
  }

  const LWC = window.LightweightCharts;
  const chart = LWC.createChart(el.ewChartContainer, {
    width: el.ewChartContainer.clientWidth || 640,
    height: state.tvHeight,
    layout: {
      background: { type: LWC.ColorType.Solid, color: "#090d16" },
      textColor: "#cbd5e1",
      fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
    },
    grid: {
      vertLines: { color: "rgba(35, 48, 70, 0.35)" },
      horzLines: { color: "rgba(35, 48, 70, 0.35)" },
    },
    crosshair: {
      mode: LWC.CrosshairMode.Normal,
    },
    rightPriceScale: {
      borderColor: "#233046",
      scaleMargins: { top: 0.1, bottom: 0.1 },
    },
    timeScale: {
      borderColor: "#233046",
      timeVisible: true,
      secondsVisible: false,
      rightOffset: 18,
    },
    localization: {
      locale: "de-DE",
      priceFormatter: (p) => Number(p).toFixed(3),
    },
  });

  const candleSeries = chart.addCandlestickSeries({
    upColor: "#10b981",
    downColor: "#f43f5e",
    borderUpColor: "#10b981",
    borderDownColor: "#f43f5e",
    wickUpColor: "#10b981",
    wickDownColor: "#f43f5e",
    priceFormat: { type: "price", precision: 3, minMove: 0.001 },
  });

  const waveLineSeries = chart.addLineSeries({
    color: "rgba(56, 189, 248, 0.72)",
    lineWidth: 2,
    lineStyle: LWC.LineStyle.Dashed,
    priceLineVisible: false,
    lastValueVisible: false,
    crosshairMarkerVisible: false,
  });

  const projectionSeries = chart.addLineSeries({
    color: "rgba(56, 189, 248, 0.65)",
    lineWidth: 2,
    lineStyle: LWC.LineStyle.Dotted,
    priceLineVisible: false,
    lastValueVisible: false,
    crosshairMarkerVisible: false,
  });

  const ema20Series = chart.addLineSeries({
    color: "#38bdf8",
    lineWidth: 1.5,
    priceLineVisible: false,
    lastValueVisible: false,
    crosshairMarkerVisible: false,
  });

  const ema50Series = chart.addLineSeries({
    color: "#f59e0b",
    lineWidth: 1.5,
    priceLineVisible: false,
    lastValueVisible: false,
    crosshairMarkerVisible: false,
  });

  state.ewChart = chart;
  state.ewCandleSeries = candleSeries;
  state.ewWaveLineSeries = waveLineSeries;
  state.ewProjectionSeries = projectionSeries;
  state.ewEma20Series = ema20Series;
  state.ewEma50Series = ema50Series;

  if (typeof ResizeObserver === "function") {
    state.ewResizeObserver = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0 && state.ewChart) {
        state.ewChart.applyOptions({
          width: Math.floor(rect.width),
          height: Math.floor(rect.height),
        });
      }
    });
    state.ewResizeObserver.observe(el.ewChartContainer);
  }

  return true;
}

function applyEwChartPrecision() {
  const dec = Number.isFinite(state.activeDecimals) ? state.activeDecimals : 2;
  const minMove = Number((1 / Math.pow(10, dec)).toFixed(dec));
  if (state.ewChart) {
    state.ewChart.applyOptions({
      localization: {
        locale: "de-DE",
        priceFormatter: (p) => Number(p).toFixed(dec),
      },
    });
  }
  if (state.ewCandleSeries) {
    state.ewCandleSeries.applyOptions({
      priceFormat: { type: "price", precision: dec, minMove },
    });
  }
}

function applyEwEmaSeries() {
  if (!state.ewEma20Series || !state.ewEma50Series) return;
  if (!state.ewShowEma || !state.ewLastOhlc) {
    state.ewEma20Series.setData([]);
    state.ewEma50Series.setData([]);
    return;
  }
  state.ewEma20Series.setData(state.ewLastOhlc.ema20 || []);
  state.ewEma50Series.setData(state.ewLastOhlc.ema50 || []);
}

async function loadEwChartData(fitContent = false) {
  if (!isConfigured()) {
    el.ewLiveDistance.textContent = "Bitte zuerst Worker-Setup konfigurieren.";
    return;
  }
  if (!ensureEwChart()) return;

  const reqSymbol = state.activeSymbol;
  try {
    const data = await apiFetch(
      `/ohlc?symbol=${encodeURIComponent(reqSymbol)}&interval=${encodeURIComponent(state.tvInterval)}&limit=180`,
      { method: "GET" }
    );
    // Veraltete Antwort verwerfen, falls User zwischenzeitlich das Symbol gewechselt hat
    if (reqSymbol !== state.activeSymbol) return;
    if (!Array.isArray(data?.bars) || data.bars.length === 0) return;

    if (Number.isFinite(Number(data.decimals))) {
      state.activeDecimals = Number(data.decimals);
    }
    const liveP = data.livePrice ?? data.bars[data.bars.length - 1].close;
    if (Number.isFinite(Number(liveP)) && Number(liveP) > 0) {
      state.favoritePrices.set(reqSymbol, {
        price: Number(liveP),
        decimals: state.activeDecimals,
        fetchedAt: Date.now(),
      });
    }
    applyEwChartPrecision();

    state.ewLastOhlc = data;
    state.ewLivePrice = liveP;
    state.ewLiveTimestamp = new Date();
    state.ewCandleSeries.setData(data.bars);
    applyEwEmaSeries();
    if (fitContent) {
      const len = data.bars.length;
      const visibleBars = Math.min(len, 110);
      state.ewChart.timeScale().setVisibleLogicalRange({
        from: Math.max(0, len - visibleBars),
        to: len + 18,
      });
    }
    updateEwChartOverlays();
  } catch (err) {
    if (reqSymbol !== state.activeSymbol) return;
    console.warn("EW Chart OHLC load failed:", err);
    el.ewLiveDistance.textContent = `OHLC-Fehler (${reqSymbol}): ${err.message}`;
  }
}

function updateEwChartOverlays() {
  el.ewScenarioGroup.querySelectorAll("[data-ew-rank]").forEach((btn) => {
    btn.classList.toggle("active", Number(btn.getAttribute("data-ew-rank")) === state.ewScenarioRank);
  });

  if (!state.ewCandleSeries || !window.LightweightCharts) return;

  // Alte Preislinien, Wellen-Marker & Zickzack-Linie entfernen
  for (const line of state.ewPriceLines) {
    try {
      state.ewCandleSeries.removePriceLine(line);
    } catch {
      // ignore
    }
  }
  state.ewPriceLines = [];
  try {
    state.ewCandleSeries.setMarkers([]);
  } catch {
    // ignore
  }
  if (state.ewWaveLineSeries) {
    state.ewWaveLineSeries.setData([]);
  }
  if (state.ewProjectionSeries) {
    state.ewProjectionSeries.setData([]);
    try {
      state.ewProjectionSeries.setMarkers([]);
    } catch {
      // ignore
    }
  }

  const entry = getActiveContextSourceEntry();
  const scaleAnalysis = getActiveScaleAnalysis(entry);
  const counts = scaleAnalysis?.counts || [];
  const count = counts.find((c) => c.rank === state.ewScenarioRank) || counts[0] || null;
  const LWC = window.LightweightCharts;

  const timeTag = state.ewLiveTimestamp ? ` (${formatTimeHms(state.ewLiveTimestamp)})` : "";

  if (!count) {
    el.ewLiveDistance.className = "ew-live-distance muted-sm";
    el.ewLiveDistance.textContent = state.ewLivePrice
      ? `${state.activeSymbol}: ${formatPrice(state.ewLivePrice)}${timeTag}`
      : `Starte eine ${state.activeSymbol}-Analyse für EW-Linien.`;
    return;
  }

  // 1. Invalidierung (rot gestrichelt)
  if (Number.isFinite(Number(count.invalidation)) && Number(count.invalidation) > 0) {
    const invPrice = Number(count.invalidation);
    state.ewPriceLines.push(
      state.ewCandleSeries.createPriceLine({
        price: invPrice,
        color: "#f43f5e",
        lineWidth: 2,
        lineStyle: LWC.LineStyle.Dashed,
        axisLabelVisible: true,
        title: `Inv #${count.rank}`,
      })
    );

    // Live-Abstand zur Invalidierung berechnen
    if (Number.isFinite(Number(state.ewLivePrice))) {
      const live = Number(state.ewLivePrice);
      const diff = live - invPrice;
      const pct = (diff / invPrice) * 100;
      const isBullBreached = count.bias === "bullish" && live < invPrice;
      const isBearBreached = count.bias === "bearish" && live > invPrice;
      const breached = isBullBreached || isBearBreached;

      el.ewLiveDistance.className = `ew-live-distance ${breached ? "breached" : "safe"}`;
      el.ewLiveDistance.textContent = breached
        ? `⚠ Inv #${count.rank} (${formatPrice(invPrice)}) gerissen! Live: ${formatPrice(live)}${timeTag}`
        : `Live: ${formatPrice(live)}${timeTag} · Inv #${count.rank}: ${diff >= 0 ? "+" : ""}${diff.toFixed(
            state.activeDecimals
          )} (${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%)`;
    } else {
      el.ewLiveDistance.className = "ew-live-distance muted-sm";
      el.ewLiveDistance.textContent = `Szenario #${count.rank} · Inv: ${formatPrice(invPrice)}`;
    }
  } else {
    el.ewLiveDistance.className = "ew-live-distance muted-sm";
    el.ewLiveDistance.textContent = state.ewLivePrice
      ? `Live: ${formatPrice(state.ewLivePrice)}${timeTag} · Szenario #${count.rank}`
      : `Szenario #${count.rank}`;
  }

  // 2. Kursziele (grün gepunktet)
  for (const t of count.targets || []) {
    const p = Number(t?.price);
    if (!Number.isFinite(p) || p <= 0) continue;
    state.ewPriceLines.push(
      state.ewCandleSeries.createPriceLine({
        price: p,
        color: "#10b981",
        lineWidth: 2,
        lineStyle: LWC.LineStyle.Dotted,
        axisLabelVisible: true,
        title: String(t.label || "Ziel").slice(0, 18),
      })
    );
  }

  // 3. Schlüssel-Fibos (Golden Pocket 61.8/78.6 & Extensions 100/161.8)
  if (state.ewShowFibos && count.fibonacci) {
    for (const r of count.fibonacci.retracements || []) {
      if (!r.highlight) continue;
      state.ewPriceLines.push(
        state.ewCandleSeries.createPriceLine({
          price: Number(r.price),
          color: "rgba(245, 158, 11, 0.85)",
          lineWidth: 1,
          lineStyle: LWC.LineStyle.SparseDotted,
          axisLabelVisible: true,
          title: `Retr ${r.label}`,
        })
      );
    }
    for (const e of count.fibonacci.extensions || []) {
      if (!e.highlight) continue;
      state.ewPriceLines.push(
        state.ewCandleSeries.createPriceLine({
          price: Number(e.price),
          color: "rgba(56, 189, 248, 0.8)",
          lineWidth: 1,
          lineStyle: LWC.LineStyle.SparseDotted,
          axisLabelVisible: true,
          title: `Ext ${e.label}`,
        })
      );
    }
  }
  // 4. Elliott-Wellen-Buchstaben/-Ziffern direkt an den Kerzen + Zickzack-Linie
  if (
    state.ewShowWaves &&
    Array.isArray(count.wavePoints) &&
    count.wavePoints.length > 0 &&
    Array.isArray(state.ewLastOhlc?.bars) &&
    state.ewLastOhlc.bars.length > 0
  ) {
    const bars = state.ewLastOhlc.bars;
    const minT = bars[0].time;
    const maxT = bars[bars.length - 1].time;
    const barStep = bars.length > 1 ? Math.max(60, bars[1].time - bars[0].time) : 3600;
    const maxSnapDist = barStep * 6;

    const findBestBarIndex = (wp, isLastPoint = false, minIdx = 0) => {
      const startSearch = Math.max(0, minIdx);
      if (startSearch >= bars.length) return -1;
      let centerIdx = -1;
      if (Number.isFinite(wp.ts) && wp.ts >= minT - maxSnapDist && wp.ts <= maxT + maxSnapDist) {
        let bestDiff = Infinity;
        for (let i = startSearch; i < bars.length; i++) {
          const diff = Math.abs(bars[i].time - wp.ts);
          if (diff < bestDiff) {
            bestDiff = diff;
            centerIdx = i;
          }
        }
      }
      if (centerIdx === -1) {
        // Fallback: nächstgelegene Kerze anhand des exakten Hoch-/Tief-Preises (strikt ab minIdx)
        let bestPriceDiff = Infinity;
        for (let i = startSearch; i < bars.length; i++) {
          const ref = wp.type === "high" ? bars[i].high : bars[i].low;
          const diff = Math.abs(ref - wp.price);
          if (diff < bestPriceDiff) {
            bestPriceDiff = diff;
            centerIdx = i;
          }
        }
        const maxPriceTolerance = Math.max(0.0005, wp.price * 0.015);
        if (centerIdx === -1 || bestPriceDiff > maxPriceTolerance) return -1;
      }

      // Lokales Extremum-Snap: im Fenster um centerIdx immer exakt die höchste (high) bzw. tiefste (low) Kerze treffen
      const from = Math.max(startSearch, centerIdx - 4);
      const to = isLastPoint ? bars.length - 1 : Math.min(bars.length - 1, centerIdx + 4);
      let extIdx = Math.max(from, Math.min(to, centerIdx));
      for (let i = from; i <= to; i++) {
        if (wp.type === "high") {
          if (bars[i].high > bars[extIdx].high) extIdx = i;
        } else {
          if (bars[i].low < bars[extIdx].low) extIdx = i;
        }
      }
      return extIdx;
    };

    // Strikte Chronologie beibehalten: jeder nächste Wellenpunkt muss auf einer späteren Kerze liegen (verhindert B -> A -> C)
    const sortedPoints = [];
    let minNextIdx = 0;
    for (let wi = 0; wi < count.wavePoints.length; wi++) {
      const wp = count.wavePoints[wi];
      const idx = findBestBarIndex(wp, wi === count.wavePoints.length - 1, minNextIdx);
      if (idx === -1) continue;
      minNextIdx = idx + 1;
      const bar = bars[idx];
      sortedPoints.push({
        time: bar.time,
        label: wp.label,
        type: wp.type,
        value: wp.type === "high" ? bar.high : bar.low,
      });
    }
    const waveColor =
      count.bias === "bullish" ? "#38bdf8" : count.bias === "bearish" ? "#fb7185" : "#e2e8f0";

    if (sortedPoints.length > 0) {
      const markerPoints = sortedPoints.filter((pt) => !/^\(?0\)?$/.test(pt.label.trim()));
      state.ewCandleSeries.setMarkers(
        markerPoints.map((pt) => ({
          time: pt.time,
          position: pt.type === "high" ? "aboveBar" : "belowBar",
          color: waveColor,
          shape: "circle",
          text: pt.label,
        }))
      );
      if (state.ewWaveLineSeries && sortedPoints.length >= 2) {
        state.ewWaveLineSeries.applyOptions({ color: waveColor });
        state.ewWaveLineSeries.setData(
          sortedPoints.map((pt) => ({ time: pt.time, value: pt.value }))
        );
      }

      // 4b. Zukunfts-Projektion bei unfertigen Wellen (feine Punkte zum typischen Ziel)
      if (state.ewProjectionSeries && sortedPoints.length >= 2) {
        const lastPt = sortedPoints[sortedPoints.length - 1];
        const prevPt = sortedPoints[sortedPoints.length - 2];
        const cleanLbl = String(lastPt.label || "").trim();
        const core = cleanLbl.replace(/[()[\]{}]/g, "").toLowerCase();
        const isParens = cleanLbl.startsWith("(") && cleanLbl.endsWith(")");
        const wrap = (s) => (isParens ? `(${s})` : s);

        const nextLabelMap = {
          "1": "2", i: "ii",
          "2": "3", ii: "iii",
          "3": "4", iii: "iv",
          "4": "5", iv: "v",
          a: "b", b: "c",
          w: "x", x: "y",
        };
        const rawNext = nextLabelMap[core] || null;
        if (rawNext) {
          const isUpper = cleanLbl.replace(/[()]/g, "") === cleanLbl.replace(/[()]/g, "").toUpperCase() && /[A-Z]/.test(cleanLbl);
          const nextLabel = `${wrap(isUpper ? rawNext.toUpperCase() : rawNext)}?`;
          const expectUp = lastPt.type === "low";

          // Passendes Ziel in erwarteter Richtung finden (1. Targets, 2. typisches Fibo-Level)
          let projPrice = null;
          const validTargets = (count.targets || [])
            .map((t) => Number(t?.price))
            .filter((p) => Number.isFinite(p) && p > 0 && (expectUp ? p > lastPt.value : p < lastPt.value));
          if (validTargets.length > 0) {
            projPrice = validTargets[0];
          } else if (count.fibonacci) {
            const isRetrace = ["2", "ii", "4", "iv", "b", "x"].includes(rawNext);
            const preferredRatio = ["4", "iv"].includes(rawNext)
              ? "38.2%"
              : isRetrace
              ? "61.8%"
              : ["3", "iii"].includes(rawNext)
              ? "161.8%"
              : "100.0%";
            const pool = isRetrace
              ? count.fibonacci.retracements || []
              : count.fibonacci.extensions || [];
            const match =
              pool.find((lv) => lv.label === preferredRatio && (expectUp ? lv.price > lastPt.value : lv.price < lastPt.value)) ||
              pool.find((lv) => (expectUp ? lv.price > lastPt.value : lv.price < lastPt.value));
            if (match && Number.isFinite(Number(match.price))) {
              projPrice = Number(match.price);
            }
          }

          if (projPrice !== null) {
            const lastBar = bars[bars.length - 1];
            const swingSpanSec = Math.max(barStep * 4, Math.abs(lastPt.time - prevPt.time));
            const futureOffsetSec = Math.min(barStep * 12, Math.max(barStep * 4, Math.round(swingSpanSec * 0.75)));
            const projTime = Math.max(lastBar.time + barStep * 3, lastPt.time + futureOffsetSec);

            state.ewProjectionSeries.applyOptions({
              color: waveColor,
              lineStyle: LWC.LineStyle.Dotted,
              lineWidth: 2,
            });
            state.ewProjectionSeries.setData([
              { time: lastPt.time, value: lastPt.value },
              { time: projTime, value: projPrice },
            ]);
            state.ewProjectionSeries.setMarkers([
              {
                time: projTime,
                position: expectUp ? "aboveBar" : "belowBar",
                color: waveColor,
                shape: "circle",
                text: nextLabel,
              },
            ]);
          }
        }
      }
    }
  }
  // 5. MT5 Offene Positionen & Pending Orders im EW-Chart einzeichnen
  if (state.ewShowMt5) {
    const { positions, orders } = getActiveMt5ForSymbol();
    for (const p of positions) {
      const isBuy = p.type === "BUY";
      if (Number.isFinite(Number(p.openPrice)) && Number(p.openPrice) > 0) {
        state.ewPriceLines.push(
          state.ewCandleSeries.createPriceLine({
            price: Number(p.openPrice),
            color: isBuy ? "#22c55e" : "#ef4444",
            lineWidth: 2,
            lineStyle: LWC.LineStyle.Solid,
            axisLabelVisible: true,
            title: `MT5 ${p.type} ${Number(p.volume || 0).toFixed(2)}`,
          })
        );
      }
      if (Number.isFinite(Number(p.sl)) && Number(p.sl) > 0) {
        state.ewPriceLines.push(
          state.ewCandleSeries.createPriceLine({
            price: Number(p.sl),
            color: "#fb923c",
            lineWidth: 1,
            lineStyle: LWC.LineStyle.LargeDashed,
            axisLabelVisible: true,
            title: "MT5 SL",
          })
        );
      }
      if (Number.isFinite(Number(p.tp)) && Number(p.tp) > 0) {
        state.ewPriceLines.push(
          state.ewCandleSeries.createPriceLine({
            price: Number(p.tp),
            color: "#34d399",
            lineWidth: 1,
            lineStyle: LWC.LineStyle.LargeDashed,
            axisLabelVisible: true,
            title: "MT5 TP",
          })
        );
      }
    }
    for (const o of orders) {
      if (Number.isFinite(Number(o.price)) && Number(o.price) > 0) {
        state.ewPriceLines.push(
          state.ewCandleSeries.createPriceLine({
            price: Number(o.price),
            color: "#94a3b8",
            lineWidth: 1,
            lineStyle: LWC.LineStyle.Dotted,
            axisLabelVisible: true,
            title: `MT5 ${o.type}`,
          })
        );
      }
    }
  }
}

function renderTradingViewWidget() {
  const isEw = state.chartMode === "ew";

  el.chartModeGroup.querySelectorAll("[data-chart-mode]").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-chart-mode") === state.chartMode);
  });
  el.tvSymbolSelect.classList.toggle("hidden", isEw || state.activeSymbol !== "XAGUSD");
  el.ewOverlayBar.classList.toggle("hidden", !isEw || state.tvCollapsed);
  el.ewShowWaves.checked = state.ewShowWaves;
  el.ewShowFibos.checked = state.ewShowFibos;
  el.ewShowEma.checked = state.ewShowEma;
  if (el.ewShowMt5) el.ewShowMt5.checked = state.ewShowMt5;

  if (state.activeSymbol === "XAGUSD") {
    el.tvSymbolSelect.value = state.tvSymbol;
  }
  el.tvTimeframeGroup.querySelectorAll("[data-tv-interval]").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-tv-interval") === state.tvInterval);
  });

  applyTvHeight();
  el.tvWidgetWrap.classList.toggle("hidden", state.tvCollapsed);
  if (el.liveChartSection) {
    el.liveChartSection.classList.toggle("is-collapsed", state.tvCollapsed);
  }
  el.toggleLiveChartBtn.setAttribute("aria-expanded", String(!state.tvCollapsed));
  el.toggleLiveChartBtn.title = state.tvCollapsed ? "Live-Chart ausklappen" : "Live-Chart einklappen";

  if (state.tvCollapsed) {
    el.tvWidgetContainer.innerHTML = "";
    stopEwAutoRefresh();
    return;
  }

  if (isEw) {
    el.tvWidgetContainer.classList.add("hidden");
    el.tvWidgetContainer.innerHTML = "";
    el.ewChartContainer.classList.remove("hidden");
    loadEwChartData(true);
    startEwAutoRefresh();
    return;
  }

  // Klassischer TradingView-Embed-Modus
  stopEwAutoRefresh();
  el.ewChartContainer.classList.add("hidden");
  el.tvWidgetContainer.classList.remove("hidden");
  el.tvWidgetContainer.innerHTML = "";

  const inner = document.createElement("div");
  inner.className = "tradingview-widget-container__widget";
  inner.style.height = "100%";
  inner.style.width = "100%";

  const script = document.createElement("script");
  script.type = "text/javascript";
  script.src = "https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js";
  script.async = true;
  script.textContent = JSON.stringify({
    autosize: true,
    symbol: state.tvSymbol,
    interval: state.tvInterval,
    timezone: "Europe/Berlin",
    theme: "dark",
    style: "1",
    locale: "de_DE",
    backgroundColor: "rgba(9, 13, 22, 1)",
    gridColor: "rgba(35, 48, 70, 0.35)",
    allow_symbol_change: false,
    hide_top_toolbar: false,
    hide_legend: false,
    save_image: false,
    calendar: false,
    support_host: "https://www.tradingview.com",
  });

  el.tvWidgetContainer.appendChild(inner);
  el.tvWidgetContainer.appendChild(script);
}

// ---------------------------------------------------------------------------
// Central AI Chat & Web Speech API (Spracheingabe de-DE)
// ---------------------------------------------------------------------------

function loadChatMessages() {
  try {
    const raw = localStorage.getItem(CHAT_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      state.chatMessages = parsed.slice(-MAX_CHAT_MESSAGES);
    }
  } catch {
    state.chatMessages = [];
  }
}

function saveChatMessages() {
  try {
    localStorage.setItem(
      CHAT_STORAGE_KEY,
      JSON.stringify(state.chatMessages.slice(-MAX_CHAT_MESSAGES))
    );
  } catch {
    // ignore quota error
  }
}

function formatChatMarkdown(rawText) {
  const escaped = escapeHtml(rawText || "");
  const lines = escaped.split(/\r?\n/);
  const blocks = [];
  let inList = false;

  const formatInline = (s) =>
    s
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/`([^`]+)`/g, "<code>$1</code>");

  for (const line of lines) {
    const trimmed = line.trim();
    const listMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (listMatch) {
      if (!inList) {
        blocks.push("<ul>");
        inList = true;
      }
      blocks.push(`<li>${formatInline(listMatch[1])}</li>`);
    } else {
      if (inList) {
        blocks.push("</ul>");
        inList = false;
      }
      if (trimmed) {
        blocks.push(`<p>${formatInline(trimmed)}</p>`);
      }
    }
  }
  if (inList) blocks.push("</ul>");
  return blocks.join("") || `<p>${escaped}</p>`;
}

function updateChatContextUI() {
  const entry = getActiveContextSourceEntry();
  let tip = "";
  if (!state.chatIncludeContext) {
    el.chatContextBadge.textContent = "Frei";
    el.chatContextBadge.className = "pill pill-muted";
    tip = "Freier Chat ohne Chart-Kontext – ideal für allgemeine Fragen zu Silber & EW-Regeln.";
  } else if (!entry) {
    el.chatContextBadge.textContent = "Kontext";
    el.chatContextBadge.className = "pill pill-muted";
    tip = "Noch keine Analyse vorhanden – du kannst trotzdem freie Fragen zu XAGUSD stellen.";
  } else {
    el.chatContextBadge.textContent = "Kontext";
    el.chatContextBadge.className = "pill pill-accent";
    const primary = entry.analysis?.counts?.[0];
    const price = formatPrice(entry.analysis?.detectedPrice);
    const tfs = (entry.analysis?.detectedTimeframes || []).join(" · ");
    tip = `Aktiv (${formatDateTime(entry.createdAt)}): ${primary?.wavePhase || "XAGUSD-Analyse"}${
      price !== "—" ? ` · ${price}` : ""
    }${tfs ? ` (${tfs})` : ""}`;
  }
  el.chatContextHint.textContent = tip;
  if (el.chatContextTooltipWrap) {
    el.chatContextTooltipWrap.setAttribute("data-tooltip", tip);
  }
}

function renderChatMessages() {
  if (state.chatMessages.length === 0) {
    el.chatMessages.innerHTML = "";
    el.chatMessages.classList.add("hidden");
    return;
  }

  el.chatMessages.classList.remove("hidden");
  el.chatMessages.innerHTML = state.chatMessages
    .map((msg) => {
      const isUser = msg.role === "user";
      const author = isUser ? "Du" : `Co-Pilot${msg.modelUsed ? ` · ${msg.modelUsed}` : ""}`;
      return `
        <div class="chat-bubble ${isUser ? "user" : "model"}">
          <div class="chat-bubble-meta">
            <span>${escapeHtml(author)}</span>
            <span>${escapeHtml(formatDateTime(msg.createdAt))}</span>
          </div>
          <div class="chat-bubble-content">${formatChatMarkdown(msg.text)}</div>
        </div>
      `;
    })
    .join("");

  el.chatMessages.scrollTop = el.chatMessages.scrollHeight;
}

function updateChatSendState() {
  el.chatSendBtn.disabled = state.isChatting;
  el.chatSendSpinner.classList.toggle("hidden", !state.isChatting);
  el.chatSendLabel.textContent = state.isChatting ? "Denkt…" : "Senden";
}

async function sendChatMessage(rawText) {
  const text = String(rawText || "").trim();
  if (!text || state.isChatting) return;

  if (!isConfigured()) {
    showToast("Bitte zuerst Worker-URL & App-Token im Setup hinterlegen.", "err");
    openSettingsModal();
    return;
  }

  if (state.isRecording && state.recognition) {
    state.recognition.stop();
  }

  const priorTurns = state.chatMessages.slice(-12).map((m) => ({
    role: m.role,
    text: m.text,
  }));

  state.chatMessages.push({
    role: "user",
    text,
    createdAt: new Date().toISOString(),
  });
  saveChatMessages();
  renderChatMessages();
  el.chatInput.value = "";

  state.isChatting = true;
  updateChatSendState();

  try {
    const activeEntry = state.chatIncludeContext ? getActiveContextSourceEntry() : null;
    const data = await apiFetch("/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        symbol: state.activeSymbol,
        message: text,
        history: priorTurns,
        includeContext: state.chatIncludeContext,
        includeMt5: state.mt5Enabled,
        activeAnalysis: activeEntry
          ? {
              id: activeEntry.id,
              symbol: activeEntry.symbol || state.activeSymbol,
              createdAt: activeEntry.createdAt,
              source: activeEntry.source,
              note: activeEntry.note,
              analysis: activeEntry.analysis,
            }
          : null,
      }),
    });

    state.chatMessages.push({
      role: "model",
      text: data?.reply || "Keine Antwort erhalten.",
      modelUsed: data?.modelUsed || "",
      createdAt: data?.timestamp || new Date().toISOString(),
    });
    saveChatMessages();
    renderChatMessages();
  } catch (err) {
    console.error("Chat error:", err);
    showToast(`Chat-Fehler: ${err.message}`, "err");
  } finally {
    state.isChatting = false;
    updateChatSendState();
  }
}

function setVoiceUI(recording, statusText = "") {
  state.isRecording = recording;
  el.chatMicBtn.classList.toggle("recording", recording);
  el.chatMicBtn.setAttribute("aria-pressed", String(recording));
  el.chatMicLabel.textContent = recording ? "Stopp" : "Sprechen";
  el.chatVoiceStatus.classList.toggle("hidden", !recording);
  if (statusText) {
    el.chatVoiceStatusText.textContent = statusText;
  }
}

function getSpeechRecognitionCtor() {
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

function toggleVoiceInput() {
  const SpeechRec = getSpeechRecognitionCtor();
  if (!SpeechRec) {
    showToast(
      "Spracheingabe wird in diesem Browser nicht unterstützt – nutze Safari/Chrome oder die System-Diktierfunktion.",
      "err"
    );
    return;
  }

  if (state.isRecording && state.recognition) {
    state.recognition.stop();
    return;
  }

  const recognition = new SpeechRec();
  recognition.lang = "de-DE";
  recognition.interimResults = true;
  recognition.continuous = false;
  recognition.maxAlternatives = 1;

  state.recognition = recognition;
  state.voiceBaseText = el.chatInput.value.trim();

  recognition.onstart = () => {
    setVoiceUI(true, "Höre zu (Deutsch)… Sprich jetzt deine Frage.");
  };

  recognition.onresult = (event) => {
    let finalChunk = "";
    let interimChunk = "";
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const transcript = event.results[i][0]?.transcript || "";
      if (event.results[i].isFinal) {
        finalChunk += transcript;
      } else {
        interimChunk += transcript;
      }
    }
    if (finalChunk) {
      state.voiceBaseText = [state.voiceBaseText, finalChunk.trim()].filter(Boolean).join(" ");
    }
    const combined = [state.voiceBaseText, interimChunk.trim()].filter(Boolean).join(" ");
    el.chatInput.value = combined;
  };

  recognition.onerror = (event) => {
    if (event.error === "not-allowed" || event.error === "service-not-allowed") {
      showToast("Mikrofon-Zugriff wurde verweigert – bitte im Browser freigeben.", "err");
    } else if (event.error === "no-speech") {
      showToast("Keine Sprache erkannt – bitte erneut versuchen.", "info");
    } else if (event.error !== "aborted") {
      showToast(`Spracheingabe-Fehler: ${event.error}`, "err");
    }
  };

  recognition.onend = () => {
    setVoiceUI(false);
    state.recognition = null;
    el.chatInput.focus();
  };

  try {
    recognition.start();
  } catch (err) {
    setVoiceUI(false);
    showToast(`Spracheingabe konnte nicht gestartet werden: ${err.message}`, "err");
  }
}

// ---------------------------------------------------------------------------
// Header Live-Kurs Ticker (alle 8 Sekunden)
// ---------------------------------------------------------------------------

function restartLiveRingAnimation() {
  if (!el.headerLiveTicker) return;
  el.headerLiveTicker.classList.remove("paused");
  el.headerLiveTicker.style.animation = "none";
  void el.headerLiveTicker.offsetWidth;
  el.headerLiveTicker.style.animation = "";
}

async function fetchHeaderLivePrice() {
  if (!isConfigured()) {
    el.headerLivePrice.textContent = "—";
    el.headerLiveTicker.classList.add("paused");
    return;
  }
  const reqSymbol = state.activeSymbol;
  try {
    const data = await apiFetch(`/price?symbol=${encodeURIComponent(reqSymbol)}`, { method: "GET" });
    if (reqSymbol !== state.activeSymbol) return;
    const price = Number(data?.price);
    if (!Number.isFinite(price) || price <= 0) return;

    if (Number.isFinite(Number(data.decimals))) {
      state.activeDecimals = Number(data.decimals);
    }
    state.favoritePrices.set(reqSymbol, {
      price,
      decimals: state.activeDecimals,
      fetchedAt: Date.now(),
    });

    const prev = state.lastHeaderPrice;
    const isStale = Boolean(data?.marketClosed);
    el.headerLivePrice.textContent = formatPrice(price, state.activeDecimals);
    el.headerLivePrice.classList.remove("tick-up", "tick-down");
    el.headerLiveTicker.classList.toggle("is-stale", isStale);
    el.headerLiveStaleDot?.classList.toggle("hidden", !isStale);

    if (isStale) {
      el.headerLiveTicker.classList.add("paused");
      const ageMin = Number.isFinite(Number(data.barAgeSec)) ? Math.round(Number(data.barAgeSec) / 60) : null;
      const ageLabel =
        ageMin !== null
          ? ageMin >= 60
            ? `vor ${Math.floor(ageMin / 60)} Std ${ageMin % 60} Min`
            : `vor ${ageMin} Min`
          : "außerhalb der Handelszeiten";
      const barTimeStr = data.barTimestamp ? formatTimeHms(data.barTimestamp) : "";
      el.headerLiveTicker.title = `${reqSymbol} Markt geschlossen – letzter Schlusskurs${barTimeStr ? ` (${barTimeStr}` : ""}${barTimeStr ? `, ${ageLabel})` : ` (${ageLabel})`}`;
    } else {
      el.headerLiveTicker.title = "Aktueller Live-Kurs (umlaufender 8s-Fortschrittsrahmen)";
      if (prev !== null && price !== prev) {
        el.headerLivePrice.classList.add(price > prev ? "tick-up" : "tick-down");
      }
      restartLiveRingAnimation();
    }
    state.lastHeaderPrice = price;

    // Zusätzliche 24/7-Silber-Future-Indikation (SIC1!) außerhalb der Handelszeiten
    const ind = reqSymbol === "XAGUSD" && isStale ? data?.indication : null;
    if (el.headerIndicationPill && el.headerIndicationPrice && el.headerIndicationChange) {
      if (ind && Number.isFinite(Number(ind.price)) && Number(ind.price) > 0) {
        const indPrice = Number(ind.price);
        const decimals = Number(ind.decimals) || 3;
        const refClose = Number(ind.prevClose);
        const hasRef = Number.isFinite(refClose) && refClose > 0;
        el.headerIndicationPrice.textContent = formatPrice(indPrice, decimals);
        el.headerIndicationPrice.classList.remove("tick-up", "tick-down");
        el.headerIndicationChange.classList.remove("tick-up", "tick-down");
        if (hasRef && indPrice !== refClose) {
          const dirCls = indPrice > refClose ? "tick-up" : "tick-down";
          el.headerIndicationPrice.classList.add(dirCls);
          el.headerIndicationChange.classList.add(dirCls);
        }
        state.lastIndicationPrice = indPrice;

        const delaySec = Number(ind.delaySeconds || 0);
        const delayFull =
          delaySec > 0
            ? `Delay: ${Math.round(delaySec / 60)} Min (${delaySec} s)`
            : "Echtzeit (0 s Delay)";
        let refText = "";
        if (hasRef) {
          const diff = indPrice - refClose;
          const sign = diff > 0 ? "+" : "";
          const pctNum = Number(ind.changePct);
          const hasPct = Number.isFinite(pctNum);
          const pctText = hasPct ? `${pctNum > 0 ? "+" : ""}${pctNum.toFixed(2)}%` : "";
          if (el.headerIndicationAbs) el.headerIndicationAbs.textContent = `${sign}${diff.toFixed(decimals)}`;
          if (el.headerIndicationPct) el.headerIndicationPct.textContent = pctText;
          refText = ` · Ref (SIC1! Schluss): ${formatPrice(refClose, decimals)} (${sign}${diff.toFixed(decimals)}${hasPct ? ` / ${pctText}` : ""})`;
        } else {
          if (el.headerIndicationAbs) el.headerIndicationAbs.textContent = "";
          if (el.headerIndicationPct) el.headerIndicationPct.textContent = "";
        }
        const spotOffset = indPrice - price;
        const spotOffsetPct = price > 0 ? (spotOffset / price) * 100 : 0;
        const spotSign = spotOffset > 0 ? "+" : "";
        const spotOffsetText = ` · Offset zu ${reqSymbol}-Schluss (${formatPrice(price, state.activeDecimals)}): ${spotSign}${spotOffset.toFixed(decimals)} (${spotOffset > 0 ? "+" : ""}${spotOffsetPct.toFixed(2)}%)`;
        el.headerIndicationPill.title = `${ind.description || "100-Ounce Silver Futures"} (${ind.exchange || "COMEX"}:${ind.symbol || "SIC1!"}) · 24/7 Indikation · ${delayFull}${refText}${spotOffsetText}`;
        el.headerIndicationPill.classList.remove("hidden");
      } else {
        el.headerIndicationPill.classList.add("hidden");
      }
    }

    // Kompakte DAX/Dow/Nasdaq Indikationen (untereinander in 1 Pill mit %) außerhalb der Handelszeiten
    if (el.headerIndexIndications && el.headerIndexIndicationsInner) {
      const idxList = isStale && Array.isArray(data?.indexIndications) ? data.indexIndications : [];
      if (idxList.length > 0) {
        const order = { dax: 0, dow: 1, ndx: 2 };
        const sorted = [...idxList].sort((a, b) => (order[a.key] ?? 9) - (order[b.key] ?? 9));
        const iconMap = { dow: "🇺🇸", dax: "🇩🇪", ndx: "⚡" };
        const tips = [];
        el.headerIndexIndicationsInner.innerHTML = sorted
          .map((item) => {
            const ico = iconMap[item.key] || "📈";
            const pct = Number(item.changePct);
            const cls = Number.isFinite(pct) && pct !== 0 ? (pct > 0 ? "tick-up" : "tick-down") : "";
            const pctStr = Number.isFinite(pct) ? `${pct > 0 ? "+" : ""}${pct.toFixed(2)}%` : "";
            const delayStr = item.delaySeconds > 0 ? ` (${Math.round(item.delaySeconds / 60)}m)` : "";
            tips.push(`${item.name}: ${item.exactPrice ?? item.price} ${pctStr}${delayStr}`);
            return `<span class="header-stack-row"><span class="header-idx-ico" aria-hidden="true">${ico}</span><strong class="header-stack-val ${cls}">${escapeHtml(String(item.price))}</strong><span class="header-stack-pct ${cls}">${escapeHtml(pctStr)}</span></span>`;
          })
          .join("");
        el.headerIndexIndications.title = tips.join(" · ");
        el.headerIndexIndications.classList.remove("hidden");
      } else {
        el.headerIndexIndications.classList.add("hidden");
        el.headerIndexIndicationsInner.innerHTML = "";
      }
    }

    // Live-Kurs auch direkt in EW-Chart & Invalidierungs-Abstand einspeisen
    state.ewLivePrice = price;
    state.ewLiveTimestamp = new Date();
    if (
      state.ewCandleSeries &&
      state.ewLastOhlc?.symbol === reqSymbol &&
      Array.isArray(state.ewLastOhlc?.bars) &&
      state.ewLastOhlc.bars.length > 0
    ) {
      const lastBar = state.ewLastOhlc.bars[state.ewLastOhlc.bars.length - 1];
      lastBar.close = price;
      lastBar.high = Math.max(lastBar.high, price);
      lastBar.low = Math.min(lastBar.low, price);
      try {
        state.ewCandleSeries.update(lastBar);
      } catch {
        // ignore if chart not ready
      }
    }
    updateEwChartOverlays();
    // Falls MT5-Snapshot > 45 s alt (z. B. Mac im Standby / unterwegs), Equity & Marge live aus aktuellem Kurs hochrechnen
    if (state.mt5Enabled && state.mt5State?.connected && state.mt5State?.updatedAt) {
      const snapAgeMs = Date.now() - Date.parse(state.mt5State.updatedAt);
      if (snapAgeMs > 45_000) {
        renderMt5PositionsBar();
      }
    }
  } catch {
    // Ticker-Fehler stillschweigend ignorieren, beim nächsten 8s-Intervall erneut versuchen
  }
}

async function fetchHeaderCryptoTicker() {
  if (!isConfigured() || !el.headerCryptoPill) return;
  try {
    const data = await apiFetch("/crypto-ticker", { method: "GET" });
    if (!data?.ok || (!data.btc && !data.eth)) return;

    const applyCoin = (priceNode, pctNode, coin, dec) => {
      if (!priceNode || !coin || !Number.isFinite(Number(coin.price))) return "";
      const p = Number(coin.price);
      const pct = Number(coin.changePct);
      const cls = Number.isFinite(pct) && pct !== 0 ? (pct > 0 ? "tick-up" : "tick-down") : "";
      const pctStr = Number.isFinite(pct) ? `${pct > 0 ? "+" : ""}${pct.toFixed(2)}%` : "";
      priceNode.textContent = dec === 0 ? String(Math.round(p)) : p.toFixed(dec);
      priceNode.classList.remove("tick-up", "tick-down");
      if (cls) priceNode.classList.add(cls);
      if (pctNode) {
        pctNode.textContent = pctStr;
        pctNode.classList.remove("tick-up", "tick-down");
        if (cls) pctNode.classList.add(cls);
      }
      return pctStr;
    };

    const btcPct = applyCoin(el.headerBtcPrice, el.headerBtcPct, data.btc, 0);
    const ethPct = applyCoin(el.headerEthPrice, el.headerEthPct, data.eth, 2);
    el.headerCryptoPill.title = `BTC ${data.btc?.price ?? "—"} (${btcPct}) · ETH ${data.eth?.price ?? "—"} (${ethPct}) · Binance 24/7`;
    el.headerCryptoPill.classList.remove("hidden");
  } catch {
    // stillschweigend ignorieren
  }
}

function startHeaderPriceTicker() {
  if (state.headerPriceTimerId) {
    clearInterval(state.headerPriceTimerId);
    state.headerPriceTimerId = null;
  }
  if (state.cryptoTickerTimerId) {
    clearInterval(state.cryptoTickerTimerId);
    state.cryptoTickerTimerId = null;
  }
  if (!isConfigured()) return;
  fetchHeaderLivePrice();
  fetchHeaderCryptoTicker();
  state.headerPriceTimerId = setInterval(() => {
    if (!document.hidden && isConfigured()) {
      fetchHeaderLivePrice();
    }
  }, 8_000);
  state.cryptoTickerTimerId = setInterval(() => {
    if (!document.hidden && isConfigured()) {
      fetchHeaderCryptoTicker();
    }
  }, 15_000);
}

// ---------------------------------------------------------------------------
// Service Worker & Bootstrap
// ---------------------------------------------------------------------------

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  try {
    await navigator.serviceWorker.register("./sw.js", { scope: "./" });
  } catch (err) {
    console.warn("Service Worker Registrierung fehlgeschlagen:", err);
  }
}

async function init() {
  loadSettings();
  loadChatMessages();
  restoreLiveCooldown();
  el.useContextCheckbox.checked = state.useContext;
  el.chatIncludeContext.checked = state.chatIncludeContext;
  wireEventListeners();
  wireBlockDragAndDrop();
  applyBlockOrder();
  updateSymbolUI();
  applySectionCollapseUI();
  updateConfigurationUI();
  updateDebugUI();
  applyMt5EnabledUI();
  renderQueue();
  renderTradingViewWidget();
  renderChatMessages();
  updateChatContextUI();
  await registerServiceWorker();

  const params = new URLSearchParams(window.location.search);
  const hasShared = params.get("shared") === "1";
  const targetEntryId = params.get("entry");

  let sharedImageReady = false;
  if (hasShared) {
    sharedImageReady = await consumeSharedPayload();
  }

  if (hasShared || targetEntryId) {
    const cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete("shared");
    cleanUrl.searchParams.delete("entry");
    window.history.replaceState({}, "", cleanUrl.toString());
  }

  if (isConfigured()) {
    startHeaderPriceTicker();
    startMt5Polling();
    loadMarketInfo();
    await syncHistory(targetEntryId);
    // Teilen-Modus (z. B. aus TradingView am Smartphone) -> sofort automatisch Hybrid-Analyse starten
    if (sharedImageReady && state.queue.length > 0 && !state.isAnalyzing) {
      showToast(`Geteilter Screenshot empfangen – starte ${state.activeSymbol} Hybrid-Analyse…`, "info");
      await runLiveAnalysis();
    }
  }

  // Relative Altersangaben im Verlauf minütlich frisch halten
  setInterval(() => {
    if (!document.hidden && state.history.length > 0) {
      renderHistory();
    }
  }, 60_000);
}

init();
