const MAP_MIN_X = -2816;
const MAP_MIN_Z = -1856;
const MAP_W = 5632;
const MAP_H = 3712;
const MAP_IMG_W = 704;
const MAP_IMG_H = 464;
const TILE_SIZE = 256;
const TILES_X = 22;
const TILES_Z = 15;
const TILE_BYTES = 65536;
const OVERVIEW_W = 1408;
const OVERVIEW_H = 928;
const MAX_MAP_ZOOM = 32;
const DETAIL_ZOOM_THRESHOLD = 2.2;
const TILE_CACHE_MAX = 64;
const TILE_BATCH_MAX = 16;
const OVERVIEW_LIVE_THROTTLE_MS = 300000;
const BOT_ONLINE_MS = 45000;
const BOT_DELAYED_MS = 15000;
const SSE_WATCHDOG_MS = 68000;
const HIDDEN_SSE_DISCONNECT_MS = 180000;
const SSE_MAX_FAILS_BEFORE_POLL = 3;
const POLL_VISIBLE_MS = 5000;
const POLL_HIDDEN_MS = 15000;
const SSE_PROBE_MS = 25000;
const SPEED_HISTORY_MAX = 60;
const PREFS_KEY = 'eye_logo_prefs_v2';
const STATE_CACHE_KEY = 'eye_logo_state_v1';
const OVERVIEW_IDB_NAME = 'eoa_map_cache_v1';
const OVERVIEW_IDB_STORE = 'kv';
const OVERVIEW_IDB_KEY = 'world_overview';

const STATUS_LABEL = {
  todo: 'Chưa làm',
  in_progress: 'Đang build',
  review: 'Chờ duyệt',
  done: 'Hoàn thành',
};

const BOT_STATUS_LABEL = {
  online: 'Online',
  building: 'Đang build',
  refilling: 'Đang refill',
  offline: 'Offline',
};

let state = { regions: [], members: [], strangers: [], supplies: [], logs: [], waypoints: [], summary: {}, speed_history: [] };
let builtCells = [];
const builtCellKeys = new Set();
let speedHistory = [];
let historyRange = '10m';
let historyStats = null;
let historyStatsRange = '10m';
let historySamples = [];
let historySamplesRange = '';
let historyFetchSeq = 0;
const heatCells = [];
let heatRafId = null;

const prefs = loadPrefs();
let selectedId = prefs.selectedId || 'R1C1';
let activeTab = prefs.activeTab || 'team';
let soundEnabled = Boolean(prefs.soundEnabled);
let gridHidden = Boolean(prefs.gridHidden);
let labelsHidden = Boolean(prefs.labelsHidden);
let trailHidden = Boolean(prefs.trailHidden);
let detail1x1Enabled = prefs.detail1x1Enabled !== false;
let botSortMode = prefs.botSortMode || 'built';
let tvMode = Boolean(prefs.tvMode);
let measureMode = false;
let pinMode = false;
let measurePoints = [];
let pendingPinCoord = null;
let followBotEnabled = false;
let focusedBotName = '';
let filterStatus = '';
let botSearchQuery = '';
let onlineOnlyFilter = false;
let botStatusFilter = 'all';
let wpKindFilter = 'all';
let regionStatusFilter = 'all';
let regionSortMode = 'pct_desc';
let logActionFilter = '';
let logSearchQuery = '';
let editingWaypointId = null;
let detailBotName = '';
let detailRefreshTimer = null;

const botTrails = new Map();
let mapZoom = 1;
let mapPanX = 0;
let mapPanY = 0;
let mapDragMoved = false;
let tileIndex = {};
const tileCache = new Map(); // "tx,tz" -> { tx, tz, version, buf, canvas, ctx, imgData, imgU32, lastUsed }
const tileInFlight = new Set();
let tileIndexFetchPromise = null;
let tileSyncTimer = null;
let totalBlocks1x1 = 0;
let overviewBuf = null;
let overviewVersion = 0;
let overviewHydratedFromIdb = false;
let overviewIdbPromise = null;
let overviewHydratePromise = null;
let overviewInFlight = false;
let overviewFetchPromise = null;
let overviewRefreshTimer = null;
let overviewStale = false;
let lastOverviewFetchAt = 0;
let overviewCtx = null;
let overviewImgData = null;
let overviewImgU32 = null;
let lastOverviewShown = null;
let lastTilesLayerActive = null;
let wasDetailZoom = false;
const overviewFreqScratch = new Uint8Array(256);
const overviewTouchedScratch = new Uint8Array(16);

let reloadTimer = null;
let reloadTimerIncludeCells = false;
let reloadInFlight = false;
let reloadQueued = false;
let reloadQueuedIncludeCells = false;
let sharedAudioCtx = null;
let lastAlertSig = '';
let alertsInitialized = false;
let lastDoneCount = -1;
let pendingDeleteId = null;
let pendingDeleteTimer = null;
let eventSource = null;
let hiddenSseTimer = null;
let ssePausedForHidden = false;
let sseResuming = false;
let hadSseDisconnect = false;
let lastEventId = 0;
let lastCellsVersion = 0;
let serverCellsVersion = 0;
let hasBootstrappedCells = false;
let lastSyncAt = 0;
let lastSseActivityAt = 0;
let sseFailCount = 0;
let usingPolling = false;
let isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
let sseRetryTimer = null;
let pollingTimer = null;
let sseProbeTimer = null;
let bootstrapRetryTimer = null;
let bootstrapFailCount = 0;
let replayActive = false;
let replayPlaying = false;
let replayLoading = false;
let replayLoadSeq = 0;
let replayAbortController = null;
let replayData = null;
let replayDataRaw = null;
let replayIndex = 0;
let replayDrawnIndex = 0;
let replayBuilderFilter = '';
let replayWindow = 'timed';
let replayOnlyTimed = true;
let replayMode = 'time';
let replaySkipGaps = true;
let replayColorMode = 'map';
let replayCurrentTsMs = 0;
let replaySkipNotice = '';
let replaySkipNoticeUntil = 0;
let replayHistBins = [];
let replaySnapshots24h = [];
let replaySnapshotsFetchedAt = 0;
let replayDrawnColorMode = 'map';
let replayRafId = null;
let replayLastFrameMs = 0;
let replayMaskCanvas = null;
let replayDrawnBitmap = null;
let replayFlashBox = null;
const replayRegionCounts = new Uint32Array(16);
const REPLAY_BOT_COLORS = ['#22d3ee', '#e879f9', '#fbbf24', '#4ade80', '#fb7185', '#60a5fa', '#a3e635', '#fb923c', '#2dd4bf', '#f472b6'];
const REPLAY_LEGACY_COLOR = '#64748b';
const REPLAY_GAP_SKIP_MS = 120000;
const REPLAY_CELL_SPEEDS = [
  ['20', '1× (20/s)'],
  ['100', '5× (100/s)'],
  ['400', '20× (400/s)'],
  ['1500', '75× (1500/s)'],
  ['4000', '200× (4000/s)'],
];
const REPLAY_TIME_SPEEDS = [
  ['1', '1× (thực)'],
  ['10', '10× (10s/s)'],
  ['60', '60× (1p/s)'],
  ['300', '300× (5p/s)'],
  ['900', '900× (15p/s)'],
  ['3600', '3600× (1g/s)'],
];
let lastHeatFrameMs = 0;
let analyticsThrottleTimer = null;
let lastAnalyticsRenderAt = 0;
let lastMatBoxHtml = '';
let lastLogiHtml = '';
let lastReadySig = '';
let lastBarsSig = '';
let lastHmSig = '';
const HEAT_CYAN_STYLES = Array.from({ length: 11 }, (_, i) => `rgba(103, 232, 249, ${(i / 10).toFixed(1)})`);
const HEAT_VIOLET_STYLES = Array.from({ length: 11 }, (_, i) => `rgba(192, 132, 252, ${(i / 10).toFixed(1)})`);
let hoveredSparkIdx = -1;
let hoveredHistoryIdx = -1;
let wpPendingDeleteId = null;
let wpPendingDeleteTimer = null;
let lastWaypointsSig = '';
let lastWpListSig = '';
let lastInspSig = '';
let lastDocTitle = '';
let lastFleetStripHtml = '';
let lastLogsSig = '';
let lastReplayMetaHtml = '';
let replayHistBaseCanvas = null;
let replayHistBaseW = 0;
let replayHistBaseH = 0;
let lastBotHistorySamples = [];
let detailRequestSeq = 0;
let lastFocusedBeforeWpModal = null;
let lastFocusedBeforeBotModal = null;
let lastFocusedBeforeExportModal = null;
let lastApiRttMs = 0;
let serverBootId = '';
let sseConnectStartedAt = 0;
let overviewFailCount = 0;
let tileRetryTimer = null;
let tileRetryFailCount = 0;
let pollCycleCount = 0;
let modalBackdropMouseDownTarget = null;
let reclampMapPan = null;
let layoutResizeTimer = null;
let replayAutoFallbackDone = false;
let lastStateCacheSaveAt = 0;
let lastLiveBadgeCls = '';
let lastLiveBadgeText = '';
let lastSparkSig = '';
let speedHistoryRev = 0;
let historyDataRev = 0;
let sparkCssW = 0;
let sparkCssH = 0;
let sparkCtx = null;
let lastHistCanvasSig = '';
let lastHistStatsHtml = '';
let histCssW = 0;
let histCssH = 0;
let histCtx = null;
let lastTrailSig = '';
let trailCtx = null;
let lastAlertStripHidden = null;
let lastFleetStripHidden = null;
let lastInspHidden = null;
let lastHistoryFetchAt = 0;
let botSearchTimer = null;
let logSearchTimer = null;
let teamSectorsCacheSig = '';
let teamSectorsCacheVal = null;
let stageRectDirty = true;
let stageBordersDirty = true;
let cachedStageRect = { left: 0, top: 0, width: 0, height: 0 };
let cachedStageBorders = { bl: 0, br: 0, bt: 0, bb: 0 };
let blockGridCtx = null;
let lastBlockGridKey = '';
let lastBlockGridHidden = null;
const markerMetaMap = new WeakMap();
const strangerMetaMap = new WeakMap();

const gridNodeMap = new Map();
const markerNodeMap = new Map();
const strangerNodeMap = new Map();
const memberNodeMap = new Map();
const memberSigMap = new Map();
const memberFlipAnims = new WeakMap();
const regionRowMap = new Map();
const regionRowSigMap = new Map();

const el = (id) => document.getElementById(id);

function loadPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({
      selectedId,
      activeTab,
      soundEnabled,
      gridHidden,
      labelsHidden,
      trailHidden,
      detail1x1Enabled,
      botSortMode,
      tvMode,
    }));
  } catch {}
}

function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

let toastTimer = null;
let toastHideTimer = null;
let toastOpenRaf = 0;
let toastBarAnim = null;
function showToast(msg, dur = 2400) {
  const t = el('toast');
  if (!t) return;
  const safeDur = Math.max(400, Number(dur) || 2400);
  const msgEl = el('toastMsg');
  if (msgEl) msgEl.textContent = msg;
  else t.textContent = msg;
  clearTimeout(toastTimer);
  clearTimeout(toastHideTimer);
  toastHideTimer = null;
  if (toastOpenRaf) {
    cancelAnimationFrame(toastOpenRaf);
    toastOpenRaf = 0;
  }
  if (toastBarAnim) {
    toastBarAnim.cancel();
    toastBarAnim = null;
  }
  const wasOpen = !t.classList.contains('hidden') && t.getAttribute('data-open') === 'true';
  t.classList.remove('hidden');
  if (wasOpen) {
    t.setAttribute('data-open', 'true');
  } else {
    t.setAttribute('data-open', 'false');
    toastOpenRaf = requestAnimationFrame(() => {
      toastOpenRaf = 0;
      t.setAttribute('data-open', 'true');
    });
  }
  const bar = el('toastBar');
  if (bar) {
    if (!prefersReducedMotion() && !document.hidden && typeof bar.animate === 'function') {
      bar.style.transform = '';
      toastBarAnim = bar.animate(
        [{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }],
        { duration: safeDur, easing: 'linear', fill: 'forwards' }
      );
    } else {
      bar.style.transform = 'scaleX(0)';
    }
  }
  toastTimer = setTimeout(() => {
    toastTimer = null;
    t.setAttribute('data-open', 'false');
    const exitMs = prefersReducedMotion() ? 0 : 220;
    if (exitMs === 0) {
      t.classList.add('hidden');
      return;
    }
    toastHideTimer = setTimeout(() => {
      toastHideTimer = null;
      t.classList.add('hidden');
      if (toastBarAnim) {
        toastBarAnim.cancel();
        toastBarAnim = null;
      }
    }, exitMs);
  }, safeDur);
}

function fmt(n) {
  return Number(n || 0).toLocaleString('vi-VN');
}

function formatLastSeen(iso) {
  if (!iso) return 'Chưa rõ';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return 'Chưa rõ';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 10) return 'Vừa xong';
  if (diffSec < 60) return `${diffSec} giây trước`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} phút trước`;
  return new Date(ts).toLocaleString('vi-VN', { hour12: false });
}

function formatClock(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  return new Date(ts).toLocaleTimeString('vi-VN', { hour12: false });
}

function formatLogDetailVi(detail) {
  return String(detail ?? '')
    .replace(/\b(todo|in_progress|review|done)\b/g, (m) => STATUS_LABEL[m] || m);
}

function getDefaultMapHudText() {
  if (typeof window !== 'undefined' && window.innerWidth <= 680) {
    return 'Chạm bản đồ xem tọa độ • Chụm 2 ngón để zoom';
  }
  return 'Rê chuột xem X / Z • Cuộn hoặc chụm để zoom (32×) • Phím G/L/T/B/M/P/R/F';
}

function positionTipClamped(tip, wrap, clientX, edgePad = 6, cachedWrapRect = null, cachedTipW = 0) {
  if (!tip || !wrap) return 0;
  const wrapRect = cachedWrapRect || wrap.getBoundingClientRect();
  const tipW = cachedTipW > 0 ? cachedTipW : (tip.offsetWidth || 0);
  const relX = clientX - wrapRect.left;
  let desiredLeft = relX - tipW / 2;
  // Clamp to wrap bounds first when wrap is wider than tip, then strictly to viewport.
  if (wrapRect.width > tipW + edgePad * 2) {
    desiredLeft = Math.max(edgePad, Math.min(wrapRect.width - tipW - edgePad, desiredLeft));
  } else {
    desiredLeft = Math.max(0, (wrapRect.width - tipW) / 2);
  }
  const vpPad = 8;
  const minVpRel = vpPad - wrapRect.left;
  const maxVpRel = (window.innerWidth - vpPad - tipW) - wrapRect.left;
  if (maxVpRel >= minVpRel) {
    desiredLeft = Math.max(minVpRel, Math.min(maxVpRel, desiredLeft));
  }
  tip.style.right = 'auto';
  tip.style.transform = 'none';
  tip.style.left = `${Math.round(desiredLeft)}px`;
  return tipW;
}

function getFocusableElements(container) {
  if (!container) return [];
  return Array.from(container.querySelectorAll(
    'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
  )).filter((node) => node.offsetParent !== null || node === document.activeElement);
}

function trapModalFocus(e, container) {
  const items = getFocusableElements(container);
  if (items.length === 0) return;
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  if (e.shiftKey) {
    if (active === first || !container.contains(active)) {
      e.preventDefault();
      last.focus();
    }
  } else if (active === last || !container.contains(active)) {
    e.preventDefault();
    first.focus();
  }
}

function getBotModalScrollEl() {
  return document.querySelector('#botDetailModal .bot-modal-scroll, #botDetailModal .bot-modal-body')
    || document.querySelector('#botDetailModal .bot-detail-modal');
}

function restoreFocusSafe(target) {
  if (target && typeof target.focus === 'function' && target.isConnected) {
    try { target.focus({ preventScroll: true }); } catch { try { target.focus(); } catch {} }
  }
}

function scheduleLayoutResizeSync() {
  invalidateStageRect(true);
  sparkCssW = 0;
  sparkCssH = 0;
  histCssW = 0;
  histCssH = 0;
  lastSparkSig = '';
  lastHistCanvasSig = '';
  lastBlockGridKey = '';
  clearTimeout(layoutResizeTimer);
  layoutResizeTimer = setTimeout(() => {
    invalidateStageRect(true);
    reclampMapPan?.();
    renderSpeedSparkline();
    if (activeTab === 'analytics') renderHistoryChart();
    if (detailBotName) drawBotSpeedChart(lastBotHistorySamples);
    if (replayActive && replayData) renderReplayHistogram();
    if (typeof window !== 'undefined' && el('mapHud') && !el('mapStage')?.matches(':hover')) {
      const hud = el('mapHud');
      if (hud && hud.textContent && hud.textContent.includes('•')) {
        if (hud.textContent.startsWith('Rê chuột') || hud.textContent.startsWith('Chạm bản đồ')) {
          hud.textContent = getDefaultMapHudText();
        }
      }
    }
  }, 120);
}

function formatDurationMinutes(totalMinutes) {
  if (!Number.isFinite(totalMinutes) || totalMinutes <= 0) return '-';
  if (totalMinutes < 60) return `~${Math.ceil(totalMinutes)} phút`;
  const h = Math.floor(totalMinutes / 60);
  const m = Math.round(totalMinutes % 60);
  return m > 0 ? `~${h}g ${m}p` : `~${h} giờ`;
}

async function copyText(text, okMsg) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    showToast(okMsg || `Đã copy: ${text}`);
    return true;
  } catch {
    showToast('Không thể copy tự động trên trình duyệt này.');
    return false;
  }
}

async function fetchWithTimeout(url, fetchOptions = {}, timeoutMs = 15000) {
  const { signal: externalSignal, ...rest } = fetchOptions || {};
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let abortedByExternal = false;
  const onExternalAbort = () => {
    abortedByExternal = true;
    controller.abort();
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      abortedByExternal = true;
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  try {
    return await fetch(url, { ...rest, signal: controller.signal });
  } catch (err) {
    if (err?.name === 'AbortError' && !abortedByExternal) {
      const timeoutErr = new Error('Quá thời gian chờ mạng, thử lại sau');
      timeoutErr.isTimeout = true;
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  }
}

async function api(path, options = {}) {
  const { timeoutMs = 10000, signal: externalSignal, retries, ...fetchOptions } = options;
  const method = String(fetchOptions.method || 'GET').toUpperCase();
  const maxRetries = retries !== undefined ? retries : ((method === 'GET' || method === 'HEAD') ? 2 : 0);
  const delays = [600, 1500];

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let abortedByExternal = false;
    const onExternalAbort = () => {
      abortedByExternal = true;
      controller.abort();
    };
    if (externalSignal) {
      if (externalSignal.aborted) {
        abortedByExternal = true;
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    const t0 = performance.now();
    let res;
    try {
      res = await fetch(path, {
        headers: { 'Content-Type': 'application/json' },
        ...fetchOptions,
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
      if (abortedByExternal) {
        const abortErr = new Error('Aborted');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      const isTimeout = err?.name === 'AbortError';
      if (attempt < maxRetries && !isOffline) {
        const base = delays[Math.min(attempt, delays.length - 1)];
        const waitMs = Math.round(base * (0.8 + Math.random() * 0.4));
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      throw new Error(isTimeout ? 'Quá thời gian chờ mạng, thử lại sau' : 'Không thể kết nối máy chủ');
    }
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);

    if (!res.ok) {
      const transient = res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504;
      if (transient && attempt < maxRetries && !isOffline) {
        const base = delays[Math.min(attempt, delays.length - 1)];
        const waitMs = Math.round(base * (0.8 + Math.random() * 0.4));
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `HTTP ${res.status}`);
    }
    lastApiRttMs = Math.max(1, Math.round(performance.now() - t0));
    return res.json();
  }
}

function trackEventMeta(msg, allowReset = false, applyCellsVersion = false) {
  if (!msg || typeof msg !== 'object') return;
  if (typeof msg.boot_id === 'string' && msg.boot_id) {
    if (serverBootId && serverBootId !== msg.boot_id) {
      serverBootId = msg.boot_id;
      lastEventId = 0;
      lastCellsVersion = 0;
      tileIndex = {};
      for (const ent of tileCache.values()) ent.version = 0;
      overviewVersion = 0;
      overviewHydratedFromIdb = false;
      overviewStale = true;
      clearOverviewIdb();
      scheduleReload(120, true);
      setTimeout(() => { fetchTileIndex(); }, 200);
      return;
    }
    if (!serverBootId) serverBootId = msg.boot_id;
  }
  if (msg.event_id !== undefined && msg.event_id !== null) {
    const evId = Number(msg.event_id);
    if (Number.isInteger(evId) && evId >= 0 && (allowReset || evId > lastEventId)) {
      lastEventId = evId;
    }
  }
  if (msg.cells_version !== undefined && msg.cells_version !== null) {
    const cv = Number(msg.cells_version);
    if (Number.isInteger(cv) && cv >= 0) {
      serverCellsVersion = cv;
      if (applyCellsVersion && (allowReset || cv > lastCellsVersion)) {
        lastCellsVersion = cv;
      }
      if (replayActive && typeof updateReplayNewBadge === 'function') updateReplayNewBadge();
    }
  }
  lastSyncAt = Date.now();
}

function cellKey(px, pz) {
  return (px << 10) | pz;
}

function appendFlatCells(flat) {
  if (!Array.isArray(flat) || flat.length < 2) return;
  for (let i = 0; i + 1 < flat.length; i += 2) {
    const px = Number(flat[i]);
    const pz = Number(flat[i + 1]);
    if (!Number.isInteger(px) || !Number.isInteger(pz) || px < 0 || px >= MAP_IMG_W || pz < 0 || pz >= MAP_IMG_H) continue;
    const key = cellKey(px, pz);
    if (!builtCellKeys.has(key)) {
      builtCellKeys.add(key);
      builtCells.push([px, pz]);
    }
  }
}

function replaceBuiltCellsFromFlat(flat) {
  builtCells = [];
  builtCellKeys.clear();
  appendFlatCells(flat);
  builtCanvasDirty = true;
  renderedCellCount = 0;
}

function isBotOnline(m) {
  if (!m || m.status === 'offline' || !m.last_seen) return false;
  const ts = Date.parse(m.last_seen);
  return !Number.isNaN(ts) && (Date.now() - ts) < BOT_ONLINE_MS;
}

function getTele(m) {
  const t = m?.telemetry || {};
  return {
    bpm: Number(t.bpm ?? t.speedBpm ?? 0) || 0,
    session_placed: t.session_placed,
    obs: t.obs,
    cry: t.cry,
    shulkers: t.shulkers,
    fireworks: t.fireworks ?? t.fw,
    egaps: t.egaps ?? t.egap,
    totems: t.totems,
    echests: t.echests,
    hp: t.hp,
    food: t.food,
    ping: t.ping,
    elytra: t.elytra ?? t.elytraPct,
    state_text: t.state_text ?? t.refillState,
    target: t.target,
  };
}

let renderRafId = null;
let renderFlags = { all: false, live: false, tick: false, summary: false, waypoints: false, logs: false };

function scheduleRender(kind = 'live') {
  if (kind === 'all') renderFlags.all = true;
  else if (kind === 'live') renderFlags.live = true;
  else if (kind === 'tick') renderFlags.tick = true;
  else if (kind === 'summary') renderFlags.summary = true;
  else if (kind === 'waypoints') renderFlags.waypoints = true;
  else if (kind === 'logs') renderFlags.logs = true;
  else renderFlags.live = true;
  if (renderRafId) return;
  renderRafId = requestAnimationFrame(() => {
    renderRafId = null;
    const f = renderFlags;
    renderFlags = { all: false, live: false, tick: false, summary: false, waypoints: false, logs: false };
    if (f.all) {
      renderAll();
      return;
    }
    if (f.live) {
      renderLivePatch();
    } else if (f.tick) {
      renderTickPatch();
    } else if (f.summary) {
      renderSummary();
      if (activeTab === 'analytics') renderHistoryChart();
    }
    if (f.waypoints && !f.live) {
      renderWaypoints();
      if (activeTab === 'analytics') renderWaypointsList();
    }
    if (f.logs && activeTab === 'logs') {
      renderLogs();
    }
  });
}

function mergeSpeedHistory(incoming) {
  if (!Array.isArray(incoming) || incoming.length === 0) return;
  speedHistory = incoming.slice(-SPEED_HISTORY_MAX);
  speedHistoryRev++;
}

function pushSpeedSample(sample) {
  if (!sample || typeof sample !== 'object') return;
  const last = speedHistory[speedHistory.length - 1];
  if (last && last.ts === sample.ts) {
    speedHistory[speedHistory.length - 1] = sample;
  } else {
    speedHistory.push(sample);
    if (speedHistory.length > SPEED_HISTORY_MAX) speedHistory.shift();
  }
  speedHistoryRev++;
}

function applyLivePatch(msg) {
  if (msg.summary) {
    state.summary = msg.summary;
  }
  if (Array.isArray(msg.members) && msg.members.length > 0) {
    let detailTouched = false;
    const byName = new Map(state.members.map((m, idx) => [m.name, idx]));
    for (const incoming of msg.members) {
      const idx = byName.get(incoming.name);
      if (idx !== undefined) {
        state.members[idx] = incoming;
      } else {
        byName.set(incoming.name, state.members.length);
        state.members.push(incoming);
      }
      if (detailBotName && incoming.name === detailBotName) detailTouched = true;
      if (!document.hidden && followBotEnabled && focusedBotName === incoming.name && incoming.pos_x != null && incoming.pos_z != null && focusMapOnPos) {
        focusMapOnPos(incoming.pos_x, incoming.pos_z, Math.max(mapZoom, 2.2));
      }
    }
    if (detailTouched && detailBotName) refreshBotDetail(detailBotName, false);
  }
  if (Array.isArray(msg.regions) && msg.regions.length > 0) {
    const byId = new Map(state.regions.map((r, idx) => [r.id, idx]));
    for (const incoming of msg.regions) {
      const idx = byId.get(incoming.id);
      if (idx !== undefined) {
        state.regions[idx] = { ...state.regions[idx], ...incoming };
      }
    }
  }
  if (Array.isArray(msg.cells_flat) && msg.cells_flat.length > 0) {
    appendFlatCells(msg.cells_flat);
    pushHeatCells(msg.cells_flat);
  } else if (Array.isArray(msg.cells) && msg.cells.length > 0) {
    const flat = [];
    for (const pair of msg.cells) {
      if (Array.isArray(pair) && pair.length >= 2) flat.push(pair[0], pair[1]);
    }
    appendFlatCells(flat);
    pushHeatCells(flat);
  }
  if (Array.isArray(msg.strangers)) {
    state.strangers = msg.strangers;
  }
  if (Array.isArray(msg.logs_delta) && msg.logs_delta.length > 0) {
    const existingIds = new Set(state.logs.map((l) => l && l.id));
    const added = msg.logs_delta.filter((l) => l && !existingIds.has(l.id));
    if (added.length > 0) {
      state.logs = [...added, ...state.logs].slice(0, 200);
      if (activeTab === 'logs') scheduleRender('logs');
    }
  } else if (Array.isArray(msg.logs)) {
    state.logs = msg.logs;
    if (activeTab === 'logs') scheduleRender('logs');
  }
  if (Array.isArray(msg.blocks_flat) && msg.blocks_flat.length > 0) {
    applyLiveBlocksFlat(msg.blocks_flat, msg.tile_versions || null);
  } else if (msg.tile_versions && typeof msg.tile_versions === 'object') {
    applyLiveTileVersions(msg.tile_versions);
  }
  scheduleRender('live');
}

async function loadState(includeCells = true) {
  if (reloadInFlight) {
    reloadQueued = true;
    reloadQueuedIncludeCells = reloadQueuedIncludeCells || Boolean(includeCells);
    return;
  }
  reloadInFlight = true;
  try {
    if (includeCells) {
      const canDelta = hasBootstrappedCells && lastCellsVersion > 0 && builtCells.length > 0;
      const bootUrl = canDelta ? `/api/bootstrap?cells_since=${lastCellsVersion}` : '/api/bootstrap';
      const boot = await api(bootUrl, { timeoutMs: 22000 });
      const isDelta = boot.cells_mode === 'delta';
      let appliedCells = false;
      if (Array.isArray(boot.cells_flat)) {
        if (isDelta) {
          if (boot.cells_flat.length > 0) {
            appendFlatCells(boot.cells_flat);
            pushHeatCells(boot.cells_flat);
          }
        } else {
          replaceBuiltCellsFromFlat(boot.cells_flat);
        }
        appliedCells = true;
        delete boot.cells_flat;
      } else if (Array.isArray(boot.cells)) {
        const flat = [];
        for (const pair of boot.cells) {
          if (Array.isArray(pair) && pair.length >= 2) flat.push(pair[0], pair[1]);
        }
        if (isDelta) {
          if (flat.length > 0) {
            appendFlatCells(flat);
            pushHeatCells(flat);
          }
        } else {
          replaceBuiltCellsFromFlat(flat);
        }
        appliedCells = true;
        delete boot.cells;
      }
      if (appliedCells) hasBootstrappedCells = true;
      trackEventMeta(boot, !isDelta, appliedCells);
      mergeSpeedHistory(boot.speed_history);
      state = boot;
    } else {
      const next = await api('/api/state', { timeoutMs: 10000 });
      trackEventMeta(next, false, false);
      mergeSpeedHistory(next.speed_history);
      state = next;
    }
    bootstrapFailCount = 0;
    if (bootstrapRetryTimer) {
      clearTimeout(bootstrapRetryTimer);
      bootstrapRetryTimer = null;
    }
    if (!state.regions.some((r) => r.id === selectedId) && state.regions.length > 0) {
      selectedId = state.regions[0].id;
    }
    persistStateCache(includeCells);
    updateLiveBadge();
    scheduleRender('all');
  } catch (err) {
    if (includeCells && !bootstrapRetryTimer && !isOffline) {
      const base = Math.min(15000, 2000 * (2 ** Math.min(3, bootstrapFailCount++)));
      const delay = Math.round(base * (0.85 + Math.random() * 0.3));
      bootstrapRetryTimer = setTimeout(() => {
        bootstrapRetryTimer = null;
        if (!isOffline) loadState(true).catch(() => {});
      }, delay);
    }
    updateLiveBadge();
    throw err;
  } finally {
    reloadInFlight = false;
    if (reloadQueued) {
      const nextIncludeCells = reloadQueuedIncludeCells;
      reloadQueued = false;
      reloadQueuedIncludeCells = false;
      scheduleReload(200, nextIncludeCells);
    }
  }
}

function hydrateFromCache() {
  try {
    const raw = localStorage.getItem(STATE_CACHE_KEY);
    if (!raw) return;
    const cached = JSON.parse(raw);
    if (cached && Array.isArray(cached.regions) && cached.regions.length > 0) {
      state = {
        regions: cached.regions,
        members: Array.isArray(cached.members) ? cached.members : [],
        logs: Array.isArray(cached.logs) ? cached.logs : [],
        summary: cached.summary && typeof cached.summary === 'object' ? cached.summary : {},
        strangers: [],
        waypoints: Array.isArray(cached.waypoints) ? cached.waypoints : [],
        supplies: [],
      };
      mergeSpeedHistory(cached.speed_history);
      builtCanvasDirty = true;
      renderAll();
    }
  } catch {}
}

function scheduleReload(delayMs = 900, includeCells = false) {
  const wantCells = Boolean(includeCells);
  if (reloadTimer) {
    if (wantCells && !reloadTimerIncludeCells) {
      clearTimeout(reloadTimer);
      reloadTimer = null;
    } else {
      return;
    }
  }
  reloadTimerIncludeCells = wantCells;
  reloadTimer = setTimeout(() => {
    const runWithCells = reloadTimerIncludeCells;
    reloadTimer = null;
    reloadTimerIncludeCells = false;
    loadState(runWithCells).catch(() => {});
  }, delayMs);
}

function scheduleAnalyticsRender() {
  const now = performance.now();
  const elapsed = now - lastAnalyticsRenderAt;
  if (elapsed >= 1000) {
    if (analyticsThrottleTimer) {
      clearTimeout(analyticsThrottleTimer);
      analyticsThrottleTimer = null;
    }
    lastAnalyticsRenderAt = now;
    renderAnalytics();
    return;
  }
  if (!analyticsThrottleTimer) {
    analyticsThrottleTimer = setTimeout(() => {
      analyticsThrottleTimer = null;
      if (activeTab === 'analytics') {
        lastAnalyticsRenderAt = performance.now();
        renderAnalytics();
      }
    }, Math.max(80, 1000 - elapsed));
  }
}

function persistStateCache(force = false) {
  const now = Date.now();
  if (!force && lastStateCacheSaveAt > 0 && (now - lastStateCacheSaveAt) < 10000) return;
  lastStateCacheSaveAt = now;
  try {
    localStorage.setItem(STATE_CACHE_KEY, JSON.stringify({
      regions: state.regions,
      members: state.members,
      logs: state.logs,
      waypoints: state.waypoints,
      summary: state.summary,
      speed_history: speedHistory,
    }));
  } catch {}
}

function renderTickPatch() {
  renderSummary();
  renderAlerts();
  renderGrid();
  renderMarkers();
  renderInspector();
  if (activeTab === 'team') renderMembers();
}

function renderLivePatch() {
  renderSummary();
  renderAlerts();
  renderGrid();
  renderBuiltCanvas();
  renderTrailCanvas();
  renderMarkers();
  renderWaypoints();
  renderInspector();
  setTextIfChanged('cntMembers', String(state.members.length));
  if (activeTab === 'team') renderMembers();
  else if (activeTab === 'analytics') scheduleAnalyticsRender();
  else if (activeTab === 'regions') renderRegionsBreakdown();
}

function renderAll() {
  renderSummary();
  renderAlerts();
  renderGrid();
  renderBuiltCanvas();
  renderTrailCanvas();
  renderMarkers();
  renderWaypoints();
  renderInspector();
  setTextIfChanged('cntMembers', String(state.members.length));
  if (activeTab === 'team') renderMembers();
  else if (activeTab === 'analytics') renderAnalytics();
  else if (activeTab === 'regions') renderRegionsBreakdown();
  else if (activeTab === 'logs') renderLogs();
}

// ==================== HEAT PULSE, WAYPOINTS, MEASURE & ANALYTICS ====================

function pushHeatCells(flat) {
  if (replayActive || document.hidden) return;
  if (!Array.isArray(flat) || flat.length < 2) return;
  const now = performance.now();
  for (let i = 0; i + 1 < flat.length; i += 2) {
    const px = Number(flat[i]);
    const pz = Number(flat[i + 1]);
    if (px >= 0 && px < MAP_IMG_W && pz >= 0 && pz < MAP_IMG_H) {
      heatCells.push({ px, pz, born: now });
    }
  }
  if (heatCells.length > 1500) {
    heatCells.splice(0, heatCells.length - 1500);
  }
  if (!heatRafId) {
    heatRafId = requestAnimationFrame(renderHeatFrame);
  }
}

function renderHeatFrame(now) {
  heatRafId = null;
  if (replayActive) return;
  if (heatCells.length > 0 && lastHeatFrameMs > 0 && (now - lastHeatFrameMs) < 32) {
    heatRafId = requestAnimationFrame(renderHeatFrame);
    return;
  }
  lastHeatFrameMs = now;
  const canvas = el('heatCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const ttl = 4500;
  let writeIdx = 0;
  let lastStyle = '';
  for (let i = 0; i < heatCells.length; i++) {
    const h = heatCells[i];
    const age = now - h.born;
    if (age >= ttl) continue;
    heatCells[writeIdx++] = h;
    const t = 1 - age / ttl;
    const alpha = Math.min(0.95, t * 1.1);
    const isCyan = age < 1200;
    const bucket = Math.max(0, Math.min(10, Math.round((isCyan ? alpha : alpha * 0.85) * 10)));
    const style = isCyan ? HEAT_CYAN_STYLES[bucket] : HEAT_VIOLET_STYLES[bucket];
    if (style !== lastStyle) {
      ctx.fillStyle = style;
      lastStyle = style;
    }
    const sz = age < 800 ? 3 : 2;
    ctx.fillRect(h.px - (sz > 1 ? 1 : 0), h.pz - (sz > 1 ? 1 : 0), sz, sz);
  }
  heatCells.length = writeIdx;
  if (heatCells.length > 0) {
    heatRafId = requestAnimationFrame(renderHeatFrame);
  } else {
    lastHeatFrameMs = 0;
  }
}

const WP_KIND_LABEL = {
  stash: 'Stash',
  landing: 'Landing',
  echest: 'EChest',
  note: 'Ghi chú',
};

async function deleteWaypointWithConfirm(wp) {
  if (!wp) return;
  if (wpPendingDeleteId !== wp.id) {
    wpPendingDeleteId = wp.id;
    clearTimeout(wpPendingDeleteTimer);
    wpPendingDeleteTimer = setTimeout(() => {
      wpPendingDeleteId = null;
      lastWpListSig = '';
      if (activeTab === 'analytics') renderWaypointsList();
    }, 3500);
    lastWpListSig = '';
    if (activeTab === 'analytics') renderWaypointsList();
    showToast(`Nhấn lần nữa để gỡ ghim "${wp.name}"`);
    return;
  }
  wpPendingDeleteId = null;
  clearTimeout(wpPendingDeleteTimer);
  try {
    await api(`/api/waypoints/${wp.id}`, { method: 'DELETE' });
    state.waypoints = (state.waypoints || []).filter((x) => x.id !== wp.id);
    lastWaypointsSig = '';
    lastWpListSig = '';
    renderWaypoints();
    if (activeTab === 'analytics') renderWaypointsList();
    showToast(`Đã gỡ ghim ${wp.name}`);
  } catch (err) {
    showToast(`Lỗi gỡ ghim: ${err.message}`);
  }
}

function renderWaypoints() {
  const layer = el('waypointsLayer');
  if (!layer) return;
  const list = Array.isArray(state.waypoints) ? state.waypoints : [];
  let sig = '';
  for (let i = 0; i < list.length; i++) {
    const w = list[i];
    sig += `${w.id}:${w.name}:${w.kind}:${w.x}:${w.y}:${w.z}:${w.note || ''}|`;
  }
  if (sig === lastWaypointsSig) return;
  lastWaypointsSig = sig;
  layer.innerHTML = '';
  for (const wp of list) {
    const leftPct = ((wp.x - MAP_MIN_X) / MAP_W) * 100;
    const topPct = ((wp.z - MAP_MIN_Z) / MAP_H) * 100;
    if (leftPct < 0 || leftPct > 100 || topPct < 0 || topPct > 100) continue;
    const pin = document.createElement('button');
    pin.type = 'button';
    pin.className = `wp-marker kind-${wp.kind || 'note'}`;
    pin.style.left = `${leftPct}%`;
    pin.style.top = `${topPct}%`;
    pin.textContent = wp.name;
    pin.title = `[${WP_KIND_LABEL[wp.kind] || wp.kind}] ${wp.name} (${wp.x}, ${wp.y ?? 319}, ${wp.z})${wp.note ? ' — ' + wp.note : ''}\nNhấn để copy tọa độ • Chuột phải 2 lần để gỡ ghim`;
    pin.addEventListener('click', (ev) => {
      ev.stopPropagation();
      copyText(`${wp.x} ${wp.y ?? 319} ${wp.z}`, `Đã copy ${wp.name}: ${wp.x} ${wp.y ?? 319} ${wp.z}`);
    });
    pin.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      deleteWaypointWithConfirm(wp);
    });
    layer.appendChild(pin);
  }
}

function hasBotWarning(m) {
  if (!m) return false;
  const ts = m.last_seen ? Date.parse(m.last_seen) : NaN;
  const staleSec = Number.isNaN(ts) ? 9999 : Math.floor((Date.now() - ts) / 1000);
  if ((m.status !== 'offline' || m.stale_offline) && staleSec >= Math.floor(BOT_DELAYED_MS / 1000) && staleSec < 600) return true;
  if (!isBotOnline(m)) return false;
  const t = getTele(m);
  if (t.hp !== undefined && Number(t.hp) > 0 && Number(t.hp) <= 10) return true;
  if (t.totems !== undefined && Number(t.totems) === 0) return true;
  if (t.echests !== undefined && Number(t.echests) === 0) return true;
  if (t.elytra !== undefined && t.elytra >= 0 && t.elytra <= 20) return true;
  if (t.fireworks !== undefined && t.fireworks < 16) return true;
  if (t.egaps !== undefined && t.egaps <= 2) return true;
  if (t.ping !== undefined && Number(t.ping) >= 400) return true;
  return false;
}

function formatFinishClock(minutes) {
  if (!Number.isFinite(minutes) || minutes <= 0) return '-';
  const dt = new Date(Date.now() + minutes * 60000);
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  const mo = String(dt.getMonth() + 1).padStart(2, '0');
  return `${hh}:${mm} (${dd}/${mo})`;
}

function actionBadgeMeta(action) {
  const a = String(action || '').toUpperCase();
  if (a.startsWith('REGION_')) return { cls: 'act-region', label: 'KHU' };
  if (a.startsWith('WAYPOINT_')) return { cls: 'act-wp', label: 'GHIM' };
  if (a.startsWith('STRANGER_')) return { cls: 'act-stranger', label: 'LẠ' };
  if (a.startsWith('MEMBER_')) return { cls: 'act-bot', label: 'BOT' };
  if (a.startsWith('SUPPLY_')) return { cls: 'act-supply', label: 'KHO' };
  return { cls: '', label: a.slice(0, 6) || 'LOG' };
}

function renderWaypointsList() {
  const box = el('waypointsList');
  const cnt = el('cntWaypoints');
  const all = Array.isArray(state.waypoints) ? state.waypoints : [];
  const list = wpKindFilter === 'all' ? all : all.filter((w) => (w.kind || 'note') === wpKindFilter);
  if (cnt) cnt.textContent = String(all.length);
  if (!box) return;
  let sig = `${wpKindFilter}|${wpPendingDeleteId ?? ''}|`;
  for (let i = 0; i < list.length; i++) {
    const w = list[i];
    sig += `${w.id}:${w.name}:${w.kind}:${w.x}:${w.y}:${w.z}:${w.note || ''}|`;
  }
  if (sig === lastWpListSig) return;
  lastWpListSig = sig;
  if (list.length === 0) {
    box.innerHTML = `<div class="empty-state">${all.length === 0 ? 'Chưa có điểm ghim. Bấm nút <strong>Ghim</strong> (hoặc phím P) rồi nhấn trên bản đồ.' : 'Không có điểm ghim loại này.'}</div>`;
    return;
  }
  box.innerHTML = '';
  for (const wp of list) {
    const row = document.createElement('div');
    row.className = 'wp-row';
    const confirming = wpPendingDeleteId === wp.id;
    row.innerHTML = `
      <div class="wp-row-main">
        <div class="wp-row-title">
          <span class="wp-kind-dot kind-${esc(wp.kind || 'note')}"></span>
          <strong>${esc(wp.name)}</strong>
          <span class="item-sub">${esc(WP_KIND_LABEL[wp.kind] || wp.kind)}</span>
        </div>
        <div class="item-sub mono">X:${wp.x} Y:${wp.y ?? 319} Z:${wp.z} (Nether ${Math.round(wp.x / 8)}, ${Math.round(wp.z / 8)})${wp.note ? ` • ${esc(wp.note)}` : ''}</div>
      </div>
      <div class="bot-actions">
        <button type="button" class="btn-mini" data-copy-wp="${Number(wp.id)}">Copy</button>
        <button type="button" class="btn-mini" data-edit-wp="${Number(wp.id)}">Sửa</button>
        <button type="button" class="btn-danger${confirming ? ' confirming' : ''}" data-del-wp="${Number(wp.id)}">${confirming ? 'Xác nhận?' : 'Xóa'}</button>
      </div>
    `;
    row.addEventListener('click', (ev) => {
      if (ev.target.closest('button')) return;
      if (focusMapOnPos) focusMapOnPos(wp.x, wp.z, Math.max(mapZoom, 2.4));
    });
    row.querySelector('[data-copy-wp]')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      copyText(`${wp.x} ${wp.y ?? 319} ${wp.z}`, `Đã copy ${wp.name}: ${wp.x} ${wp.y ?? 319} ${wp.z}`);
    });
    row.querySelector('[data-edit-wp]')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      openWaypointModal(wp);
    });
    row.querySelector('[data-del-wp]')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      deleteWaypointWithConfirm(wp);
    });
    box.appendChild(row);
  }
}

function updateWpCoordPreview() {
  const x = Number(el('wpXInput')?.value ?? pendingPinCoord?.x ?? 0);
  const y = Number(el('wpYInput')?.value ?? pendingPinCoord?.y ?? 319);
  const z = Number(el('wpZInput')?.value ?? pendingPinCoord?.z ?? 0);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
  const rx = Math.round(x);
  const ry = Math.round(y);
  const rz = Math.round(z);
  pendingPinCoord = { x: rx, y: ry, z: rz };
  if (el('wpCoordPreview')) {
    el('wpCoordPreview').textContent = `X: ${rx}, Y: ${ry}, Z: ${rz} (Nether ${Math.round(rx / 8)}, ${Math.round(rz / 8)})`;
  }
}

['wpXInput', 'wpYInput', 'wpZInput'].forEach((id) => {
  el(id)?.addEventListener('input', updateWpCoordPreview);
});

function closeWaypointModal(restoreFocus = true) {
  const modal = el('waypointModal');
  if (!modal || modal.classList.contains('hidden')) return;
  modal.classList.add('hidden');
  pendingPinCoord = null;
  editingWaypointId = null;
  const toFocus = lastFocusedBeforeWpModal;
  lastFocusedBeforeWpModal = null;
  if (restoreFocus) restoreFocusSafe(toFocus);
}

function openWaypointModal(wp = null, coord = null) {
  const modal = el('waypointModal');
  if (!modal) return;
  el('exportMenu')?.classList.add('hidden');
  el('exportToggleBtn')?.setAttribute('aria-expanded', 'false');
  if (modal.classList.contains('hidden')) {
    lastFocusedBeforeWpModal = document.activeElement;
  }
  editingWaypointId = wp ? Number(wp.id) : null;
  const x = wp ? Number(wp.x) : Number(coord?.x ?? 0);
  const y = wp ? Number(wp.y ?? 319) : Number(coord?.y ?? 319);
  const z = wp ? Number(wp.z) : Number(coord?.z ?? 0);
  pendingPinCoord = { x, y, z };
  if (el('wpModalTitle')) el('wpModalTitle').textContent = wp ? `Sửa ghim: ${wp.name}` : 'Ghim tọa độ mới';
  if (el('wpSubmitBtn')) el('wpSubmitBtn').textContent = wp ? 'Cập nhật ghim' : 'Lưu điểm ghim';
  if (el('wpXInput')) el('wpXInput').value = String(x);
  if (el('wpYInput')) el('wpYInput').value = String(y);
  if (el('wpZInput')) el('wpZInput').value = String(z);
  updateWpCoordPreview();
  if (el('wpNameInput')) el('wpNameInput').value = wp ? (wp.name || '') : '';
  if (el('wpKindSelect')) el('wpKindSelect').value = wp ? (wp.kind || 'note') : 'note';
  if (el('wpNoteInput')) el('wpNoteInput').value = wp ? (wp.note || '') : '';
  const body = modal.querySelector('.wp-modal');
  if (body) body.scrollTop = 0;
  modal.classList.remove('hidden');
  el('wpNameInput')?.focus();
}

function renderMeasureOverlay() {
  const canvas = el('measureCanvas');
  const badge = el('measureBadge');
  if (!canvas || !badge) return;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  if (measurePoints.length === 0) {
    badge.classList.add('hidden');
    return;
  }

  const toCanvas = (p) => [((p.x - MAP_MIN_X) / MAP_W) * canvas.width, ((p.z - MAP_MIN_Z) / MAP_H) * canvas.height];
  const [x1, y1] = toCanvas(measurePoints[0]);
  ctx.fillStyle = '#22d3ee';
  ctx.beginPath();
  ctx.arc(x1, y1, 4, 0, Math.PI * 2);
  ctx.fill();

  if (measurePoints.length === 1) {
    badge.classList.remove('hidden');
    badge.textContent = `Điểm 1: (${measurePoints[0].x}, ${measurePoints[0].z}) — nhấn điểm thứ 2 để đo`;
    return;
  }

  const [x2, y2] = toCanvas(measurePoints[1]);
  ctx.save();
  ctx.setLineDash([6, 4]);
  ctx.strokeStyle = '#22d3ee';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.restore();

  ctx.fillStyle = '#f472b6';
  ctx.beginPath();
  ctx.arc(x2, y2, 4, 0, Math.PI * 2);
  ctx.fill();

  const dx = measurePoints[1].x - measurePoints[0].x;
  const dz = measurePoints[1].z - measurePoints[0].z;
  const dist = Math.round(Math.hypot(dx, dz));
  const netherDist = Math.round(dist / 8);
  const elytraSec = Math.max(1, Math.round(dist / 30));
  badge.classList.remove('hidden');
  badge.textContent = `Cách ${fmt(dist)} block (Nether ~${fmt(netherDist)}) • ΔX:${dx} ΔZ:${dz} • Elytra ~${elytraSec}s`;
}

async function fetchHistory(range = historyRange, force = false) {
  historyRange = range;
  const now = Date.now();
  if (!force && historySamplesRange === range && lastHistoryFetchAt > 0 && (now - lastHistoryFetchAt) < 15000) {
    if (activeTab === 'analytics') renderHistoryChart();
    return;
  }
  const seq = ++historyFetchSeq;
  try {
    const data = await api(`/api/history?range=${encodeURIComponent(range)}`);
    if (seq !== historyFetchSeq) return;
    lastHistoryFetchAt = Date.now();
    historySamples = Array.isArray(data.samples) ? data.samples : [];
    historySamplesRange = data.range || range;
    historyStats = data.stats || null;
    historyStatsRange = data.range || range;
    historyDataRev++;
    if (Array.isArray(data.speed_history) && data.speed_history.length > 0) {
      mergeSpeedHistory(data.speed_history);
    }
    if (activeTab === 'analytics') renderHistoryChart();
  } catch {}
}

function getActiveHistorySamples() {
  if (historyRange === '10m' && speedHistory.length > 0) return speedHistory;
  if (historySamplesRange === historyRange && historySamples.length > 0) return historySamples;
  return historyRange === '10m' ? speedHistory : [];
}

function renderHistoryChart() {
  const canvas = el('historyChart');
  const statsBox = el('historyStats');
  if (!canvas) return;
  const samples = getActiveHistorySamples();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (histCssW <= 0 || histCssH <= 0) {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w > 0 && h > 0) {
      histCssW = w;
      histCssH = h;
    }
  }
  const cssW = histCssW || 340;
  const cssH = histCssH || 112;
  if (cssW <= 0 || cssH <= 0) return;
  const tw = Math.round(cssW * dpr);
  const th = Math.round(cssH * dpr);
  const rev = historyRange === '10m' ? speedHistoryRev : historyDataRev;
  const canvasSig = `${historyRange}|${rev}|${tw}x${th}|${samples.length}|${hoveredHistoryIdx}`;
  if (canvasSig !== lastHistCanvasSig) {
    lastHistCanvasSig = canvasSig;
    if (canvas.width !== tw || canvas.height !== th) {
      canvas.width = tw;
      canvas.height = th;
      histCtx = null;
    }
    if (!histCtx || histCtx.canvas !== canvas) histCtx = canvas.getContext('2d');
    const ctx = histCtx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    // Grid lines
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = 1;
    for (let i = 1; i <= 3; i++) {
      const gy = (cssH - 18) * (i / 4) + 6;
      ctx.beginPath();
      ctx.moveTo(6, gy);
      ctx.lineTo(cssW - 6, gy);
      ctx.stroke();
    }

    if (samples.length === 0) {
      ctx.fillStyle = '#a39ead';
      ctx.font = '11px sans-serif';
      ctx.fillText('Đang thu thập dữ liệu tốc độ...', 12, cssH / 2);
    } else {
      let maxRaw = 0;
      const vals = new Array(samples.length);
      for (let i = 0; i < samples.length; i++) {
        const v = Number(samples[i].bpm || 0);
        vals[i] = v;
        if (v > maxRaw) maxRaw = v;
      }
      const maxVal = Math.max(20, Math.ceil(maxRaw * 1.12));
      const pts = vals.map((v, i) => [
        vals.length === 1 ? cssW / 2 : 8 + (i / (vals.length - 1)) * (cssW - 16),
        cssH - 18 - (v / maxVal) * (cssH - 28),
      ]);

      if (pts.length >= 2) {
        const grad = ctx.createLinearGradient(0, 6, 0, cssH - 18);
        grad.addColorStop(0, 'rgba(184, 92, 255, 0.36)');
        grad.addColorStop(1, 'rgba(184, 92, 255, 0.02)');
        ctx.beginPath();
        ctx.moveTo(pts[0][0], cssH - 18);
        for (const [x, y] of pts) ctx.lineTo(x, y);
        ctx.lineTo(pts[pts.length - 1][0], cssH - 18);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();

        ctx.beginPath();
        pts.forEach(([x, y], i) => {
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.strokeStyle = '#b85cff';
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      const last = pts[pts.length - 1];
      ctx.fillStyle = '#34d3bd';
      ctx.beginPath();
      ctx.arc(last[0], last[1], 3, 0, Math.PI * 2);
      ctx.fill();

      if (hoveredHistoryIdx >= 0 && hoveredHistoryIdx < pts.length) {
        const [hx, hy] = pts[hoveredHistoryIdx];
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(hx, 6);
        ctx.lineTo(hx, cssH - 18);
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(hx, hy, 3.5, 0, Math.PI * 2);
        ctx.fillStyle = '#fff';
        ctx.fill();
      }

      ctx.fillStyle = '#a39ead';
      ctx.font = '10px monospace';
      const startTxt = formatClock(samples[0].ts);
      const endTxt = formatClock(samples[samples.length - 1].ts);
      const endW = ctx.measureText(endTxt).width;
      const startW = ctx.measureText(startTxt).width;
      const endX = Math.max(8, cssW - endW - 8);
      if (startTxt && samples.length > 1 && endX > startW + 16) {
        ctx.fillText(startTxt, 8, cssH - 4);
      }
      if (endTxt) ctx.fillText(endTxt, endX, cssH - 4);
    }
  }

  if (statsBox) {
    let sum = 0;
    let peak = 0;
    for (const s of samples) {
      const b = Number(s.bpm || 0);
      sum += b;
      if (b > peak) peak = b;
    }
    const useServerStats = Boolean(historyStats && historyRange !== '10m' && historyStatsRange === historyRange);
    const avg = useServerStats ? historyStats.avgBpm : (samples.length ? Math.round(sum / samples.length) : 0);
    const pk = useServerStats ? historyStats.peakBpm : peak;
    const delta = useServerStats
      ? historyStats.deltaPlaced
      : (samples.length >= 2 ? Math.max(0, Number(samples[samples.length - 1].placed || 0) - Number(samples[0].placed || 0)) : 0);
    const rateForEta = useServerStats ? (historyStats.sustainedBpm || avg) : avg;
    const remLive = Number(state.summary?.remainingBlocks || 0);
    const etaMin = rateForEta > 0 && remLive > 0 ? (remLive / rateForEta) : null;
    const nextStatsHtml = `
      <div class="logi-item"><span>Trung bình (${historyRange})</span><strong>${fmt(avg)} b/p</strong></div>
      <div class="logi-item"><span>Đỉnh (${historyRange})</span><strong>${fmt(pk)} b/p</strong></div>
      <div class="logi-item"><span>Đã đặt trong mốc</span><strong>${fmt(delta)} block</strong></div>
      <div class="logi-item"><span>ETA ổn định</span><strong>${etaMin ? formatDurationMinutes(etaMin) : '-'}</strong></div>
    `;
    if (nextStatsHtml !== lastHistStatsHtml) {
      lastHistStatsHtml = nextStatsHtml;
      statsBox.innerHTML = nextStatsHtml;
    }
  }
}

function renderAnalytics() {
  renderHistoryChart();
  renderWaypointsList();
  const s = state.summary || {};

  const matBox = el('materialBreakdownBox');
  if (matBox) {
    const totalObs = Number(s.totalObs || 0);
    const totalCry = Number(s.totalCry || 0);
    const obsRem = s.obsRemaining !== undefined ? Number(s.obsRemaining) : totalObs;
    const cryRem = s.cryRemaining !== undefined ? Number(s.cryRemaining) : totalCry;
    const obsDone = s.obsPlaced !== undefined ? Number(s.obsPlaced) : Math.max(0, totalObs - obsRem);
    const cryDone = s.cryPlaced !== undefined ? Number(s.cryPlaced) : Math.max(0, totalCry - cryRem);
    const obsPct = s.obsPercent !== undefined ? Number(s.obsPercent) : (totalObs > 0 ? Number(((obsDone / totalObs) * 100).toFixed(1)) : 0);
    const cryPct = s.cryPercent !== undefined ? Number(s.cryPercent) : (totalCry > 0 ? Number(((cryDone / totalCry) * 100).toFixed(1)) : 0);
    const matHtml = `
      <div class="dual-mat-row">
        <div class="dual-mat-head"><span class="obs-text"><strong>Obsidian</strong></span><span class="mono">${fmt(obsDone)} / ${fmt(totalObs)} (${obsPct}%)</span></div>
        <div class="progress-track"><div class="progress-fill obs-fill" style="width:${Math.min(100, obsPct)}%"></div></div>
      </div>
      <div class="dual-mat-row">
        <div class="dual-mat-head"><span class="cry-text"><strong>Crying Obs</strong></span><span class="mono">${fmt(cryDone)} / ${fmt(totalCry)} (${cryPct}%)</span></div>
        <div class="progress-track"><div class="progress-fill cry-fill" style="width:${Math.min(100, cryPct)}%"></div></div>
      </div>
    `;
    if (matHtml !== lastMatBoxHtml) {
      lastMatBoxHtml = matHtml;
      matBox.innerHTML = matHtml;
    }
  }

  const readyBox = el('fleetReadinessBox');
  if (readyBox) {
    const online = state.members.filter(isBotOnline);
    const lowHp = online.filter((m) => { const hp = getTele(m).hp; return hp !== undefined && hp > 0 && hp <= 10; }).length;
    const noTotem = online.filter((m) => getTele(m).totems === 0).length;
    const noEchest = online.filter((m) => getTele(m).echests === 0).length;
    const lowEly = online.filter((m) => { const e = getTele(m).elytra; return e !== undefined && e >= 0 && e <= 20; }).length;
    const stalled = online.filter((m) => m.status === 'building' && getTele(m).bpm === 0).length;
    const avgPing = s.avgPing !== null && s.avgPing !== undefined ? `${s.avgPing}ms` : '-';
    const readySig = `${lowHp}|${noTotem}|${noEchest}|${lowEly}|${stalled}|${avgPing}`;
    if (readySig !== lastReadySig) {
      lastReadySig = readySig;
      const tiles = [
        { label: 'Máu thấp', val: lowHp, cls: lowHp > 0 ? 'bad' : '', filter: 'warn' },
        { label: 'Hết Totem', val: noTotem, cls: noTotem > 0 ? 'bad' : '', filter: 'warn' },
        { label: 'Hết EChest', val: noEchest, cls: noEchest > 0 ? 'bad' : '', filter: 'warn' },
        { label: 'Elytra ≤20%', val: lowEly, cls: lowEly > 0 ? 'warn' : '', filter: 'warn' },
        { label: 'Đứng yên', val: stalled, cls: stalled > 0 ? 'warn' : '', filter: 'building' },
        { label: 'Ping TB', val: avgPing, cls: (s.avgPing || 0) >= 250 ? 'warn' : '', filter: 'online' },
      ];
      readyBox.innerHTML = '';
      for (const tile of tiles) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `ready-tile${tile.cls ? ' ' + tile.cls : ''}`;
        btn.innerHTML = `<span>${esc(tile.label)}</span><strong>${esc(String(tile.val))}</strong>`;
        btn.addEventListener('click', () => {
          botStatusFilter = tile.filter;
          onlineOnlyFilter = botStatusFilter === 'online';
          const oBtn = el('onlineOnlyBtn');
          if (oBtn) {
            oBtn.classList.toggle('active', onlineOnlyFilter);
            oBtn.setAttribute('aria-pressed', String(onlineOnlyFilter));
          }
          syncFilterChipRow('#botStatusFilters', 'bstatus', botStatusFilter);
          activateTab('team');
          renderMembers();
        });
        btn.title = `Lọc đội bot theo: ${tile.label}`;
        readyBox.appendChild(btn);
      }
    }
  }

  const logi = el('logisticsBox');
  if (logi) {
    const obsBoxes = s.obsShulkersRemaining !== undefined ? Number(s.obsShulkersRemaining) : Math.ceil(Number(s.totalObs || 0) / 1728);
    const cryBoxes = s.cryShulkersRemaining !== undefined ? Number(s.cryShulkersRemaining) : Math.ceil(Number(s.totalCry || 0) / 1728);
    const totalBoxes = obsBoxes + cryBoxes;
    const doubleChests = Math.ceil(totalBoxes / 54);
    const trips18 = Math.ceil(totalBoxes / 18);
    const trips45 = Math.ceil(totalBoxes / 45);
    const fwEst = Math.ceil(trips45 * 8);
    const etaMin = historyStats?.sustainedEtaMinutes || s.etaMinutes || null;
    const finishText = etaMin ? formatFinishClock(etaMin) : 'Chưa đủ dữ liệu';
    const logiHtml = `
      <div class="logi-item"><span>Tổng Shulker còn</span><strong>${fmt(totalBoxes)} box</strong></div>
      <div class="logi-item"><span>Rương đôi (54 box)</span><strong>${fmt(doubleChests)} rương</strong></div>
      <div class="logi-item"><span>Chuyến Stash (18 box)</span><strong>${fmt(trips18)} lượt</strong></div>
      <div class="logi-item"><span>Chuyến + EChest (45)</span><strong>${fmt(trips45)} lượt</strong></div>
      <div class="logi-item"><span>Obs / Cry còn</span><strong><span class="obs-text">${fmt(obsBoxes)}</span> / <span class="cry-text">${fmt(cryBoxes)}</span></strong></div>
      <div class="logi-item"><span>Dự kiến hoàn thành</span><strong>${esc(finishText)}</strong></div>
      <div class="logi-item"><span>Pháo ước tính (Dur 3)</span><strong>~${fmt(fwEst)} cái</strong></div>
      <div class="logi-item"><span>Trung bình đội bot</span><strong>${s.avgElytra != null ? `Ely ${s.avgElytra}%` : 'Ely -'} • ${s.avgHp != null ? `HP ${s.avgHp}` : 'HP -'}</strong></div>
    `;
    if (logiHtml !== lastLogiHtml) {
      lastLogiHtml = logiHtml;
      logi.innerHTML = logiHtml;
    }
  }

  const bars = el('buildersBarList');
  if (bars) {
    const sorted = [...state.members].sort((a, b) => (b.total_built || 0) - (a.total_built || 0)).slice(0, 8);
    const barsSig = sorted.map((m) => `${m.name}:${m.total_built || 0}:${isBotOnline(m) ? 1 : 0}`).join('|');
    if (barsSig !== lastBarsSig) {
      lastBarsSig = barsSig;
      const maxBuilt = Math.max(1, ...sorted.map((m) => Number(m.total_built || 0)));
      const totalBuiltAll = Math.max(1, sorted.reduce((acc, m) => acc + Number(m.total_built || 0), 0));
      if (sorted.length === 0) {
        bars.innerHTML = '<div class="empty-state">Chưa có dữ liệu bot.</div>';
      } else {
        bars.innerHTML = '';
        for (const m of sorted) {
          const val = Number(m.total_built || 0);
          const pctW = Math.round((val / maxBuilt) * 100);
          const share = ((val / totalBuiltAll) * 100).toFixed(1);
          const row = document.createElement('div');
          row.className = 'bar-row';
          row.setAttribute('role', 'button');
          row.tabIndex = 0;
          row.setAttribute('aria-label', `Tìm bot ${m.name}, đóng góp ${fmt(val)} block (${share}%)`);
          row.innerHTML = `
            <div class="bar-row-head">
              <span><strong>${esc(m.name)}</strong> ${isBotOnline(m) ? '• live' : ''}</span>
              <span class="mono">${fmt(val)} (${share}%)</span>
            </div>
            <div class="progress-track"><div class="progress-fill" style="width:${pctW}%"></div></div>
          `;
          row.addEventListener('click', () => focusBotByName(m.name, 2.5));
          row.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault();
              focusBotByName(m.name, 2.5);
            }
          });
          bars.appendChild(row);
        }
      }
    }
  }

  const hm = el('miniHeatmap');
  if (hm) {
    const hmSig = state.regions.map((r) => `${r.id}:${r.status}:${r.placed_blocks}`).join('|');
    if (hmSig !== lastHmSig) {
      lastHmSig = hmSig;
      hm.innerHTML = '';
      for (const r of state.regions) {
        const pct = r.total_blocks > 0 ? Math.round((r.placed_blocks / r.total_blocks) * 100) : 0;
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'heat-cell';
        const alpha = r.status === 'done' ? 0.52 : Math.min(0.46, 0.08 + (pct / 100) * 0.38);
        cell.style.background = r.status === 'done'
          ? `rgba(34, 197, 94, ${alpha})`
          : `rgba(168, 85, 247, ${alpha})`;
        cell.textContent = `${r.id} ${pct}%`;
        cell.title = `${r.id}: ${fmt(r.placed_blocks)} / ${fmt(r.total_blocks)} (${pct}%)`;
        cell.addEventListener('click', () => {
          selectedId = r.id;
          savePrefs();
          renderGrid();
          renderInspector();
          if (focusMapOnPos) focusMapOnPos(r.center_x, r.center_z, 2.0);
        });
        hm.appendChild(cell);
      }
    }
  }
}

const reducedMotionMq = typeof window !== 'undefined' && window.matchMedia
  ? window.matchMedia('(prefers-reduced-motion: reduce)')
  : null;
const finePointerMq = typeof window !== 'undefined' && window.matchMedia
  ? window.matchMedia('(hover: hover) and (pointer: fine)')
  : null;
function prefersReducedMotion() {
  return Boolean(reducedMotionMq && reducedMotionMq.matches);
}
function hasFinePointer() {
  return Boolean(finePointerMq && finePointerMq.matches);
}

const lastKpiTexts = Object.create(null);
function setTextIfChanged(id, value) {
  if (lastKpiTexts[id] === value) return;
  const node = el(id);
  if (!node) return;
  lastKpiTexts[id] = value;
  node.textContent = value;
}

const KPI_EASE_OUT_EXPO = (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));
const kpiAnimState = Object.create(null);

function triggerKpiTick(node, st) {
  if (!node || prefersReducedMotion()) return;
  clearTimeout(st.tickTimer);
  node.classList.remove('kpi-tick');
  requestAnimationFrame(() => {
    node.classList.add('kpi-tick');
    st.tickTimer = setTimeout(() => {
      node.classList.remove('kpi-tick');
    }, 220);
  });
}

function animateNumber(id, target, formatFn, dur = 340, forceKey = null) {
  const node = el(id);
  if (!node) return;
  const numTarget = Number.isFinite(Number(target)) ? Number(target) : 0;
  let st = kpiAnimState[id];
  if (!st) {
    st = { current: numTarget, target: numTarget, rafId: 0, tickTimer: 0, hydrated: false, forceKey: null };
    kpiAnimState[id] = st;
  }
  const nextText = formatFn(numTarget);
  const keyChanged = forceKey !== null && st.forceKey !== forceKey;
  if (!st.hydrated || document.hidden || prefersReducedMotion()) {
    if (st.rafId) {
      cancelAnimationFrame(st.rafId);
      st.rafId = 0;
    }
    st.hydrated = true;
    st.current = numTarget;
    st.target = numTarget;
    st.forceKey = forceKey;
    if (lastKpiTexts[id] !== nextText) {
      lastKpiTexts[id] = nextText;
      node.textContent = nextText;
    }
    return;
  }
  if (st.target === numTarget && !keyChanged) return;
  const delta = numTarget - st.current;
  st.target = numTarget;
  st.forceKey = forceKey;
  if (st.rafId) {
    cancelAnimationFrame(st.rafId);
    st.rafId = 0;
  }
  if (Math.abs(delta) < 1e-6) {
    st.current = numTarget;
    if (lastKpiTexts[id] !== nextText) {
      lastKpiTexts[id] = nextText;
      node.textContent = nextText;
    }
    return;
  }
  const from = st.current;
  const t0 = performance.now();
  triggerKpiTick(node, st);
  const step = (now) => {
    const p = Math.min(1, (now - t0) / dur);
    const val = p >= 1 ? numTarget : from + delta * KPI_EASE_OUT_EXPO(p);
    st.current = val;
    const text = p >= 1 ? nextText : formatFn(val);
    if (lastKpiTexts[id] !== text) {
      lastKpiTexts[id] = text;
      node.textContent = text;
    }
    if (p < 1) {
      st.rafId = requestAnimationFrame(step);
    } else {
      st.rafId = 0;
    }
  };
  st.rafId = requestAnimationFrame(step);
}

let lastKpiBarWidth = '';
let lastKpiBarAria = '';

function renderSummary() {
  const s = state.summary || {};
  const placed = Number(s.placedBlocks || 0);
  const total = Number(s.totalBlocks || 0);
  const remaining = Math.max(0, total - placed);
  const pctRaw = s.percent ?? 0;
  const pctNum = Number(pctRaw) || 0;
  const pctStr = String(pctRaw);
  const pctDecimals = pctStr.includes('.') ? Math.min(2, pctStr.split('.')[1].length) : 0;
  const pctClamped = Math.min(100, Math.max(0, pctNum));
  animateNumber('kpiProgress', placed, (v) => `${fmt(Math.round(v))} / ${fmt(total)}`, 340, total);
  const widthStr = `${pctClamped}%`;
  const ariaStr = String(Math.round(pctClamped));
  if (widthStr !== lastKpiBarWidth || ariaStr !== lastKpiBarAria) {
    const kpiBar = el('kpiBar');
    if (kpiBar) {
      if (widthStr !== lastKpiBarWidth) {
        kpiBar.style.width = widthStr;
        lastKpiBarWidth = widthStr;
      }
      if (ariaStr !== lastKpiBarAria) {
        kpiBar.setAttribute('aria-valuenow', ariaStr);
        lastKpiBarAria = ariaStr;
      }
    }
  }
  animateNumber('kpiPercent', pctNum, (v) => `${v.toFixed(pctDecimals)}% hoàn thành`, 340, pctStr);

  const onlineBots = state.members.filter(isBotOnline);
  const totalBpm = onlineBots.reduce((acc, m) => acc + getTele(m).bpm, 0);
  const roundedBpm = Math.round(totalBpm);
  animateNumber('kpiSpeed', roundedBpm, (v) => `${fmt(Math.round(v))} b/phút`, 340);

  const nextTitle = onlineBots.length > 0
    ? `${s.percent || 0}% • ${onlineBots.length} bot | Eye Logo Command`
    : `${s.percent || 0}% | Eye Logo Command`;
  if (nextTitle !== lastDocTitle) {
    document.title = nextTitle;
    lastDocTitle = nextTitle;
  }

  let etaStr;
  if (onlineBots.length === 0) {
    etaStr = `${state.members.length} bot offline`;
  } else if (roundedBpm > 0 && remaining > 0) {
    etaStr = `${onlineBots.length} online • ETA ${formatDurationMinutes(remaining / roundedBpm)}`;
  } else if (roundedBpm === 0) {
    etaStr = `${onlineBots.length} online • Đang chờ đặt block`;
  } else {
    etaStr = `${onlineBots.length} online • ${fmt(roundedBpm * 60)} b/giờ`;
  }
  setTextIfChanged('kpiEta', etaStr);

  renderSpeedSparkline();

  if (lastDoneCount >= 0 && (s.doneRegions || 0) > lastDoneCount) {
    playBeep('done');
  }
  lastDoneCount = s.doneRegions || 0;

  setTextIfChanged('kpiRegions', `${s.doneRegions || 0} / ${s.totalRegions || 16}`);
  setTextIfChanged('kpiRegionsSub', `${s.activeRegions || 0} khu đang build / chờ duyệt`);

  const obsRem = s.obsRemaining !== undefined ? Number(s.obsRemaining) : Number(s.totalObs || 0);
  const obsBoxesRem = s.obsShulkersRemaining !== undefined ? Number(s.obsShulkersRemaining) : Number(s.obsShulkersTotal || 0);
  animateNumber('kpiObs', obsRem, (v) => fmt(Math.round(v)), 340);
  setTextIfChanged('kpiObsShulkers', `~${fmt(obsBoxesRem)} box (tổng ${fmt(s.obsShulkersTotal || Math.ceil(obsRem / 1728))})`);

  const cryRem = s.cryRemaining !== undefined ? Number(s.cryRemaining) : Number(s.totalCry || 0);
  const cryBoxesRem = s.cryShulkersRemaining !== undefined ? Number(s.cryShulkersRemaining) : Number(s.cryShulkersTotal || 0);
  animateNumber('kpiCry', cryRem, (v) => fmt(Math.round(v)), 340);
  setTextIfChanged('kpiCryShulkers', `~${fmt(cryBoxesRem)} box (tổng ${fmt(s.cryShulkersTotal || Math.ceil(cryRem / 1728))})`);
}

function renderSpeedSparkline() {
  const canvas = el('speedSparkline');
  if (!canvas) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (sparkCssW <= 0 || sparkCssH <= 0) {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w > 0 && h > 0) {
      sparkCssW = w;
      sparkCssH = h;
    }
  }
  const cssW = sparkCssW || 128;
  const cssH = sparkCssH || 28;
  if (cssW <= 0 || cssH <= 0) return;
  const targetW = Math.round(cssW * dpr);
  const targetH = Math.round(cssH * dpr);
  const sparkSig = `${speedHistoryRev}|${targetW}x${targetH}|${speedHistory.length}|${hoveredSparkIdx}`;
  if (sparkSig === lastSparkSig) return;
  lastSparkSig = sparkSig;
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
    sparkCtx = null;
  }
  if (!sparkCtx || sparkCtx.canvas !== canvas) sparkCtx = canvas.getContext('2d');
  const ctx = sparkCtx;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  // Subtle baseline
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(2, cssH - 3);
  ctx.lineTo(cssW - 2, cssH - 3);
  ctx.stroke();

  if (speedHistory.length === 0) return;
  let maxRaw = 0;
  const vals = new Array(speedHistory.length);
  for (let i = 0; i < speedHistory.length; i++) {
    const v = Number(speedHistory[i].bpm || 0);
    vals[i] = v;
    if (v > maxRaw) maxRaw = v;
  }
  const maxVal = Math.max(20, Math.ceil(maxRaw * 1.12));
  const pts = vals.map((v, i) => {
    const x = vals.length === 1 ? cssW / 2 : 2 + (i / (vals.length - 1)) * (cssW - 4);
    const y = cssH - 4 - (v / maxVal) * (cssH - 8);
    return [x, y];
  });

  if (pts.length >= 2) {
    const grad = ctx.createLinearGradient(0, 0, 0, cssH);
    grad.addColorStop(0, 'rgba(52, 211, 189, 0.34)');
    grad.addColorStop(1, 'rgba(52, 211, 189, 0.02)');
    ctx.beginPath();
    ctx.moveTo(pts[0][0], cssH - 3);
    for (const [x, y] of pts) ctx.lineTo(x, y);
    ctx.lineTo(pts[pts.length - 1][0], cssH - 3);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    pts.forEach(([x, y], i) => {
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = '#34d3bd';
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }

  const last = pts[pts.length - 1];
  ctx.beginPath();
  ctx.arc(last[0], last[1], 2.2, 0, Math.PI * 2);
  ctx.fillStyle = '#5eead4';
  ctx.fill();

  if (hoveredSparkIdx >= 0 && hoveredSparkIdx < pts.length) {
    const [hx, hy] = pts[hoveredSparkIdx];
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(hx, 2);
    ctx.lineTo(hx, cssH - 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(hx, hy, 3, 0, Math.PI * 2);
    ctx.fillStyle = '#fff';
    ctx.fill();
  }
}

function focusBotByName(name, zoomLevel = 2.6) {
  const m = state.members.find((x) => x.name === name);
  if (!m) return;
  focusedBotName = m.name;
  if (m.current_region) selectedId = m.current_region;
  savePrefs();
  renderGrid();
  renderMarkers();
  renderInspector();
  syncFollowButton();
  if (activeTab === 'team') renderMembers();
  else if (activeTab === 'regions') renderRegionsBreakdown();
  if (focusMapOnPos && m.pos_x != null && m.pos_z != null) {
    focusMapOnPos(m.pos_x, m.pos_z, Math.max(mapZoom, zoomLevel));
  }
}

function renderAlerts() {
  const strip = el('alertStrip');
  if (!strip) return;
  const alerts = [];
  const activeStrangers = Array.isArray(state.strangers) ? state.strangers : [];
  for (const s of activeStrangers) {
    const sts = s.last_seen ? Date.parse(s.last_seen) : NaN;
    if (!Number.isNaN(sts) && Date.now() - sts > 50000) continue;
    alerts.push({
      bot: s.spotted_by || '',
      strangerName: s.name,
      x: s.x,
      z: s.z,
      critical: true,
      sigKey: `stranger:${String(s.name || '').toLowerCase()}`,
      label: `Player lạ: ${s.name} (${s.region_id || `${s.x},${s.z}`} • gần ${s.spotted_by || '?'})`,
    });
  }
  for (const m of state.members) {
    const t = getTele(m);
    const ts = m.last_seen ? Date.parse(m.last_seen) : NaN;
    const staleSec = Number.isNaN(ts) ? 9999 : Math.floor((Date.now() - ts) / 1000);
    if ((m.status !== 'offline' || m.stale_offline) && staleSec >= 25 && staleSec < 600) {
      alerts.push({
        bot: m.name,
        critical: true,
        sigKey: `${m.name}:signal_lost:${m.current_region || '?'}`,
        label: `${m.name}: mất tín hiệu ${staleSec}s (${m.current_region || '?'})`,
      });
    }
    if (!isBotOnline(m)) continue;
    if (t.hp !== undefined && Number(t.hp) > 0 && Number(t.hp) <= 10) {
      alerts.push({ bot: m.name, critical: true, sigKey: `${m.name}:hp`, label: `${m.name}: máu thấp (${t.hp}/20)` });
    }
    if (t.totems !== undefined && Number(t.totems) === 0) {
      alerts.push({ bot: m.name, critical: true, sigKey: `${m.name}:totem`, label: `${m.name}: hết Totem` });
    }
    if (t.echests !== undefined && Number(t.echests) === 0) {
      alerts.push({ bot: m.name, critical: true, sigKey: `${m.name}:echest`, label: `${m.name}: hết EChest` });
    }
    if (t.elytra !== undefined && t.elytra >= 0 && t.elytra <= 20) {
      alerts.push({ bot: m.name, critical: t.elytra <= 10, sigKey: `${m.name}:elytra:${t.elytra <= 10 ? 'crit' : 'warn'}`, label: `${m.name}: Elytra ${t.elytra}%` });
    }
    if (t.fireworks !== undefined && t.fireworks < 16) {
      alerts.push({ bot: m.name, critical: false, sigKey: `${m.name}:fireworks`, label: `${m.name}: thiếu pháo (${t.fireworks})` });
    }
    if (t.egaps !== undefined && t.egaps <= 2) {
      alerts.push({ bot: m.name, critical: false, sigKey: `${m.name}:egaps`, label: `${m.name}: ít Egap (${t.egaps})` });
    }
    if (t.ping !== undefined && Number(t.ping) >= 400) {
      alerts.push({ bot: m.name, critical: false, sigKey: `${m.name}:ping`, label: `${m.name}: ping cao (${t.ping}ms)` });
    }
  }

  const sig = alerts.map((a) => a.sigKey).join('|');
  if (alerts.length === 0) {
    if (lastAlertStripHidden !== true) {
      strip.classList.add('hidden');
      lastAlertStripHidden = true;
      stageRectDirty = true;
    }
    if (strip.innerHTML) strip.innerHTML = '';
    lastAlertSig = '';
    alertsInitialized = true;
    return;
  }

  if (lastAlertStripHidden !== false) {
    strip.classList.remove('hidden');
    lastAlertStripHidden = false;
    stageRectDirty = true;
  }
  const shown = alerts.slice(0, 8);
  if (sig !== lastAlertSig) {
    strip.innerHTML = '';
    for (const a of shown) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `alert-pill${a.critical ? ' critical' : ''}`;
      btn.dataset.alertKey = a.sigKey;
      btn.textContent = a.label;
      btn.title = a.strangerName ? `Nhấn để tới vị trí player lạ ${a.strangerName}` : `Nhấn để tìm ${a.bot} trên bản đồ`;
      btn.addEventListener('click', () => {
        if (a.strangerName && a.x != null && a.z != null && focusMapOnPos) {
          focusMapOnPos(a.x, a.z, Math.max(mapZoom, 2.6));
        } else {
          focusBotByName(a.bot, 2.8);
        }
      });
      strip.appendChild(btn);
    }
    if (alerts.length > shown.length) {
      const more = document.createElement('span');
      more.className = 'item-sub';
      more.textContent = `+${alerts.length - shown.length} cảnh báo khác`;
      strip.appendChild(more);
    }
    if (alertsInitialized) playBeep('warn');
    lastAlertSig = sig;
  } else {
    const pills = strip.querySelectorAll('.alert-pill');
    for (let i = 0; i < shown.length && i < pills.length; i++) {
      if (pills[i].textContent !== shown[i].label) {
        pills[i].textContent = shown[i].label;
      }
    }
  }
  alertsInitialized = true;
}

function playBeep(kind = 'warn') {
  if (!soundEnabled) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!sharedAudioCtx) sharedAudioCtx = new AudioCtx();
    if (sharedAudioCtx.state === 'suspended') sharedAudioCtx.resume().catch(() => {});
    const ctx = sharedAudioCtx;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = kind === 'done' ? 'triangle' : 'sine';
    osc.frequency.value = kind === 'done' ? 784 : 440;
    gain.gain.setValueAtTime(0.055, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.22);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.23);
  } catch {}
}

function computeClientTeamSectors() {
  const nowMs = Date.now();
  let sig = `${state.regions.length}`;
  const groups = new Map();
  for (let i = 0; i < state.members.length; i++) {
    const m = state.members[i];
    if (!m || !m.name || !m.current_region || m.status === 'offline' || !m.last_seen) continue;
    const ts = Date.parse(m.last_seen);
    if (Number.isNaN(ts) || (nowMs - ts) >= BOT_ONLINE_MS) continue;
    sig += `|${m.name}:${m.current_region}`;
    let list = groups.get(m.current_region);
    if (!list) {
      list = [];
      groups.set(m.current_region, list);
    }
    list.push(m);
  }
  if (teamSectorsCacheVal && sig === teamSectorsCacheSig) {
    return teamSectorsCacheVal;
  }
  const byBot = new Map();
  const regions = [];
  for (const [regionId, list] of groups.entries()) {
    if (list.length < 2) continue;
    const reg = state.regions.find((x) => x.id === regionId);
    if (!reg || !Number.isFinite(reg.min_x) || !Number.isFinite(reg.max_x) || !Number.isFinite(reg.min_z) || !Number.isFinite(reg.max_z)) continue;
    const unique = new Map();
    for (const m of list) unique.set(m.name.toLowerCase(), m);
    if (unique.size < 2) continue;
    const sortedKeys = Array.from(unique.keys()).sort((a, b) => a.localeCompare(b));
    const count = sortedKeys.length;
    const totalW = Math.max(1, reg.max_x - reg.min_x + 1);
    const slices = [];
    for (let idx = 0; idx < count; idx++) {
      const m = unique.get(sortedKeys[idx]);
      const sMinX = reg.min_x + Math.floor((totalW * idx) / count);
      const sMaxX = idx === count - 1 ? reg.max_x : reg.min_x + Math.floor((totalW * (idx + 1)) / count) - 1;
      const sector = { region: regionId, slot: idx + 1, count, min_x: sMinX, max_x: sMaxX, min_z: reg.min_z, max_z: reg.max_z };
      byBot.set(m.name, sector);
      slices.push(sector);
    }
    regions.push({ reg, slices });
  }
  teamSectorsCacheSig = sig;
  teamSectorsCacheVal = { byBot, regions };
  return teamSectorsCacheVal;
}

let trailAnimRafId = 0;
let trailAnimLastFrame = 0;
let trailDashOffset = 0;
let trailHasActiveTarget = false;

function stopTrailAnimLoop() {
  if (trailAnimRafId) {
    cancelAnimationFrame(trailAnimRafId);
    trailAnimRafId = 0;
  }
}

function tickTrailAnim(now) {
  trailAnimRafId = 0;
  if (!trailHasActiveTarget || trailHidden || document.hidden || prefersReducedMotion()) {
    return;
  }
  if (now - trailAnimLastFrame >= 90) {
    trailAnimLastFrame = now;
    trailDashOffset = (trailDashOffset - 1.2) % 18;
    renderTrailCanvas(true);
  }
  if (trailHasActiveTarget && !trailHidden && !document.hidden && !prefersReducedMotion()) {
    trailAnimRafId = requestAnimationFrame(tickTrailAnim);
  }
}

function syncTrailAnimLoop() {
  if (trailHasActiveTarget && !trailHidden && !document.hidden && !prefersReducedMotion()) {
    if (!trailAnimRafId) {
      trailAnimLastFrame = performance.now();
      trailAnimRafId = requestAnimationFrame(tickTrailAnim);
    }
  } else {
    stopTrailAnimLoop();
  }
}

function renderTrailCanvas(forceRedraw = false) {
  const canvas = el('trailCanvas');
  if (!canvas || trailHidden) {
    stopTrailAnimLoop();
    return;
  }
  const w = canvas.width;
  const h = canvas.height;
  const nowMs = Date.now();
  const teamSectors = computeClientTeamSectors();
  let trailSig = '';
  for (let i = 0; i < teamSectors.regions.length; i++) {
    const item = teamSectors.regions[i];
    trailSig += `S:${item.reg.id}:${item.slices.length}|`;
  }
  const liveNames = new Set();
  const drawItems = [];
  for (let i = 0; i < state.members.length; i++) {
    const m = state.members[i];
    liveNames.add(m.name);
    if (m.pos_x == null || m.pos_z == null) continue;
    const ts = m.last_seen ? Date.parse(m.last_seen) : NaN;
    const online = m.status !== 'offline' && !Number.isNaN(ts) && (nowMs - ts) < BOT_ONLINE_MS;
    const tele = getTele(m);
    const target = online && tele.target ? tele.target : '';
    trailSig += `${m.name}:${online ? 1 : 0}:${m.current_region || ''}:${m.pos_x},${m.pos_z}:${target}|`;
    drawItems.push({ m, online, target });
  }
  for (const name of botTrails.keys()) {
    if (!liveNames.has(name)) {
      botTrails.delete(name);
      trailSig += `D:${name}|`;
    }
  }
  if (!forceRedraw && trailSig === lastTrailSig) {
    syncTrailAnimLoop();
    return;
  }
  lastTrailSig = trailSig;

  if (!trailCtx || trailCtx.canvas !== canvas) trailCtx = canvas.getContext('2d');
  const ctx = trailCtx;
  ctx.clearRect(0, 0, w, h);

  if (teamSectors.regions.length > 0) {
    ctx.setLineDash([5, 4]);
    ctx.lineDashOffset = 0;
    ctx.strokeStyle = 'rgba(167, 139, 250, 0.55)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let r = 0; r < teamSectors.regions.length; r++) {
      const { reg, slices } = teamSectors.regions[r];
      const rz0 = ((reg.min_z - MAP_MIN_Z) / MAP_H) * h;
      const rz1 = ((reg.max_z - MAP_MIN_Z) / MAP_H) * h;
      for (let i = 1; i < slices.length; i++) {
        const sx = ((slices[i].min_x - MAP_MIN_X) / MAP_W) * w;
        ctx.moveTo(sx, rz0);
        ctx.lineTo(sx, rz1);
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  let hasActiveTarget = false;
  const reduced = prefersReducedMotion();
  ctx.lineCap = 'round';
  for (let d = 0; d < drawItems.length; d++) {
    const { m, online, target } = drawItems[d];
    const px = ((m.pos_x - MAP_MIN_X) / MAP_W) * w;
    const pz = ((m.pos_z - MAP_MIN_Z) / MAP_H) * h;
    let pts = botTrails.get(m.name);
    if (!pts) {
      pts = [];
      botTrails.set(m.name, pts);
    }
    const last = pts[pts.length - 1];
    if (!last || Math.hypot(last[0] - px, last[1] - pz) >= 1.5) {
      pts.push([px, pz]);
      if (pts.length > 28) pts.shift();
    }
    if (pts.length >= 2) {
      const segCount = pts.length - 1;
      for (let i = 1; i < pts.length; i++) {
        // Break line on teleports / long cross-map jumps (> 80px ≈ 640 blocks)
        if (Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]) > 80) continue;
        const frac = segCount > 1 ? (i / segCount) : 1;
        ctx.beginPath();
        ctx.moveTo(pts[i - 1][0], pts[i - 1][1]);
        ctx.lineTo(pts[i][0], pts[i][1]);
        if (online) {
          ctx.strokeStyle = `rgba(34, 211, 238, ${(0.08 + 0.70 * frac).toFixed(3)})`;
          ctx.lineWidth = 0.8 + 1.2 * frac;
        } else {
          ctx.strokeStyle = `rgba(148, 163, 184, ${(0.04 + 0.24 * frac).toFixed(3)})`;
          ctx.lineWidth = 0.7 + 0.7 * frac;
        }
        ctx.stroke();
      }
    }
    if (online && pts.length >= 1) {
      const head = pts[pts.length - 1];
      ctx.beginPath();
      ctx.arc(head[0], head[1], 2.2, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(103, 232, 249, 0.95)';
      ctx.fill();
    }
    if (target) {
      const parts = String(target).split(',').map(Number);
      if (parts.length >= 3 && Number.isFinite(parts[0]) && Number.isFinite(parts[2])) {
        const tx = ((parts[0] - MAP_MIN_X) / MAP_W) * w;
        const tz = ((parts[2] - MAP_MIN_Z) / MAP_H) * h;
        if (Math.hypot(tx - px, tz - pz) > 1.2) {
          hasActiveTarget = true;
          ctx.setLineDash([5, 4]);
          ctx.lineDashOffset = reduced ? 0 : trailDashOffset;
          ctx.beginPath();
          ctx.moveTo(px, pz);
          ctx.lineTo(tx, tz);
          ctx.strokeStyle = 'rgba(250, 204, 21, 0.85)';
          ctx.lineWidth = 1.4;
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.lineDashOffset = 0;
          ctx.beginPath();
          ctx.arc(tx, tz, 4.2, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(250, 204, 21, 0.48)';
          ctx.lineWidth = 1.0;
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(tx, tz, 2.2, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(250, 204, 21, 0.95)';
          ctx.fill();
        }
      }
    }
  }
  trailHasActiveTarget = hasActiveTarget;
  syncTrailAnimLoop();
}

let maskCanvas = null;
let brightImgCanvas = null;
let builtDrawnBitmap = null;
let builtCanvasDirty = true;
let renderedCellCount = 0;
let lastDoneSig = '';

function ensureBrightImg(img, w, h) {
  if (brightImgCanvas) return brightImgCanvas;
  brightImgCanvas = document.createElement('canvas');
  brightImgCanvas.width = w;
  brightImgCanvas.height = h;
  const bctx = brightImgCanvas.getContext('2d');
  bctx.drawImage(img, 0, 0, w, h);
  try {
    // Lift dark built Obsidian pixels (rgb ~38,28,60) into crisp indigo and Crying Obsidian into neon violet
    // so completed Obsidian areas NEVER look like dark unbuilt holes on the map!
    const imgData = bctx.getImageData(0, 0, w, h);
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
      const a = d[i + 3];
      if (a < 16) continue;
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];
      if (r >= 135) {
        // Crying Obsidian -> bright glowing magenta-violet
        d[i] = Math.min(255, Math.round(r * 1.28));
        d[i + 1] = Math.min(255, Math.round(g * 1.45 + 16));
        d[i + 2] = 255;
      } else if (r >= 85) {
        // Mixed Obs + Cry highlight -> vivid orchid
        d[i] = Math.min(255, Math.round(r * 1.32 + 12));
        d[i + 1] = Math.min(255, Math.round(g * 1.35 + 18));
        d[i + 2] = Math.min(255, Math.round(b * 1.25 + 24));
      } else {
        // Obsidian -> crisp visible indigo-blue (clearly distinct from unbuilt dark background!)
        d[i] = 98;
        d[i + 1] = 114;
        d[i + 2] = 232;
      }
      // Preserve source anti-aliased alpha so downscaled curves stay sharp without halo bloat.
    }
    bctx.putImageData(imgData, 0, 0);
  } catch {
    bctx.clearRect(0, 0, w, h);
    try { bctx.filter = 'brightness(1.55) saturate(1.4)'; } catch {}
    bctx.drawImage(img, 0, 0, w, h);
  }
  return brightImgCanvas;
}

function tryFillPinholeAt(px, pz, w, h, mctx, ctx, bright) {
  if (px <= 0 || px >= w - 1 || pz <= 0 || pz >= h - 1) return;
  const bi = pz * w + px;
  if (builtDrawnBitmap[bi] !== 0) return;
  // Visually heal isolated 1x1 dropped-heartbeat pinholes ONLY when all 4 cardinal neighbors are real (=== 1),
  // so healed pixels (=== 2) never cascade into unbuilt edges or 2x2+ gaps.
  if (builtDrawnBitmap[bi - 1] === 1
      && builtDrawnBitmap[bi + 1] === 1
      && builtDrawnBitmap[bi - w] === 1
      && builtDrawnBitmap[bi + w] === 1) {
    builtDrawnBitmap[bi] = 2;
    mctx.fillRect(px, pz, 1, 1);
    if (ctx && bright) {
      ctx.drawImage(bright, px, pz, 1, 1, px, pz, 1, 1);
    }
  }
}

function fillNeighborsIfPinhole(px, pz, w, h, mctx, ctx, bright) {
  tryFillPinholeAt(px - 1, pz, w, h, mctx, ctx, bright);
  tryFillPinholeAt(px + 1, pz, w, h, mctx, ctx, bright);
  tryFillPinholeAt(px, pz - 1, w, h, mctx, ctx, bright);
  tryFillPinholeAt(px, pz + 1, w, h, mctx, ctx, bright);
}

function renderBuiltCanvas() {
  if (replayActive) return;
  const canvas = el('builtCanvas');
  const img = el('mapBgImg');
  if (!canvas || !img || !img.complete || img.naturalWidth === 0) return;

  const w = canvas.width;
  const h = canvas.height;
  const doneSig = state.regions.filter((r) => r.status === 'done').map((r) => r.id).join(',');
  if (doneSig !== lastDoneSig) {
    builtCanvasDirty = true;
    lastDoneSig = doneSig;
  }

  if (!builtCanvasDirty && renderedCellCount === builtCells.length) return;

  if (!maskCanvas) {
    maskCanvas = document.createElement('canvas');
    maskCanvas.width = w;
    maskCanvas.height = h;
    builtCanvasDirty = true;
  }
  if (!builtDrawnBitmap || builtDrawnBitmap.length !== w * h) {
    builtDrawnBitmap = new Uint8Array(w * h);
    builtCanvasDirty = true;
  }

  const mctx = maskCanvas.getContext('2d');
  const bright = ensureBrightImg(img, w, h);
  const ctx = canvas.getContext('2d');
  mctx.fillStyle = '#ffffff';

  const deltaCount = builtCells.length - renderedCellCount;
  const canIncremental = !builtCanvasDirty && renderedCellCount > 0 && deltaCount > 0 && deltaCount <= 256;

  if (canIncremental) {
    for (let i = renderedCellCount; i < builtCells.length; i++) {
      const c = builtCells[i];
      const px = c[0];
      const pz = c[1];
      if (px < 0 || px >= w || pz < 0 || pz >= h) continue;
      const bi = pz * w + px;
      const prev = builtDrawnBitmap[bi];
      if (prev === 1) continue;
      builtDrawnBitmap[bi] = 1;
      if (prev === 0) {
        mctx.fillRect(px, pz, 1, 1);
        ctx.drawImage(bright, px, pz, 1, 1, px, pz, 1, 1);
      }
      fillNeighborsIfPinhole(px, pz, w, h, mctx, ctx, bright);
    }
    renderedCellCount = builtCells.length;
    return;
  }

  if (builtCanvasDirty) {
    builtDrawnBitmap.fill(0);
    mctx.clearRect(0, 0, w, h);
    for (const r of state.regions) {
      if (r.status === 'done') {
        const x0 = Math.max(0, Math.floor(((r.min_x - MAP_MIN_X) / MAP_W) * w));
        const z0 = Math.max(0, Math.floor(((r.min_z - MAP_MIN_Z) / MAP_H) * h));
        const x1 = Math.min(w, x0 + Math.ceil((r.width / MAP_W) * w));
        const z1 = Math.min(h, z0 + Math.ceil((r.height / MAP_H) * h));
        mctx.fillRect(x0, z0, x1 - x0, z1 - z0);
        for (let zz = z0; zz < z1; zz++) {
          const rowOff = zz * w;
          builtDrawnBitmap.fill(1, rowOff + x0, rowOff + x1);
        }
      }
    }
    for (let i = 0; i < builtCells.length; i++) {
      const c = builtCells[i];
      const px = c[0];
      const pz = c[1];
      if (px < 0 || px >= w || pz < 0 || pz >= h) continue;
      const bi = pz * w + px;
      if (builtDrawnBitmap[bi] === 1) continue;
      builtDrawnBitmap[bi] = 1;
      mctx.fillRect(px, pz, 1, 1);
    }
    for (let pz = 1; pz < h - 1; pz++) {
      const rowOff = pz * w;
      for (let px = 1; px < w - 1; px++) {
        const bi = rowOff + px;
        if (builtDrawnBitmap[bi] !== 0) continue;
        if (builtDrawnBitmap[bi - 1] === 1
            && builtDrawnBitmap[bi + 1] === 1
            && builtDrawnBitmap[bi - w] === 1
            && builtDrawnBitmap[bi + w] === 1) {
          builtDrawnBitmap[bi] = 2;
          mctx.fillRect(px, pz, 1, 1);
        }
      }
    }
    builtCanvasDirty = false;
  } else {
    for (let i = renderedCellCount; i < builtCells.length; i++) {
      const c = builtCells[i];
      const px = c[0];
      const pz = c[1];
      if (px < 0 || px >= w || pz < 0 || pz >= h) continue;
      const bi = pz * w + px;
      if (builtDrawnBitmap[bi] === 1) continue;
      builtDrawnBitmap[bi] = 1;
      mctx.fillRect(px, pz, 1, 1);
      fillNeighborsIfPinhole(px, pz, w, h, mctx, null, null);
    }
  }
  renderedCellCount = builtCells.length;

  ctx.clearRect(0, 0, w, h);
  ctx.save();
  ctx.drawImage(maskCanvas, 0, 0);
  ctx.globalCompositeOperation = 'source-in';
  ctx.drawImage(bright, 0, 0);
  ctx.restore();
}

function renderGrid() {
  const container = el('gridOverlay');
  if (!container) return;
  const nowMs = Date.now();
  const activeIds = new Set();
  const botsByRegion = new Map();
  for (let i = 0; i < state.members.length; i++) {
    const m = state.members[i];
    if (!m.current_region || m.status === 'offline' || !m.last_seen) continue;
    const ts = Date.parse(m.last_seen);
    if (Number.isNaN(ts) || (nowMs - ts) >= BOT_ONLINE_MS) continue;
    let arr = botsByRegion.get(m.current_region);
    if (!arr) {
      arr = [];
      botsByRegion.set(m.current_region, arr);
    }
    arr.push(m.name);
  }

  for (let i = 0; i < state.regions.length; i++) {
    const r = state.regions[i];
    activeIds.add(r.id);
    const activeBots = botsByRegion.get(r.id);
    const hasBots = activeBots && activeBots.length > 0;

    const pct = r.total_blocks > 0 ? Math.round((r.placed_blocks / r.total_blocks) * 100) : 0;
    const dimCls = filterStatus && r.status !== filterStatus ? ' dimmed' : '';
    const hasBotCls = hasBots ? ' cell-has-bot' : '';
    const nextClass = `cell status-${r.status}${r.id === selectedId ? ' selected' : ''}${dimCls}${hasBotCls}`;

    let rec = gridNodeMap.get(r.id);
    if (!rec) {
      const node = document.createElement('div');
      node.dataset.regionId = r.id;
      node.setAttribute('role', 'button');
      node.tabIndex = 0;
      node.innerHTML = `
        <div class="cell-top">
          <span class="cell-id"></span>
          <span class="cell-pct"></span>
        </div>
        <div class="cell-bottom">
          <div class="cell-assignee"></div>
        </div>
      `;
      const selectCell = () => {
        if (replayActive || mapDragMoved || measureMode || pinMode) return;
        selectedId = r.id;
        savePrefs();
        renderGrid();
        renderInspector();
        if (activeTab === 'regions') renderRegionsBreakdown();
      };
      node.addEventListener('click', selectCell);
      node.addEventListener('keydown', (ev) => {
        if (replayActive) return;
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          mapDragMoved = false;
          selectCell();
        }
      });
      rec = {
        node,
        idEl: node.querySelector('.cell-id'),
        pctEl: node.querySelector('.cell-pct'),
        asgEl: node.querySelector('.cell-assignee'),
        cls: '',
        ariaPressed: null,
        ariaLabel: '',
        idText: '',
        pctText: '',
        asgText: '',
      };
      gridNodeMap.set(r.id, rec);
      container.appendChild(node);
    }
    if (rec.cls !== nextClass) {
      rec.cls = nextClass;
      rec.node.className = nextClass;
    }
    const isSel = r.id === selectedId;
    if (rec.ariaPressed !== isSel) {
      rec.ariaPressed = isSel;
      rec.node.setAttribute('aria-pressed', String(isSel));
    }
    const asgStr = hasBots ? activeBots.join(', ') : '';
    const cellAria = `Khu ${r.id}, ${STATUS_LABEL[r.status] || r.status}, ${pct}%${hasBots ? `, bot: ${asgStr}` : ''}`;
    if (rec.ariaLabel !== cellAria) {
      rec.ariaLabel = cellAria;
      rec.node.setAttribute('aria-label', cellAria);
    }
    if (rec.idText !== r.id) {
      rec.idText = r.id;
      rec.idEl.textContent = r.id;
    }
    const pctStr = `${pct}%`;
    if (rec.pctText !== pctStr) {
      rec.pctText = pctStr;
      rec.pctEl.textContent = pctStr;
    }
    if (rec.asgText !== asgStr) {
      rec.asgText = asgStr;
      rec.asgEl.textContent = asgStr;
    }
  }

  for (const [id, rec] of gridNodeMap.entries()) {
    if (!activeIds.has(id)) {
      rec.node.remove();
      gridNodeMap.delete(id);
    }
  }
}

const LABEL_DY_CANDIDATES = [0, -20, 20, -40, 40, -60, 60, -80, 80, -100, 100];
const labelDyUsedScratch = [];

function layoutBotLabels() {
  const nowMs = Date.now();
  const items = [];
  for (let i = 0; i < state.members.length; i++) {
    const m = state.members[i];
    const dot = markerNodeMap.get(m.name);
    if (!dot) continue;
    const meta = markerMetaMap.get(dot);
    const x = meta ? meta.leftPct : parseFloat(dot.style.left);
    const y = meta ? meta.topPct : parseFloat(dot.style.top);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const ts = m.last_seen ? Date.parse(m.last_seen) : NaN;
    const online = m.status !== 'offline' && !Number.isNaN(ts) && (nowMs - ts) < BOT_ONLINE_MS;
    items.push({ name: m.name, dot, meta, x, y, online });
  }
  if (items.length === 0) return;
  items.sort((a, b) => (b.online ? 1 : 0) - (a.online ? 1 : 0) || a.name.localeCompare(b.name));
  const threshX = 6.5 / Math.max(1, mapZoom);
  const threshY = 4.2 / Math.max(1, mapZoom);
  const placed = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    let nearCount = 0;
    labelDyUsedScratch.length = 0;
    for (let j = 0; j < placed.length; j++) {
      const p = placed[j];
      if (Math.abs(p.x - it.x) < threshX && Math.abs(p.y - it.y) < threshY) {
        nearCount++;
        labelDyUsedScratch.push(p.dy);
      }
    }
    let chosenDy = 0;
    if (nearCount > 0) {
      let found = false;
      for (let c = 0; c < LABEL_DY_CANDIDATES.length; c++) {
        const cand = LABEL_DY_CANDIDATES[c];
        if (labelDyUsedScratch.indexOf(cand) === -1) {
          chosenDy = cand;
          found = true;
          break;
        }
      }
      if (!found) {
        chosenDy = (nearCount % 2 === 0 ? 1 : -1) * Math.ceil(nearCount / 2) * 20;
      }
    }
    if (!it.meta || it.meta.dy !== chosenDy) {
      if (it.meta) it.meta.dy = chosenDy;
      it.dot.style.setProperty('--label-dy', `${chosenDy}px`);
    }
    placed.push({ x: it.x, y: it.y, dy: chosenDy });
  }
}

function renderMarkers() {
  const layer = el('markersLayer');
  if (!layer) return;
  const nowMs = Date.now();
  const { byBot: teamSectors } = computeClientTeamSectors();
  const seenNames = new Set();
  let markerLayoutDirty = false;

  for (let i = 0; i < state.members.length; i++) {
    const m = state.members[i];
    if (m.pos_x == null || m.pos_z == null) continue;
    const leftPct = ((m.pos_x - MAP_MIN_X) / MAP_W) * 100;
    const topPct = ((m.pos_z - MAP_MIN_Z) / MAP_H) * 100;
    if (leftPct < 0 || leftPct > 100 || topPct < 0 || topPct > 100) continue;
    seenNames.add(m.name);

    const ts = m.last_seen ? Date.parse(m.last_seen) : NaN;
    const online = m.status !== 'offline' && !Number.isNaN(ts) && (nowMs - ts) < BOT_ONLINE_MS;
    const stateCls = !online ? ' offline' : (m.status === 'refilling' ? ' refilling' : '');
    const edgeCls = `${leftPct > 72 ? ' label-left' : ''}${topPct > 86 ? ' label-top' : ''}`;
    const nextClass = `bot-marker${stateCls}${edgeCls}${m.name === focusedBotName ? ' pulse-focus' : ''}`;
    const posStr = `X:${m.pos_x} Y:${m.pos_y ?? 319} Z:${m.pos_z}`;
    const sec = teamSectors.get(m.name);
    const titleStr = `${m.name} | ${posStr} | Khu: ${m.current_region || '-'}${sec ? ` | Phân vùng ${sec.slot}/${sec.count}` : ''} | Tổng build: ${fmt(m.total_built)} block | Lần cuối: ${formatLastSeen(m.last_seen)}`;
    const labelStr = `${m.name}`;

    let dot = markerNodeMap.get(m.name);
    if (!dot) {
      dot = document.createElement('div');
      dot.setAttribute('role', 'button');
      dot.tabIndex = 0;
      const label = document.createElement('span');
      dot.appendChild(label);
      dot.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (mapDragMoved) return;
        focusBotByName(m.name, mapZoom);
      });
      dot.addEventListener('dblclick', (ev) => {
        ev.stopPropagation();
        focusBotByName(m.name, 2.8);
      });
      dot.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          ev.stopPropagation();
          focusBotByName(m.name, Math.max(mapZoom, 2.2));
        }
      });
      markerNodeMap.set(m.name, dot);
      markerMetaMap.set(dot, { leftPct: NaN, topPct: NaN, leftStr: '', topStr: '', cls: '', title: '', label: '', ariaLabel: '', online: null, dy: null });
      layer.appendChild(dot);
      markerLayoutDirty = true;
    }
    const meta = markerMetaMap.get(dot);
    if (meta.cls !== nextClass) {
      meta.cls = nextClass;
      dot.className = nextClass;
    }
    if (meta.online !== online) {
      meta.online = online;
      markerLayoutDirty = true;
    }
    const leftStr = `${leftPct}%`;
    const topStr = `${topPct}%`;
    if (meta.leftStr !== leftStr) {
      meta.leftStr = leftStr;
      meta.leftPct = leftPct;
      dot.style.left = leftStr;
      markerLayoutDirty = true;
    }
    if (meta.topStr !== topStr) {
      meta.topStr = topStr;
      meta.topPct = topPct;
      dot.style.top = topStr;
      markerLayoutDirty = true;
    }
    if (meta.title !== titleStr) {
      meta.title = titleStr;
      dot.title = titleStr;
    }
    if (meta.ariaLabel !== titleStr) {
      meta.ariaLabel = titleStr;
      dot.setAttribute('aria-label', titleStr);
    }
    if (meta.label !== labelStr) {
      meta.label = labelStr;
      const label = dot.firstElementChild;
      if (label) label.textContent = labelStr;
    }
  }

  for (const [name, dot] of markerNodeMap.entries()) {
    if (!seenNames.has(name)) {
      dot.remove();
      markerNodeMap.delete(name);
      markerLayoutDirty = true;
    }
  }
  if (markerLayoutDirty) layoutBotLabels();

  const seenStrangers = new Set();
  const strangers = Array.isArray(state.strangers) ? state.strangers : [];
  for (let i = 0; i < strangers.length; i++) {
    const s = strangers[i];
    if (!s || !s.name || s.x == null || s.z == null) continue;
    const sts = s.last_seen ? Date.parse(s.last_seen) : NaN;
    if (!Number.isNaN(sts) && (nowMs - sts) > 50000) continue;
    const skey = String(s.name).toLowerCase();
    seenStrangers.add(skey);
    const rawLeft = ((s.x - MAP_MIN_X) / MAP_W) * 100;
    const rawTop = ((s.z - MAP_MIN_Z) / MAP_H) * 100;
    const leftPct = Math.max(0.5, Math.min(99.5, rawLeft));
    const topPct = Math.max(0.5, Math.min(99.5, rawTop));
    const edgeCls = `${leftPct > 72 ? ' label-left' : ''}${topPct > 86 ? ' label-top' : ''}`;
    const nextClass = `stranger-marker${edgeCls}`;
    const labelStr = `⚠ ${s.name}`;
    const titleStr = `⚠ PLAYER LẠ: ${s.name} | X:${s.x} Y:${s.y ?? 319} Z:${s.z} | Khu: ${s.region_id || 'ngoài vùng'} | Phát hiện bởi: ${s.spotted_by || '?'}${s.dist != null ? ` (${s.dist}m)` : ''} | ${formatLastSeen(s.last_seen)}`;

    let dot = strangerNodeMap.get(skey);
    if (!dot) {
      dot = document.createElement('div');
      dot.setAttribute('role', 'button');
      dot.tabIndex = 0;
      const lbl = document.createElement('span');
      dot.appendChild(lbl);
      dot.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (mapDragMoved) return;
        if (focusMapOnPos) focusMapOnPos(Number(dot.dataset.sx), Number(dot.dataset.sz), Math.max(mapZoom, 2.4));
        copyText(`${dot.dataset.sx} ${dot.dataset.sy} ${dot.dataset.sz}`, `Đã copy tọa độ player lạ ${dot.dataset.sname}`);
      });
      dot.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          ev.stopPropagation();
          if (focusMapOnPos) focusMapOnPos(Number(dot.dataset.sx), Number(dot.dataset.sz), Math.max(mapZoom, 2.4));
          copyText(`${dot.dataset.sx} ${dot.dataset.sy} ${dot.dataset.sz}`, `Đã copy tọa độ player lạ ${dot.dataset.sname}`);
        }
      });
      strangerNodeMap.set(skey, dot);
      strangerMetaMap.set(dot, { leftStr: '', topStr: '', cls: '', title: '', label: '', ariaLabel: '', sname: '', sx: '', sy: '', sz: '' });
      layer.appendChild(dot);
    }
    const smeta = strangerMetaMap.get(dot);
    const sx = String(s.x);
    const sy = String(s.y ?? 319);
    const sz = String(s.z);
    if (smeta.sname !== s.name) { smeta.sname = s.name; dot.dataset.sname = s.name; }
    if (smeta.sx !== sx) { smeta.sx = sx; dot.dataset.sx = sx; }
    if (smeta.sy !== sy) { smeta.sy = sy; dot.dataset.sy = sy; }
    if (smeta.sz !== sz) { smeta.sz = sz; dot.dataset.sz = sz; }
    if (smeta.cls !== nextClass) { smeta.cls = nextClass; dot.className = nextClass; }
    const leftStr = `${leftPct}%`;
    const topStr = `${topPct}%`;
    if (smeta.leftStr !== leftStr) {
      smeta.leftStr = leftStr;
      dot.style.left = leftStr;
    }
    if (smeta.topStr !== topStr) {
      smeta.topStr = topStr;
      dot.style.top = topStr;
    }
    if (smeta.title !== titleStr) { smeta.title = titleStr; dot.title = titleStr; }
    if (smeta.ariaLabel !== titleStr) {
      smeta.ariaLabel = titleStr;
      dot.setAttribute('aria-label', titleStr);
    }
    if (smeta.label !== labelStr) {
      smeta.label = labelStr;
      const lbl = dot.firstElementChild;
      if (lbl) lbl.textContent = labelStr;
    }
  }
  for (const [skey, dot] of strangerNodeMap.entries()) {
    if (!seenStrangers.has(skey)) {
      dot.remove();
      strangerNodeMap.delete(skey);
    }
  }
}

function renderInspector() {
  const r = state.regions.find((x) => x.id === selectedId);
  if (!r) {
    lastInspSig = '';
    setTextIfChanged('inspTitle', 'Chọn 1 khu vực');
    const badge = el('inspStatusBadge');
    if (badge) {
      if (badge.textContent !== '-') badge.textContent = '-';
      if (badge.className !== 'status-pill') badge.className = 'status-pill';
    }
    if (lastInspHidden !== true) {
      lastInspHidden = true;
      el('inspBody')?.classList.add('hidden');
      el('copyCoordBtn')?.classList.add('hidden');
      el('copyNetherBtn')?.classList.add('hidden');
      el('jumpRegionBtn')?.classList.add('hidden');
    }
    return;
  }

  if (lastInspHidden !== false) {
    lastInspHidden = false;
    el('inspBody')?.classList.remove('hidden');
    el('copyCoordBtn')?.classList.remove('hidden');
    el('copyNetherBtn')?.classList.remove('hidden');
    el('jumpRegionBtn')?.classList.remove('hidden');
  }
  const titleText = `Khu vực ${r.id} (${r.width}×${r.height})`;
  setTextIfChanged('inspTitle', titleText);

  const badge = el('inspStatusBadge');
  if (badge) {
    const badgeText = STATUS_LABEL[r.status] || r.status;
    const badgeCls = `status-pill ${r.status}`;
    if (badge.textContent !== badgeText) badge.textContent = badgeText;
    if (badge.className !== badgeCls) badge.className = badgeCls;
  }

  const nowMs = Date.now();
  const regionOnlineBots = [];
  let regionBpmRaw = 0;
  const activeBots = [];
  for (let i = 0; i < state.members.length; i++) {
    const m = state.members[i];
    if (m.current_region !== r.id || m.status === 'offline' || !m.last_seen) continue;
    const ts = Date.parse(m.last_seen);
    if (Number.isNaN(ts) || (nowMs - ts) >= BOT_ONLINE_MS) continue;
    regionOnlineBots.push(m);
    regionBpmRaw += getTele(m).bpm;
    activeBots.push(esc(m.name));
  }
  const regionBpm = Math.round(regionBpmRaw);
  const regionLogs = (state.logs || []).filter((l) => l.region_id === r.id).slice(0, 3);
  const updatedLabel = formatLastSeen(r.updated_at);
  let logKey = '';
  for (let i = 0; i < regionLogs.length; i++) logKey += `${regionLogs[i].id}:${regionLogs[i].created_at},`;
  const sig = `${r.id}|${r.status}|${r.placed_blocks}|${r.total_blocks}|${r.assignee || ''}|${updatedLabel}|${r.note || ''}|${activeBots.join(',')}|${regionBpm}|${logKey}`;
  if (sig !== lastInspSig) {
    lastInspSig = sig;
    el('inspCoords').innerHTML = `
      <div><strong>Tọa độ góc (Y=${r.y}):</strong> X [${r.min_x} → ${r.max_x}] | Z [${r.min_z} → ${r.max_z}]</div>
      <div><strong>Tâm khu:</strong> X: ${r.center_x}, Y: ${r.y}, Z: ${r.center_z} <span class="item-sub">(Nether ${Math.round(r.center_x / 8)}, ${Math.round(r.center_z / 8)})</span></div>
      <div class="region-meta-row"><span>Phụ trách: <strong>${esc(r.assignee || 'Chưa gán')}</strong></span><span>Cập nhật: ${esc(updatedLabel)}</span></div>
    `;

    const obsBoxes = Math.ceil(r.obsidian / 1728);
    const cryBoxes = Math.ceil(r.crying_obsidian / 1728);
    const totalMat = Math.max(1, r.obsidian + r.crying_obsidian);
    const obsShare = ((r.obsidian / totalMat) * 100).toFixed(1);
    const cryShare = (100 - Number(obsShare)).toFixed(1);
    el('inspMats').innerHTML = `
      <div class="mat-cell"><span class="obs-text">Obsidian</span><strong>${fmt(r.obsidian)}</strong><span class="item-sub">${fmt(obsBoxes)} box</span></div>
      <div class="mat-cell"><span class="cry-text">Crying Obs</span><strong>${fmt(r.crying_obsidian)}</strong><span class="item-sub">${fmt(cryBoxes)} box</span></div>
      <div class="mat-cell"><span>Tổng khu</span><strong>${fmt(r.total_blocks)}</strong><span class="item-sub">${fmt(obsBoxes + cryBoxes)} box</span></div>
    `;
    const ratioBar = el('inspRatioBar');
    if (ratioBar) {
      ratioBar.innerHTML = `
        <div class="mat-ratio-track">
          <div class="mat-ratio-obs" style="width:${obsShare}%"></div>
          <div class="mat-ratio-cry" style="width:${cryShare}%"></div>
        </div>
        <div class="mat-ratio-legend mono"><span>Obs ${obsShare}%</span><span>Cry ${cryShare}%</span></div>
      `;
    }

    const warn = el('inspNoteBanner');
    if (r.note) {
      warn.textContent = r.note;
      warn.classList.remove('hidden');
    } else {
      warn.classList.add('hidden');
    }

    const pct = r.total_blocks > 0 ? ((r.placed_blocks / r.total_blocks) * 100).toFixed(1) : '0.0';
    const regionRemaining = Math.max(0, r.total_blocks - r.placed_blocks);
    const remBoxes = Math.ceil(regionRemaining / 1728);
    const remChests = Math.ceil(remBoxes / 54);
    const regionEta = regionBpm > 0 && regionRemaining > 0 ? ` • ETA ${formatDurationMinutes(regionRemaining / regionBpm)}` : '';
    el('inspProgressBox').innerHTML = `
      ${activeBots.length > 0 ? `<div><span class="region-bot-dot"></span><strong>Bot đang ở khu:</strong> ${activeBots.join(', ')} (${fmt(regionBpm)} b/phút${regionEta})</div>` : ''}
      <div><strong>Tiến độ:</strong> ${fmt(r.placed_blocks)} / ${fmt(r.total_blocks)} (${pct}%)</div>
      <div class="item-sub mono">Còn lại: ${fmt(regionRemaining)} block (~${fmt(remBoxes)} box / ${fmt(remChests)} rương đôi)</div>
      <div class="progress-track"><div class="progress-fill" style="width:${Math.min(100, Number(pct))}%"></div></div>
    `;

    const logsBox = el('inspLogsBox');
    if (logsBox) {
      if (regionLogs.length === 0) {
        logsBox.classList.add('hidden');
        logsBox.innerHTML = '';
      } else {
        logsBox.classList.remove('hidden');
        logsBox.innerHTML = `
          <div class="insp-logs-title">Hoạt động gần đây tại ${esc(r.id)}</div>
          <div class="insp-logs-inner">
            ${regionLogs.map((l) => `<div class="mini-log-row"><span class="mini-log-msg"><strong>${esc(l.actor)}</strong>: ${esc(formatLogDetailVi(l.detail))}</span><span class="mono">${esc(formatClock(l.created_at))}</span></div>`).join('')}
          </div>
        `;
      }
    }
  }

  const statusSel = el('inspStatusSelect');
  const noteInp = el('inspNoteInput');
  if (statusSel && document.activeElement !== statusSel) statusSel.value = r.status || 'todo';
  if (noteInp && document.activeElement !== noteInp) noteInp.value = r.note || '';
}

function renderFleetStrip(onlineList = null) {
  const strip = el('fleetStrip');
  if (!strip) return;
  const online = onlineList || state.members.filter(isBotOnline);
  if (online.length === 0) {
    if (lastFleetStripHidden !== true) {
      lastFleetStripHidden = true;
      strip.classList.add('hidden');
    }
    return;
  }
  let building = 0;
  let refilling = 0;
  let obs = 0;
  let cry = 0;
  let shulkers = 0;
  let fw = 0;
  for (let i = 0; i < online.length; i++) {
    const m = online[i];
    if (m.status === 'building') building++;
    else if (m.status === 'refilling') refilling++;
    const t = getTele(m);
    obs += Number(t.obs || 0);
    cry += Number(t.cry || 0);
    shulkers += Number(t.shulkers || 0);
    fw += Number(t.fireworks || 0);
  }
  if (lastFleetStripHidden !== false) {
    lastFleetStripHidden = false;
    strip.classList.remove('hidden');
  }
  const html = `<span class="fleet-chip online">Online: ${online.length}/${state.members.length}</span>`
    + `<span class="fleet-chip">Build: ${building}</span>`
    + (refilling > 0 ? `<span class="fleet-chip refill">Refill: ${refilling}</span>` : '')
    + `<span class="fleet-chip obs-text">Obs túi: ${fmt(obs)}</span>`
    + `<span class="fleet-chip cry-text">Cry túi: ${fmt(cry)}</span>`
    + `<span class="fleet-chip">Box: ${fmt(shulkers)}</span>`
    + `<span class="fleet-chip">FW: ${fmt(fw)}</span>`;
  if (html !== lastFleetStripHtml) {
    lastFleetStripHtml = html;
    strip.innerHTML = html;
  }
}

function renderMembers() {
  setTextIfChanged('cntMembers', String(state.members.length));
  const nowMs = Date.now();
  const onlineList = [];
  const enriched = [];
  const q = botSearchQuery ? botSearchQuery.toLowerCase() : '';
  for (let i = 0; i < state.members.length; i++) {
    const m = state.members[i];
    const lastTs = m.last_seen ? Date.parse(m.last_seen) : NaN;
    const online = m.status !== 'offline' && !Number.isNaN(lastTs) && (nowMs - lastTs) < BOT_ONLINE_MS;
    if (online) onlineList.push(m);
    if (onlineOnlyFilter && !online) continue;
    if (botStatusFilter === 'online' && !online) continue;
    if (botStatusFilter === 'building' && (!online || m.status !== 'building')) continue;
    if (botStatusFilter === 'refilling' && (!online || m.status !== 'refilling')) continue;
    if (botStatusFilter === 'warn' && !hasBotWarning(m)) continue;
    if (q) {
      const matchName = (m.name || '').toLowerCase().includes(q);
      const matchReg = (m.current_region || '').toLowerCase().includes(q);
      if (!matchName && !matchReg) continue;
    }
    enriched.push({ m, online, lastTs, tele: getTele(m) });
  }
  renderFleetStrip(onlineList);
  const list = el('membersList');
  if (!list) return;

  enriched.sort((a, b) => {
    if (b.online !== a.online) return b.online ? 1 : -1;
    if (botSortMode === 'bpm') {
      const diff = b.tele.bpm - a.tele.bpm;
      if (diff !== 0) return diff;
    } else if (botSortMode === 'name') {
      return a.m.name.localeCompare(b.m.name);
    } else if (botSortMode === 'hp') {
      const ha = a.tele.hp ?? 99;
      const hb = b.tele.hp ?? 99;
      if (ha !== hb) return ha - hb;
    }
    return (b.m.total_built || 0) - (a.m.total_built || 0);
  });

  if (enriched.length === 0) {
    for (const [name, node] of memberNodeMap.entries()) {
      node.remove();
      memberNodeMap.delete(name);
      memberSigMap.delete(name);
    }
    if (!list.querySelector('.empty-state')) {
      list.innerHTML = `<div class="empty-state">${onlineOnlyFilter ? 'Chưa có bot nào đang online.' : 'Không tìm thấy bot phù hợp.'}</div>`;
    }
    return;
  }

  const emptyEl = list.querySelector('.empty-state');
  if (emptyEl) emptyEl.remove();

  const { byBot: teamSectors } = computeClientTeamSectors();
  const keptNames = new Set();
  const delaySecThreshold = Math.floor(BOT_DELAYED_MS / 1000);
  let flipPrev = null;
  if (
    activeTab === 'team'
    && !document.hidden
    && !prefersReducedMotion()
    && enriched.length > 1
    && enriched.length <= 30
    && memberNodeMap.size > 0
    && list.children.length > 0
  ) {
    let orderChanged = false;
    for (let i = 0; i < enriched.length; i++) {
      const existing = memberNodeMap.get(enriched[i].m.name);
      if (existing && existing.parentNode === list && list.children[i] !== existing) {
        orderChanged = true;
        break;
      }
    }
    if (orderChanged) {
      flipPrev = new Map();
      for (let i = 0; i < list.children.length; i++) {
        const child = list.children[i];
        flipPrev.set(child, { top: child.getBoundingClientRect().top, idx: i });
      }
    }
  }
  for (let idx = 0; idx < enriched.length; idx++) {
    const { m, online, lastTs, tele: t } = enriched[idx];
    keptNames.add(m.name);
    const sec = teamSectors.get(m.name);
    const secSig = sec ? `${sec.slot}/${sec.count}` : '';
    const posText = m.pos_x != null ? `X:${m.pos_x} Y:${m.pos_y ?? 319} Z:${m.pos_z}` : 'Chưa có tọa độ';
    const isConfirmingDel = pendingDeleteId === Number(m.id);
    const isFocused = m.name === focusedBotName;
    const isFollowing = followBotEnabled && isFocused;
    const statusLabel = !online ? 'Offline' : (t.state_text || BOT_STATUS_LABEL[m.status] || m.status);
    const seenLabel = formatLastSeen(m.last_seen);
    const staleSec = Number.isNaN(lastTs) ? 0 : Math.max(0, Math.floor((nowMs - lastTs) / 1000));
    const delayedBucket = (online && staleSec >= delaySecThreshold) ? Math.floor(staleSec / 5) : 0;
    const warnFlag = online && hasBotWarning(m) ? 1 : 0;
    const sig = `${idx}|${m.id}|${online ? 1 : 0}|${warnFlag}|${delayedBucket}|${m.status}|${statusLabel}|${posText}|${m.current_region || ''}|${secSig}|${m.total_built || 0}|${seenLabel}|${isConfirmingDel ? 1 : 0}|${isFocused ? 1 : 0}|${isFollowing ? 1 : 0}|${t.bpm}|${t.session_placed ?? ''}|${t.obs ?? ''}|${t.cry ?? ''}|${t.shulkers ?? ''}|${t.fireworks ?? ''}|${t.egaps ?? ''}|${t.totems ?? ''}|${t.echests ?? ''}|${t.hp ?? ''}|${t.food ?? ''}|${t.ping ?? ''}|${t.elytra ?? ''}|${t.target ?? ''}`;

    let card = memberNodeMap.get(m.name);
    if (!card) {
      card = document.createElement('div');
      card.addEventListener('click', (ev) => {
        if (ev.target.closest('button')) return;
        focusBotByName(m.name, mapZoom > 1 ? mapZoom : 1.8);
      });
      card.addEventListener('dblclick', (ev) => {
        if (ev.target.closest('button')) return;
        focusBotByName(m.name, 2.8);
      });
      memberNodeMap.set(m.name, card);
    }

    if (memberSigMap.get(m.name) !== sig) {
      const chips = [];
      chips.push(`<span class="stat-chip">Tổng: ${fmt(m.total_built)}</span>`);
      if (sec) chips.push(`<span class="stat-chip" title="Web tự chia vùng chống trùng block với đồng đội">Phân vùng ${sec.slot}/${sec.count}</span>`);
      if (t.bpm > 0) chips.push(`<span class="stat-chip">${fmt(t.bpm)} b/phút</span>`);
      if (t.session_placed !== undefined) chips.push(`<span class="stat-chip">Phiên: ${fmt(t.session_placed)}</span>`);
      if (t.hp !== undefined) {
        const hpCls = Number(t.hp) <= 10 ? ' bad' : (Number(t.hp) <= 14 ? ' warn' : '');
        chips.push(`<span class="stat-chip${hpCls}">HP ${t.hp}/20</span>`);
      }
      if (t.totems !== undefined) {
        const totCls = Number(t.totems) === 0 ? ' bad' : (Number(t.totems) === 1 ? ' warn' : '');
        chips.push(`<span class="stat-chip${totCls}">Totem ${t.totems}</span>`);
      }
      if (t.echests !== undefined) {
        const ecCls = Number(t.echests) === 0 ? ' bad' : (Number(t.echests) <= 1 ? ' warn' : '');
        chips.push(`<span class="stat-chip${ecCls}">EChest ${t.echests}</span>`);
      }
      if (t.obs !== undefined) chips.push(`<span class="stat-chip obs-text">Obs ${fmt(t.obs)}</span>`);
      if (t.cry !== undefined) chips.push(`<span class="stat-chip cry-text">Cry ${fmt(t.cry)}</span>`);
      if (t.shulkers !== undefined) chips.push(`<span class="stat-chip">Box ${t.shulkers}</span>`);
      if (t.fireworks !== undefined) chips.push(`<span class="stat-chip${t.fireworks < 32 ? ' warn' : ''}">FW ${t.fireworks}</span>`);
      if (t.egaps !== undefined) chips.push(`<span class="stat-chip${t.egaps < 4 ? ' warn' : ''}">Egap ${t.egaps}</span>`);
      if (t.elytra !== undefined && t.elytra >= 0) {
        const cls = t.elytra <= 20 ? ' bad' : (t.elytra <= 50 ? ' warn' : '');
        chips.push(`<span class="stat-chip${cls}">Elytra ${t.elytra}%</span>`);
      }
      if (t.ping !== undefined && Number(t.ping) >= 0) {
        const pCls = Number(t.ping) >= 250 ? ' warn' : '';
        chips.push(`<span class="stat-chip${pCls}">${t.ping}ms</span>`);
      }
      if (online && m.status === 'building' && t.bpm === 0) {
        chips.push(`<span class="stat-chip warn">Đứng yên</span>`);
      }
      if (online && staleSec >= delaySecThreshold) {
        chips.push(`<span class="stat-chip warn" title="Bot tạm trễ nhịp cập nhật, vẫn giữ online tới 45s">Trễ ${staleSec}s</span>`);
      }
      const invLoose = Number(t.obs || 0) + Number(t.cry || 0);
      if (online && t.bpm > 0 && invLoose > 0) {
        chips.push(`<span class="stat-chip" title="Ước tính thời gian dùng hết block đang cầm">~${Math.max(1, Math.round(invLoose / t.bpm))}p túi</span>`);
      }

      const rankCls = idx === 0 ? ' top1' : (idx === 1 ? ' top2' : (idx === 2 ? ' top3' : ''));
      const pillCls = !online ? 'todo' : (m.status === 'building' ? 'in_progress' : (m.status === 'refilling' ? 'review' : 'done'));
      const stateCls = !online ? ' is-offline' : (warnFlag ? ' is-warn' : (m.status === 'refilling' ? ' is-refilling' : (m.status === 'building' ? ' is-building' : '')));
      card.className = `bot-card${stateCls}${isFocused ? ' focused' : ''}`;
      card.innerHTML = `
        <div class="bot-head">
          <div>
            <span class="rank-badge${rankCls}">#${idx + 1}</span>
            <strong>${esc(m.name)}</strong>
            <span class="status-pill ${pillCls}">${esc(statusLabel)}</span>
          </div>
          <div class="bot-actions">
            <button type="button" class="btn-mini" data-detail-bot="${esc(m.name)}" title="Xem chi tiết & biểu đồ tốc độ bot">Chi tiết</button>
            ${m.pos_x != null ? `<button type="button" class="btn-mini" data-copy-bot="${esc(m.name)}" title="Copy tọa độ bot">Copy</button>` : ''}
            ${m.pos_x != null ? `<button type="button" class="btn-mini${isFollowing ? ' active' : ''}" data-follow-bot="${esc(m.name)}" title="Bám theo bot trên bản đồ">${isFollowing ? 'Đang theo' : 'Theo'}</button>` : ''}
            <button type="button" class="btn-danger${isConfirmingDel ? ' confirming' : ''}" data-del-member="${Number(m.id)}">${isConfirmingDel ? 'Xác nhận?' : 'Xóa'}</button>
          </div>
        </div>
        <div class="item-sub">Khu: ${m.current_region ? `<strong>${esc(m.current_region)}</strong>` : 'Ngoài vùng'} • ${esc(posText)} • ${esc(seenLabel)}</div>
        ${t.target ? `<div class="item-sub mono">Mục tiêu: ${esc(t.target)}</div>` : ''}
        <div class="bot-stats">${chips.join('')}</div>
      `;
      memberSigMap.set(m.name, sig);
    }

    if (list.children[idx] !== card) {
      list.insertBefore(card, list.children[idx] || null);
    }
  }

  for (const [name, node] of memberNodeMap.entries()) {
    if (!keptNames.has(name)) {
      node.remove();
      memberNodeMap.delete(name);
      memberSigMap.delete(name);
    }
  }
  if (flipPrev) {
    for (let idx = 0; idx < enriched.length; idx++) {
      const card = memberNodeMap.get(enriched[idx].m.name);
      if (!card || typeof card.animate !== 'function') continue;
      const prev = flipPrev.get(card);
      if (!prev || prev.idx === idx) continue;
      const dy = prev.top - card.getBoundingClientRect().top;
      if (Math.abs(dy) < 2 || Math.abs(dy) > 360) continue;
      const priorAnim = memberFlipAnims.get(card);
      if (priorAnim) priorAnim.cancel();
      const anim = card.animate(
        [
          { transform: `translate3d(0, ${dy}px, 0)` },
          { transform: 'translate3d(0, 0, 0)' },
        ],
        { duration: 240, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' }
      );
      memberFlipAnims.set(card, anim);
      anim.finished.then(() => {
        if (memberFlipAnims.get(card) === anim) memberFlipAnims.delete(card);
      }).catch(() => {
        if (memberFlipAnims.get(card) === anim) memberFlipAnims.delete(card);
      });
    }
  }
}

function renderRegionsBreakdown() {
  const list = el('regionsBreakdownList');
  if (!list) return;
  const filtered = state.regions.filter((r) => regionStatusFilter === 'all' || r.status === regionStatusFilter);
  const countLbl = el('regionsCountLabel');
  if (countLbl) {
    const nextLbl = `${filtered.length} / ${state.regions.length} khu vực`;
    if (countLbl.textContent !== nextLbl) countLbl.textContent = nextLbl;
  }

  const sorted = [...filtered].sort((a, b) => {
    const pa = a.total_blocks > 0 ? a.placed_blocks / a.total_blocks : 0;
    const pb = b.total_blocks > 0 ? b.placed_blocks / b.total_blocks : 0;
    if (regionSortMode === 'pct_asc') return pa - pb;
    if (regionSortMode === 'rem_desc') return (b.total_blocks - b.placed_blocks) - (a.total_blocks - a.placed_blocks);
    if (regionSortMode === 'total_desc') return b.total_blocks - a.total_blocks;
    if (regionSortMode === 'id') return a.id.localeCompare(b.id);
    return pb - pa;
  });

  if (sorted.length === 0) {
    for (const [id, node] of regionRowMap.entries()) {
      node.remove();
      regionRowMap.delete(id);
      regionRowSigMap.delete(id);
    }
    if (!list.querySelector('.empty-state')) {
      list.innerHTML = '<div class="empty-state">Không có khu vực nào khớp bộ lọc.</div>';
    }
    return;
  }
  const emptyEl = list.querySelector('.empty-state');
  if (emptyEl) emptyEl.remove();

  const nowMs = Date.now();
  const botsByRegion = new Map();
  const bpmByRegion = new Map();
  for (let i = 0; i < state.members.length; i++) {
    const m = state.members[i];
    if (!m.current_region || m.status === 'offline' || !m.last_seen) continue;
    const ts = Date.parse(m.last_seen);
    if (Number.isNaN(ts) || (nowMs - ts) >= BOT_ONLINE_MS) continue;
    let names = botsByRegion.get(m.current_region);
    if (!names) {
      names = [];
      botsByRegion.set(m.current_region, names);
      bpmByRegion.set(m.current_region, 0);
    }
    names.push(m.name);
    bpmByRegion.set(m.current_region, bpmByRegion.get(m.current_region) + getTele(m).bpm);
  }

  const kept = new Set();
  for (let idx = 0; idx < sorted.length; idx++) {
    const r = sorted[idx];
    kept.add(r.id);
    const pct = r.total_blocks > 0 ? ((r.placed_blocks / r.total_blocks) * 100).toFixed(1) : '0.0';
    const rem = Math.max(0, r.total_blocks - r.placed_blocks);
    const remBoxes = Math.ceil(rem / 1728);
    const remRatio = r.total_blocks > 0 ? rem / r.total_blocks : 0;
    const obsBoxRem = Math.ceil((r.obsidian * remRatio) / 1728);
    const cryBoxRem = Math.ceil((r.crying_obsidian * remRatio) / 1728);
    const activeNames = botsByRegion.get(r.id) || [];
    const regBpm = Math.round(bpmByRegion.get(r.id) || 0);
    const etaTxt = regBpm > 0 && rem > 0 ? ` • ETA ${formatDurationMinutes(rem / regBpm)}` : '';
    const updatedLabel = formatLastSeen(r.updated_at);
    const isSel = r.id === selectedId;
    const sig = `${idx}|${r.status}|${r.placed_blocks}|${r.total_blocks}|${r.assignee || ''}|${updatedLabel}|${activeNames.join(',')}|${regBpm}|${isSel ? 1 : 0}`;

    let row = regionRowMap.get(r.id);
    if (!row) {
      row = document.createElement('div');
      row.setAttribute('role', 'button');
      row.tabIndex = 0;
      const selectRow = () => {
        selectedId = r.id;
        savePrefs();
        renderGrid();
        renderInspector();
        renderRegionsBreakdown();
        if (focusMapOnPos) focusMapOnPos(r.center_x, r.center_z, Math.max(mapZoom, 1.8));
      };
      row.addEventListener('click', selectRow);
      row.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          selectRow();
        }
      });
      regionRowMap.set(r.id, row);
    }
    if (regionRowSigMap.get(r.id) !== sig) {
      row.className = `region-bar-row${isSel ? ' selected-row' : ''}`;
      row.setAttribute('aria-pressed', String(isSel));
      row.innerHTML = `
        <div class="region-bar-head">
          <span><strong>${esc(r.id)}</strong> <span class="status-pill ${r.status}">${STATUS_LABEL[r.status] || r.status}</span></span>
          <span class="mono"><strong>${pct}%</strong> (${fmt(r.placed_blocks)} / ${fmt(r.total_blocks)})</span>
        </div>
        <div class="progress-track"><div class="progress-fill" style="width:${Math.min(100, Number(pct))}%"></div></div>
        <div class="region-meta-row mono">
          <span>Còn ${fmt(remBoxes)} box (<span class="obs-text">${obsBoxRem}O</span>/<span class="cry-text">${cryBoxRem}C</span>)${etaTxt}</span>
          <span>${activeNames.length > 0 ? `<span class="region-bot-dot"></span>${esc(activeNames.join(', '))}` : esc(r.assignee || updatedLabel)}</span>
        </div>
      `;
      regionRowSigMap.set(r.id, sig);
    }
    if (list.children[idx] !== row) {
      list.insertBefore(row, list.children[idx] || null);
    }
  }

  for (const [id, node] of regionRowMap.entries()) {
    if (!kept.has(id)) {
      node.remove();
      regionRowMap.delete(id);
      regionRowSigMap.delete(id);
    }
  }
}

let logsClickBound = false;
function renderLogs() {
  const list = el('logsList');
  if (!list) return;
  if (!logsClickBound) {
    logsClickBound = true;
    list.addEventListener('click', (ev) => {
      const botBtn = ev.target.closest('[data-log-bot]');
      if (botBtn) {
        const actor = botBtn.getAttribute('data-log-bot');
        if (actor) focusBotByName(actor, 2.5);
        return;
      }
      const regBtn = ev.target.closest('[data-log-region]');
      if (regBtn) {
        const rid = regBtn.getAttribute('data-log-region');
        const reg = state.regions.find((x) => x.id === rid);
        if (!reg) return;
        selectedId = reg.id;
        savePrefs();
        renderGrid();
        renderInspector();
        if (focusMapOnPos) focusMapOnPos(reg.center_x, reg.center_z, 2.0);
      }
    });
  }
  const all = Array.isArray(state.logs) ? state.logs : [];
  const q = logSearchQuery.toLowerCase();
  const filtered = all.filter((l) => {
    if (logActionFilter && !String(l.action || '').toUpperCase().startsWith(logActionFilter)) return false;
    if (!q) return true;
    return `${l.actor || ''} ${l.action || ''} ${l.region_id || ''} ${l.detail || ''}`.toLowerCase().includes(q);
  });
  if (filtered.length === 0) {
    const emptySig = `EMPTY:${all.length}:${logActionFilter}:${q}`;
    if (emptySig === lastLogsSig) return;
    lastLogsSig = emptySig;
    list.innerHTML = `<div class="empty-state">${all.length === 0 ? 'Chưa có nhật ký hoạt động nào.' : 'Không có dòng nhật ký khớp bộ lọc.'}</div>`;
    return;
  }
  const memberNames = state.members.map((m) => m.name);
  const nextLogsSig = JSON.stringify([logActionFilter, q, memberNames, filtered.map((l) => [l.id, l.created_at, l.actor, l.region_id, l.action, l.detail])]);
  if (nextLogsSig === lastLogsSig) return;
  lastLogsSig = nextLogsSig;
  const memberNameSet = new Set(memberNames);
  const frag = document.createDocumentFragment();
  for (const l of filtered) {
    const t = formatClock(l.created_at);
    const fullTime = l.created_at ? new Date(l.created_at).toLocaleString('vi-VN') : '';
    const bm = actionBadgeMeta(l.action);
    const item = document.createElement('div');
    item.className = 'list-item';
    const hasBot = memberNameSet.has(l.actor);
    item.innerHTML = `
      <div>
        <span class="log-badge ${bm.cls}">${bm.label}</span>
        ${hasBot ? `<button type="button" class="inline-link-btn" data-log-bot="${esc(l.actor)}">${esc(l.actor)}</button>` : `<strong>${esc(l.actor)}</strong>`}
        ${l.region_id ? ` <button type="button" class="inline-link-btn mono" data-log-region="${esc(l.region_id)}">[${esc(l.region_id)}]</button>` : ''}
        <span class="item-sub">${esc(formatLogDetailVi(l.detail))}</span>
      </div>
      <span class="item-sub mono" title="${esc(fullTime)}">${esc(t)}</span>
    `;
    frag.appendChild(item);
  }
  list.innerHTML = '';
  list.appendChild(frag);
}

// ==================== GLOBAL CLICK ACTIONS (SAFE TWO-STEP DELETE) ====================

document.addEventListener('click', async (e) => {
  const exportWrap = el('exportMenuWrap');
  const exportMenu = el('exportMenu');
  if (exportMenu && !exportMenu.classList.contains('hidden') && exportWrap && !exportWrap.contains(e.target)) {
    exportMenu.classList.add('hidden');
    el('exportToggleBtn')?.setAttribute('aria-expanded', 'false');
  }

  const copyBtn = e.target.closest('[data-copy-bot]');
  if (copyBtn) {
    const botName = copyBtn.getAttribute('data-copy-bot');
    const m = state.members.find((x) => x.name === botName);
    if (m && m.pos_x != null) {
      await copyText(`${m.pos_x} ${m.pos_y ?? 319} ${m.pos_z}`, `Đã copy tọa độ ${m.name}: ${m.pos_x} ${m.pos_y ?? 319} ${m.pos_z}`);
    }
    return;
  }

  const followBtn = e.target.closest('[data-follow-bot]');
  if (followBtn) {
    const botName = followBtn.getAttribute('data-follow-bot');
    if (followBotEnabled && focusedBotName === botName) {
      followBotEnabled = false;
      showToast(`Đã tắt theo dõi ${botName}`);
    } else {
      followBotEnabled = true;
      focusBotByName(botName, Math.max(mapZoom, 2.4));
      showToast(`Đang theo dõi ${botName}`);
    }
    syncFollowButton();
    renderMembers();
    return;
  }

  const delBtn = e.target.closest('[data-del-member]');
  if (!delBtn) return;
  const memberId = Number(delBtn.getAttribute('data-del-member'));
  if (!Number.isInteger(memberId) || memberId === 0) return;

  if (pendingDeleteId !== memberId) {
    pendingDeleteId = memberId;
    clearTimeout(pendingDeleteTimer);
    pendingDeleteTimer = setTimeout(() => {
      pendingDeleteId = null;
      renderMembers();
    }, 3500);
    renderMembers();
    return;
  }

  pendingDeleteId = null;
  clearTimeout(pendingDeleteTimer);
  try {
    const deletedMember = state.members.find((m) => Number(m.id) === memberId);
    await api(`/api/members/${memberId}`, { method: 'DELETE' });
    if (deletedMember && detailBotName === deletedMember.name) {
      closeBotDetailModal(false);
    }
    showToast('Đã xóa bot khỏi danh sách.');
    await loadState(false);
  } catch (err) {
    showToast(`Không xóa được bot: ${err.message}`);
    renderMembers();
  }
});

// ==================== TABS & FILTERS ====================

let tabIndicatorInitialized = false;
let tabIndicatorRafId = 0;

function updateTabIndicator(instant = false) {
  const indicator = el('tabIndicator');
  if (!indicator) return;
  const bar = indicator.parentElement;
  const activeBtn = bar ? bar.querySelector('.tab-btn.active') : null;
  if (!activeBtn) {
    indicator.style.setProperty('--ind-sx', '0');
    return;
  }
  if (tabIndicatorRafId) cancelAnimationFrame(tabIndicatorRafId);
  tabIndicatorRafId = requestAnimationFrame(() => {
    tabIndicatorRafId = 0;
    const x = activeBtn.offsetLeft;
    const w = activeBtn.offsetWidth;
    if (w <= 0) return;
    const skipAnim = instant || !tabIndicatorInitialized || prefersReducedMotion();
    if (skipAnim) indicator.classList.add('no-anim');
    indicator.style.setProperty('--ind-x', `${x}px`);
    indicator.style.setProperty('--ind-sx', (w / 100).toFixed(4));
    if (skipAnim) {
      tabIndicatorInitialized = true;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => indicator.classList.remove('no-anim'));
      });
    }
  });
}

(function initTabIndicatorObserver() {
  const indicator = el('tabIndicator');
  const bar = indicator ? indicator.parentElement : null;
  if (!bar) return;
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => updateTabIndicator(true));
    ro.observe(bar);
  }
  window.addEventListener('resize', () => updateTabIndicator(true), { passive: true });
})();

(function initPointerSheen() {
  if (!hasFinePointer() || prefersReducedMotion()) return;
  const targets = [];
  const strip = document.querySelector('.telemetry-strip');
  if (strip) targets.push({ root: strip, delegate: true });
  const insp = el('inspectorCard');
  if (insp) targets.push({ root: insp, delegate: false });
  if (targets.length === 0) return;

  let pendingEvent = null;
  let pendingTarget = null;
  let rafId = 0;

  function flushSheen() {
    rafId = 0;
    const ev = pendingEvent;
    const card = pendingTarget;
    pendingEvent = null;
    pendingTarget = null;
    if (!ev || !card) return;
    const rect = card.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    card.style.setProperty('--mx', `${Math.round(ev.clientX - rect.left)}px`);
    card.style.setProperty('--my', `${Math.round(ev.clientY - rect.top)}px`);
  }

  for (const { root, delegate } of targets) {
    root.addEventListener('pointermove', (e) => {
      if (e.pointerType && e.pointerType !== 'mouse') return;
      if (!hasFinePointer() || prefersReducedMotion()) return;
      const card = delegate ? e.target.closest('.metric-block') : root;
      if (!card) return;
      pendingEvent = e;
      pendingTarget = card;
      if (!rafId) rafId = requestAnimationFrame(flushSheen);
    }, { passive: true });
  }
})();

(function initEyeIrisTracking() {
  const emblem = document.querySelector('.brand-emblem');
  if (!emblem || !hasFinePointer()) return;
  let rafId = 0;
  let lastX = 0;
  let lastY = 0;
  const maxOffset = 2.5;

  function resetIris() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    emblem.style.setProperty('--iris-x', '0px');
    emblem.style.setProperty('--iris-y', '0px');
  }

  function flushIris() {
    rafId = 0;
    if (document.hidden || !hasFinePointer() || prefersReducedMotion()) {
      resetIris();
      return;
    }
    const rect = emblem.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = lastX - cx;
    const dy = lastY - cy;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.5) {
      emblem.style.setProperty('--iris-x', '0px');
      emblem.style.setProperty('--iris-y', '0px');
      return;
    }
    const mag = Math.min(maxOffset, dist / 90 * maxOffset);
    const ix = (dx / dist) * mag;
    const iy = (dy / dist) * mag;
    emblem.style.setProperty('--iris-x', `${ix.toFixed(2)}px`);
    emblem.style.setProperty('--iris-y', `${iy.toFixed(2)}px`);
  }

  window.addEventListener('pointermove', (e) => {
    if (e.pointerType && e.pointerType !== 'mouse') return;
    if (document.hidden || !hasFinePointer() || prefersReducedMotion()) return;
    lastX = e.clientX;
    lastY = e.clientY;
    if (!rafId) rafId = requestAnimationFrame(flushIris);
  }, { passive: true });
  document.documentElement.addEventListener('pointerleave', resetIris, { passive: true });
  if (reducedMotionMq && typeof reducedMotionMq.addEventListener === 'function') {
    reducedMotionMq.addEventListener('change', () => {
      if (prefersReducedMotion()) resetIris();
    });
  }
})();

if (reducedMotionMq && typeof reducedMotionMq.addEventListener === 'function') {
  reducedMotionMq.addEventListener('change', () => {
    syncTrailAnimLoop();
  });
}

function activateTab(tabName) {
  activeTab = tabName || 'team';
  document.querySelectorAll('.tab-btn').forEach((b) => {
    const isActive = b.dataset.tab === activeTab;
    b.classList.toggle('active', isActive);
    b.setAttribute('aria-selected', String(isActive));
    b.tabIndex = isActive ? 0 : -1;
  });
  document.querySelectorAll('.tab-pane').forEach((p) => {
    const isActive = p.id === `tab-${activeTab}`;
    p.classList.toggle('active', isActive);
  });
  updateTabIndicator(false);
  savePrefs();
  if (activeTab === 'team') renderMembers();
  else if (activeTab === 'analytics') {
    histCssW = 0;
    histCssH = 0;
    lastHistCanvasSig = '';
    renderAnalytics();
    fetchHistory(historyRange, false);
  }
  else if (activeTab === 'regions') renderRegionsBreakdown();
  else if (activeTab === 'logs') renderLogs();
}

const tabBtns = Array.from(document.querySelectorAll('.tab-btn'));
tabBtns.forEach((btn, idx) => {
  btn.addEventListener('click', () => activateTab(btn.dataset.tab || 'team'));
  btn.addEventListener('keydown', (ev) => {
    let nextIdx = -1;
    if (ev.key === 'ArrowRight') nextIdx = (idx + 1) % tabBtns.length;
    else if (ev.key === 'ArrowLeft') nextIdx = (idx - 1 + tabBtns.length) % tabBtns.length;
    else if (ev.key === 'Home') nextIdx = 0;
    else if (ev.key === 'End') nextIdx = tabBtns.length - 1;
    if (nextIdx >= 0) {
      ev.preventDefault();
      const target = tabBtns[nextIdx];
      activateTab(target.dataset.tab || 'team');
      target.focus();
    }
  });
});

document.querySelectorAll('#legendFilter .filter-pill').forEach((pill) => {
  pill.setAttribute('aria-pressed', String(pill.dataset.filter === filterStatus));
  pill.addEventListener('click', () => {
    const st = pill.dataset.filter || '';
    filterStatus = filterStatus === st ? '' : st;
    document.querySelectorAll('#legendFilter .filter-pill').forEach((p) => {
      const active = p.dataset.filter === filterStatus;
      p.classList.toggle('active', active);
      p.setAttribute('aria-pressed', String(active));
    });
    renderGrid();
  });
});

// ==================== SSE CONNECTION, WATCHDOG & POLLING FALLBACK ====================

function updateLiveBadge() {
  const badge = el('liveBadge');
  const text = el('liveText');
  if (!badge || !text) return;
  let nextState;
  let nextText;
  if (isOffline) {
    nextState = 'bad';
    nextText = 'Ngoại tuyến (chờ mạng)';
  } else if (usingPolling) {
    const lagSec = lastSyncAt > 0 ? Math.max(0, Math.floor((Date.now() - lastSyncAt) / 1000)) : 0;
    nextState = 'warn';
    nextText = lagSec >= 15 ? `Dự phòng • trễ ${lagSec}s` : 'Dự phòng (Polling)';
  } else if (ssePausedForHidden || sseResuming) {
    nextState = 'warn';
    nextText = sseResuming ? 'Đang đồng bộ lại...' : 'Tạm nghỉ nền';
  } else if (!hadSseDisconnect && eventSource && eventSource.readyState === EventSource.CONNECTING && (Date.now() - sseConnectStartedAt) < 5000) {
    nextState = 'warn';
    nextText = 'Đang kết nối...';
  } else if (hadSseDisconnect || !eventSource || eventSource.readyState !== EventSource.OPEN) {
    nextState = 'bad';
    nextText = 'Mất kết nối, đang thử lại...';
  } else {
    const lagSec = lastSseActivityAt > 0 ? Math.max(0, Math.floor((Date.now() - lastSseActivityAt) / 1000)) : 0;
    if (lagSec >= 40) {
      nextState = 'warn';
      nextText = `Live • trễ ${lagSec}s`;
    } else if (lastApiRttMs >= 600) {
      nextState = 'warn';
      nextText = `Live • ${lastApiRttMs}ms`;
    } else {
      nextState = 'ok';
      nextText = lastApiRttMs > 0 ? `Live • ${lastApiRttMs}ms` : 'Live Sync';
    }
  }
  if (nextState !== lastLiveBadgeCls) {
    badge.classList.remove('ok', 'warn', 'bad');
    badge.classList.add(nextState);
    lastLiveBadgeCls = nextState;
  }
  if (nextText !== lastLiveBadgeText) {
    text.textContent = nextText;
    lastLiveBadgeText = nextText;
  }
}

function forceReconnectSync() {
  if (isOffline) {
    showToast('Thiết bị đang ngoại tuyến, hãy kiểm tra mạng.');
    return;
  }
  sseFailCount = 0;
  bootstrapFailCount = 0;
  overviewFailCount = 0;
  tileRetryFailCount = 0;
  if (tileRetryTimer) {
    clearTimeout(tileRetryTimer);
    tileRetryTimer = null;
  }
  stopPollingFallback();
  updateLiveBadge();
  connectSSE(false);
  loadState(true).catch(() => {});
  fetchTileIndex();
  showToast('Đang đồng bộ lại kết nối...');
}

(function initLiveBadgeReconnect() {
  const badge = el('liveBadge');
  if (!badge) return;
  badge.addEventListener('click', forceReconnectSync);
  badge.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      forceReconnectSync();
    }
  });
})();

function clearSseRetry() {
  if (sseRetryTimer) {
    clearTimeout(sseRetryTimer);
    sseRetryTimer = null;
  }
}

function stopPollingFallback() {
  usingPolling = false;
  if (pollingTimer) {
    clearTimeout(pollingTimer);
    pollingTimer = null;
  }
  if (sseProbeTimer) {
    clearInterval(sseProbeTimer);
    sseProbeTimer = null;
  }
}

async function runPollCycle() {
  if (!usingPolling || isOffline) return;
  pollCycleCount++;
  try {
    if (state.regions.length === 0 || !hasBootstrappedCells) {
      await loadState(true);
    } else {
      await loadState(false);
      if (lastCellsVersion === 0 || serverCellsVersion !== lastCellsVersion) {
        const url = lastCellsVersion > 0 ? `/api/built-cells?since=${lastCellsVersion}` : '/api/built-cells';
        const delta = await api(url, { timeoutMs: 10000 });
        if (Array.isArray(delta.cells_flat)) {
          if (delta.cells_mode === 'delta') {
            if (delta.cells_flat.length > 0) {
              appendFlatCells(delta.cells_flat);
              pushHeatCells(delta.cells_flat);
            }
          } else {
            replaceBuiltCellsFromFlat(delta.cells_flat);
          }
          hasBootstrappedCells = true;
          trackEventMeta(delta, delta.cells_mode !== 'delta', true);
          if (delta.cells_flat.length > 0 || delta.cells_mode !== 'delta') {
            scheduleRender('live');
          }
        } else {
          trackEventMeta(delta, false, false);
        }
      }
      if (detail1x1Enabled && !replayActive && !document.hidden && (pollCycleCount % 2 === 1)) {
        fetchTileIndex();
      } else if (detail1x1Enabled && document.hidden) {
        overviewStale = true;
      }
    }
  } catch {}
  updateLiveBadge();
  if (usingPolling && !isOffline) {
    if (pollingTimer) clearTimeout(pollingTimer);
    pollingTimer = setTimeout(runPollCycle, document.hidden ? POLL_HIDDEN_MS : POLL_VISIBLE_MS);
  }
}

function startPollingFallback() {
  if (usingPolling) return;
  usingPolling = true;
  clearSseRetry();
  updateLiveBadge();
  runPollCycle();
  if (!sseProbeTimer) {
    sseProbeTimer = setInterval(() => {
      if (usingPolling && !isOffline && !document.hidden) {
        connectSSE(true);
      }
    }, SSE_PROBE_MS);
  }
}

function scheduleSseReconnect() {
  if (isOffline || sseRetryTimer) return;
  if (sseFailCount >= SSE_MAX_FAILS_BEFORE_POLL) {
    startPollingFallback();
    return;
  }
  const base = Math.min(20000, 1500 * (2 ** Math.max(0, sseFailCount - 1)));
  const delay = Math.round(base * (0.8 + Math.random() * 0.4));
  sseRetryTimer = setTimeout(() => {
    sseRetryTimer = null;
    if (!isOffline && !usingPolling) {
      connectSSE(false);
    }
  }, delay);
}

function connectSSE(isProbe = false) {
  if (isOffline) return;
  clearSseRetry();
  if (eventSource) {
    try { eventSource.close(); } catch {}
    eventSource = null;
  }
  const qs = lastEventId > 0 ? `?since=${lastEventId}` : '';
  const es = new EventSource(`/api/events${qs}`);
  eventSource = es;
  sseConnectStartedAt = Date.now();

  es.onopen = () => {
    if (eventSource !== es) return;
    sseFailCount = 0;
    lastSseActivityAt = Date.now();
    const wasFallback = usingPolling;
    stopPollingFallback();
    const needCatchup = hadSseDisconnect || wasFallback || state.regions.length === 0;
    hadSseDisconnect = false;
    sseResuming = false;
    updateLiveBadge();
    if (needCatchup) {
      if ((lastEventId === 0 || state.regions.length === 0) && !reloadInFlight) {
        loadState(true).catch(() => {});
      }
      if (!document.hidden && detail1x1Enabled && !tileIndexFetchPromise) {
        fetchTileIndex();
      }
    }
  };

  es.addEventListener('ping', (ev) => {
    if (eventSource !== es) return;
    lastSseActivityAt = Date.now();
    try {
      trackEventMeta(JSON.parse(ev.data), false, false);
    } catch {}
    updateLiveBadge();
  });

  es.onmessage = (ev) => {
    if (eventSource !== es) return;
    lastSseActivityAt = Date.now();
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (msg.type === 'connected') {
      if (Number.isInteger(Number(msg.event_id)) && lastEventId === 0) {
        trackEventMeta(msg, false, false);
      } else {
        trackEventMeta({ cells_version: msg.cells_version }, false, false);
      }
      updateLiveBadge();
      return;
    }
    if (msg.type === 'resync') {
      trackEventMeta(msg, true, false);
      loadState(true).catch(() => {});
      fetchTileIndex();
      return;
    }
    if (msg.type === 'patch') {
      const hasCells = (Array.isArray(msg.cells_flat) && msg.cells_flat.length > 0)
        || (Array.isArray(msg.cells) && msg.cells.length > 0);
      applyLivePatch(msg);
      trackEventMeta(msg, false, hasCells && hasBootstrappedCells);
      updateLiveBadge();
      return;
    }
    trackEventMeta(msg, false, false);
    if (msg.type === 'speed') {
      if (msg.sample) pushSpeedSample(msg.sample);
      if (msg.summary) state.summary = msg.summary;
      if (!document.hidden) {
        scheduleRender('summary');
      }
      updateLiveBadge();
      return;
    }
    if (msg.type === 'sync') {
      if (msg.reason === 'snapshots') {
        return;
      }
      if (msg.reason === 'waypoint' && Array.isArray(msg.waypoints)) {
        state.waypoints = msg.waypoints;
        scheduleRender('waypoints');
        return;
      }
      if (msg.region && msg.summary) {
        const idx = state.regions.findIndex((r) => r.id === msg.region.id);
        if (idx >= 0) state.regions[idx] = msg.region;
        state.summary = msg.summary;
        builtCanvasDirty = true;
        scheduleRender('all');
        scheduleReload(350, false);
        return;
      }
      if (Array.isArray(msg.cells) && msg.cells.length > 0) {
        const flat = [];
        for (const pair of msg.cells) {
          if (Array.isArray(pair) && pair.length >= 2) flat.push(pair[0], pair[1]);
        }
        appendFlatCells(flat);
      }
      scheduleReload(350, msg.reason === 'region');
    }
  };

  es.onerror = () => {
    if (eventSource !== es) return;
    try { es.close(); } catch {}
    eventSource = null;
    hadSseDisconnect = true;
    sseResuming = false;
    if (!isProbe) {
      sseFailCount++;
    }
    updateLiveBadge();
    if (!isProbe) {
      scheduleSseReconnect();
    }
  };
}

setInterval(() => {
  updateLiveBadge();
  if (isOffline || usingPolling || !eventSource) return;
  const stuckConnecting = eventSource.readyState === EventSource.CONNECTING
    && sseConnectStartedAt > 0
    && (Date.now() - sseConnectStartedAt) > 15000;
  const staleOpen = lastSseActivityAt > 0 && (Date.now() - lastSseActivityAt) > SSE_WATCHDOG_MS;
  if (stuckConnecting || staleOpen) {
    try { eventSource.close(); } catch {}
    eventSource = null;
    hadSseDisconnect = true;
    sseFailCount++;
    updateLiveBadge();
    scheduleSseReconnect();
  }
}, 5000);

window.addEventListener('offline', () => {
  isOffline = true;
  clearSseRetry();
  if (pollingTimer) {
    clearTimeout(pollingTimer);
    pollingTimer = null;
  }
  if (bootstrapRetryTimer) {
    clearTimeout(bootstrapRetryTimer);
    bootstrapRetryTimer = null;
  }
  if (eventSource) {
    try { eventSource.close(); } catch {}
    eventSource = null;
  }
  hadSseDisconnect = true;
  updateLiveBadge();
});

window.addEventListener('online', () => {
  isOffline = false;
  sseFailCount = 0;
  stopPollingFallback();
  updateLiveBadge();
  connectSSE(false);
  loadState(true).catch(() => {});
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopTrailAnimLoop();
    if (!hiddenSseTimer && eventSource && !usingPolling) {
      hiddenSseTimer = setTimeout(() => {
        hiddenSseTimer = null;
        if (!document.hidden || !eventSource || usingPolling) return;
        try { eventSource.close(); } catch {}
        eventSource = null;
        ssePausedForHidden = true;
      }, HIDDEN_SSE_DISCONNECT_MS);
    }
    return;
  }
  if (hiddenSseTimer) {
    clearTimeout(hiddenSseTimer);
    hiddenSseTimer = null;
  }
  syncTrailAnimLoop();
  if (isOffline) return;
  scheduleRender('live');
  if (detail1x1Enabled && !replayActive) {
    if (mapZoom >= DETAIL_ZOOM_THRESHOLD) {
      scheduleTileSync();
    } else if (overviewStale) {
      if (overviewRefreshTimer) {
        clearTimeout(overviewRefreshTimer);
        overviewRefreshTimer = null;
      }
      if (Object.keys(tileIndex).length === 0) fetchTileIndex();
      else {
        const ovAge = Date.now() - lastOverviewFetchAt;
        if (!overviewBuf || ovAge >= OVERVIEW_LIVE_THROTTLE_MS) {
          fetchWorldOverview(0);
        } else {
          scheduleOverviewRefresh(Math.max(5000, OVERVIEW_LIVE_THROTTLE_MS - ovAge));
        }
      }
    }
  }
  if (usingPolling) {
    if (pollingTimer) clearTimeout(pollingTimer);
    runPollCycle();
    return;
  }
  if (ssePausedForHidden) {
    ssePausedForHidden = false;
    sseResuming = true;
    updateLiveBadge();
    connectSSE(false);
    if (!reloadInFlight) {
      loadState(false).catch(() => {});
    }
    return;
  }
  const staleMs = lastSseActivityAt > 0 ? Date.now() - lastSseActivityAt : Infinity;
  const connectingFresh = eventSource
    && eventSource.readyState === EventSource.CONNECTING
    && sseConnectStartedAt > 0
    && (Date.now() - sseConnectStartedAt) < 10000;
  if (!connectingFresh && (!eventSource || eventSource.readyState !== EventSource.OPEN || staleMs > 20000)) {
    connectSSE(false);
    if (!reloadInFlight && (!hasBootstrappedCells || staleMs > 20000)) {
      loadState(true).catch(() => {});
    }
  } else if (!reloadInFlight && lastSseActivityAt > 0 && staleMs > 15000) {
    loadState(false).catch(() => {});
  }
});

// ==================== 1×1 MINIMAP TILE RENDERER ====================

const MC_MAP_BASE_RGB = [
  [0, 0, 0], [127, 178, 56], [247, 233, 163], [199, 199, 199],
  [255, 0, 0], [160, 160, 255], [167, 167, 167], [34, 118, 38],
  [255, 255, 255], [164, 168, 184], [151, 109, 77], [112, 112, 112],
  [58, 108, 196], [143, 119, 72], [255, 252, 245], [216, 127, 51],
  [178, 76, 216], [102, 153, 216], [229, 229, 51], [127, 204, 25],
  [242, 127, 165], [76, 76, 76], [153, 153, 153], [76, 127, 153],
  [127, 63, 178], [51, 76, 178], [102, 76, 51], [102, 127, 51],
  [153, 51, 51], [25, 25, 25], [250, 238, 77], [92, 219, 213],
  [74, 128, 255], [0, 217, 58], [129, 86, 49], [112, 2, 0],
  [209, 177, 161], [159, 82, 36], [149, 87, 108], [112, 108, 138],
  [186, 133, 36], [103, 117, 53], [160, 77, 78], [57, 41, 35],
  [135, 107, 98], [87, 92, 92], [122, 73, 88], [76, 62, 92],
  [76, 50, 35], [76, 82, 42], [142, 60, 46], [37, 22, 16],
  [189, 48, 49], [148, 63, 97], [92, 25, 29], [22, 126, 134],
  [58, 142, 140], [86, 44, 62], [20, 180, 133], [100, 100, 100],
  [216, 175, 147], [127, 167, 150], [214, 92, 255], [32, 22, 52],
];
const MAP_SHADE_MUL = [180, 220, 255, 135];
const MAP_PALETTE_RGBA = new Uint8ClampedArray(256 * 4);
for (let cid = 1; cid < 64; cid++) {
  const [br, bg, bb] = MC_MAP_BASE_RGB[cid];
  for (let sh = 0; sh < 4; sh++) {
    const mul = (cid === 62 || cid === 63) ? 255 : MAP_SHADE_MUL[sh];
    const p = ((cid << 2) | sh) * 4;
    MAP_PALETTE_RGBA[p] = Math.min(255, (br * mul) / 255);
    MAP_PALETTE_RGBA[p + 1] = Math.min(255, (bg * mul) / 255);
    MAP_PALETTE_RGBA[p + 2] = Math.min(255, (bb * mul) / 255);
    MAP_PALETTE_RGBA[p + 3] = 255;
  }
}
const MAP_PALETTE_U32 = new Uint32Array(MAP_PALETTE_RGBA.buffer);
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 0x04;
const EXPORT_BG_U32 = new Uint32Array(new Uint8ClampedArray([13, 13, 20, 255]).buffer)[0];
const EXPORT_MAX_CANVAS_DIM = 16384;
const EXPORT_MAX_PIXELS = 115_000_000;
let export1x1InFlight = false;
let lastExportTileMetaCount = 0;

function packRgbaU32(r, g, b) {
  const cr = r < 0 ? 0 : (r > 255 ? 255 : r);
  const cg = g < 0 ? 0 : (g > 255 ? 255 : g);
  const cb = b < 0 ? 0 : (b > 255 ? 255 : b);
  return IS_LITTLE_ENDIAN
    ? ((255 << 24) | (cb << 16) | (cg << 8) | cr) >>> 0
    : ((cr << 24) | (cg << 16) | (cb << 8) | 255) >>> 0;
}
const MAP_COLOR_LABELS = [
  'Trống', 'Cỏ', 'Cát', 'Len/Trắng', 'Dung nham', 'Băng', 'Kim loại', 'Lá cây',
  'Tuyết', 'Đất sét', 'Đất', 'Đá', 'Nước', 'Gỗ sồi', 'Thạch anh', 'Cam',
  'Hồng tím', 'Xanh nhạt', 'Vàng', 'Xanh chanh', 'Hồng', 'Xám', 'Xám nhạt', 'Xanh ngọc',
  'Tím', 'Xanh dương', 'Nâu', 'Rêu/Xanh lá', 'Đỏ', 'Đen', 'Vàng kim', 'Kim cương',
  'Lapis', 'Ngọc lục bảo', 'Gỗ vân sam', 'Nether', 'Gốm trắng', 'Gốm cam', 'Gốm tím', 'Gốm xanh nhạt',
  'Gốm vàng', 'Gốm xanh', 'Gốm hồng', 'Gốm xám', 'Gốm xám nhạt', 'Gốm ngọc', 'Gốm tím đậm', 'Gốm xanh đậm',
  'Gốm nâu', 'Gốm rêu', 'Gốm đỏ', 'Gốm đen', 'Crimson', 'Thân Crimson', 'Hyphae Crimson', 'Warped',
  'Thân Warped', 'Hyphae Warped', 'Wart Warped', 'Deepslate', 'Sắt thô', 'Địa y sáng', 'Crying Obsidian', 'Obsidian',
];
const LEGACY_TO_R8_UI = new Uint8Array([0, 253, 250, 45]);

function getTileColorRgba(code) {
  const b = code & 0xFF;
  if (b === 0) return [0, 0, 0, 0];
  const p = b * 4;
  return [MAP_PALETTE_RGBA[p], MAP_PALETTE_RGBA[p + 1], MAP_PALETTE_RGBA[p + 2], MAP_PALETTE_RGBA[p + 3]];
}

function getTileBlockStyle(code) {
  const b = code & 0xFF;
  if (b === 0) return null;
  const p = b * 4;
  return `rgb(${MAP_PALETTE_RGBA[p]},${MAP_PALETTE_RGBA[p + 1]},${MAP_PALETTE_RGBA[p + 2]})`;
}

function getLoadedBlockCodeAtWorld(wx, wz) {
  const rx = Math.floor(wx) - MAP_MIN_X;
  const rz = Math.floor(wz) - MAP_MIN_Z;
  if (rx < 0 || rx >= MAP_W || rz < 0 || rz >= MAP_H) return -1;
  const tx = rx >> 8;
  const tz = rz >> 8;
  const entry = tileCache.get(`${tx},${tz}`);
  if (entry && entry.buf) {
    return entry.buf[((rz & 255) << 8) | (rx & 255)];
  }
  if (overviewBuf) {
    const ox = rx >> 2;
    const oz = rz >> 2;
    if (ox >= 0 && ox < OVERVIEW_W && oz >= 0 && oz < OVERVIEW_H) {
      return overviewBuf[oz * OVERVIEW_W + ox];
    }
  }
  return -1;
}

function getBlockLabelFromCode(code) {
  if (code < 0) return '';
  if (code === 0) return ' • Block: Chưa quét';
  const name = MAP_COLOR_LABELS[code >>> 2] || 'Khác';
  return ` • Block: ${name}`;
}

function evictTileCacheIfNeeded(keepKeys) {
  if (tileCache.size <= TILE_CACHE_MAX) return;
  const entries = Array.from(tileCache.entries())
    .filter(([k]) => !keepKeys.has(k))
    .sort((a, b) => a[1].lastUsed - b[1].lastUsed);
  for (const [k, ent] of entries) {
    if (tileCache.size <= TILE_CACHE_MAX) break;
    if (ent.canvas && ent.canvas.parentNode) ent.canvas.parentNode.removeChild(ent.canvas);
    tileCache.delete(k);
  }
}

function ensureOverviewSurface() {
  const canvas = el('worldOverviewCanvas');
  if (!canvas) return null;
  if (canvas.width !== OVERVIEW_W || canvas.height !== OVERVIEW_H) {
    canvas.width = OVERVIEW_W;
    canvas.height = OVERVIEW_H;
    overviewCtx = null;
    overviewImgData = null;
    overviewImgU32 = null;
  }
  if (!overviewCtx || overviewCtx.canvas !== canvas) {
    overviewCtx = canvas.getContext('2d');
    overviewImgData = null;
    overviewImgU32 = null;
  }
  if (!overviewCtx) return null;
  if (!overviewImgData || overviewImgData.width !== OVERVIEW_W || overviewImgData.height !== OVERVIEW_H) {
    overviewImgData = overviewCtx.createImageData(OVERVIEW_W, OVERVIEW_H);
    overviewImgU32 = new Uint32Array(overviewImgData.data.buffer);
  }
  return { canvas, ctx: overviewCtx, imgData: overviewImgData, u32: overviewImgU32 };
}

function patchOverviewFromTile(tx, tz, buf) {
  if (!overviewBuf || !buf || buf.length !== TILE_BYTES) return;
  const oxBase = tx * 64;
  const ozBase = tz * 64;
  const cellW = Math.min(64, OVERVIEW_W - oxBase);
  const cellH = Math.min(64, OVERVIEW_H - ozBase);
  if (cellW <= 0 || cellH <= 0) return;

  const surf = ensureOverviewSurface();
  const dst32 = surf ? surf.u32 : null;
  const freq = overviewFreqScratch;
  const touched = overviewTouchedScratch;

  for (let cz = 0; cz < cellH; cz++) {
    const ovRow = (ozBase + cz) * OVERVIEW_W + oxBase;
    const baseZ = cz << 2;
    for (let cx = 0; cx < cellW; cx++) {
      const baseX = cx << 2;
      let cryByte = 0;
      let cryCount = 0;
      let obsByte = 0;
      let obsCount = 0;
      let touchedLen = 0;
      let bestByte = 0;
      let bestCount = 0;

      for (let dz = 0; dz < 4; dz++) {
        const rowOff = ((baseZ + dz) << 8) + baseX;
        for (let dx = 0; dx < 4; dx++) {
          const b = buf[rowOff + dx];
          if (b === 0) continue;
          const cid = b >>> 2;
          if (cid === 62) {
            if (cryByte === 0) cryByte = b;
            cryCount++;
          } else if (cid === 63) {
            if (obsByte === 0) obsByte = b;
            obsCount++;
          } else {
            const prev = freq[b];
            if (prev === 0) touched[touchedLen++] = b;
            const next = prev + 1;
            freq[b] = next;
            if (next > bestCount) {
              bestCount = next;
              bestByte = b;
            }
          }
        }
      }
      for (let t = 0; t < touchedLen; t++) {
        freq[touched[t]] = 0;
      }
      let chosen = bestByte;
      if (cryCount > 0 && obsCount > 0) {
        chosen = cryCount >= obsCount ? cryByte : obsByte;
      } else if (cryCount > 0) {
        chosen = cryByte;
      } else if (obsCount > 0) {
        chosen = obsByte;
      }
      const ovIdx = ovRow + cx;
      overviewBuf[ovIdx] = chosen;
      if (dst32) dst32[ovIdx] = MAP_PALETTE_U32[chosen];
    }
  }
  if (surf) {
    surf.ctx.putImageData(surf.imgData, 0, 0, oxBase, ozBase, cellW, cellH);
  }
}

function renderDecodedTileCanvas(tx, tz, buf, version) {
  const layer = el('tilesLayer');
  if (!layer) return null;
  const key = `${tx},${tz}`;
  let entry = tileCache.get(key);
  if (!entry) {
    const canvas = document.createElement('canvas');
    canvas.width = TILE_SIZE;
    canvas.height = TILE_SIZE;
    canvas.className = 'tile-canvas';
    canvas.style.left = `${((tx * TILE_SIZE) / MAP_W) * 100}%`;
    canvas.style.top = `${((tz * TILE_SIZE) / MAP_H) * 100}%`;
    canvas.style.width = `${(TILE_SIZE / MAP_W) * 100}%`;
    canvas.style.height = `${(TILE_SIZE / MAP_H) * 100}%`;
    const ctx = canvas.getContext('2d');
    const imgData = ctx.createImageData(TILE_SIZE, TILE_SIZE);
    const imgU32 = new Uint32Array(imgData.data.buffer);
    entry = { tx, tz, version, buf, canvas, ctx, imgData, imgU32, lastUsed: Date.now() };
    tileCache.set(key, entry);
    layer.appendChild(canvas);
  } else {
    entry.buf = buf;
    entry.version = version;
    entry.lastUsed = Date.now();
    if (!entry.canvas.parentNode) layer.appendChild(entry.canvas);
    if (!entry.imgData || !entry.imgU32) {
      entry.imgData = entry.ctx.createImageData(TILE_SIZE, TILE_SIZE);
      entry.imgU32 = new Uint32Array(entry.imgData.data.buffer);
    }
  }

  const dst32 = entry.imgU32;
  for (let idx = 0; idx < TILE_BYTES; idx++) {
    dst32[idx] = MAP_PALETTE_U32[buf[idx]];
  }
  entry.ctx.putImageData(entry.imgData, 0, 0);
  if (overviewBuf) {
    patchOverviewFromTile(tx, tz, buf);
  }
  return entry;
}

function openOverviewIdb() {
  if (overviewIdbPromise) return overviewIdbPromise;
  overviewIdbPromise = new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined' || !indexedDB || typeof indexedDB.open !== 'function') {
        resolve(null);
        return;
      }
      const req = indexedDB.open(OVERVIEW_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains(OVERVIEW_IDB_STORE)) {
            db.createObjectStore(OVERVIEW_IDB_STORE);
          }
        } catch {}
      };
      req.onsuccess = () => {
        const db = req.result;
        if (!db) {
          resolve(null);
          return;
        }
        db.onversionchange = () => {
          try { db.close(); } catch {}
          overviewIdbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return overviewIdbPromise;
}

function saveOverviewToIdb(version, buf, savedAt) {
  if (!buf || buf.length !== OVERVIEW_W * OVERVIEW_H || !Number.isFinite(version) || version <= 0) return;
  const snapshot = buf.slice();
  openOverviewIdb().then((db) => {
    if (!db) return;
    try {
      const tx = db.transaction(OVERVIEW_IDB_STORE, 'readwrite');
      tx.objectStore(OVERVIEW_IDB_STORE).put(
        { version: Number(version), buf: snapshot, savedAt: Number(savedAt) || Date.now() },
        OVERVIEW_IDB_KEY
      );
    } catch {}
  }).catch(() => {});
}

function clearOverviewIdb() {
  openOverviewIdb().then((db) => {
    if (!db) return;
    try {
      const tx = db.transaction(OVERVIEW_IDB_STORE, 'readwrite');
      tx.objectStore(OVERVIEW_IDB_STORE).delete(OVERVIEW_IDB_KEY);
    } catch {}
  }).catch(() => {});
}

function hydrateOverviewFromIdb() {
  if (overviewHydratePromise) return overviewHydratePromise;
  overviewHydratePromise = new Promise((resolve) => {
    openOverviewIdb().then((db) => {
      if (!db) {
        resolve(false);
        return;
      }
      try {
        const tx = db.transaction(OVERVIEW_IDB_STORE, 'readonly');
        const req = tx.objectStore(OVERVIEW_IDB_STORE).get(OVERVIEW_IDB_KEY);
        req.onsuccess = () => {
          try {
            const rec = req.result;
            if (!rec || !rec.buf) {
              resolve(false);
              return;
            }
            let bytes = null;
            if (rec.buf instanceof Uint8Array) {
              bytes = rec.buf;
            } else if (rec.buf instanceof ArrayBuffer) {
              bytes = new Uint8Array(rec.buf);
            } else if (ArrayBuffer.isView(rec.buf) && rec.buf.buffer) {
              bytes = new Uint8Array(rec.buf.buffer, rec.buf.byteOffset, rec.buf.byteLength);
            }
            const ver = Number(rec.version || 0);
            if (!bytes || bytes.byteLength !== OVERVIEW_W * OVERVIEW_H || !Number.isInteger(ver) || ver <= 0) {
              resolve(false);
              return;
            }
            if (overviewBuf && !overviewHydratedFromIdb) {
              resolve(true);
              return;
            }
            overviewBuf = bytes;
            overviewVersion = ver;
            overviewHydratedFromIdb = true;
            overviewStale = false;
            lastOverviewFetchAt = Number(rec.savedAt) || Date.now();
            renderWorldOverviewCanvas(overviewBuf);
            syncVisibleTiles();
            resolve(true);
          } catch {
            resolve(false);
          }
        };
        req.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    }).catch(() => resolve(false));
  });
  return overviewHydratePromise;
}

function renderWorldOverviewCanvas(buf) {
  if (!buf || buf.length !== OVERVIEW_W * OVERVIEW_H) return;
  const surf = ensureOverviewSurface();
  if (!surf) return;
  const dst32 = surf.u32;
  const total = OVERVIEW_W * OVERVIEW_H;
  for (let i = 0; i < total; i++) {
    dst32[i] = MAP_PALETTE_U32[buf[i]];
  }
  surf.ctx.putImageData(surf.imgData, 0, 0);
}

async function fetchWorldOverview(expectedVersion = 0) {
  if (overviewFetchPromise) return overviewFetchPromise;
  if (expectedVersion > 0 && overviewBuf && !overviewHydratedFromIdb && overviewVersion >= expectedVersion && !overviewStale) return;
  overviewInFlight = true;
  overviewStale = false;
  let fetchedOk = false;
  overviewFetchPromise = (async () => {
    try {
      const resp = await fetchWithTimeout('/api/tiles/overview', { cache: 'no-cache' }, 15000);
      if (resp.status === 204 || resp.status === 404) {
        overviewBuf = null;
        overviewVersion = 0;
        overviewHydratedFromIdb = false;
        overviewStale = false;
        overviewFailCount = 0;
        clearOverviewIdb();
        syncVisibleTiles();
        return;
      }
      if (!resp.ok) {
        overviewStale = true;
        throw new Error(`HTTP ${resp.status}`);
      }
      const arr = await resp.arrayBuffer();
      if (arr.byteLength !== OVERVIEW_W * OVERVIEW_H) {
        overviewStale = true;
        throw new Error('Invalid overview size');
      }
      overviewBuf = new Uint8Array(arr);
      overviewVersion = Number(resp.headers.get('x-overview-version')) || expectedVersion || (overviewVersion + 1);
      overviewHydratedFromIdb = false;
      lastOverviewFetchAt = Date.now();
      overviewFailCount = 0;
      fetchedOk = true;
      saveOverviewToIdb(overviewVersion, overviewBuf, lastOverviewFetchAt);
      renderWorldOverviewCanvas(overviewBuf);
      syncVisibleTiles();
    } catch {
      overviewStale = true;
      if (detail1x1Enabled && !replayActive && !isOffline && mapZoom < DETAIL_ZOOM_THRESHOLD) {
        const retryMs = Math.min(15000, 3000 * (2 ** Math.min(2, overviewFailCount++)));
        scheduleOverviewRefresh(Math.round(retryMs * (0.85 + Math.random() * 0.3)));
      }
    } finally {
      overviewInFlight = false;
      overviewFetchPromise = null;
      if (fetchedOk && overviewStale && detail1x1Enabled && !replayActive && mapZoom < DETAIL_ZOOM_THRESHOLD && !overviewRefreshTimer) {
        scheduleOverviewRefresh(OVERVIEW_LIVE_THROTTLE_MS);
      }
    }
  })();
  return overviewFetchPromise;
}

function scheduleOverviewRefresh(delayMs = OVERVIEW_LIVE_THROTTLE_MS) {
  overviewStale = true;
  if (document.hidden) return;
  if (overviewRefreshTimer) return;
  overviewRefreshTimer = setTimeout(() => {
    overviewRefreshTimer = null;
    if (document.hidden || !detail1x1Enabled || replayActive || mapZoom >= DETAIL_ZOOM_THRESHOLD) {
      overviewStale = true;
      return;
    }
    if (overviewInFlight) {
      overviewStale = true;
      scheduleOverviewRefresh(OVERVIEW_LIVE_THROTTLE_MS);
      return;
    }
    fetchWorldOverview(0);
  }, delayMs);
}

async function fetchTile(tx, tz, expectedVersion = 1) {
  const key = `${tx},${tz}`;
  if (tileInFlight.has(key)) return;
  tileInFlight.add(key);
  let receivedVersion = 0;
  try {
    const resp = await fetchWithTimeout(`/api/tiles/${tx}/${tz}`, { cache: 'no-cache' }, 12000);
    if (resp.status === 204 || resp.status === 404) {
      const curMeta = tileIndex[key];
      if (curMeta && curMeta.v <= expectedVersion && !tileCache.has(key)) {
        delete tileIndex[key];
      }
      return;
    }
    if (!resp.ok) return;
    const arr = await resp.arrayBuffer();
    if (arr.byteLength !== TILE_BYTES) return;
    const buf = new Uint8Array(arr);
    const v = Number(resp.headers.get('x-tile-version')) || expectedVersion;
    receivedVersion = v;
    renderDecodedTileCanvas(tx, tz, buf, v);
  } catch {} finally {
    tileInFlight.delete(key);
    const curMeta = tileIndex[key];
    if (receivedVersion > 0 && curMeta && curMeta.v > receivedVersion) {
      scheduleTileSync();
    }
  }
}

async function fetchTilesBatch(items) {
  if (!Array.isArray(items) || items.length === 0) return;
  const batch = [];
  for (const it of items) {
    if (batch.length >= TILE_BATCH_MAX) break;
    if (!tileInFlight.has(it.key)) {
      tileInFlight.add(it.key);
      batch.push(it);
    }
  }
  if (batch.length === 0) return;

  const keysParam = batch.map((it) => `${it.tx},${it.tz}`).join(';');
  const receivedVersions = new Map();
  let fallback = false;
  try {
    const resp = await fetchWithTimeout(`/api/tiles/batch?keys=${keysParam}`, { cache: 'no-cache' }, 18000);
    if (resp.status === 204) {
      tileRetryFailCount = 0;
      for (const it of batch) {
        const curMeta = tileIndex[it.key];
        if (curMeta && curMeta.v <= it.v && !tileCache.has(it.key)) {
          delete tileIndex[it.key];
        }
      }
      return;
    }
    if (resp.status !== 200) {
      fallback = true;
      return;
    }
    const arr = await resp.arrayBuffer();
    if (arr.byteLength < 2) {
      fallback = true;
      return;
    }
    const bytes = new Uint8Array(arr);
    const view = new DataView(arr);
    const count = view.getUint16(0, false);
    const ENTRY_HEADER_BYTES = 6;
    const ENTRY_TOTAL_BYTES = ENTRY_HEADER_BYTES + TILE_BYTES;
    if (arr.byteLength < 2 + count * ENTRY_TOTAL_BYTES) {
      fallback = true;
      return;
    }
    let off = 2;
    for (let i = 0; i < count; i++) {
      const tx = view.getUint8(off);
      const tz = view.getUint8(off + 1);
      const version = view.getUint32(off + 2, false);
      off += ENTRY_HEADER_BYTES;
      const buf = new Uint8Array(TILE_BYTES);
      buf.set(bytes.subarray(off, off + TILE_BYTES));
      off += TILE_BYTES;
      if (tx < TILES_X && tz < TILES_Z) {
        const k = `${tx},${tz}`;
        receivedVersions.set(k, version);
        renderDecodedTileCanvas(tx, tz, buf, version);
      }
    }
    tileRetryFailCount = 0;
    for (const it of batch) {
      if (!receivedVersions.has(it.key)) {
        const curMeta = tileIndex[it.key];
        if (curMeta && curMeta.v <= it.v && !tileCache.has(it.key)) {
          delete tileIndex[it.key];
        }
      }
    }
  } catch {
    if (!isOffline && !fallback && !tileRetryTimer && tileRetryFailCount < 3) {
      const base = Math.min(10000, 2500 * (2 ** tileRetryFailCount++));
      const delay = Math.round(base * (0.85 + Math.random() * 0.3));
      tileRetryTimer = setTimeout(() => {
        tileRetryTimer = null;
        if (!isOffline && detail1x1Enabled && !replayActive && mapZoom >= DETAIL_ZOOM_THRESHOLD) {
          syncVisibleTiles();
        }
      }, delay);
    }
  } finally {
    for (const it of batch) {
      tileInFlight.delete(it.key);
    }
    if (fallback) {
      for (const it of batch) {
        fetchTile(it.tx, it.tz, it.v);
      }
    } else if (receivedVersions.size > 0) {
      let needsResync = false;
      for (const [k, rv] of receivedVersions.entries()) {
        const curMeta = tileIndex[k];
        if (curMeta && curMeta.v > rv) {
          needsResync = true;
          break;
        }
      }
      if (needsResync) scheduleTileSync();
    }
  }
}

async function fetchTileIndex() {
  if (!detail1x1Enabled || document.hidden) {
    overviewStale = true;
    return;
  }
  if (tileIndexFetchPromise) return tileIndexFetchPromise;
  tileIndexFetchPromise = (async () => {
    try {
      const [data] = await Promise.all([
        api('/api/tiles/index', { timeoutMs: 8000 }),
        overviewHydratePromise
          ? Promise.race([overviewHydratePromise, new Promise((r) => setTimeout(r, 250))])
          : Promise.resolve(false),
      ]);
      if (data && data.tiles && typeof data.tiles === 'object') {
        tileIndex = data.tiles;
        totalBlocks1x1 = Number(data.total_blocks_1x1 || 0);
        const ov = Number(data.overview_version || 0);
        if (totalBlocks1x1 <= 0) {
          if (overviewBuf || overviewVersion > 0) {
            overviewBuf = null;
            overviewVersion = 0;
            overviewHydratedFromIdb = false;
            overviewStale = false;
            clearOverviewIdb();
          }
        } else if (overviewBuf && overviewHydratedFromIdb && ov === overviewVersion) {
          overviewHydratedFromIdb = false;
          overviewStale = false;
        } else if (!overviewBuf || ov > overviewVersion || (overviewHydratedFromIdb && ov > 0 && ov !== overviewVersion)) {
          if (overviewBuf && !overviewHydratedFromIdb && (mapZoom >= DETAIL_ZOOM_THRESHOLD || document.hidden)) {
            overviewStale = true;
          } else if (!document.hidden && detail1x1Enabled) {
            fetchWorldOverview(ov);
          }
        }
        syncVisibleTiles();
      }
    } catch {} finally {
      tileIndexFetchPromise = null;
    }
  })();
  return tileIndexFetchPromise;
}

function applyLiveTileVersions(tileVersions) {
  if (!tileVersions || typeof tileVersions !== 'object') return;
  let anyChanged = false;
  for (const [k, v] of Object.entries(tileVersions)) {
    const nextV = Number(v) || 1;
    const prev = tileIndex[k];
    if (!prev || prev.v < nextV) {
      tileIndex[k] = { v: nextV, n: prev ? prev.n : 1 };
      anyChanged = true;
    }
  }
  if (!anyChanged) return;
  overviewStale = true;
  if (detail1x1Enabled && !replayActive) {
    if (mapZoom >= DETAIL_ZOOM_THRESHOLD) {
      scheduleTileSync();
    } else {
      scheduleOverviewRefresh(OVERVIEW_LIVE_THROTTLE_MS);
    }
  }
}

function applyLiveBlocksFlat(flat, tileVersions) {
  if (!Array.isArray(flat) || flat.length < 3) return;
  if (tileVersions && typeof tileVersions === 'object') {
    for (const [k, v] of Object.entries(tileVersions)) {
      const nextV = Number(v) || 1;
      const prev = tileIndex[k];
      if (!prev || prev.v < nextV) {
        tileIndex[k] = { v: nextV, n: prev ? prev.n : 1 };
      }
    }
  }
  const now = Date.now();
  const dirtyTiles = new Map();
  let ovDirty = null;
  for (let i = 0; i + 2 < flat.length; i += 3) {
    const wx = Number(flat[i]);
    const wz = Number(flat[i + 1]);
    const rawCode = Number(flat[i + 2]) & 0xFF;
    const code = rawCode <= 3 ? LEGACY_TO_R8_UI[rawCode] : rawCode;
    if (!Number.isInteger(wx) || !Number.isInteger(wz)) continue;
    const rx = wx - MAP_MIN_X;
    const rz = wz - MAP_MIN_Z;
    if (rx < 0 || rx >= MAP_W || rz < 0 || rz >= MAP_H) continue;
    const tx = rx >> 8;
    const tz = rz >> 8;
    const key = `${tx},${tz}`;
    if (!tileIndex[key] && code > 0) {
      tileIndex[key] = { v: 1, n: 1 };
    }
    const entry = tileCache.get(key);
    if (!entry) {
      if (overviewBuf && code > 0) {
        const cid = code >>> 2;
        if (cid === 62 || cid === 63) {
          const ox = rx >> 2;
          const oz = rz >> 2;
          const ovIdx = oz * OVERVIEW_W + ox;
          if (overviewBuf[ovIdx] !== code) {
            overviewBuf[ovIdx] = code;
            const surf = ensureOverviewSurface();
            if (surf) {
              surf.u32[ovIdx] = MAP_PALETTE_U32[code];
              if (!ovDirty) ovDirty = { minX: ox, minZ: oz, maxX: ox, maxZ: oz };
              else {
                if (ox < ovDirty.minX) ovDirty.minX = ox;
                if (oz < ovDirty.minZ) ovDirty.minZ = oz;
                if (ox > ovDirty.maxX) ovDirty.maxX = ox;
                if (oz > ovDirty.maxZ) ovDirty.maxZ = oz;
              }
            }
          }
        }
      }
      continue;
    }
    const lx = rx & 255;
    const lz = rz & 255;
    const idx = (lz << 8) | lx;
    entry.buf[idx] = code;
    if (entry.imgU32) entry.imgU32[idx] = MAP_PALETTE_U32[code];
    entry.lastUsed = now;
    if (tileVersions && tileVersions[key] != null) {
      const nextV = Number(tileVersions[key]) || 0;
      if (nextV > entry.version) entry.version = nextV;
    }
    let dirty = dirtyTiles.get(entry);
    if (!dirty) {
      dirty = { minX: lx, minZ: lz, maxX: lx, maxZ: lz };
      dirtyTiles.set(entry, dirty);
    } else {
      if (lx < dirty.minX) dirty.minX = lx;
      if (lz < dirty.minZ) dirty.minZ = lz;
      if (lx > dirty.maxX) dirty.maxX = lx;
      if (lz > dirty.maxZ) dirty.maxZ = lz;
    }
  }
  if (ovDirty) {
    const surf = ensureOverviewSurface();
    if (surf) {
      surf.ctx.putImageData(surf.imgData, 0, 0, ovDirty.minX, ovDirty.minZ, ovDirty.maxX - ovDirty.minX + 1, ovDirty.maxZ - ovDirty.minZ + 1);
    }
  }
  if (dirtyTiles.size > 0) {
    for (const [ent, d] of dirtyTiles.entries()) {
      if (ent.imgData && ent.ctx) {
        ent.ctx.putImageData(ent.imgData, 0, 0, d.minX, d.minZ, d.maxX - d.minX + 1, d.maxZ - d.minZ + 1);
      }
      if (overviewBuf) {
        patchOverviewFromTile(ent.tx, ent.tz, ent.buf);
      }
    }
  }
  overviewStale = true;
  if (detail1x1Enabled && !replayActive) {
    if (mapZoom >= DETAIL_ZOOM_THRESHOLD) {
      scheduleTileSync();
    } else {
      scheduleOverviewRefresh(OVERVIEW_LIVE_THROTTLE_MS);
    }
  }
}

function scheduleTileSync() {
  if (document.hidden) return;
  if (tileSyncTimer) return;
  tileSyncTimer = setTimeout(() => {
    tileSyncTimer = null;
    if (document.hidden) return;
    syncVisibleTiles();
  }, 80);
}

function syncVisibleTiles() {
  const overviewShown = detail1x1Enabled && !replayActive && overviewBuf !== null;
  if (overviewShown !== lastOverviewShown) {
    lastOverviewShown = overviewShown;
    el('worldOverviewCanvas')?.classList.toggle('hidden-layer', !overviewShown);
    el('builtCanvas')?.classList.toggle('world-map-underlay', overviewShown);
  }
  const layer = el('tilesLayer');
  const stage = el('mapStage');
  if (!layer || !stage) return;
  const active = detail1x1Enabled && mapZoom >= DETAIL_ZOOM_THRESHOLD && !replayActive;
  const transitionedFromDetail = wasDetailZoom && !active;
  wasDetailZoom = active;
  if (active !== lastTilesLayerActive) {
    lastTilesLayerActive = active;
    layer.classList.toggle('hidden-layer', !active);
  }
  renderBlockGrid();
  if (!active) {
    if (detail1x1Enabled && !replayActive && !document.hidden && overviewStale) {
      const ovAge = Date.now() - lastOverviewFetchAt;
      if (!overviewBuf || ovAge >= OVERVIEW_LIVE_THROTTLE_MS) {
        if (overviewRefreshTimer) {
          clearTimeout(overviewRefreshTimer);
          overviewRefreshTimer = null;
        }
        fetchWorldOverview(0);
      } else if (!overviewRefreshTimer && !overviewInFlight) {
        scheduleOverviewRefresh(Math.max(5000, OVERVIEW_LIVE_THROTTLE_MS - ovAge));
      }
    }
    return;
  }

  const size = getStageContentSize(stage);
  const sw = size.width || 1;
  const sh = size.height || 1;
  const u0 = Math.max(0, -mapPanX / (sw * mapZoom));
  const v0 = Math.max(0, -mapPanY / (sh * mapZoom));
  const u1 = Math.min(1, (sw - mapPanX) / (sw * mapZoom));
  const v1 = Math.min(1, (sh - mapPanY) / (sh * mapZoom));

  const tx0 = Math.max(0, Math.floor((u0 * MAP_W) / TILE_SIZE));
  const tx1 = Math.min(TILES_X - 1, Math.floor((u1 * MAP_W) / TILE_SIZE));
  const tz0 = Math.max(0, Math.floor((v0 * MAP_H) / TILE_SIZE));
  const tz1 = Math.min(TILES_Z - 1, Math.floor((v1 * MAP_H) / TILE_SIZE));

  const keep = new Set();
  const toFetch = [];
  const now = Date.now();
  for (let tx = tx0; tx <= tx1; tx++) {
    for (let tz = tz0; tz <= tz1; tz++) {
      const key = `${tx},${tz}`;
      const meta = tileIndex[key];
      if (!meta || meta.n <= 0) continue;
      keep.add(key);
      const cached = tileCache.get(key);
      if (cached) {
        cached.lastUsed = now;
        if (cached.version < meta.v && !tileInFlight.has(key)) {
          toFetch.push({ tx, tz, key, v: meta.v });
        }
      } else if (!tileInFlight.has(key)) {
        toFetch.push({ tx, tz, key, v: meta.v });
      }
    }
  }
  evictTileCacheIfNeeded(keep);
  for (let i = 0; i < toFetch.length; i += TILE_BATCH_MAX) {
    fetchTilesBatch(toFetch.slice(i, i + TILE_BATCH_MAX));
  }
}

function invalidateStageRect(includeBorders = false) {
  stageRectDirty = true;
  if (includeBorders) stageBordersDirty = true;
}

function getStageContentRect(stage) {
  if (!stage) return cachedStageRect;
  if (!stageRectDirty && cachedStageRect.width > 0 && cachedStageRect.height > 0) {
    return cachedStageRect;
  }
  const sr = stage.getBoundingClientRect();
  if (stageBordersDirty) {
    const cs = getComputedStyle(stage);
    cachedStageBorders.bl = parseFloat(cs.borderLeftWidth) || 0;
    cachedStageBorders.br = parseFloat(cs.borderRightWidth) || 0;
    cachedStageBorders.bt = parseFloat(cs.borderTopWidth) || 0;
    cachedStageBorders.bb = parseFloat(cs.borderBottomWidth) || 0;
    stageBordersDirty = false;
  }
  cachedStageRect = {
    left: sr.left + cachedStageBorders.bl,
    top: sr.top + cachedStageBorders.bt,
    width: Math.max(0, sr.width - cachedStageBorders.bl - cachedStageBorders.br),
    height: Math.max(0, sr.height - cachedStageBorders.bt - cachedStageBorders.bb),
  };
  stageRectDirty = false;
  return cachedStageRect;
}

function getStageContentSize(stage) {
  if (cachedStageRect.width > 0 && cachedStageRect.height > 0 && !stageBordersDirty) {
    return cachedStageRect;
  }
  return getStageContentRect(stage);
}

function renderBlockGrid() {
  const canvas = el('blockGridCanvas');
  const stage = el('mapStage');
  if (!canvas || !stage) return;
  const showBlock = detail1x1Enabled && mapZoom >= 10 && !replayActive;
  const showChunk = detail1x1Enabled && mapZoom >= 6 && !replayActive;
  if (!showChunk) {
    if (lastBlockGridHidden !== true) {
      canvas.classList.add('hidden-layer');
      lastBlockGridHidden = true;
      lastBlockGridKey = '';
    }
    return;
  }
  if (lastBlockGridHidden !== false) {
    canvas.classList.remove('hidden-layer');
    lastBlockGridHidden = false;
  }
  const cr = getStageContentSize(stage);
  const w = Math.max(1, cr.width || stage.clientWidth);
  const h = Math.max(1, cr.height || stage.clientHeight);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const gridKey = `${w}|${h}|${dpr}|${mapZoom}|${mapPanX}|${mapPanY}|${showBlock ? 1 : 0}`;
  if (gridKey === lastBlockGridKey) return;
  lastBlockGridKey = gridKey;
  const snap = dpr <= 1 ? (v) => Math.round(v) + 0.5 : (v) => v;
  const tw = Math.max(1, Math.round(w * dpr));
  const th = Math.max(1, Math.round(h * dpr));
  if (canvas.width !== tw || canvas.height !== th) {
    canvas.width = tw;
    canvas.height = th;
    blockGridCtx = null;
  }
  if (!blockGridCtx || blockGridCtx.canvas !== canvas) blockGridCtx = canvas.getContext('2d');
  const ctx = blockGridCtx;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const pxPerBlockX = (w * mapZoom) / MAP_W;
  const pxPerBlockZ = (h * mapZoom) / MAP_H;
  const wx0 = MAP_MIN_X + (-mapPanX / pxPerBlockX);
  const wz0 = MAP_MIN_Z + (-mapPanY / pxPerBlockZ);
  const wx1 = wx0 + w / pxPerBlockX;
  const wz1 = wz0 + h / pxPerBlockZ;

  if (showBlock && pxPerBlockX >= 1.5 && pxPerBlockZ >= 1.5) {
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    const sx0 = Math.max(MAP_MIN_X, Math.floor(wx0));
    const sx1 = Math.min(MAP_MIN_X + MAP_W, Math.ceil(wx1));
    for (let wx = sx0; wx <= sx1; wx++) {
      const x = snap((wx - MAP_MIN_X) * pxPerBlockX + mapPanX);
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    const sz0 = Math.max(MAP_MIN_Z, Math.floor(wz0));
    const sz1 = Math.min(MAP_MIN_Z + MAP_H, Math.ceil(wz1));
    for (let wz = sz0; wz <= sz1; wz++) {
      const y = snap((wz - MAP_MIN_Z) * pxPerBlockZ + mapPanY);
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();
  }

  ctx.strokeStyle = 'rgba(52, 211, 189, 0.22)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  const cx0 = Math.max(MAP_MIN_X, Math.floor(wx0 / 16) * 16);
  const cx1 = Math.min(MAP_MIN_X + MAP_W, Math.ceil(wx1 / 16) * 16);
  for (let wx = cx0; wx <= cx1; wx += 16) {
    const x = snap((wx - MAP_MIN_X) * pxPerBlockX + mapPanX);
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
  }
  const cz0 = Math.max(MAP_MIN_Z, Math.floor(wz0 / 16) * 16);
  const cz1 = Math.min(MAP_MIN_Z + MAP_H, Math.ceil(wz1 / 16) * 16);
  for (let wz = cz0; wz <= cz1; wz += 16) {
    const y = snap((wz - MAP_MIN_Z) * pxPerBlockZ + mapPanY);
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
  }
  ctx.stroke();
}

// ==================== MAP ZOOM, PAN & TOUCH PINCH ====================

let focusMapOnPos = null;
function setupMapInteractions() {
  const stage = el('mapStage');
  const viewport = el('mapViewport');
  const hud = el('mapHud');
  const zoomLabel = el('zoomLabel');
  if (!stage || !viewport) return;

  function clampPan() {
    const cr = getStageContentSize(stage);
    const sw = cr.width;
    const sh = cr.height;
    if (sw <= 0 || sh <= 0) return;
    const minX = sw - sw * mapZoom;
    const minY = sh - sh * mapZoom;
    mapPanX = Math.min(0, Math.max(minX, mapPanX));
    mapPanY = Math.min(0, Math.max(minY, mapPanY));
  }

  const zoomInBtn = el('zoomInBtn');
  const zoomOutBtn = el('zoomOutBtn');
  const crispLayers = [el('gridOverlay'), el('waypointsLayer'), el('markersLayer')];
  let rafPending = false;
  let lastLayoutZoom = mapZoom;
  let lastAppliedZoom = -1;
  let lastAppliedPanX = NaN;
  let lastAppliedPanY = NaN;
  let lastAppliedW = -1;
  let lastAppliedH = -1;
  let lastAppliedLabel = '';
  function applyTransform() {
    clampPan();
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      const cr = getStageContentSize(stage);
      const sw = cr.width;
      const sh = cr.height;
      const zoomChanged = Math.abs(mapZoom - lastAppliedZoom) > 1e-6;
      const sizeChanged = sw !== lastAppliedW || sh !== lastAppliedH;
      const panChanged = Math.abs(mapPanX - lastAppliedPanX) > 1e-4 || Math.abs(mapPanY - lastAppliedPanY) > 1e-4;
      if (!zoomChanged && !sizeChanged && !panChanged) return;
      lastAppliedZoom = mapZoom;
      lastAppliedPanX = mapPanX;
      lastAppliedPanY = mapPanY;
      lastAppliedW = sw;
      lastAppliedH = sh;

      viewport.style.transform = `translate3d(${mapPanX}px, ${mapPanY}px, 0) scale(${mapZoom})`;
      const layerTf = `translate3d(${mapPanX}px, ${mapPanY}px, 0)`;
      if (zoomChanged || sizeChanged) {
        viewport.style.setProperty('--zoom', String(mapZoom));
        viewport.style.setProperty('--inv-zoom', String(Math.max(0.03125, 1 / mapZoom)));
        const layerW = `${sw * mapZoom}px`;
        const layerH = `${sh * mapZoom}px`;
        for (const layer of crispLayers) {
          if (!layer) continue;
          layer.style.width = layerW;
          layer.style.height = layerH;
          layer.style.transform = layerTf;
        }
      } else {
        for (const layer of crispLayers) {
          if (!layer) continue;
          layer.style.transform = layerTf;
        }
      }
      if (zoomLabel) {
        const nextLbl = `${mapZoom.toFixed(1)}×`;
        if (nextLbl !== lastAppliedLabel) {
          lastAppliedLabel = nextLbl;
          zoomLabel.textContent = nextLbl;
        }
      }
      if (zoomChanged) {
        if (zoomInBtn) zoomInBtn.disabled = mapZoom >= MAX_MAP_ZOOM - 0.001;
        if (zoomOutBtn) zoomOutBtn.disabled = mapZoom <= 1.001;
      }
      if (Math.abs(mapZoom - lastLayoutZoom) > 1e-4) {
        lastLayoutZoom = mapZoom;
        layoutBotLabels();
      }
      renderBlockGrid();
      scheduleTileSync();
    });
  }

  function zoomAt(nextZoom, clientX, clientY) {
    const rect = getStageContentRect(stage);
    if (!rect || rect.width <= 0 || rect.height <= 0) return false;
    const ox = clientX - rect.left;
    const oy = clientY - rect.top;
    const clamped = Math.max(1, Math.min(MAX_MAP_ZOOM, nextZoom));
    if (Math.abs(clamped - mapZoom) < 1e-6) return false;
    const ratio = clamped / mapZoom;
    mapPanX = ox - (ox - mapPanX) * ratio;
    mapPanY = oy - (oy - mapPanY) * ratio;
    mapZoom = clamped;
    applyTransform();
    return true;
  }

  let lastHudText = '';
  function updateHudAt(clientX, clientY) {
    if (!hud) return;
    const rect = getStageContentRect(stage);
    if (rect.width <= 0 || rect.height <= 0) return;
    const u = (clientX - rect.left - mapPanX) / (rect.width * mapZoom);
    const v = (clientY - rect.top - mapPanY) / (rect.height * mapZoom);
    if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
      const wx = Math.round(MAP_MIN_X + u * MAP_W);
      const wz = Math.round(MAP_MIN_Z + v * MAP_H);
      const col = Math.min(4, Math.max(1, Math.floor(u * 4) + 1));
      const row = Math.min(4, Math.max(1, Math.floor(v * 4) + 1));
      const rid = `R${row}C${col}`;
      const reg = state.regions.find((x) => x.id === rid);
      const regPct = reg && reg.total_blocks > 0 ? ((reg.placed_blocks / reg.total_blocks) * 100).toFixed(1) : null;
      const bCode = detail1x1Enabled ? getLoadedBlockCodeAtWorld(wx, wz) : -1;
      const bLabel = getBlockLabelFromCode(bCode);
      const extra = reg ? ` (${regPct}% • ${STATUS_LABEL[reg.status] || reg.status})` : '';
      const nextText = `X: ${wx} | Y: 319 | Z: ${wz} (Nether ${Math.round(wx / 8)}, ${Math.round(wz / 8)}) • Khu: ${rid}${extra}${bLabel}`;
      if (nextText !== lastHudText) {
        lastHudText = nextText;
        hud.textContent = nextText;
      }
    }
  }

  let panReleaseTimer = 0;
  function pulseMapPanning() {
    stage.classList.add('is-panning');
    clearTimeout(panReleaseTimer);
    panReleaseTimer = setTimeout(() => {
      if (!dragging && activePointers.size < 2) stage.classList.remove('is-panning');
    }, 140);
  }

  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (!e.deltaY) return;
    pulseMapPanning();
    const modeScale = e.deltaMode === 1 ? 16 : (e.deltaMode === 2 ? 240 : 1);
    const normDelta = Math.max(-180, Math.min(180, e.deltaY * modeScale));
    const factor = Math.exp(-normDelta * 0.0022);
    zoomAt(mapZoom * factor, e.clientX, e.clientY);
    updateHudAt(e.clientX, e.clientY);
  }, { passive: false });

  stage.addEventListener('dblclick', (e) => {
    if (e.target.closest('.bot-marker') || e.target.closest('.wp-marker') || e.target.closest('.stranger-marker') || measureMode || pinMode) return;
    pulseMapPanning();
    const next = mapZoom < 2.5 ? 3.2 : (mapZoom < 9 ? 12 : 1);
    zoomAt(next, e.clientX, e.clientY);
  });

  function clientToWorld(clientX, clientY) {
    const rect = getStageContentRect(stage);
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    const u = Math.max(0, Math.min(1, (clientX - rect.left - mapPanX) / (w * mapZoom)));
    const v = Math.max(0, Math.min(1, (clientY - rect.top - mapPanY) / (h * mapZoom)));
    return {
      x: Math.round(MAP_MIN_X + u * MAP_W),
      z: Math.round(MAP_MIN_Z + v * MAP_H),
    };
  }

  stage.addEventListener('click', (e) => {
    if (mapDragMoved || e.target.closest('.bot-marker') || e.target.closest('.wp-marker') || e.target.closest('.stranger-marker')) return;
    if (measureMode) {
      const pt = clientToWorld(e.clientX, e.clientY);
      if (measurePoints.length >= 2) measurePoints = [pt];
      else measurePoints.push(pt);
      renderMeasureOverlay();
      return;
    }
    if (pinMode) {
      const pt = clientToWorld(e.clientX, e.clientY);
      openWaypointModal(null, { x: pt.x, y: 319, z: pt.z });
    }
  });

  const activePointers = new Map();
  let dragging = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let panStartX = 0;
  let panStartY = 0;
  let pinchStartDist = 0;
  let pinchStartZoom = 1;
  let lastPinchMidX = 0;
  let lastPinchMidY = 0;

  stage.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    mapDragMoved = false;
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (activePointers.size === 2) {
      const [p1, p2] = Array.from(activePointers.values());
      pinchStartDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      pinchStartZoom = mapZoom;
      lastPinchMidX = (p1.x + p2.x) / 2;
      lastPinchMidY = (p1.y + p2.y) / 2;
      dragging = false;
      stage.classList.remove('dragging');
      clearTimeout(panReleaseTimer);
      stage.classList.add('is-panning');
      return;
    }
    if (mapZoom <= 1) return;
    dragging = true;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    panStartX = mapPanX;
    panStartY = mapPanY;
    clearTimeout(panReleaseTimer);
    stage.classList.add('dragging', 'is-panning');
  });

  window.addEventListener('pointermove', (e) => {
    if (activePointers.has(e.pointerId)) {
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    if (activePointers.size === 2 && pinchStartDist > 10) {
      const [p1, p2] = Array.from(activePointers.values());
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const midX = (p1.x + p2.x) / 2;
      const midY = (p1.y + p2.y) / 2;
      const dMidX = midX - lastPinchMidX;
      const dMidY = midY - lastPinchMidY;
      mapPanX += dMidX;
      mapPanY += dMidY;
      lastPinchMidX = midX;
      lastPinchMidY = midY;
      const zoomed = zoomAt(pinchStartZoom * (dist / pinchStartDist), midX, midY);
      if (!zoomed && (dMidX !== 0 || dMidY !== 0)) applyTransform();
      mapDragMoved = true;
      return;
    }
    if (dragging) {
      const dx = e.clientX - dragStartX;
      const dy = e.clientY - dragStartY;
      if (Math.hypot(dx, dy) > 5) mapDragMoved = true;
      mapPanX = panStartX + dx;
      mapPanY = panStartY + dy;
      applyTransform();
    }
  });

  function endPointer(e) {
    activePointers.delete(e.pointerId);
    if (activePointers.size < 2) pinchStartDist = 0;
    if (activePointers.size === 1 && mapZoom > 1) {
      const [rem] = Array.from(activePointers.values());
      dragging = true;
      dragStartX = rem.x;
      dragStartY = rem.y;
      panStartX = mapPanX;
      panStartY = mapPanY;
      stage.classList.add('dragging');
    } else if (dragging && (activePointers.size === 0 || mapZoom <= 1)) {
      dragging = false;
      stage.classList.remove('dragging');
    }
    if (!dragging && activePointers.size < 2) {
      clearTimeout(panReleaseTimer);
      stage.classList.remove('is-panning');
    }
    if (activePointers.size === 0 && mapDragMoved) {
      setTimeout(() => { mapDragMoved = false; }, 0);
    }
  }
  window.addEventListener('pointerup', endPointer);
  window.addEventListener('pointercancel', endPointer);
  window.addEventListener('blur', () => {
    activePointers.clear();
    pinchStartDist = 0;
    dragging = false;
    mapDragMoved = false;
    clearTimeout(panReleaseTimer);
    stage.classList.remove('dragging', 'is-panning');
  });

  stage.addEventListener('mouseenter', () => invalidateStageRect(false));
  stage.addEventListener('mousemove', (e) => updateHudAt(e.clientX, e.clientY));
  stage.addEventListener('mouseleave', () => {
    lastHudText = getDefaultMapHudText();
    if (hud) hud.textContent = lastHudText;
  });
  window.addEventListener('scroll', () => invalidateStageRect(false), { passive: true });
  if (hud) {
    lastHudText = getDefaultMapHudText();
    hud.textContent = lastHudText;
  }

  reclampMapPan = () => {
    invalidateStageRect(true);
    applyTransform();
  };

  let lastStageW = stage.clientWidth;
  let lastStageH = stage.clientHeight;
  if (typeof ResizeObserver !== 'undefined') {
    const mapRo = new ResizeObserver(() => {
      invalidateStageRect(true);
      const cr = getStageContentRect(stage);
      const nextW = cr.width;
      const nextH = cr.height;
      if (nextW > 0 && nextH > 0 && lastStageW > 0 && lastStageH > 0
          && (nextW !== lastStageW || nextH !== lastStageH)) {
        mapPanX *= nextW / lastStageW;
        mapPanY *= nextH / lastStageH;
      }
      if (nextW > 0 && nextH > 0) {
        lastStageW = nextW;
        lastStageH = nextH;
      }
      applyTransform();
    });
    mapRo.observe(stage);
  }

  zoomInBtn?.addEventListener('click', () => {
    pulseMapPanning();
    const r = getStageContentRect(stage);
    zoomAt(mapZoom * 1.4, r.left + r.width / 2, r.top + r.height / 2);
  });
  zoomOutBtn?.addEventListener('click', () => {
    pulseMapPanning();
    const r = getStageContentRect(stage);
    zoomAt(mapZoom / 1.4, r.left + r.width / 2, r.top + r.height / 2);
  });
  el('zoomResetBtn')?.addEventListener('click', () => {
    pulseMapPanning();
    mapZoom = 1;
    mapPanX = 0;
    mapPanY = 0;
    applyTransform();
  });

  focusMapOnPos = (wx, wz, targetZoom = 2.6) => {
    const rect = getStageContentRect(stage);
    if (!rect.width || !rect.height) return;
    pulseMapPanning();
    const u = Math.min(1, Math.max(0, (wx - MAP_MIN_X) / MAP_W));
    const v = Math.min(1, Math.max(0, (wz - MAP_MIN_Z) / MAP_H));
    mapZoom = Math.min(MAX_MAP_ZOOM, Math.max(mapZoom, targetZoom));
    mapPanX = rect.width * 0.5 - u * rect.width * mapZoom;
    mapPanY = rect.height * 0.5 - v * rect.height * mapZoom;
    applyTransform();
  };
}

// ==================== SPARKLINE HOVER TOOLTIP ====================

(function initSparklineTooltip() {
  const canvas = el('speedSparkline');
  const tip = el('sparklineTip');
  if (!canvas || !tip) return;
  const wrap = el('sparklineWrap') || canvas.parentElement || canvas;
  let cachedRect = null;
  let cachedWrapRect = null;
  let cachedTipW = 0;
  canvas.addEventListener('mouseenter', () => {
    cachedRect = canvas.getBoundingClientRect();
    cachedWrapRect = wrap.getBoundingClientRect();
  });
  canvas.addEventListener('mousemove', (e) => {
    if (speedHistory.length === 0) return;
    const rect = cachedRect || (cachedRect = canvas.getBoundingClientRect());
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const idx = Math.round(ratio * (speedHistory.length - 1));
    if (idx !== hoveredSparkIdx) {
      hoveredSparkIdx = idx;
      const pt = speedHistory[idx];
      tip.textContent = `${fmt(pt.bpm)} b/phút • ${pt.online || 0} bot • ${formatClock(pt.ts)}`;
      tip.classList.remove('hidden');
      cachedTipW = 0;
      renderSpeedSparkline();
    }
    cachedTipW = positionTipClamped(tip, wrap, e.clientX, 6, cachedWrapRect || (cachedWrapRect = wrap.getBoundingClientRect()), cachedTipW);
  });
  canvas.addEventListener('mouseleave', () => {
    cachedRect = null;
    cachedWrapRect = null;
    cachedTipW = 0;
    hoveredSparkIdx = -1;
    tip.classList.add('hidden');
    renderSpeedSparkline();
  });
})();

(function initHistoryTooltipAndResize() {
  const canvas = el('historyChart');
  const tip = el('historyTip');
  if (canvas && tip) {
    const wrap = el('historyWrap') || canvas.parentElement || canvas;
    let cachedRect = null;
    let cachedWrapRect = null;
    let cachedTipW = 0;
    canvas.addEventListener('mouseenter', () => {
      cachedRect = canvas.getBoundingClientRect();
      cachedWrapRect = wrap.getBoundingClientRect();
    });
    canvas.addEventListener('mousemove', (e) => {
      const samples = getActiveHistorySamples();
      if (samples.length === 0) return;
      const rect = cachedRect || (cachedRect = canvas.getBoundingClientRect());
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left - 8) / Math.max(1, rect.width - 16)));
      const idx = Math.round(ratio * (samples.length - 1));
      if (idx !== hoveredHistoryIdx) {
        hoveredHistoryIdx = idx;
        const pt = samples[idx];
        tip.textContent = `${fmt(pt.bpm)} b/p • ${pt.online || 0} online • ${formatClock(pt.ts)}`;
        tip.classList.remove('hidden');
        cachedTipW = 0;
        renderHistoryChart();
      }
      cachedTipW = positionTipClamped(tip, wrap, e.clientX, 6, cachedWrapRect || (cachedWrapRect = wrap.getBoundingClientRect()), cachedTipW);
    });
    canvas.addEventListener('mouseleave', () => {
      cachedRect = null;
      cachedWrapRect = null;
      cachedTipW = 0;
      hoveredHistoryIdx = -1;
      tip.classList.add('hidden');
      renderHistoryChart();
    });
  }
  window.addEventListener('resize', scheduleLayoutResizeSync, { passive: true });
})();

// ==================== TOOLBAR & PREFERENCES ====================

function syncToggleUi() {
  el('gridOverlay')?.classList.toggle('hidden-grid', gridHidden);
  const gridBtn = el('gridToggleBtn');
  if (gridBtn) {
    gridBtn.classList.toggle('active', !gridHidden);
    gridBtn.setAttribute('aria-pressed', String(!gridHidden));
  }

  el('markersLayer')?.classList.toggle('hide-labels', labelsHidden);
  const lblBtn = el('labelsToggleBtn');
  if (lblBtn) {
    lblBtn.classList.toggle('active', !labelsHidden);
    lblBtn.setAttribute('aria-pressed', String(!labelsHidden));
  }

  el('trailCanvas')?.classList.toggle('hidden-layer', trailHidden);
  const trBtn = el('trailToggleBtn');
  if (trBtn) {
    trBtn.classList.toggle('active', !trailHidden);
    trBtn.setAttribute('aria-pressed', String(!trailHidden));
  }

  const dBtn = el('detailToggleBtn');
  if (dBtn) {
    dBtn.classList.toggle('active', detail1x1Enabled);
    dBtn.setAttribute('aria-pressed', String(detail1x1Enabled));
  }
  syncVisibleTiles();

  const sBtn = el('soundToggleBtn');
  if (sBtn) {
    sBtn.textContent = soundEnabled ? 'Âm báo: Bật' : 'Âm báo: Tắt';
    sBtn.classList.toggle('active', soundEnabled);
    sBtn.setAttribute('aria-pressed', String(soundEnabled));
  }

  const sortSel = el('botSortSelect');
  if (sortSel) sortSel.value = botSortMode;

  document.body.classList.toggle('tv-mode', tvMode);
  const tvBtn = el('tvModeBtn');
  if (tvBtn) {
    tvBtn.classList.toggle('active', tvMode);
    tvBtn.setAttribute('aria-pressed', String(tvMode));
    tvBtn.textContent = tvMode ? 'Thoát TV' : 'Chế độ TV';
  }

  const mBtn = el('measureToggleBtn');
  if (mBtn) {
    mBtn.classList.toggle('active', measureMode);
    mBtn.setAttribute('aria-pressed', String(measureMode));
  }
  const pBtn = el('pinToggleBtn');
  if (pBtn) {
    pBtn.classList.toggle('active', pinMode);
    pBtn.setAttribute('aria-pressed', String(pinMode));
  }
  el('mapStage')?.classList.toggle('tool-active', measureMode || pinMode);
  syncFollowButton();
}

function syncFollowButton() {
  const btn = el('followBotBtn');
  if (!btn) return;
  btn.classList.toggle('active', followBotEnabled);
  btn.setAttribute('aria-pressed', String(followBotEnabled));
  btn.textContent = followBotEnabled && focusedBotName ? `Theo: ${focusedBotName}` : 'Theo dõi';
}

el('mapBgImg')?.addEventListener('load', () => {
  brightImgCanvas = null;
  builtCanvasDirty = true;
  if (replayActive) {
    replayDrawnIndex = 0;
    renderReplayFrame(replayIndex, -1);
  } else {
    renderBuiltCanvas();
  }
});

function formatExportStamp() {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}${mm}${dd}-${hh}${mi}`;
}

async function downloadCanvasPng(canvas, filename) {
  try {
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Không tạo được file PNG'))), 'image/png');
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

async function fetchTilesForExport(items, onProgress) {
  const result = new Map();
  const missing = [];
  for (const it of items) {
    const cached = tileCache.get(it.key);
    if (cached && cached.buf && cached.version >= it.v) {
      result.set(it.key, cached.buf);
    } else {
      missing.push(it);
    }
  }
  const total = items.length;
  if (typeof onProgress === 'function') onProgress(result.size, total);
  if (missing.length === 0) return result;

  const batches = [];
  for (let i = 0; i < missing.length; i += TILE_BATCH_MAX) {
    batches.push(missing.slice(i, i + TILE_BATCH_MAX));
  }
  let nextIdx = 0;
  const concurrency = Math.min(4, batches.length);

  async function runWorker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= batches.length) break;
      const batch = batches[idx];
      let gotBatch = false;
      try {
        const keysParam = batch.map((it) => `${it.tx},${it.tz}`).join(';');
        const resp = await fetchWithTimeout(`/api/tiles/batch?keys=${keysParam}`, { cache: 'no-cache' }, 20000);
        if (resp.status === 200) {
          const arr = await resp.arrayBuffer();
          const view = new DataView(arr);
          const bytes = new Uint8Array(arr);
          const count = view.getUint16(0, false);
          const stride = 6 + TILE_BYTES;
          if (arr.byteLength >= 2 + count * stride) {
            let off = 2;
            for (let i = 0; i < count; i++) {
              const tx = view.getUint8(off);
              const tz = view.getUint8(off + 1);
              off += 6;
              const buf = new Uint8Array(TILE_BYTES);
              buf.set(bytes.subarray(off, off + TILE_BYTES));
              off += TILE_BYTES;
              if (tx < TILES_X && tz < TILES_Z) {
                result.set(`${tx},${tz}`, buf);
              }
            }
            gotBatch = true;
          }
        } else if (resp.status === 204) {
          gotBatch = true;
        }
      } catch {}
      if (!gotBatch) {
        for (const it of batch) {
          try {
            const resp = await fetchWithTimeout(`/api/tiles/${it.tx}/${it.tz}?v=${it.v}`, { cache: 'no-cache' }, 15000);
            if (resp.status === 200) {
              const arr = await resp.arrayBuffer();
              if (arr.byteLength === TILE_BYTES) {
                result.set(it.key, new Uint8Array(arr));
              }
            }
          } catch {}
        }
      }
      if (typeof onProgress === 'function') onProgress(result.size, total);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
  return result;
}

function setExportButtonsBusy(busy) {
  ['exportPng1x1Btn', 'exportPngViewBtn', 'exportPngStartBtn', 'exportPngCloseBtn'].forEach((id) => {
    const b = el(id);
    if (b) b.disabled = busy;
  });
}

function setExportProgress(visible, pct = 0, text = '') {
  const wrap = el('exportPngProgressWrap');
  const bar = el('exportPngProgressBar');
  const label = el('exportPngProgressText');
  const clamped = Math.max(0, Math.min(100, pct));
  if (wrap) wrap.classList.toggle('hidden', !visible);
  if (bar) {
    bar.style.width = `${clamped.toFixed(1)}%`;
    bar.setAttribute('aria-valuenow', String(Math.round(clamped)));
  }
  if (label && text) label.textContent = text;
}

function resolveSafeExportScale(baseW, baseH, requestedScale) {
  let s = requestedScale === 4 ? 4 : (requestedScale === 2 ? 2 : 1);
  while (s > 1) {
    if (baseW * s <= EXPORT_MAX_CANVAS_DIM
      && baseH * s <= EXPORT_MAX_CANVAS_DIM
      && baseW * baseH * s * s <= EXPORT_MAX_PIXELS) {
      break;
    }
    s = s === 4 ? 2 : 1;
  }
  return s;
}

function computeExportCrop(scope) {
  if (scope === 'view') {
    const stage = el('mapStage');
    const cr = stage ? getStageContentRect(stage) : { width: 1, height: 1 };
    const sw = cr.width || stage?.clientWidth || 1;
    const sh = cr.height || stage?.clientHeight || 1;
    const u0 = Math.max(0, -mapPanX / (sw * mapZoom));
    const v0 = Math.max(0, -mapPanY / (sh * mapZoom));
    const u1 = Math.min(1, (sw - mapPanX) / (sw * mapZoom));
    const v1 = Math.min(1, (sh - mapPanY) / (sh * mapZoom));
    const rx0 = Math.max(0, Math.min(MAP_W - 1, Math.floor(u0 * MAP_W)));
    const rz0 = Math.max(0, Math.min(MAP_H - 1, Math.floor(v0 * MAP_H)));
    const rx1 = Math.max(rx0, Math.min(MAP_W - 1, Math.ceil(u1 * MAP_W) - 1));
    const rz1 = Math.max(rz0, Math.min(MAP_H - 1, Math.ceil(v1 * MAP_H) - 1));
    return {
      scope: 'view',
      source: 'tiles',
      rx0,
      rz0,
      rx1,
      rz1,
      w: rx1 - rx0 + 1,
      h: rz1 - rz0 + 1,
    };
  }
  return {
    scope: 'full',
    source: 'tiles',
    rx0: 0,
    rz0: 0,
    rx1: MAP_W - 1,
    rz1: MAP_H - 1,
    w: MAP_W,
    h: MAP_H,
  };
}

function updateExportModalInfo() {
  const info = el('exportPngInfo');
  const scopeSel = el('exportPngScope');
  const scaleSel = el('exportPngScale');
  const scope = scopeSel?.value || 'full';
  const reqScale = Number(scaleSel?.value) || 2;
  const poster = Boolean(el('exportOptPoster')?.checked);
  const crop = computeExportCrop(scope);
  const effScale = resolveSafeExportScale(crop.w, crop.h, reqScale);
  const outW = crop.w * effScale;
  const footerH = poster ? Math.max(48, Math.round(outW * 0.014)) : 0;
  const outH = crop.h * effScale + footerH;
  if (!info) return;
  const clampedNote = effScale < reqScale ? ` • tự hạ ${reqScale}× → ${effScale}× (giới hạn RAM)` : '';
  const tileHint = lastExportTileMetaCount > 0 && crop.scope === 'full'
    ? ` • ${lastExportTileMetaCount} tile`
    : '';
  info.textContent = `${fmt(outW)} × ${fmt(outH)} px • PNG lossless • Tile 1×1 từng khối${tileHint}${clampedNote}`;
}

function openExportPngModal(defaultScope = 'full') {
  const modal = el('exportPngModal');
  if (!modal) {
    export1x1Png({ scope: defaultScope, scale: 2, relief: true, poster: true, regions: false, grid: false });
    return;
  }
  if (modal.classList.contains('hidden')) {
    lastFocusedBeforeExportModal = document.activeElement;
  }
  const scopeSel = el('exportPngScope');
  const scaleSel = el('exportPngScale');
  if (scopeSel) {
    scopeSel.value = defaultScope === 'view' ? 'view' : 'full';
  }
  if (scaleSel) {
    scaleSel.value = (defaultScope === 'view' && mapZoom >= 3) ? '4' : '2';
  }
  setExportProgress(false);
  updateExportModalInfo();
  modal.classList.remove('hidden');
  el('exportPngCloseBtn')?.focus();
}

function closeExportPngModal(restoreFocus = true) {
  if (export1x1InFlight) return;
  const modal = el('exportPngModal');
  if (!modal || modal.classList.contains('hidden')) return;
  modal.classList.add('hidden');
  const toFocus = lastFocusedBeforeExportModal;
  lastFocusedBeforeExportModal = null;
  if (restoreFocus) restoreFocusSafe(toFocus);
}

function blitBlockBufferScaled(srcBuf, srcW, srcH, worldX0, worldZ0, scale, dstU32, reliefEnabled, seamAt4x) {
  const dstW = srcW * scale;
  const bevel = reliefEnabled ? 6 : 0;
  for (let lz = 0; lz < srcH; lz++) {
    const srcRow = lz * srcW;
    const wz = worldZ0 + lz;
    const dstRowBase = lz * scale * dstW;
    for (let lx = 0; lx < srcW; lx++) {
      const code = srcBuf[srcRow + lx];
      const wx = worldX0 + lx;
      if (code === 0) {
        if (scale === 1) {
          dstU32[dstRowBase + lx] = EXPORT_BG_U32;
        } else {
          const xBase = lx * scale;
          for (let sy = 0; sy < scale; sy++) {
            dstU32.fill(EXPORT_BG_U32, dstRowBase + sy * dstW + xBase, dstRowBase + sy * dstW + xBase + scale);
          }
        }
        continue;
      }

      if (!reliefEnabled && scale === 1) {
        dstU32[dstRowBase + lx] = MAP_PALETTE_U32[code];
        continue;
      }

      const p = code * 4;
      let r = MAP_PALETTE_RGBA[p];
      let g = MAP_PALETTE_RGBA[p + 1];
      let b = MAP_PALETTE_RGBA[p + 2];

      if (reliefEnabled) {
        const cid = code >>> 2;
        const sh = code & 3;
        if (cid === 62) {
          const nDiff = lz > 0 && (srcBuf[srcRow - srcW + lx] >>> 2) !== 62;
          const wDiff = lx > 0 && (srcBuf[srcRow + lx - 1] >>> 2) !== 62;
          if (nDiff || wDiff) {
            r += 14; g += 8; b += 18;
          }
        } else if (cid === 63) {
          const nCid = lz > 0 ? (srcBuf[srcRow - srcW + lx] >>> 2) : 63;
          const wCid = lx > 0 ? (srcBuf[srcRow + lx - 1] >>> 2) : 63;
          if ((nCid > 0 && nCid <= 61) || (wCid > 0 && wCid <= 61)) {
            r -= 6; g -= 6; b -= 4;
          }
        } else {
          const h = (Math.imul(wx, 374761393) + Math.imul(wz, 668265263)) ^ (wx >> 2);
          const grain = ((h & 15) - 7) >> 1;
          const slopeBias = sh === 2 ? 4 : (sh === 0 ? -4 : 0);
          const d = grain + slopeBias;
          r += d; g += d; b += d;
        }
      }

      if (scale === 1) {
        dstU32[dstRowBase + lx] = packRgbaU32(r, g, b);
        continue;
      }

      const colBase = packRgbaU32(r, g, b);
      const colHi = bevel > 0 ? packRgbaU32(r + bevel, g + bevel, b + bevel) : colBase;
      const colLo = bevel > 0 ? packRgbaU32(r - bevel, g - bevel, b - bevel) : colBase;
      const colSeam = (scale === 4 && seamAt4x) ? packRgbaU32(r - 12, g - 12, b - 12) : colLo;
      const xBase = lx * scale;
      for (let sy = 0; sy < scale; sy++) {
        const dRow = dstRowBase + sy * dstW + xBase;
        for (let sx = 0; sx < scale; sx++) {
          let pxCol = colBase;
          if (sy === scale - 1 || sx === scale - 1) pxCol = colSeam;
          else if (sy === 0 || sx === 0) pxCol = colHi;
          dstU32[dRow + sx] = pxCol;
        }
      }
    }
  }
}

function drawExportChunkGrid(ctx, rx0, rz0, mapW, mapH, scale, blockPerUnit) {
  const step = Math.max(1, Math.round(16 / blockPerUnit));
  const pxStep = step * scale;
  if (pxStep < 12) return;
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.lineWidth = Math.max(1, Math.floor(scale / 2));
  ctx.beginPath();
  const startX = Math.ceil(rx0 / step) * step;
  for (let rx = startX; rx < rx0 + Math.ceil(mapW / scale); rx += step) {
    const x = (rx - rx0) * scale + 0.5;
    if (x > 0 && x < mapW) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, mapH);
    }
  }
  const startZ = Math.ceil(rz0 / step) * step;
  for (let rz = startZ; rz < rz0 + Math.ceil(mapH / scale); rz += step) {
    const y = (rz - rz0) * scale + 0.5;
    if (y > 0 && y < mapH) {
      ctx.moveTo(0, y);
      ctx.lineTo(mapW, y);
    }
  }
  ctx.stroke();
  ctx.restore();
}

function drawExportRegionGrid(ctx, rx0, rz0, mapW, mapH, scale, blockPerUnit) {
  if (!Array.isArray(state.regions) || state.regions.length === 0) return;
  ctx.save();
  const lineW = Math.max(1, Math.round(scale * (blockPerUnit > 1 ? 1.2 : 1.5)));
  const fontSize = Math.max(12, Math.min(54, Math.round(mapW * 0.012)));
  ctx.font = `700 ${fontSize}px "Space Grotesk", "Be Vietnam Pro", system-ui, sans-serif`;
  ctx.textBaseline = 'top';
  for (const r of state.regions) {
    const x0 = (((r.min_x - MAP_MIN_X) / blockPerUnit) - rx0) * scale;
    const z0 = (((r.min_z - MAP_MIN_Z) / blockPerUnit) - rz0) * scale;
    const rw = ((r.width) / blockPerUnit) * scale;
    const rh = ((r.height) / blockPerUnit) * scale;
    if (x0 + rw < 0 || z0 + rh < 0 || x0 > mapW || z0 > mapH) continue;
    ctx.strokeStyle = r.status === 'done' ? 'rgba(52, 211, 189, 0.52)' : 'rgba(212, 153, 255, 0.42)';
    ctx.lineWidth = lineW;
    ctx.strokeRect(x0 + 0.5, z0 + 0.5, rw, rh);
    const pct = r.total_blocks > 0 ? Math.round((r.placed_blocks / r.total_blocks) * 100) : 0;
    const lbl = `${r.id} · ${pct}%`;
    const pad = Math.max(4, Math.round(fontSize * 0.35));
    const lx = Math.max(6, x0 + pad * 1.4);
    const lz = Math.max(6, z0 + pad * 1.2);
    if (lx < mapW - 40 && lz < mapH - fontSize) {
      const tw = ctx.measureText(lbl).width;
      ctx.fillStyle = 'rgba(9, 9, 13, 0.68)';
      ctx.fillRect(lx - pad * 0.6, lz - pad * 0.35, tw + pad * 1.2, fontSize + pad * 0.7);
      ctx.fillStyle = r.status === 'done' ? '#67e8f9' : '#f3e8ff';
      ctx.fillText(lbl, lx, lz);
    }
  }
  ctx.restore();
}

function drawExportPosterFooter(ctx, canvasW, mapH, footerH, leftTitle, leftSub, rightInfo) {
  ctx.save();
  ctx.fillStyle = '#09090d';
  ctx.fillRect(0, mapH, canvasW, footerH);
  ctx.fillStyle = 'rgba(212, 153, 255, 0.48)';
  ctx.fillRect(0, mapH, canvasW, Math.max(2, Math.round(footerH * 0.04)));

  const padX = Math.max(18, Math.round(canvasW * 0.015));
  const titlePx = Math.max(14, Math.round(footerH * 0.34));
  const subPx = Math.max(11, Math.round(footerH * 0.22));
  const midY = mapH + footerH * 0.5;

  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#f8f0ff';
  ctx.font = `700 ${titlePx}px "Space Grotesk", "Be Vietnam Pro", system-ui, sans-serif`;
  ctx.fillText(leftTitle, padX, midY - footerH * 0.14);

  ctx.fillStyle = '#a1a1aa';
  ctx.font = `500 ${subPx}px "JetBrains Mono", ui-monospace, monospace`;
  ctx.fillText(leftSub, padX, midY + footerH * 0.22);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#67e8f9';
  ctx.font = `600 ${subPx}px "JetBrains Mono", ui-monospace, monospace`;
  ctx.fillText(rightInfo, canvasW - padX, midY);
  ctx.restore();
}

function formatExportDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${dd}/${mm} ${hh}:${mi}`;
}

async function export1x1Png(options = {}) {
  if (typeof options === 'string') options = { scope: options };
  const scope = options.scope || 'full';
  const reqScale = Number(options.scale) || 2;
  const relief = options.relief !== false;
  const poster = options.poster !== false;
  const showRegions = Boolean(options.regions);
  const showGrid = Boolean(options.grid);

  if (export1x1InFlight) {
    showToast('Đang xuất ảnh PNG, vui lòng đợi...');
    return;
  }
  export1x1InFlight = true;
  setExportButtonsBusy(true);
  setExportProgress(true, 4, 'Đang chuẩn bị dữ liệu xuất ảnh...');
  let exportSucceeded = false;

  try {
    const crop = computeExportCrop(scope);
    const scale = resolveSafeExportScale(crop.w, crop.h, reqScale);
    const stamp = formatExportStamp();

    const renderToCanvas = async (useScale) => {
      const mW = crop.w * useScale;
      const fH = poster ? Math.max(48, Math.round(mW * 0.014)) : 0;
      const mH = crop.h * useScale;

      const data = await api('/api/tiles/index', { timeoutMs: 12000 });
      const tilesMeta = (data && data.tiles && typeof data.tiles === 'object') ? data.tiles : {};
      const tx0 = Math.max(0, crop.rx0 >> 8);
      const tx1 = Math.min(TILES_X - 1, crop.rx1 >> 8);
      const tz0 = Math.max(0, crop.rz0 >> 8);
      const tz1 = Math.min(TILES_Z - 1, crop.rz1 >> 8);
      const items = [];
      for (let tx = tx0; tx <= tx1; tx++) {
        for (let tz = tz0; tz <= tz1; tz++) {
          const key = `${tx},${tz}`;
          const meta = tilesMeta[key];
          if (meta && Number(meta.n) > 0) {
            items.push({ tx, tz, key, v: Number(meta.v) || 1 });
          }
        }
      }
      if (items.length === 0) {
        throw new Error('Chưa có dữ liệu 1×1 để xuất ảnh.');
      }
      lastExportTileMetaCount = items.length;
      const tileMap = await fetchTilesForExport(items, (done, total) => {
        const pct = total > 0 ? 12 + (done / total) * 58 : 70;
        setExportProgress(true, pct, `Đang tải tile 1×1: ${done}/${total}...`);
      });

      const canvas = document.createElement('canvas');
      canvas.width = mW;
      canvas.height = mH + fH;
      try {
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#0d0d14';
        ctx.fillRect(0, 0, mW, mH);

        const tileOutSize = TILE_SIZE * useScale;
        const tileImg = ctx.createImageData(tileOutSize, tileOutSize);
        const tileU32 = new Uint32Array(tileImg.data.buffer);
        let rendered = 0;
        for (const it of items) {
          const buf = tileMap.get(it.key);
          if (!buf || buf.length !== TILE_BYTES) continue;
          blitBlockBufferScaled(
            buf, TILE_SIZE, TILE_SIZE,
            MAP_MIN_X + it.tx * TILE_SIZE,
            MAP_MIN_Z + it.tz * TILE_SIZE,
            useScale, tileU32, relief, showGrid
          );
          const dx = (it.tx * TILE_SIZE - crop.rx0) * useScale;
          const dy = (it.tz * TILE_SIZE - crop.rz0) * useScale;
          const clipX0 = Math.max(0, -dx);
          const clipY0 = Math.max(0, -dy);
          const clipW = Math.min(tileOutSize, mW - dx) - clipX0;
          const clipH = Math.min(tileOutSize, mH - dy) - clipY0;
          if (clipW > 0 && clipH > 0) {
            if (clipX0 === 0 && clipY0 === 0 && clipW === tileOutSize && clipH === tileOutSize) {
              ctx.putImageData(tileImg, dx, dy);
            } else {
              ctx.putImageData(tileImg, dx, dy, clipX0, clipY0, clipW, clipH);
            }
          }
          rendered++;
          if (rendered % 16 === 0 || rendered === items.length) {
            const pct = 70 + (rendered / items.length) * 20;
            setExportProgress(true, pct, `Đang dựng ảnh HD: ${rendered}/${items.length} tile...`);
            await new Promise((r) => setTimeout(r, 0));
          }
        }
        if (showGrid) drawExportChunkGrid(ctx, crop.rx0, crop.rz0, mW, mH, useScale, 1);
        if (showRegions) drawExportRegionGrid(ctx, crop.rx0, crop.rz0, mW, mH, useScale, 1);
        if (poster) {
          const wx0 = MAP_MIN_X + crop.rx0;
          const wx1 = MAP_MIN_X + crop.rx1;
          const wz0 = MAP_MIN_Z + crop.rz0;
          const wz1 = MAP_MIN_Z + crop.rz1;
          const livePct = Number(state.summary?.percent || 0);
          const title = crop.scope === 'view' ? 'EYE LOGO COMMAND • CẬN CẢNH 1×1' : 'EYE LOGO COMMAND • BẢN ĐỒ 1×1 TOÀN CẢNH';
          drawExportPosterFooter(
            ctx, mW, mH, fH,
            title,
            `2y2c.org • X:${wx0}..${wx1} Z:${wz0}..${wz1} • Y=319 • ${fmt(totalBlocks1x1 || Number(data.total_blocks_1x1 || 0))} block 1×1`,
            `${livePct.toFixed(2)}% logo • ${fmt(mW)}×${fmt(mH + fH)} (${useScale}×${relief ? ' HD' : ''}) • ${formatExportDateTime(new Date().toISOString())}`
          );
        }
        return { canvas, outW: mW, outH: mH + fH };
      } catch (drawErr) {
        canvas.width = 0;
        canvas.height = 0;
        throw drawErr;
      }
    };

    let usedScale = scale;
    let built;
    try {
      built = await renderToCanvas(usedScale);
      setExportProgress(true, 94, `Đang nén PNG ${fmt(built.outW)}×${fmt(built.outH)}...`);
      await new Promise((r) => setTimeout(r, 0));
      const slug = crop.scope === 'view' ? 'view' : '1x1';
      const filename = `eye-logo-${slug}-${built.outW}x${built.outH}-${usedScale}x-${stamp}.png`;
      await downloadCanvasPng(built.canvas, filename);
      setExportProgress(true, 100, `Hoàn tất! ${fmt(built.outW)}×${fmt(built.outH)} px`);
      showToast(`Đã xuất ảnh PNG ${fmt(built.outW)}×${fmt(built.outH)} (${usedScale}×${relief ? ' HD' : ''})`);
      exportSucceeded = true;
    } catch (blobErr) {
      if (usedScale > 1) {
        showToast(`Thiết bị thiếu RAM ở ${usedScale}×, tự chuyển sang 1×...`);
        usedScale = 1;
        built = await renderToCanvas(1);
        setExportProgress(true, 94, `Đang nén PNG 1× ${fmt(built.outW)}×${fmt(built.outH)}...`);
        const slug = crop.scope === 'view' ? 'view' : '1x1';
        const filename = `eye-logo-${slug}-${built.outW}x${built.outH}-1x-${stamp}.png`;
        await downloadCanvasPng(built.canvas, filename);
        showToast(`Đã xuất ảnh PNG ${fmt(built.outW)}×${fmt(built.outH)} (1× fallback)`);
        exportSucceeded = true;
      } else {
        throw blobErr;
      }
    }
  } catch (err) {
    showToast(`Lỗi xuất ảnh PNG: ${err?.message || err}`);
    setExportProgress(true, 0, `Lỗi: ${err?.message || err}`);
  } finally {
    export1x1InFlight = false;
    setExportButtonsBusy(false);
    if (exportSucceeded) {
      closeExportPngModal(true);
    }
  }
}

el('exportToggleBtn')?.addEventListener('click', (e) => {
  e.stopPropagation();
  const menu = el('exportMenu');
  if (!menu) return;
  const isHidden = menu.classList.toggle('hidden');
  el('exportToggleBtn')?.setAttribute('aria-expanded', String(!isHidden));
});

el('exportToggleBtn')?.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const menu = el('exportMenu');
    if (!menu) return;
    menu.classList.remove('hidden');
    el('exportToggleBtn')?.setAttribute('aria-expanded', 'true');
    const items = Array.from(menu.querySelectorAll('[role="menuitem"]'));
    if (items.length > 0) {
      (e.key === 'ArrowDown' ? items[0] : items[items.length - 1]).focus();
    }
  }
});

el('exportMenu')?.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
  const items = Array.from(el('exportMenu')?.querySelectorAll('[role="menuitem"]') || []);
  if (items.length === 0) return;
  e.preventDefault();
  const cur = items.indexOf(document.activeElement);
  let next = 0;
  if (e.key === 'ArrowDown') next = cur < 0 ? 0 : (cur + 1) % items.length;
  else if (e.key === 'ArrowUp') next = cur < 0 ? items.length - 1 : (cur - 1 + items.length) % items.length;
  else if (e.key === 'End') next = items.length - 1;
  items[next].focus();
});

el('exportPng1x1Btn')?.addEventListener('click', () => {
  el('exportMenu')?.classList.add('hidden');
  el('exportToggleBtn')?.setAttribute('aria-expanded', 'false');
  openExportPngModal('full');
});

el('exportPngViewBtn')?.addEventListener('click', () => {
  el('exportMenu')?.classList.add('hidden');
  el('exportToggleBtn')?.setAttribute('aria-expanded', 'false');
  openExportPngModal('view');
});

(function initExportPngModal() {
  const modal = el('exportPngModal');
  if (!modal) return;
  el('exportPngCloseBtn')?.addEventListener('click', () => closeExportPngModal(true));
  modal.addEventListener('mousedown', (e) => {
    modalBackdropMouseDownTarget = e.target;
  });
  modal.addEventListener('click', (e) => {
    if (e.target === modal && modalBackdropMouseDownTarget === modal) {
      closeExportPngModal(true);
    }
    modalBackdropMouseDownTarget = null;
  });
  ['exportPngScope', 'exportPngScale', 'exportOptRelief', 'exportOptPoster', 'exportOptRegions', 'exportOptGrid'].forEach((id) => {
    el(id)?.addEventListener('change', updateExportModalInfo);
  });
  el('exportPngStartBtn')?.addEventListener('click', () => {
    export1x1Png({
      scope: el('exportPngScope')?.value || 'full',
      scale: Number(el('exportPngScale')?.value) || 2,
      relief: Boolean(el('exportOptRelief')?.checked),
      poster: Boolean(el('exportOptPoster')?.checked),
      regions: Boolean(el('exportOptRegions')?.checked),
      grid: Boolean(el('exportOptGrid')?.checked),
    });
  });
})();

el('exportMenuWrap')?.addEventListener('focusout', (e) => {
  const wrap = el('exportMenuWrap');
  const menu = el('exportMenu');
  if (!wrap || !menu || menu.classList.contains('hidden')) return;
  if (!e.relatedTarget || !wrap.contains(e.relatedTarget)) {
    menu.classList.add('hidden');
    el('exportToggleBtn')?.setAttribute('aria-expanded', 'false');
  }
});

el('soundToggleBtn')?.addEventListener('click', () => {
  soundEnabled = !soundEnabled;
  savePrefs();
  syncToggleUi();
  if (soundEnabled) playBeep('done');
});

function withViewTransition(fn) {
  if (
    typeof document === 'undefined'
    || typeof document.startViewTransition !== 'function'
    || document.hidden
    || prefersReducedMotion()
  ) {
    fn();
    return;
  }
  try {
    const vt = document.startViewTransition(() => { fn(); });
    if (vt && vt.finished && typeof vt.finished.catch === 'function') vt.finished.catch(() => {});
    if (vt && vt.ready && typeof vt.ready.catch === 'function') vt.ready.catch(() => {});
  } catch {
    fn();
  }
}

el('tvModeBtn')?.addEventListener('click', () => {
  withViewTransition(() => {
    tvMode = !tvMode;
    savePrefs();
    syncToggleUi();
  });
  requestAnimationFrame(() => {
    reclampMapPan?.();
    renderSpeedSparkline();
    if (replayActive && replayData) renderReplayHistogram();
    scheduleLayoutResizeSync();
  });
});

el('measureToggleBtn')?.addEventListener('click', () => {
  if (replayActive) closeReplay();
  measureMode = !measureMode;
  if (measureMode) pinMode = false;
  else {
    measurePoints = [];
    renderMeasureOverlay();
  }
  syncToggleUi();
  if (measureMode) showToast('Chế độ đo: nhấn 2 điểm trên bản đồ.');
});

el('pinToggleBtn')?.addEventListener('click', () => {
  if (replayActive) closeReplay();
  pinMode = !pinMode;
  if (pinMode) {
    measureMode = false;
    measurePoints = [];
    renderMeasureOverlay();
    showToast('Chế độ ghim: nhấn vị trí trên bản đồ để thêm điểm.');
  }
  syncToggleUi();
});

el('measureBadge')?.addEventListener('click', () => {
  measurePoints = [];
  renderMeasureOverlay();
});

el('wpCancelBtn')?.addEventListener('click', () => closeWaypointModal(true));

el('waypointModal')?.addEventListener('mousedown', (e) => {
  modalBackdropMouseDownTarget = e.target;
});

el('waypointModal')?.addEventListener('click', (e) => {
  if (e.target === el('waypointModal') && modalBackdropMouseDownTarget === el('waypointModal')) {
    closeWaypointModal(true);
  }
  modalBackdropMouseDownTarget = null;
});

el('waypointForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = (el('wpNameInput')?.value || '').trim();
  const kind = el('wpKindSelect')?.value || 'note';
  const note = (el('wpNoteInput')?.value || '').trim();
  const x = Number(el('wpXInput')?.value ?? pendingPinCoord?.x ?? 0);
  const y = Number(el('wpYInput')?.value ?? pendingPinCoord?.y ?? 319);
  const z = Number(el('wpZInput')?.value ?? pendingPinCoord?.z ?? 0);
  if (!name || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
  const submitBtn = el('wpSubmitBtn');
  if (submitBtn?.disabled) return;
  const prevLabel = submitBtn?.textContent || '';
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = 'Đang lưu...';
  }
  try {
    if (editingWaypointId !== null) {
      const res = await api(`/api/waypoints/${editingWaypointId}`, {
        method: 'PATCH',
        body: JSON.stringify({ name, kind, x, y, z, note }),
      });
      if (res.waypoint) {
        state.waypoints = (state.waypoints || []).map((w) => (w.id === res.waypoint.id ? res.waypoint : w));
        renderWaypoints();
        if (activeTab === 'analytics') renderWaypointsList();
      }
      showToast(`Đã cập nhật "${name}"`);
    } else {
      const res = await api('/api/waypoints', {
        method: 'POST',
        body: JSON.stringify({ name, kind, x, y, z, note }),
      });
      if (res.waypoint && !(state.waypoints || []).some((x2) => x2.id === res.waypoint.id)) {
        state.waypoints = [...(state.waypoints || []), res.waypoint];
        renderWaypoints();
        if (activeTab === 'analytics') renderWaypointsList();
      }
      showToast(`Đã ghim "${name}"`);
    }
    el('wpNameInput').value = '';
    el('wpNoteInput').value = '';
    closeWaypointModal(true);
    pinMode = false;
    syncToggleUi();
  } catch (err) {
    showToast(`Lỗi lưu ghim: ${err.message}`);
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = prevLabel || 'Lưu điểm ghim';
    }
  }
});

function syncFilterChipRow(selector, attr, activeVal) {
  document.querySelectorAll(`${selector} .btn-mini`).forEach((b) => {
    const active = b.dataset[attr] === activeVal;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  });
}

function drawBotSpeedChart(samples) {
  const canvas = el('botHistoryChart');
  if (!canvas) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cssW = canvas.clientWidth || 460;
  const cssH = canvas.clientHeight || 92;
  if (cssW <= 0 || cssH <= 0) return;
  const tw = Math.round(cssW * dpr);
  const th = Math.round(cssH * dpr);
  if (canvas.width !== tw || canvas.height !== th) {
    canvas.width = tw;
    canvas.height = th;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  const padL = 38;
  const padR = 10;
  const padT = 10;
  const padB = 18;
  const plotW = cssW - padL - padR;
  const plotH = cssH - padT - padB;
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padL, padT + plotH);
  ctx.lineTo(cssW - padR, padT + plotH);
  ctx.stroke();

  if (!Array.isArray(samples) || samples.length === 0) {
    ctx.fillStyle = '#94a3b8';
    ctx.font = '11px JetBrains Mono, monospace';
    ctx.fillText('Đang chờ mẫu tốc độ...', padL + 8, padT + plotH / 2 + 4);
    return;
  }
  const rawPeak = Math.max(0, ...samples.map((s) => Number(s.bpm || 0)));
  const maxBpm = Math.max(100, Math.ceil(rawPeak * 1.15));
  ctx.fillStyle = '#94a3b8';
  ctx.font = '10px JetBrains Mono, monospace';
  const maxTxt = fmt(maxBpm);
  ctx.fillText(maxTxt, Math.max(2, padL - ctx.measureText(maxTxt).width - 4), padT + 7);
  ctx.fillText('0', Math.max(2, padL - ctx.measureText('0').width - 4), padT + plotH - 2);

  const pts = samples.map((s, i) => [
    samples.length === 1 ? padL + plotW / 2 : padL + (i / (samples.length - 1)) * plotW,
    padT + plotH - (Number(s.bpm || 0) / maxBpm) * plotH,
  ]);
  if (pts.length >= 2) {
    const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
    grad.addColorStop(0, 'rgba(52, 211, 189, 0.32)');
    grad.addColorStop(1, 'rgba(52, 211, 189, 0.02)');
    ctx.beginPath();
    ctx.moveTo(pts[0][0], padT + plotH);
    for (const [x, y] of pts) ctx.lineTo(x, y);
    ctx.lineTo(pts[pts.length - 1][0], padT + plotH);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.beginPath();
    pts.forEach(([x, y], i) => { if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
    ctx.strokeStyle = '#34d3bd';
    ctx.lineWidth = 1.8;
    ctx.stroke();
  }
  const last = pts[pts.length - 1];
  ctx.beginPath();
  ctx.arc(last[0], last[1], 2.8, 0, Math.PI * 2);
  ctx.fillStyle = '#5eead4';
  ctx.fill();

  const startTxt = formatClock(samples[0]?.ts);
  const endTxt = formatClock(samples[samples.length - 1]?.ts);
  if (startTxt || endTxt) {
    const endW = ctx.measureText(endTxt).width;
    const startW = ctx.measureText(startTxt).width;
    const endX = Math.max(padL, cssW - padR - endW);
    if (startTxt && samples.length > 1 && endX > padL + startW + 14) {
      ctx.fillText(startTxt, padL, cssH - 4);
    }
    if (endTxt) ctx.fillText(endTxt, endX, cssH - 4);
  }
}

function closeBotDetailModal(restoreFocus = true) {
  const modal = el('botDetailModal');
  if (!modal || modal.classList.contains('hidden')) return;
  modal.classList.add('hidden');
  detailBotName = '';
  detailRequestSeq++;
  lastBotHistorySamples = [];
  if (detailRefreshTimer) {
    clearInterval(detailRefreshTimer);
    detailRefreshTimer = null;
  }
  const toFocus = lastFocusedBeforeBotModal;
  lastFocusedBeforeBotModal = null;
  if (restoreFocus) restoreFocusSafe(toFocus);
}

async function refreshBotDetail(name, fetchHistory = true) {
  const m = state.members.find((x) => x.name === name);
  if (!m) return;
  const t = getTele(m);
  const online = isBotOnline(m);
  const hasPos = m.pos_x != null;
  if (el('botModalTitle')) el('botModalTitle').textContent = m.name;
  const st = el('botModalStatus');
  if (st) {
    st.textContent = !online ? 'Offline' : (t.state_text || BOT_STATUS_LABEL[m.status] || m.status);
    st.className = `status-pill ${!online ? 'todo' : (m.status === 'building' ? 'in_progress' : (m.status === 'refilling' ? 'review' : 'done'))}`;
  }
  if (el('botModalCopyOwBtn')) el('botModalCopyOwBtn').disabled = !hasPos;
  if (el('botModalCopyNetherBtn')) el('botModalCopyNetherBtn').disabled = !hasPos;
  if (el('botModalFollowBtn')) el('botModalFollowBtn').disabled = !hasPos;
  if (el('botModalCoords')) {
    el('botModalCoords').textContent = hasPos
      ? `Overworld: X:${m.pos_x} Y:${m.pos_y ?? 319} Z:${m.pos_z}  •  Nether: ${Math.round(m.pos_x / 8)}, ${Math.round(m.pos_z / 8)}  •  Khu: ${m.current_region || 'Ngoài vùng'}`
      : 'Chưa có tọa độ';
  }
  const hpPct = t.hp !== undefined ? Math.max(0, Math.min(100, (Number(t.hp) / 20) * 100)) : 0;
  const foodPct = t.food !== undefined ? Math.max(0, Math.min(100, (Number(t.food) / 20) * 100)) : 0;
  const elyPct = t.elytra !== undefined && t.elytra >= 0 ? Math.max(0, Math.min(100, Number(t.elytra))) : 0;
  if (el('botModalBars')) {
    el('botModalBars').innerHTML = `
      <div class="vital-bar-card"><div class="vital-bar-head"><span>HP</span><strong class="mono">${t.hp ?? '-'}/20</strong></div><div class="progress-track"><div class="progress-fill vital-fill-hp" style="width:${hpPct}%"></div></div></div>
      <div class="vital-bar-card"><div class="vital-bar-head"><span>Food</span><strong class="mono">${t.food ?? '-'}/20</strong></div><div class="progress-track"><div class="progress-fill vital-fill-food" style="width:${foodPct}%"></div></div></div>
      <div class="vital-bar-card"><div class="vital-bar-head"><span>Elytra</span><strong class="mono">${t.elytra !== undefined && t.elytra >= 0 ? t.elytra + '%' : '-'}</strong></div><div class="progress-track"><div class="progress-fill vital-fill-elytra" style="width:${elyPct}%"></div></div></div>
    `;
  }
  const invLoose = Number(t.obs || 0) + Number(t.cry || 0);
  const runEst = t.bpm > 0 && invLoose > 0 ? `~${Math.max(1, Math.round(invLoose / t.bpm))} phút` : '-';
  if (el('botModalGrid')) {
    el('botModalGrid').innerHTML = [
      ['Tốc độ', `${fmt(t.bpm)} b/phút`],
      ['Tổng build', fmt(m.total_built)],
      ['Phiên này', t.session_placed !== undefined ? fmt(t.session_placed) : '-'],
      ['Ping', t.ping !== undefined && t.ping >= 0 ? `${t.ping}ms` : '-'],
      ['Obsidian túi', t.obs !== undefined ? fmt(t.obs) : '-'],
      ['Crying túi', t.cry !== undefined ? fmt(t.cry) : '-'],
      ['Shulker box', t.shulkers !== undefined ? fmt(t.shulkers) : '-'],
      ['Ước lượng túi', runEst],
      ['Pháo hoa', t.fireworks !== undefined ? fmt(t.fireworks) : '-'],
      ['Egap', t.egaps !== undefined ? fmt(t.egaps) : '-'],
      ['Totem', t.totems !== undefined ? fmt(t.totems) : '-'],
      ['EChest', t.echests !== undefined ? fmt(t.echests) : '-'],
    ].map(([k, v]) => `<div class="logi-item"><span>${esc(k)}</span><strong>${esc(String(v))}</strong></div>`).join('');
  }
  const botLogs = (state.logs || []).filter((l) => l.actor === m.name).slice(0, 6);
  if (el('botModalLogs')) {
    el('botModalLogs').innerHTML = botLogs.length === 0
      ? '<div class="empty-state">Chưa có log riêng cho bot này.</div>'
      : botLogs.map((l) => `<div class="mini-log-row"><span class="mini-log-msg">${l.region_id ? `<strong>[${esc(l.region_id)}]</strong> ` : ''}${esc(formatLogDetailVi(l.detail))}</span><span class="mono">${esc(formatClock(l.created_at))}</span></div>`).join('');
  }
  if (!fetchHistory) return;
  const seq = ++detailRequestSeq;
  try {
    const res = await api(`/api/bot/${encodeURIComponent(m.name)}/history`);
    if (seq !== detailRequestSeq || detailBotName !== name) return;
    lastBotHistorySamples = Array.isArray(res.samples) ? res.samples : [];
    if (el('botModalChartStats')) {
      el('botModalChartStats').textContent = `TB ${fmt(res.stats?.avgBpm || 0)} • Đỉnh ${fmt(res.stats?.peakBpm || 0)} b/phút`;
    }
    drawBotSpeedChart(lastBotHistorySamples);
  } catch {
    if (seq !== detailRequestSeq || detailBotName !== name) return;
    lastBotHistorySamples = [];
    if (el('botModalChartStats')) el('botModalChartStats').textContent = 'Không tải được dữ liệu';
    drawBotSpeedChart([]);
  }
}

function openBotDetail(name) {
  const modal = el('botDetailModal');
  if (!modal) return;
  el('exportMenu')?.classList.add('hidden');
  el('exportToggleBtn')?.setAttribute('aria-expanded', 'false');
  if (modal.classList.contains('hidden')) {
    lastFocusedBeforeBotModal = document.activeElement;
  }
  detailBotName = name;
  lastBotHistorySamples = [];
  if (el('botModalChartStats')) el('botModalChartStats').textContent = 'Đang tải...';
  const scrollBody = getBotModalScrollEl();
  if (scrollBody) scrollBody.scrollTop = 0;
  const card = modal.querySelector('.bot-detail-modal');
  if (card) card.scrollTop = 0;
  modal.classList.remove('hidden');
  refreshBotDetail(name, true);
  el('botModalCloseBtn')?.focus();
  if (detailRefreshTimer) clearInterval(detailRefreshTimer);
  detailRefreshTimer = setInterval(() => {
    if (!detailBotName || document.hidden) return;
    const cur = state.members.find((x) => x.name === detailBotName);
    refreshBotDetail(detailBotName, isBotOnline(cur));
  }, 10000);
}

el('botModalCloseBtn')?.addEventListener('click', () => closeBotDetailModal(true));
el('botDetailModal')?.addEventListener('mousedown', (e) => {
  modalBackdropMouseDownTarget = e.target;
});
el('botDetailModal')?.addEventListener('click', (e) => {
  if (e.target === el('botDetailModal') && modalBackdropMouseDownTarget === el('botDetailModal')) {
    closeBotDetailModal(true);
  }
  modalBackdropMouseDownTarget = null;
});
el('botModalCopyOwBtn')?.addEventListener('click', () => {
  const m = state.members.find((x) => x.name === detailBotName);
  if (!m || m.pos_x == null) return;
  copyText(`${m.pos_x} ${m.pos_y ?? 319} ${m.pos_z}`, `Đã copy tọa độ ${m.name}`);
});
el('botModalCopyNetherBtn')?.addEventListener('click', () => {
  const m = state.members.find((x) => x.name === detailBotName);
  if (!m || m.pos_x == null) return;
  copyText(`${Math.round(m.pos_x / 8)} ${m.pos_y ?? 319} ${Math.round(m.pos_z / 8)}`, `Đã copy Nether ${m.name}`);
});
el('botModalFollowBtn')?.addEventListener('click', () => {
  if (!detailBotName) return;
  const target = detailBotName;
  followBotEnabled = true;
  closeBotDetailModal(false);
  focusBotByName(target, Math.max(mapZoom, 2.5));
});

document.addEventListener('click', (e) => {
  const detBtn = e.target.closest('[data-detail-bot]');
  if (detBtn) {
    e.stopPropagation();
    openBotDetail(detBtn.dataset.detailBot);
  }
});

document.querySelectorAll('#botStatusFilters .btn-mini').forEach((btn) => {
  btn.addEventListener('click', () => {
    botStatusFilter = btn.dataset.bstatus || 'all';
    onlineOnlyFilter = botStatusFilter === 'online';
    const oBtn = el('onlineOnlyBtn');
    if (oBtn) {
      oBtn.classList.toggle('active', onlineOnlyFilter);
      oBtn.setAttribute('aria-pressed', String(onlineOnlyFilter));
    }
    syncFilterChipRow('#botStatusFilters', 'bstatus', botStatusFilter);
    renderMembers();
  });
});

document.querySelectorAll('#wpKindFilters .btn-mini').forEach((btn) => {
  btn.addEventListener('click', () => {
    wpKindFilter = btn.dataset.wpkind || 'all';
    syncFilterChipRow('#wpKindFilters', 'wpkind', wpKindFilter);
    lastWpListSig = '';
    renderWaypointsList();
  });
});

document.querySelectorAll('#regionStatusFilters .btn-mini').forEach((btn) => {
  btn.addEventListener('click', () => {
    regionStatusFilter = btn.dataset.rstatus || 'all';
    syncFilterChipRow('#regionStatusFilters', 'rstatus', regionStatusFilter);
    renderRegionsBreakdown();
  });
});

el('regionSortSelect')?.addEventListener('change', (e) => {
  regionSortMode = e.target.value || 'pct_desc';
  renderRegionsBreakdown();
});

document.querySelectorAll('#logActionFilters .btn-mini').forEach((btn) => {
  btn.addEventListener('click', () => {
    logActionFilter = btn.dataset.laction || '';
    syncFilterChipRow('#logActionFilters', 'laction', logActionFilter);
    renderLogs();
  });
});

el('logSearchInput')?.addEventListener('input', (e) => {
  const next = (e.target.value || '').trim();
  clearTimeout(logSearchTimer);
  if (!next) {
    logSearchQuery = '';
    renderLogs();
    return;
  }
  logSearchTimer = setTimeout(() => {
    logSearchQuery = next;
    renderLogs();
  }, 100);
});

el('jumpRegionBtn')?.addEventListener('click', () => {
  const r = state.regions.find((x) => x.id === selectedId);
  if (!r || !focusMapOnPos) return;
  focusMapOnPos(r.center_x, r.center_z, Math.max(mapZoom, 2.0));
});

el('copyNetherBtn')?.addEventListener('click', async () => {
  const r = state.regions.find((x) => x.id === selectedId);
  if (!r) return;
  const text = `${Math.round(r.center_x / 8)} ${r.y} ${Math.round(r.center_z / 8)}`;
  const btn = el('copyNetherBtn');
  const ok = await copyText(text, `Đã copy Nether tâm ${r.id}: ${text}`);
  if (ok && btn) {
    btn.textContent = 'Đã copy';
    setTimeout(() => { btn.textContent = 'Nether'; }, 1200);
  }
});

document.querySelectorAll('#historyRangePills .btn-mini').forEach((btn) => {
  btn.addEventListener('click', () => {
    const range = btn.dataset.range || '10m';
    document.querySelectorAll('#historyRangePills .btn-mini').forEach((b) => {
      const active = b === btn;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    fetchHistory(range, historySamplesRange !== range);
  });
});

el('copyCoordBtn')?.addEventListener('click', async () => {
  const r = state.regions.find((x) => x.id === selectedId);
  if (!r) return;
  const text = `${r.center_x} ${r.y} ${r.center_z}`;
  const btn = el('copyCoordBtn');
  const ok = await copyText(text, `Đã copy tọa độ tâm ${r.id}: ${text}`);
  if (ok && btn) {
    btn.textContent = 'Đã copy';
    setTimeout(() => { btn.textContent = 'Copy'; }, 1200);
  }
});

(function initMapToolbar() {
  const brightRange = el('mapBrightRange');
  const savedBright = localStorage.getItem('eye_logo_map_bright');
  if (brightRange) {
    if (savedBright) brightRange.value = savedBright;
    const applyBright = (val) => {
      const b = Number(val) || 0.72;
      document.documentElement.style.setProperty('--map-bg-bright', String(b));
      document.documentElement.style.setProperty('--map-bg-opacity', String(Math.min(0.85, Math.max(0.22, b * 0.75))));
    };
    applyBright(brightRange.value);
    brightRange.addEventListener('input', (e) => {
      applyBright(e.target.value);
      try { localStorage.setItem('eye_logo_map_bright', e.target.value); } catch {}
    });
  }

  el('gridToggleBtn')?.addEventListener('click', () => {
    gridHidden = !gridHidden;
    savePrefs();
    syncToggleUi();
  });

  el('labelsToggleBtn')?.addEventListener('click', () => {
    labelsHidden = !labelsHidden;
    savePrefs();
    syncToggleUi();
  });

  el('trailToggleBtn')?.addEventListener('click', () => {
    trailHidden = !trailHidden;
    savePrefs();
    syncToggleUi();
    if (trailHidden) stopTrailAnimLoop();
    else renderTrailCanvas();
  });

  el('detailToggleBtn')?.addEventListener('click', () => {
    detail1x1Enabled = !detail1x1Enabled;
    savePrefs();
    if (detail1x1Enabled && Object.keys(tileIndex).length === 0) {
      fetchTileIndex();
    }
    syncToggleUi();
  });

  el('followBotBtn')?.addEventListener('click', () => {
    if (replayActive) closeReplay();
    if (followBotEnabled) {
      followBotEnabled = false;
      syncFollowButton();
      renderMembers();
      return;
    }
    const target = state.members.find((m) => m.name === focusedBotName && m.pos_x != null)
      || state.members.find((m) => isBotOnline(m) && m.pos_x != null);
    if (!target) {
      showToast('Chưa có bot nào có tọa độ để theo dõi.');
      return;
    }
    followBotEnabled = true;
    focusBotByName(target.name, Math.max(mapZoom, 2.4));
    syncFollowButton();
  });

  el('fullscreenBtn')?.addEventListener('click', async () => {
    const panel = el('mapPanel');
    if (!panel) return;
    try {
      if (document.fullscreenElement === panel) {
        await document.exitFullscreen();
      } else {
        await panel.requestFullscreen();
      }
    } catch {}
  });

  document.addEventListener('fullscreenchange', () => {
    const btn = el('fullscreenBtn');
    const isFs = document.fullscreenElement === el('mapPanel');
    if (btn) {
      btn.textContent = isFs ? 'Thoát toàn màn hình' : 'Toàn màn hình';
      btn.classList.toggle('active', isFs);
      btn.setAttribute('aria-pressed', String(isFs));
    }
    requestAnimationFrame(() => {
      reclampMapPan?.();
      if (replayActive && replayData) renderReplayHistogram();
      scheduleLayoutResizeSync();
    });
  });
})();

el('botSearchInput')?.addEventListener('input', (e) => {
  const next = (e.target.value || '').trim();
  clearTimeout(botSearchTimer);
  if (!next) {
    botSearchQuery = '';
    renderMembers();
    return;
  }
  botSearchTimer = setTimeout(() => {
    botSearchQuery = next;
    renderMembers();
  }, 100);
});

el('botSortSelect')?.addEventListener('change', (e) => {
  botSortMode = e.target.value || 'built';
  savePrefs();
  renderMembers();
});

el('onlineOnlyBtn')?.addEventListener('click', () => {
  onlineOnlyFilter = !onlineOnlyFilter;
  botStatusFilter = onlineOnlyFilter ? 'online' : (botStatusFilter === 'online' ? 'all' : botStatusFilter);
  syncFilterChipRow('#botStatusFilters', 'bstatus', botStatusFilter);
  const btn = el('onlineOnlyBtn');
  if (btn) {
    btn.classList.toggle('active', onlineOnlyFilter);
    btn.setAttribute('aria-pressed', String(onlineOnlyFilter));
  }
  renderMembers();
});

el('regionQuickForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!selectedId) return;
  const form = e.currentTarget;
  const submitBtn = form?.querySelector('button[type="submit"]');
  if (submitBtn?.disabled) return;
  const prevLabel = submitBtn?.textContent || '';
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = 'Đang lưu...';
  }
  const status = el('inspStatusSelect')?.value || 'todo';
  const note = (el('inspNoteInput')?.value || '').trim();
  try {
    const res = await api(`/api/regions/${encodeURIComponent(selectedId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status, note, actor: 'Manager' }),
    });
    if (res?.region) {
      const idx = state.regions.findIndex((r) => r.id === res.region.id);
      if (idx >= 0) state.regions[idx] = res.region;
      builtCanvasDirty = true;
      scheduleRender('all');
    } else {
      await loadState(false);
    }
    showToast(`Đã cập nhật ${selectedId} → ${STATUS_LABEL[status] || status}`);
  } catch (err) {
    showToast(`Lỗi lưu ${selectedId}: ${err.message}`);
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = prevLabel || 'Lưu thay đổi';
    }
  }
});

// ==================== TIMELAPSE REPLAY PLAYER ====================

function formatReplayTs(tsMs) {
  if (!tsMs || tsMs <= 0) return 'Ước lượng DB (ctid)';
  return new Date(tsMs).toLocaleString('vi-VN', { hour12: false });
}

function formatReplayShortTime(tsMs) {
  if (!tsMs || tsMs <= 0) return '-';
  const d = new Date(tsMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  return `${hh}:${mm}:${ss} ${dd}/${mo}`;
}

function formatGapShort(ms) {
  const sec = Math.max(1, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m < 60) return s > 0 ? `${m}p ${s}s` : `${m}p`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return rm > 0 ? `${h}g ${rm}p` : `${h}g`;
}

function toLocalDatetimeValue(tsMs) {
  if (!tsMs || tsMs <= 0) return '';
  const d = new Date(tsMs);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function getReplayBotColor(bIdx) {
  if (!bIdx || bIdx <= 0) return REPLAY_LEGACY_COLOR;
  return REPLAY_BOT_COLORS[(bIdx - 1) % REPLAY_BOT_COLORS.length];
}

function getReplayRegionSlot(px, pz) {
  const col = Math.min(3, Math.max(0, Math.floor((px / MAP_IMG_W) * 4)));
  const row = Math.min(3, Math.max(0, Math.floor((pz / MAP_IMG_H) * 4)));
  return row * 4 + col;
}

function getReplayRegionLabel(px, pz) {
  const col = Math.min(4, Math.max(1, Math.floor((px / MAP_IMG_W) * 4) + 1));
  const row = Math.min(4, Math.max(1, Math.floor((pz / MAP_IMG_H) * 4) + 1));
  return `R${row}C${col}`;
}

function pixelToWorldCenter(px, pz) {
  return {
    wx: Math.round(MAP_MIN_X + (px + 0.5) * (MAP_W / MAP_IMG_W)),
    wz: Math.round(MAP_MIN_Z + (pz + 0.5) * (MAP_H / MAP_IMG_H)),
  };
}

function countBurstAt(clamped) {
  if (!replayData || clamped <= 0) return 0;
  const frames = replayData.frames || [];
  const targetTs = frames[(clamped - 1) * 4 + 2];
  if (!targetTs || targetTs <= 0) return 0;
  let cnt = 1;
  for (let i = clamped - 2; i >= 0 && cnt < 200; i--) {
    if (frames[i * 4 + 2] === targetTs) cnt++;
    else break;
  }
  const total = replayData.total || 0;
  for (let i = clamped; i < total && cnt < 200; i++) {
    if (frames[i * 4 + 2] === targetTs) cnt++;
    else break;
  }
  return cnt;
}

function computeReplayInstantRate(clamped) {
  if (!replayData || clamped < 2) return 0;
  const frames = replayData.frames || [];
  const endTs = frames[(clamped - 1) * 4 + 2];
  if (!endTs || endTs <= 0) return 0;
  const windowStart = Math.max(0, clamped - 240);
  let count = 0;
  let startTs = endTs;
  for (let i = clamped - 1; i >= windowStart; i--) {
    const ts = frames[i * 4 + 2];
    if (!ts || ts <= 0) break;
    if (endTs - ts > 60000 && count >= 12) break;
    startTs = ts;
    count++;
  }
  const spanMin = (endTs - startTs) / 60000;
  if (count < 2 || spanMin <= 0.02) return 0;
  return Math.round(count / spanMin);
}

function lookupSnapshotAt(tsMs) {
  if (!tsMs || tsMs <= 0 || replaySnapshots24h.length === 0) return null;
  let lo = 0;
  let hi = replaySnapshots24h.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (replaySnapshots24h[mid].ms < tsMs) lo = mid + 1;
    else hi = mid;
  }
  let best = replaySnapshots24h[lo];
  if (lo > 0) {
    const prev = replaySnapshots24h[lo - 1];
    if (Math.abs(prev.ms - tsMs) < Math.abs(best.ms - tsMs)) best = prev;
  }
  return Math.abs(best.ms - tsMs) <= 10 * 60 * 1000 ? best : null;
}

async function ensureReplaySnapshots() {
  const now = Date.now();
  if (replaySnapshots24h.length > 0 && now - replaySnapshotsFetchedAt < 10 * 60 * 1000) return;
  try {
    const res = await api('/api/history?range=24h', { timeoutMs: 10000 });
    const list = Array.isArray(res?.samples) ? res.samples : [];
    const parsed = [];
    for (const s of list) {
      const ms = Date.parse(s.ts || '');
      if (!Number.isNaN(ms) && ms > 0) {
        parsed.push({ ms, bpm: Number(s.bpm || 0), online: Number(s.online || 0), placed: Number(s.placed || 0) });
      }
    }
    parsed.sort((a, b) => a.ms - b.ms);
    replaySnapshots24h = parsed;
    replaySnapshotsFetchedAt = now;
    if (replayActive && replayData) {
      renderReplayFrame(replayIndex, -1);
    }
  } catch {}
}

function countCellsUpToTime(targetTsMs) {
  const frames = replayData?.frames || [];
  const total = replayData?.total || 0;
  const timedStart = replayData?.timed_start_idx ?? -1;
  if (timedStart < 0 || total === 0) return 0;
  let lo = timedStart;
  let hi = total;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const ts = frames[mid * 4 + 2];
    if (ts <= 0 || ts <= targetTsMs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function isTimeScrubActive() {
  return Boolean(replayMode === 'time' && replayData && replayData.first_ts && replayData.last_ts && replayData.last_ts > replayData.first_ts);
}

function syncReplaySpeedOptions() {
  const sel = el('replaySpeedSelect');
  if (!sel) return;
  const opts = replayMode === 'time' ? REPLAY_TIME_SPEEDS : REPLAY_CELL_SPEEDS;
  const curVal = sel.value;
  sel.innerHTML = opts.map(([v, label]) => `<option value="${v}">${label}</option>`).join('');
  if (opts.some(([v]) => v === curVal)) {
    sel.value = curVal;
  } else {
    sel.value = replayMode === 'time' ? '300' : '400';
  }
}

function syncReplayWindowPills() {
  document.querySelectorAll('#replayWindowPills .btn-mini').forEach((b) => {
    const active = b.dataset.rwin === replayWindow;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  });
}

function syncReplayJumpBounds() {
  const inp = el('replayJumpInput');
  if (!inp) return;
  const src = replayDataRaw || replayData;
  if (!src || !src.first_ts || !src.last_ts) {
    inp.disabled = true;
    inp.value = '';
    return;
  }
  inp.disabled = false;
  inp.min = toLocalDatetimeValue(src.first_ts);
  inp.max = toLocalDatetimeValue(src.last_ts);
}

function updateReplayNewBadge() {
  const btn = el('replayRefreshBtn');
  if (!btn) return;
  const refVer = replayDataRaw?.cells_version ?? replayData?.cells_version ?? 0;
  const latestVer = Math.max(lastCellsVersion, serverCellsVersion);
  const hasNew = Boolean(replayData && latestVer > refVer);
  btn.classList.toggle('has-new', hasNew);
  btn.title = hasNew
    ? `Có dữ liệu mới (phiên bản ${latestVer} > ${refVer}) — nhấn để tải lại`
    : 'Tải lại dữ liệu replay mới nhất';
}

function updateReplayTimedMarker() {
  const marker = el('replayTimedMarker');
  if (!marker) return;
  if (isTimeScrubActive()) {
    marker.classList.add('hidden');
    return;
  }
  const total = replayData?.total || 0;
  const startIdx = replayData?.timed_start_idx ?? -1;
  if (total <= 0 || startIdx <= 0 || startIdx >= total) {
    marker.classList.add('hidden');
    return;
  }
  const pct = (startIdx / total) * 100;
  marker.style.left = `${pct.toFixed(2)}%`;
  marker.title = `Bắt đầu ô có giờ đặt chính xác từ ô #${fmt(startIdx + 1)} (${pct.toFixed(1)}%)`;
  marker.classList.remove('hidden');
}

function renderReplayHistPlayhead(clamped = Math.floor(replayIndex)) {
  const canvas = el('replayHistCanvas');
  if (!canvas || !replayHistBaseCanvas || replayHistBaseW <= 0 || replayHistBaseH <= 0) return;
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(replayHistBaseCanvas, 0, 0);
  if (!replayData || (replayData.total || 0) === 0) return;
  let ratio = 0;
  if (isTimeScrubActive()) {
    const t0 = replayData.first_ts;
    const span = Math.max(1, replayData.last_ts - t0);
    const cur = replayCurrentTsMs > 0
      ? replayCurrentTsMs
      : (clamped > 0 ? (replayData.frames[(clamped - 1) * 4 + 2] || t0) : t0);
    ratio = Math.max(0, Math.min(1, (cur - t0) / span));
  } else {
    ratio = Math.max(0, Math.min(1, clamped / Math.max(1, replayData.total || 1)));
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const px = Math.round(ratio * (replayHistBaseW - 2)) + 1;
  if (px > 1) {
    ctx.fillStyle = 'rgba(168, 85, 247, 0.14)';
    ctx.fillRect(0, 0, px, replayHistBaseH);
  }
  ctx.fillStyle = '#e9d5ff';
  ctx.fillRect(px - 1, 0, 2, replayHistBaseH);
}

function clearReplayHistogram() {
  const canvas = el('replayHistCanvas');
  replayHistBins = [];
  replayHistBaseW = 0;
  replayHistBaseH = 0;
  if (canvas) {
    canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
  }
}

function renderReplayHistogram() {
  const canvas = el('replayHistCanvas');
  const startEl = el('replayRangeStart');
  const midEl = el('replayRangeMid');
  const endEl = el('replayRangeEnd');
  if (!canvas || !replayData) return;

  const w = canvas.clientWidth || 720;
  const h = canvas.clientHeight || 26;
  if (w <= 0 || h <= 0) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const tw = Math.round(w * dpr);
  const th = Math.round(h * dpr);
  if (canvas.width !== tw || canvas.height !== th) {
    canvas.width = tw;
    canvas.height = th;
  }
  if (!replayHistBaseCanvas) {
    replayHistBaseCanvas = document.createElement('canvas');
  }
  if (replayHistBaseCanvas.width !== tw || replayHistBaseCanvas.height !== th) {
    replayHistBaseCanvas.width = tw;
    replayHistBaseCanvas.height = th;
  }
  replayHistBaseW = w;
  replayHistBaseH = h;
  const ctx = replayHistBaseCanvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const total = replayData.total || 0;
  const frames = replayData.frames || [];
  const timeMode = isTimeScrubActive();
  const numBins = 120;
  const bins = new Array(numBins);
  for (let i = 0; i < numBins; i++) bins[i] = { timed: 0, legacy: 0, ts0: 0, ts1: 0, idx0: 0 };

  if (total === 0) {
    clearReplayHistogram();
    if (startEl) startEl.textContent = '-';
    if (midEl) midEl.textContent = '';
    if (endEl) endEl.textContent = '-';
    return;
  }

  let maxCount = 1;
  if (timeMode) {
    const t0 = replayData.first_ts;
    const span = Math.max(1, replayData.last_ts - t0);
    for (let i = 0; i < numBins; i++) {
      bins[i].ts0 = t0 + (i / numBins) * span;
      bins[i].ts1 = t0 + ((i + 1) / numBins) * span;
    }
    const startIdx = Math.max(0, replayData.timed_start_idx ?? 0);
    for (let i = startIdx; i < total; i++) {
      const ts = frames[i * 4 + 2];
      if (ts <= 0) continue;
      const bi = Math.min(numBins - 1, Math.max(0, Math.floor(((ts - t0) / span) * numBins)));
      bins[bi].timed++;
      if (bins[bi].timed > maxCount) maxCount = bins[bi].timed;
    }
    if (startEl) startEl.textContent = formatReplayShortTime(t0);
    if (midEl) midEl.textContent = `Khung ${formatGapShort(span)} • ${fmt(replayData.filtered_timed_count ?? total)} ô có giờ`;
    if (endEl) endEl.textContent = formatReplayShortTime(replayData.last_ts);
  } else {
    for (let i = 0; i < numBins; i++) {
      bins[i].idx0 = Math.floor((i / numBins) * total);
    }
    for (let i = 0; i < total; i++) {
      const ts = frames[i * 4 + 2];
      const bi = Math.min(numBins - 1, Math.floor((i / total) * numBins));
      if (ts > 0) bins[bi].timed++;
      else bins[bi].legacy++;
      const sum = bins[bi].timed + bins[bi].legacy;
      if (sum > maxCount) maxCount = sum;
    }
    if (startEl) startEl.textContent = `Ô #1`;
    if (midEl) {
      const fl = replayData.filtered_legacy_count ?? 0;
      const ft = replayData.filtered_timed_count ?? 0;
      midEl.textContent = `Ô cũ: ${fmt(fl)} • Có giờ: ${fmt(ft)}`;
    }
    if (endEl) endEl.textContent = `Ô #${fmt(total)}`;
  }

  replayHistBins = bins;
  const bw = w / numBins;
  for (let i = 0; i < numBins; i++) {
    const b = bins[i];
    const sum = b.timed + b.legacy;
    if (sum === 0) continue;
    const bh = Math.max(2, Math.round((sum / maxCount) * (h - 3)));
    const x = i * bw;
    if (b.legacy > 0 && b.timed === 0) ctx.fillStyle = 'rgba(232, 168, 56, 0.56)';
    else if (b.legacy > 0 && b.timed > 0) ctx.fillStyle = 'rgba(184, 92, 255, 0.72)';
    else ctx.fillStyle = 'rgba(52, 211, 189, 0.76)';
    ctx.fillRect(x, h - bh, Math.max(1, bw - 0.8), bh);
  }
  renderReplayHistPlayhead(Math.floor(replayIndex));
}

function buildSlicedReplayView(raw) {
  if (!raw) return null;
  const totalRaw = raw.total || 0;
  const framesRaw = raw.frames || [];
  const hasTimed = (raw.timed_start_idx ?? -1) >= 0 && raw.last_ts > 0;
  if (!hasTimed && replayWindow !== 'all') {
    replayWindow = 'all';
    replayOnlyTimed = false;
    replayMode = 'cells';
    syncReplayWindowPills();
    syncReplaySpeedOptions();
  }
  let sliceStart = 0;
  let sliceEnd = totalRaw;
  if (replayWindow === 'timed' && hasTimed) {
    sliceStart = raw.timed_start_idx;
  } else if ((replayWindow === '1h' || replayWindow === '3h' || replayWindow === '6h') && hasTimed) {
    const winMs = replayWindow === '1h' ? 3600000 : (replayWindow === '3h' ? 3 * 3600000 : 6 * 3600000);
    const cutoff = raw.last_ts - winMs;
    let lo = raw.timed_start_idx;
    let hi = totalRaw;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const ts = framesRaw[mid * 4 + 2];
      if (ts > 0 && ts < cutoff) lo = mid + 1;
      else hi = mid;
    }
    sliceStart = lo;
  }

  if (sliceStart === 0 && sliceEnd === totalRaw) {
    return raw;
  }

  const slicedFrames = framesRaw.slice(sliceStart * 4, sliceEnd * 4);
  const slicedTotal = slicedFrames.length / 4;
  let firstTs = 0;
  let lastTs = 0;
  let timedStartIdx = -1;
  let fTimed = 0;
  let fLegacy = 0;
  const fCounts = {};
  const builders = raw.builders || [''];
  for (let i = 0; i < slicedTotal; i++) {
    const base = i * 4;
    const ts = slicedFrames[base + 2];
    const bIdx = slicedFrames[base + 3];
    if (ts > 0) {
      fTimed++;
      if (timedStartIdx === -1) timedStartIdx = i;
      if (firstTs === 0 || ts < firstTs) firstTs = ts;
      if (ts > lastTs) lastTs = ts;
    } else {
      fLegacy++;
    }
    if (bIdx > 0 && builders[bIdx]) {
      fCounts[builders[bIdx]] = (fCounts[builders[bIdx]] || 0) + 1;
    }
  }
  return {
    ...raw,
    total: slicedTotal,
    frames: slicedFrames,
    filtered_timed_count: fTimed,
    filtered_legacy_count: fLegacy,
    filtered_builder_counts: fCounts,
    timed_start_idx: timedStartIdx,
    first_ts: firstTs || null,
    last_ts: lastTs || null,
  };
}

function applyReplayViewSlice(autoPlay = false) {
  stopReplayPlayback();
  if (!replayDataRaw) return;
  replayData = buildSlicedReplayView(replayDataRaw);
  replayIndex = 0;
  replayDrawnIndex = 0;
  replaySkipNotice = '';
  replaySkipNoticeUntil = 0;
  replayCurrentTsMs = (replayMode === 'time' && replayData?.first_ts) ? replayData.first_ts : 0;
  if (replayMode === 'time' && (replayData?.timed_start_idx ?? -1) > 0) {
    replayIndex = replayData.timed_start_idx;
    replayCurrentTsMs = replayData.frames[replayIndex * 4 + 2] || replayData.first_ts || 0;
  }
  syncReplayWindowPills();
  syncReplaySpeedOptions();
  syncReplayJumpBounds();
  populateReplayBuilderSelect(replayDataRaw);
  updateReplayTimedMarker();
  renderReplayHistogram();
  renderReplayLegend();
  renderReplayFrame(replayIndex, -1);
  updateReplayUiControls();
  if (autoPlay && replayData.total > 0) {
    startReplayPlayback();
  }
}

function renderReplayLegend() {
  const box = el('replayLegend');
  if (!box) return;
  if (!replayActive || replayColorMode !== 'bot' || !replayData) {
    box.classList.add('hidden');
    return;
  }
  const builders = replayData.builders || [''];
  const counts = replayData.filtered_builder_counts || replayData.builder_counts || {};
  const legacyCnt = replayData.filtered_legacy_count ?? 0;
  const total = Math.max(1, replayData.total || 1);
  const items = [];
  if (legacyCnt > 0) {
    items.push({ key: '__legacy__', label: 'Ô cũ', color: REPLAY_LEGACY_COLOR, count: legacyCnt });
  }
  for (let i = 1; i < builders.length; i++) {
    const b = builders[i];
    if (!b) continue;
    const c = Number(counts[b] || 0);
    if (c <= 0) continue;
    items.push({ key: b, label: b, color: getReplayBotColor(i), count: c });
  }
  if (items.length === 0) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  box.innerHTML = '';
  for (const it of items) {
    const chip = document.createElement('button');
    chip.type = 'button';
    const isActive = replayBuilderFilter === it.key;
    chip.className = `replay-legend-chip${isActive ? ' active' : ''}`;
    chip.setAttribute('aria-pressed', String(isActive));
    const pct = ((it.count / total) * 100).toFixed(1);
    chip.innerHTML = `<span class="replay-color-dot" style="background:${it.color}"></span><span>${esc(it.label)}</span><span class="mono item-sub">${fmt(it.count)} (${pct}%)</span>`;
    chip.title = replayBuilderFilter === it.key ? 'Nhấn để bỏ lọc bot này' : `Lọc chỉ xem ${it.label}`;
    chip.addEventListener('click', () => {
      replayBuilderFilter = replayBuilderFilter === it.key ? '' : it.key;
      const sel = el('replayBuilderSelect');
      if (sel) sel.value = replayBuilderFilter;
      loadReplayData(false);
    });
    box.appendChild(chip);
  }
}

function updateReplayUiControls() {
  const total = replayData?.total || 0;
  const hasTimedRaw = Boolean(replayDataRaw && (replayDataRaw.timed_start_idx ?? -1) >= 0);
  const toggleBtn = el('replayToggleBtn');
  if (toggleBtn) {
    toggleBtn.classList.toggle('active', replayActive);
    toggleBtn.setAttribute('aria-pressed', String(replayActive));
  }
  const skipBtn = el('replaySkipGapsBtn');
  if (skipBtn) {
    skipBtn.classList.toggle('active', replaySkipGaps);
    skipBtn.setAttribute('aria-pressed', String(replaySkipGaps));
    skipBtn.disabled = replayMode !== 'time' || replayLoading || total === 0;
  }
  const modeSel = el('replayModeSelect');
  if (modeSel) {
    modeSel.value = replayMode;
    const timeOpt = modeSel.querySelector('option[value="time"]');
    if (timeOpt) timeOpt.disabled = Boolean(replayDataRaw) && !hasTimedRaw;
  }
  const colorSel = el('replayColorSelect');
  if (colorSel) colorSel.value = replayColorMode;
  const playBtn = el('replayPlayBtn');
  if (playBtn) {
    playBtn.disabled = replayLoading || total === 0;
    if (replayPlaying) playBtn.textContent = 'Tạm dừng';
    else if (total > 0 && Math.floor(replayIndex) >= total) playBtn.textContent = 'Phát lại';
    else playBtn.textContent = 'Phát';
  }
  const restartBtn = el('replayRestartBtn');
  if (restartBtn) restartBtn.disabled = replayLoading || total === 0;
  const scrubber = el('replayScrubber');
  if (scrubber) scrubber.disabled = replayLoading || total === 0;
  const refreshBtn = el('replayRefreshBtn');
  if (refreshBtn) refreshBtn.disabled = replayLoading;
  updateReplayNewBadge();
}

function stopReplayPlayback() {
  replayPlaying = false;
  if (replayRafId) {
    cancelAnimationFrame(replayRafId);
    replayRafId = null;
  }
  replayLastFrameMs = 0;
  updateReplayUiControls();
}

function syncScrubberPosition(clamped) {
  const scrubber = el('replayScrubber');
  if (!scrubber || !replayData) return;
  if (isTimeScrubActive()) {
    scrubber.min = '0';
    scrubber.max = '1000';
    const t0 = replayData.first_ts;
    const span = Math.max(1, replayData.last_ts - t0);
    const cur = replayCurrentTsMs > 0 ? replayCurrentTsMs : (clamped > 0 ? (replayData.frames[(clamped - 1) * 4 + 2] || t0) : t0);
    const norm = Math.max(0, Math.min(1000, Math.round(((cur - t0) / span) * 1000)));
    scrubber.value = String(norm);
  } else {
    const total = replayData.total || 0;
    scrubber.min = '0';
    scrubber.max = String(total);
    scrubber.value = String(clamped);
  }
  renderReplayHistPlayhead(clamped);
}

function renderReplayFrame(targetIdx, flashFromIdx = -1) {
  const canvas = el('builtCanvas');
  const hCanvas = el('heatCanvas');
  const img = el('mapBgImg');
  const total = replayData?.total || 0;
  const frames = replayData?.frames || [];
  const clamped = Math.max(0, Math.min(total, Math.floor(targetIdx)));

  syncScrubberPosition(clamped);

  const colorChanged = replayDrawnColorMode !== replayColorMode;
  if (colorChanged) {
    replayDrawnColorMode = replayColorMode;
    replayDrawnIndex = 0;
  }

  const canDrawMap = Boolean(canvas && (replayColorMode === 'bot' || (img && img.complete && img.naturalWidth > 0)));
  if (canDrawMap) {
    const w = canvas.width;
    const h = canvas.height;
    if (!replayMaskCanvas) {
      replayMaskCanvas = document.createElement('canvas');
      replayMaskCanvas.width = w;
      replayMaskCanvas.height = h;
    }
    if (!replayDrawnBitmap || replayDrawnBitmap.length !== w * h) {
      replayDrawnBitmap = new Uint8Array(w * h);
      replayDrawnIndex = 0;
    }
    const ctx = canvas.getContext('2d');
    const stepDelta = clamped - replayDrawnIndex;

    if (replayColorMode === 'bot') {
      let lastFill = '';
      if (clamped < replayDrawnIndex || replayDrawnIndex === 0 || colorChanged) {
        replayDrawnBitmap.fill(0);
        replayRegionCounts.fill(0);
        ctx.clearRect(0, 0, w, h);
        for (let i = 0; i < clamped; i++) {
          const base = i * 4;
          const px = frames[base];
          const pz = frames[base + 1];
          if (px < 0 || px >= w || pz < 0 || pz >= h) continue;
          const bi = pz * w + px;
          if (replayDrawnBitmap[bi]) continue;
          replayDrawnBitmap[bi] = 1;
          replayRegionCounts[getReplayRegionSlot(px, pz)]++;
          const fill = getReplayBotColor(frames[base + 3]);
          if (fill !== lastFill) {
            ctx.fillStyle = fill;
            lastFill = fill;
          }
          ctx.fillRect(px, pz, 1, 1);
        }
      } else if (clamped > replayDrawnIndex) {
        for (let i = replayDrawnIndex; i < clamped; i++) {
          const base = i * 4;
          const px = frames[base];
          const pz = frames[base + 1];
          if (px < 0 || px >= w || pz < 0 || pz >= h) continue;
          const bi = pz * w + px;
          if (replayDrawnBitmap[bi]) continue;
          replayDrawnBitmap[bi] = 1;
          replayRegionCounts[getReplayRegionSlot(px, pz)]++;
          const fill = getReplayBotColor(frames[base + 3]);
          if (fill !== lastFill) {
            ctx.fillStyle = fill;
            lastFill = fill;
          }
          ctx.fillRect(px, pz, 1, 1);
        }
      }
      replayDrawnIndex = clamped;
    } else {
      const mctx = replayMaskCanvas.getContext('2d');
      const bright = ensureBrightImg(img, w, h);
      mctx.fillStyle = '#ffffff';
      if (replayDrawnIndex > 0 && stepDelta > 0 && stepDelta <= 256) {
        for (let i = replayDrawnIndex; i < clamped; i++) {
          const base = i * 4;
          const px = frames[base];
          const pz = frames[base + 1];
          if (px < 0 || px >= w || pz < 0 || pz >= h) continue;
          const bi = pz * w + px;
          if (replayDrawnBitmap[bi]) continue;
          replayDrawnBitmap[bi] = 1;
          replayRegionCounts[getReplayRegionSlot(px, pz)]++;
          mctx.fillRect(px, pz, 1, 1);
          ctx.drawImage(bright, px, pz, 1, 1, px, pz, 1, 1);
        }
        replayDrawnIndex = clamped;
      } else {
        if (clamped < replayDrawnIndex || replayDrawnIndex === 0 || colorChanged) {
          replayDrawnBitmap.fill(0);
          replayRegionCounts.fill(0);
          mctx.clearRect(0, 0, w, h);
          for (let i = 0; i < clamped; i++) {
            const base = i * 4;
            const px = frames[base];
            const pz = frames[base + 1];
            if (px < 0 || px >= w || pz < 0 || pz >= h) continue;
            const bi = pz * w + px;
            if (replayDrawnBitmap[bi]) continue;
            replayDrawnBitmap[bi] = 1;
            replayRegionCounts[getReplayRegionSlot(px, pz)]++;
            mctx.fillRect(px, pz, 1, 1);
          }
        } else if (clamped > replayDrawnIndex) {
          for (let i = replayDrawnIndex; i < clamped; i++) {
            const base = i * 4;
            const px = frames[base];
            const pz = frames[base + 1];
            if (px < 0 || px >= w || pz < 0 || pz >= h) continue;
            const bi = pz * w + px;
            if (replayDrawnBitmap[bi]) continue;
            replayDrawnBitmap[bi] = 1;
            replayRegionCounts[getReplayRegionSlot(px, pz)]++;
            mctx.fillRect(px, pz, 1, 1);
          }
        }
        replayDrawnIndex = clamped;
        ctx.clearRect(0, 0, w, h);
        if (clamped > 0) {
          ctx.save();
          ctx.drawImage(replayMaskCanvas, 0, 0);
          ctx.globalCompositeOperation = 'source-in';
          ctx.drawImage(bright, 0, 0);
          ctx.restore();
        }
      }
    }
  }

  if (hCanvas) {
    const hctx = hCanvas.getContext('2d');
    if (replayFlashBox) {
      hctx.clearRect(replayFlashBox.x0, replayFlashBox.y0, replayFlashBox.x1 - replayFlashBox.x0, replayFlashBox.y1 - replayFlashBox.y0);
      replayFlashBox = null;
    } else {
      hctx.clearRect(0, 0, hCanvas.width, hCanvas.height);
    }
    if (clamped > 0) {
      const start = flashFromIdx >= 0 ? Math.max(Math.max(0, clamped - 140), flashFromIdx) : Math.max(0, clamped - 24);
      let minX = hCanvas.width;
      let minY = hCanvas.height;
      let maxX = 0;
      let maxY = 0;
      for (let i = start; i < clamped; i++) {
        const base = i * 4;
        const px = frames[base];
        const pz = frames[base + 1];
        const isHead = i >= clamped - 3;
        hctx.fillStyle = isHead ? 'rgba(255, 255, 255, 0.96)' : (replayColorMode === 'bot' ? getReplayBotColor(frames[base + 3]) : 'rgba(192, 132, 252, 0.78)');
        const sz = isHead ? 4 : 2;
        const rx = px - (sz > 1 ? 1 : 0);
        const ry = pz - (sz > 1 ? 1 : 0);
        hctx.fillRect(rx, ry, sz, sz);
        if (rx < minX) minX = rx;
        if (ry < minY) minY = ry;
        if (rx + sz > maxX) maxX = rx + sz;
        if (ry + sz > maxY) maxY = ry + sz;
      }
      if (maxX > minX && maxY > minY) {
        replayFlashBox = {
          x0: Math.max(0, minX - 1),
          y0: Math.max(0, minY - 1),
          x1: Math.min(hCanvas.width, maxX + 1),
          y1: Math.min(hCanvas.height, maxY + 1),
        };
      }
    }
  }

  renderReplayMetaOnly(clamped);
}

function renderReplayMetaOnly(clamped) {
  const meta = el('replayMeta');
  if (!meta) return;
  const total = replayData?.total || 0;
  const frames = replayData?.frames || [];
  const builders = replayData?.builders || [''];

  if (replayLoading) {
    const html = '<span class="replay-stat-chip">Đang tải dữ liệu replay từ server...</span>';
    if (html !== lastReplayMetaHtml) {
      lastReplayMetaHtml = html;
      meta.innerHTML = html;
    }
    return;
  }
  if (total === 0) {
    const msg = replayBuilderFilter
      ? 'Không có ô khớp bộ lọc bot trong khung thời gian này.'
      : (replayWindow !== 'all'
        ? 'Không có ô có giờ đặt trong khung này. Chọn "Toàn bộ" để xem ô cũ.'
        : 'Chưa có ô nào để phát lại.');
    const html = `<span class="replay-stat-chip legacy">${esc(msg)}</span>`;
    if (html !== lastReplayMetaHtml) {
      lastReplayMetaHtml = html;
      meta.innerHTML = html;
    }
    return;
  }

  const chips = [];
  const pct = ((clamped / total) * 100).toFixed(1);
  chips.push(`<span class="replay-stat-chip"><strong>${fmt(clamped)}</strong> / ${fmt(total)} ô (${pct}%)</span>`);

  const clockTs = (isTimeScrubActive() && replayCurrentTsMs > 0)
    ? replayCurrentTsMs
    : (clamped > 0 ? frames[(clamped - 1) * 4 + 2] : 0);

  if (clamped === 0) {
    const fLegacy = replayData.filtered_legacy_count ?? 0;
    const fTimed = replayData.filtered_timed_count ?? 0;
    if (fLegacy > 0) chips.push(`<span class="replay-stat-chip legacy">Ô cũ (chưa có giờ): ${fmt(fLegacy)}</span>`);
    if (fTimed > 0) chips.push(`<span class="replay-stat-chip accurate">Ô có giờ: ${fmt(fTimed)}</span>`);
    if (replayData.first_ts) chips.push(`<span class="replay-stat-chip">Bắt đầu: ${esc(formatReplayTs(replayData.first_ts))}</span>`);
    const html = chips.join('');
    if (html !== lastReplayMetaHtml) {
      lastReplayMetaHtml = html;
      meta.innerHTML = html;
    }
    return;
  }

  const base = (clamped - 1) * 4;
  const px = frames[base];
  const pz = frames[base + 1];
  const cellTs = frames[base + 2];
  const bIdx = frames[base + 3];
  const bName = builders[bIdx] || 'Ô cũ (chưa ghi bot)';
  const regLabel = getReplayRegionLabel(px, pz);
  const regSlot = getReplayRegionSlot(px, pz);
  const { wx, wz } = pixelToWorldCenter(px, pz);
  const isAccurate = cellTs > 0;

  if (isTimeScrubActive()) {
    chips.push(`<span class="replay-stat-chip accurate">Đồng hồ: <strong>${esc(formatReplayTs(clockTs))}</strong></span>`);
    const gapMs = isAccurate ? (clockTs - cellTs) : 0;
    if (isAccurate && Math.abs(gapMs) >= 5000) {
      const gapHint = gapMs >= 60000 ? ` (nghỉ ${formatGapShort(gapMs)})` : '';
      chips.push(`<span class="replay-stat-chip">Ô cuối: ${esc(formatReplayShortTime(cellTs))}${esc(gapHint)}</span>`);
    }
  } else {
    const tsLabel = isAccurate ? `Chính xác (±1.5s) • ${formatReplayTs(cellTs)}` : 'Ước lượng DB (ctid)';
    chips.push(`<span class="replay-stat-chip ${isAccurate ? 'accurate' : 'legacy'}">${esc(tsLabel)}</span>`);
  }

  if (replaySkipNotice && Date.now() < replaySkipNoticeUntil) {
    chips.push(`<span class="replay-stat-chip skip">${esc(replaySkipNotice)}</span>`);
  }

  const burstCnt = isAccurate ? countBurstAt(clamped) : 0;
  if (burstCnt >= 3) {
    chips.push(`<span class="replay-stat-chip burst" title="Server nhận ${burstCnt} ô trong cùng 1 gói heartbeat">Gói dồn (${burstCnt} ô)</span>`);
  }

  const dotHtml = replayColorMode === 'bot' ? `<span class="replay-color-dot" style="background:${getReplayBotColor(bIdx)}"></span>` : '';
  chips.push(`<span class="replay-stat-chip">${dotHtml}${esc(bName)}</span>`);
  chips.push(`<span class="replay-stat-chip">${regLabel} (${fmt(replayRegionCounts[regSlot])} ô) • X:${wx} Z:${wz}</span>`);

  const snap = isAccurate ? lookupSnapshotAt(clockTs || cellTs) : null;
  if (snap && snap.bpm > 0) {
    chips.push(`<span class="replay-stat-chip" title="Số liệu thật từ snapshot 24g gần nhất">~${fmt(snap.bpm)} b/p • ${snap.online} bot</span>`);
  } else if (isAccurate) {
    const rate = computeReplayInstantRate(clamped);
    if (rate > 0) chips.push(`<span class="replay-stat-chip" title="Mỗi ô = 8×8 block">~${fmt(rate)} ô/p</span>`);
  }

  const html = chips.join('');
  if (html !== lastReplayMetaHtml) {
    lastReplayMetaHtml = html;
    meta.innerHTML = html;
  }
}

function replayTick(now) {
  replayRafId = null;
  if (!replayActive || !replayPlaying || !replayData) return;
  const total = replayData.total || 0;
  if (total === 0) {
    stopReplayPlayback();
    return;
  }
  if (!replayLastFrameMs) replayLastFrameMs = now;
  const dtSec = Math.min(0.1, Math.max(0, (now - replayLastFrameMs) / 1000));
  replayLastFrameMs = now;
  const speed = Math.max(1, Number(el('replaySpeedSelect')?.value) || (replayMode === 'time' ? 300 : 400));
  const prevIdx = Math.floor(replayIndex);

  if (replayMode === 'time') {
    const frames = replayData.frames || [];
    const timedStart = replayData.timed_start_idx ?? -1;
    if (timedStart < 0) {
      replayMode = 'cells';
      syncReplaySpeedOptions();
      updateReplayUiControls();
      renderReplayHistogram();
      showToast('Chưa có ô có giờ đặt — chuyển về chế độ Theo ô.');
      replayRafId = requestAnimationFrame(replayTick);
      return;
    }
    if (prevIdx < timedStart) {
      replayIndex = timedStart;
      replayCurrentTsMs = frames[timedStart * 4 + 2];
      renderReplayFrame(timedStart, prevIdx);
      replayRafId = requestAnimationFrame(replayTick);
      return;
    }
    if (!replayCurrentTsMs || replayCurrentTsMs <= 0) {
      replayCurrentTsMs = frames[Math.max(0, prevIdx - 1) * 4 + 2] || frames[timedStart * 4 + 2];
    }
    const lastTs = replayData.last_ts || replayCurrentTsMs;
    replayCurrentTsMs = Math.min(lastTs, replayCurrentTsMs + speed * 1000 * dtSec);
    let nextIdx = countCellsUpToTime(replayCurrentTsMs);
    // Auto-skip long idle pauses (> 2 min) when toggle is enabled so replay never stalls overnight
    if (replaySkipGaps && nextIdx === prevIdx && prevIdx < total) {
      const nextTs = frames[prevIdx * 4 + 2];
      if (nextTs > replayCurrentTsMs + REPLAY_GAP_SKIP_MS) {
        const skippedMs = nextTs - replayCurrentTsMs;
        replaySkipNotice = `Đã tua qua lúc nghỉ +${formatGapShort(skippedMs)}`;
        replaySkipNoticeUntil = Date.now() + 3000;
        replayCurrentTsMs = nextTs;
        nextIdx = countCellsUpToTime(replayCurrentTsMs);
      }
    }
    replayIndex = Math.min(total, nextIdx);
    if (nextIdx !== prevIdx) {
      renderReplayFrame(nextIdx, prevIdx);
    } else {
      syncScrubberPosition(prevIdx);
      renderReplayMetaOnly(prevIdx);
    }
    if (nextIdx >= total) {
      stopReplayPlayback();
      return;
    }
    replayRafId = requestAnimationFrame(replayTick);
    return;
  }

  replayIndex = Math.min(total, replayIndex + speed * dtSec);
  const nextIdx = Math.floor(replayIndex);
  if (nextIdx !== prevIdx) {
    renderReplayFrame(nextIdx, prevIdx);
  }
  if (nextIdx >= total) {
    stopReplayPlayback();
    return;
  }
  replayRafId = requestAnimationFrame(replayTick);
}

function startReplayPlayback() {
  if (!replayActive || !replayData || replayData.total === 0) return;
  if (Math.floor(replayIndex) >= replayData.total) {
    replayIndex = replayMode === 'time' ? Math.max(0, replayData.timed_start_idx ?? 0) : 0;
    replayDrawnIndex = 0;
    replayCurrentTsMs = replayMode === 'time' ? (replayData.first_ts || 0) : 0;
    renderReplayFrame(replayIndex, -1);
  }
  if (replayMode === 'time') {
    const frames = replayData.frames || [];
    const idx = Math.floor(replayIndex);
    const timedStart = replayData.timed_start_idx ?? -1;
    if (timedStart >= 0 && idx < timedStart) {
      replayIndex = timedStart;
      replayCurrentTsMs = frames[timedStart * 4 + 2] || replayData.first_ts || 0;
      renderReplayFrame(timedStart, idx);
    } else if (!replayCurrentTsMs || replayCurrentTsMs <= 0) {
      replayCurrentTsMs = idx > 0 ? (frames[(idx - 1) * 4 + 2] || replayData.first_ts || 0) : (replayData.first_ts || 0);
    }
  }
  replayPlaying = true;
  replayLastFrameMs = 0;
  updateReplayUiControls();
  if (!replayRafId) {
    replayRafId = requestAnimationFrame(replayTick);
  }
}

function populateReplayBuilderSelect(data) {
  const sel = el('replayBuilderSelect');
  if (!sel || !data) return;
  const prev = replayBuilderFilter;
  const counts = data.filtered_builder_counts || data.builder_counts || {};
  const fLegacy = data.filtered_legacy_count ?? data.legacy_count ?? 0;
  const fTimed = data.filtered_timed_count ?? data.timed_count ?? 0;
  const allTotal = replayOnlyTimed ? (data.timed_count || fTimed) : (data.total_all || (fTimed + fLegacy));
  const opts = [`<option value="">Tất cả bot (${fmt(allTotal)})</option>`];
  if (!replayOnlyTimed && (data.legacy_count || 0) > 0) {
    opts.push(`<option value="__legacy__">Ô cũ chưa rõ bot (${fmt(data.legacy_count)})</option>`);
  }
  for (let i = 1; i < (data.builders || []).length; i++) {
    const b = data.builders[i];
    if (!b) continue;
    const cnt = Number(counts[b] || 0);
    if (replayOnlyTimed && cnt <= 0) continue;
    opts.push(`<option value="${esc(b)}">${esc(b)} (${fmt(cnt)})</option>`);
  }
  sel.innerHTML = opts.join('');
  if (Array.from(sel.options).some((o) => o.value === prev)) {
    sel.value = prev;
  } else {
    replayBuilderFilter = '';
    sel.value = '';
  }
}

function seekReplayToTime(targetTsMs, pauseAfter = false) {
  if (!replayDataRaw) return;
  const rawTimedStart = replayDataRaw.timed_start_idx ?? -1;
  if (rawTimedStart < 0) {
    showToast('Chưa có ô nào có giờ đặt thực.');
    return;
  }
  if (replayMode !== 'time') {
    replayMode = 'time';
    syncReplaySpeedOptions();
  }
  if (replayData && replayData.first_ts && (targetTsMs < replayData.first_ts || targetTsMs > replayData.last_ts)) {
    replayWindow = 'timed';
    replayOnlyTimed = true;
    replayData = buildSlicedReplayView(replayDataRaw);
    syncReplayWindowPills();
    updateReplayTimedMarker();
    renderReplayHistogram();
    renderReplayLegend();
  }
  if (!replayData || !replayData.first_ts) return;
  if (pauseAfter) stopReplayPlayback();
  const clampedTs = Math.max(replayData.first_ts, Math.min(replayData.last_ts, targetTsMs));
  const prev = Math.floor(replayIndex);
  replayCurrentTsMs = clampedTs;
  const next = countCellsUpToTime(clampedTs);
  replayIndex = next;
  replaySkipNotice = '';
  renderReplayFrame(next, next > prev ? prev : -1);
  updateReplayUiControls();
}

async function loadReplayData(autoPlay = false) {
  stopReplayPlayback();
  if (replayAbortController) {
    try { replayAbortController.abort(); } catch {}
    replayAbortController = null;
  }
  const seq = ++replayLoadSeq;
  const ac = new AbortController();
  replayAbortController = ac;
  replayLoading = true;
  replayDrawnIndex = 0;
  replayCurrentTsMs = 0;
  updateReplayUiControls();
  renderReplayMetaOnly(0);
  try {
    const params = new URLSearchParams();
    if (replayBuilderFilter && !(replayOnlyTimed && replayBuilderFilter === '__legacy__')) {
      params.set('builder', replayBuilderFilter);
    } else if (replayOnlyTimed && replayBuilderFilter === '__legacy__') {
      replayBuilderFilter = '';
    }
    if (replayOnlyTimed) params.set('timed', '1');
    const qs = params.toString();
    const data = await api(`/api/replay${qs ? `?${qs}` : ''}`, { timeoutMs: 25000, signal: ac.signal });
    if (seq !== replayLoadSeq || !replayActive) return;
    if (replayOnlyTimed && !replayAutoFallbackDone && (data.total || 0) === 0 && (data.legacy_count || 0) > 0 && !replayBuilderFilter) {
      replayAutoFallbackDone = true;
      replayWindow = 'all';
      replayOnlyTimed = false;
      replayMode = 'cells';
      replayLoading = false;
      syncReplayWindowPills();
      syncReplaySpeedOptions();
      return loadReplayData(autoPlay);
    }
    replayDataRaw = data;
    replayLoading = false;
    if (replayAbortController === ac) replayAbortController = null;
    applyReplayViewSlice(autoPlay);
  } catch (err) {
    if (seq !== replayLoadSeq || err?.name === 'AbortError' || !replayActive) return;
    if (replayAbortController === ac) replayAbortController = null;
    replayLoading = false;
    replayData = null;
    replayDataRaw = null;
    clearReplayHistogram();
    el('replayLegend')?.classList.add('hidden');
    const meta = el('replayMeta');
    const html = `<span class="replay-stat-chip legacy">Lỗi tải replay: ${esc(err.message)}</span>`;
    lastReplayMetaHtml = html;
    if (meta) meta.innerHTML = html;
    updateReplayUiControls();
  }
}

function openReplay() {
  if (replayActive) return;
  measureMode = false;
  pinMode = false;
  followBotEnabled = false;
  measurePoints = [];
  renderMeasureOverlay();
  syncToggleUi();
  replayActive = true;
  replayAutoFallbackDone = false;
  replayFlashBox = null;
  lastReplayMetaHtml = '';
  heatCells.length = 0;
  if (heatRafId) {
    cancelAnimationFrame(heatRafId);
    heatRafId = null;
  }
  el('mapStage')?.classList.add('replay-open');
  el('mapPanel')?.classList.add('has-replay');
  el('replayBar')?.classList.remove('hidden');
  syncVisibleTiles();
  syncReplayWindowPills();
  syncReplaySpeedOptions();
  updateReplayUiControls();
  ensureReplaySnapshots();
  loadReplayData(true);
  requestAnimationFrame(() => {
    reclampMapPan?.();
    const bar = el('replayBar');
    if (bar && bar.getBoundingClientRect().bottom > window.innerHeight) {
      bar.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  });
}

function closeReplay() {
  if (!replayActive) return;
  replayLoadSeq++;
  if (replayAbortController) {
    try { replayAbortController.abort(); } catch {}
    replayAbortController = null;
  }
  stopReplayPlayback();
  replayActive = false;
  replayFlashBox = null;
  lastReplayMetaHtml = '';
  el('replayHistTip')?.classList.add('hidden');
  el('mapStage')?.classList.remove('replay-open');
  el('mapPanel')?.classList.remove('has-replay');
  el('replayBar')?.classList.add('hidden');
  el('replayLegend')?.classList.add('hidden');
  const hCanvas = el('heatCanvas');
  if (hCanvas) {
    hCanvas.getContext('2d').clearRect(0, 0, hCanvas.width, hCanvas.height);
  }
  builtCanvasDirty = true;
  renderedCellCount = 0;
  updateReplayUiControls();
  renderBuiltCanvas();
  syncVisibleTiles();
  requestAnimationFrame(() => {
    reclampMapPan?.();
  });
}

(function initReplayControls() {
  const bar = el('replayBar');
  if (bar) {
    ['pointerdown', 'mousedown', 'wheel', 'click', 'dblclick'].forEach((evt) => {
      bar.addEventListener(evt, (e) => e.stopPropagation());
    });
  }
  el('replayToggleBtn')?.addEventListener('click', () => {
    if (replayActive) closeReplay();
    else openReplay();
  });
  el('replayCloseBtn')?.addEventListener('click', closeReplay);
  el('replayPlayBtn')?.addEventListener('click', () => {
    if (replayPlaying) stopReplayPlayback();
    else startReplayPlayback();
  });
  el('replayRestartBtn')?.addEventListener('click', () => {
    if (!replayData) return;
    replaySkipNotice = '';
    if (replayMode === 'time' && replayData.first_ts) {
      replayIndex = Math.max(0, replayData.timed_start_idx ?? 0);
      replayCurrentTsMs = replayData.first_ts;
    } else {
      replayIndex = 0;
      replayCurrentTsMs = 0;
    }
    replayDrawnIndex = 0;
    renderReplayFrame(replayIndex, -1);
    updateReplayUiControls();
  });
  document.querySelectorAll('#replayWindowPills .btn-mini').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextWin = btn.dataset.rwin || 'timed';
      const prevOnlyTimed = replayOnlyTimed;
      replayWindow = nextWin;
      replayOnlyTimed = nextWin !== 'all';
      if (replayOnlyTimed && replayBuilderFilter === '__legacy__') {
        replayBuilderFilter = '';
      }
      if (nextWin === 'all') {
        replayMode = 'cells';
      } else if (replayDataRaw && (replayDataRaw.timed_start_idx ?? -1) >= 0) {
        replayMode = 'time';
      }
      syncReplayWindowPills();
      syncReplaySpeedOptions();
      if (replayActive) {
        if (prevOnlyTimed !== replayOnlyTimed || !replayDataRaw) loadReplayData(false);
        else applyReplayViewSlice(false);
      }
    });
  });
  el('replayScrubber')?.addEventListener('input', (e) => {
    if (!replayData) return;
    const val = Number(e.target.value) || 0;
    const prev = Math.floor(replayIndex);
    replaySkipNotice = '';
    if (isTimeScrubActive()) {
      const t0 = replayData.first_ts;
      const span = Math.max(1, replayData.last_ts - t0);
      const targetTs = t0 + (val / 1000) * span;
      replayCurrentTsMs = targetTs;
      const next = countCellsUpToTime(targetTs);
      replayIndex = next;
      renderReplayFrame(next, next > prev ? prev : -1);
    } else {
      replayIndex = val;
      replayCurrentTsMs = val > 0 ? ((replayData.frames || [])[(val - 1) * 4 + 2] || 0) : 0;
      renderReplayFrame(val, val > prev ? prev : -1);
    }
    updateReplayUiControls();
  });
  el('replayModeSelect')?.addEventListener('change', (e) => {
    const nextMode = e.target.value === 'time' ? 'time' : 'cells';
    replayMode = nextMode;
    syncReplaySpeedOptions();
    if (replayMode === 'time' && replayData && (replayData.timed_start_idx ?? -1) < 0) {
      replayMode = 'cells';
      syncReplaySpeedOptions();
      showToast('Chưa có ô nào có giờ đặt để phát theo thời gian thực.');
    } else if (replayMode === 'time' && replayData) {
      const idx = Math.floor(replayIndex);
      const timedStart = replayData.timed_start_idx ?? 0;
      if (idx < timedStart) {
        replayIndex = timedStart;
        replayCurrentTsMs = replayData.frames[timedStart * 4 + 2] || replayData.first_ts || 0;
        renderReplayFrame(timedStart, idx);
        showToast(`Bắt đầu từ mốc có giờ chính xác: ${formatReplayShortTime(replayCurrentTsMs)}`);
      } else {
        replayCurrentTsMs = idx > 0 ? (replayData.frames[(idx - 1) * 4 + 2] || replayData.first_ts || 0) : (replayData.first_ts || 0);
      }
    }
    updateReplayTimedMarker();
    renderReplayHistogram();
    renderReplayMetaOnly(Math.floor(replayIndex));
    updateReplayUiControls();
  });
  el('replaySkipGapsBtn')?.addEventListener('click', () => {
    replaySkipGaps = !replaySkipGaps;
    updateReplayUiControls();
    showToast(replaySkipGaps ? 'Đã bật tự bỏ qua lúc nghỉ > 2 phút' : 'Đã tắt bỏ qua lúc nghỉ (1:1 thời gian thực)');
  });
  el('replayJumpInput')?.addEventListener('change', (e) => {
    const raw = (e.target.value || '').trim();
    if (!raw) return;
    const ms = Date.parse(raw);
    if (Number.isNaN(ms) || ms <= 0) return;
    seekReplayToTime(ms, true);
    showToast(`Đã nhảy tới ${formatReplayShortTime(ms)}`);
  });
  el('replayColorSelect')?.addEventListener('change', (e) => {
    replayColorMode = e.target.value === 'bot' ? 'bot' : 'map';
    renderReplayLegend();
    if (replayActive && replayData) {
      renderReplayFrame(replayIndex, -1);
    }
  });
  el('replayBuilderSelect')?.addEventListener('change', (e) => {
    replayBuilderFilter = e.target.value || '';
    if (replayActive) loadReplayData(false);
  });
  el('replayRefreshBtn')?.addEventListener('click', () => {
    if (replayActive) {
      ensureReplaySnapshots();
      loadReplayData(false);
    }
  });
  const histCanvas = el('replayHistCanvas');
  const histTip = el('replayHistTip');
  if (histCanvas) {
    const histWrap = histCanvas.parentElement || histCanvas;
    let cachedHistRect = null;
    let cachedWrapRect = null;
    let cachedTipW = 0;
    let lastHistBinIdx = -1;
    histCanvas.addEventListener('mouseenter', () => {
      cachedHistRect = histCanvas.getBoundingClientRect();
      cachedWrapRect = histWrap.getBoundingClientRect();
    });
    histCanvas.addEventListener('mousemove', (e) => {
      if (!histTip || !replayData || replayHistBins.length === 0) return;
      const rect = cachedHistRect || (cachedHistRect = histCanvas.getBoundingClientRect());
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      const bi = Math.min(replayHistBins.length - 1, Math.floor(ratio * replayHistBins.length));
      if (bi !== lastHistBinIdx) {
        lastHistBinIdx = bi;
        const b = replayHistBins[bi];
        if (isTimeScrubActive()) {
          const snap = lookupSnapshotAt((b.ts0 + b.ts1) / 2);
          const snapTxt = snap ? ` • ~${fmt(snap.bpm)} b/p (${snap.online} bot)` : '';
          histTip.textContent = `${formatReplayShortTime(b.ts0)} • ${fmt(b.timed)} ô${snapTxt}`;
        } else {
          histTip.textContent = `Ô #${fmt(b.idx0 + 1)} • cũ ${fmt(b.legacy)} / có giờ ${fmt(b.timed)}`;
        }
        histTip.classList.remove('hidden');
        cachedTipW = 0;
      }
      cachedTipW = positionTipClamped(histTip, histWrap, e.clientX, 6, cachedWrapRect || (cachedWrapRect = histWrap.getBoundingClientRect()), cachedTipW);
    });
    histCanvas.addEventListener('mouseleave', () => {
      cachedHistRect = null;
      cachedWrapRect = null;
      cachedTipW = 0;
      lastHistBinIdx = -1;
      histTip?.classList.add('hidden');
    });
    histCanvas.addEventListener('click', (e) => {
      if (!replayData || replayLoading || (replayData.total || 0) === 0) return;
      const rect = histCanvas.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      if (isTimeScrubActive()) {
        const targetTs = replayData.first_ts + ratio * (replayData.last_ts - replayData.first_ts);
        seekReplayToTime(targetTs, false);
      } else {
        const target = Math.round(ratio * (replayData.total || 0));
        const prev = Math.floor(replayIndex);
        replayIndex = target;
        replayCurrentTsMs = target > 0 ? ((replayData.frames || [])[(target - 1) * 4 + 2] || 0) : 0;
        renderReplayFrame(target, target > prev ? prev : -1);
        updateReplayUiControls();
      }
    });
    if (typeof ResizeObserver !== 'undefined') {
      const histRo = new ResizeObserver(() => {
        if (replayActive && replayData) renderReplayHistogram();
      });
      histRo.observe(histCanvas);
    }
  }
})();

// ==================== KEYBOARD SHORTCUTS ====================

document.addEventListener('keydown', (e) => {
  const tag = e.target?.tagName;
  const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  const wpModalOpen = Boolean(el('waypointModal') && !el('waypointModal').classList.contains('hidden'));
  const botModalOpen = Boolean(el('botDetailModal') && !el('botDetailModal').classList.contains('hidden'));
  const exportModalOpen = Boolean(el('exportPngModal') && !el('exportPngModal').classList.contains('hidden'));
  const exportMenuOpen = Boolean(el('exportMenu') && !el('exportMenu').classList.contains('hidden'));

  if (e.key === 'Tab') {
    if (wpModalOpen) {
      trapModalFocus(e, el('waypointModal'));
      return;
    }
    if (botModalOpen) {
      trapModalFocus(e, el('botDetailModal'));
      return;
    }
    if (exportModalOpen) {
      trapModalFocus(e, el('exportPngModal'));
      return;
    }
  }

  if (e.key === 'Escape') {
    modalBackdropMouseDownTarget = null;
    if (typing) {
      e.target.blur();
      return;
    }
    if (exportMenuOpen) {
      el('exportMenu')?.classList.add('hidden');
      el('exportToggleBtn')?.setAttribute('aria-expanded', 'false');
      el('exportToggleBtn')?.focus();
      return;
    }
    if (exportModalOpen) {
      closeExportPngModal();
      return;
    }
    if (wpModalOpen) {
      closeWaypointModal(true);
      return;
    }
    if (botModalOpen) {
      closeBotDetailModal(true);
      return;
    }
    if (replayActive) {
      closeReplay();
      return;
    }
    if (wpPendingDeleteId !== null) {
      wpPendingDeleteId = null;
      clearTimeout(wpPendingDeleteTimer);
      lastWpListSig = '';
      if (activeTab === 'analytics') renderWaypointsList();
      return;
    }
    if (measureMode || pinMode) {
      measureMode = false;
      pinMode = false;
      measurePoints = [];
      renderMeasureOverlay();
      syncToggleUi();
      return;
    }
    if (tvMode) {
      withViewTransition(() => {
        tvMode = false;
        savePrefs();
        syncToggleUi();
      });
      requestAnimationFrame(() => {
        reclampMapPan?.();
        renderSpeedSparkline();
        scheduleLayoutResizeSync();
      });
      return;
    }
    if (followBotEnabled) {
      followBotEnabled = false;
      syncFollowButton();
      renderMembers();
    } else if (focusedBotName) {
      focusedBotName = '';
      renderMarkers();
      renderMembers();
    }
    return;
  }
  if (typing || wpModalOpen || botModalOpen || exportModalOpen || e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === 'g') el('gridToggleBtn')?.click();
  else if (k === 'l') el('labelsToggleBtn')?.click();
  else if (k === 't') el('trailToggleBtn')?.click();
  else if (k === 'b') el('detailToggleBtn')?.click();
  else if (k === 'm') el('measureToggleBtn')?.click();
  else if (k === 'p') el('pinToggleBtn')?.click();
  else if (k === 'f') el('fullscreenBtn')?.click();
  else if (k === 'r' || k === '0') el('zoomResetBtn')?.click();
  else if (e.code === 'Space' && replayActive && tag !== 'BUTTON' && tag !== 'A') {
    e.preventDefault();
    if (replayPlaying) stopReplayPlayback();
    else startReplayPlayback();
  }
  else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && replayActive && replayData) {
    e.preventDefault();
    if (isTimeScrubActive()) {
      const deltaMs = (e.shiftKey ? 10 : 60) * 1000 * (e.key === 'ArrowRight' ? 1 : -1);
      const baseTs = replayCurrentTsMs > 0 ? replayCurrentTsMs : (replayData.first_ts || 0);
      seekReplayToTime(baseTs + deltaMs, false);
    } else {
      const step = e.shiftKey ? 10 : 100;
      const prev = Math.floor(replayIndex);
      const next = Math.max(0, Math.min(replayData.total || 0, prev + (e.key === 'ArrowRight' ? step : -step)));
      replayIndex = next;
      replayCurrentTsMs = next > 0 ? ((replayData.frames || [])[(next - 1) * 4 + 2] || 0) : 0;
      renderReplayFrame(next, next > prev ? prev : -1);
      updateReplayUiControls();
    }
  }
  else if (e.key === '/') {
    e.preventDefault();
    activateTab('team');
    el('botSearchInput')?.focus();
  }
});

// ==================== BOOT ====================

syncToggleUi();
syncFilterChipRow('#botStatusFilters', 'bstatus', botStatusFilter);
syncFilterChipRow('#wpKindFilters', 'wpkind', wpKindFilter);
syncFilterChipRow('#regionStatusFilters', 'rstatus', regionStatusFilter);
syncFilterChipRow('#logActionFilters', 'laction', logActionFilter);
document.querySelectorAll('#historyRangePills .btn-mini').forEach((b) => {
  const active = b.dataset.range === historyRange;
  b.classList.toggle('active', active);
  b.setAttribute('aria-pressed', String(active));
});
activateTab(activeTab);
setupMapInteractions();
hydrateFromCache();
hydrateOverviewFromIdb();
loadState(true).catch(() => {});
fetchTileIndex();
connectSSE();

setInterval(() => {
  if (document.hidden) return;
  scheduleRender('tick');
}, 5000);
