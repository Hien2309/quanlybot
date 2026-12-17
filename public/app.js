const STATUS_LABEL = {
  todo: 'Chưa làm',
  in_progress: 'Đang build',
  review: 'Chờ duyệt',
  done: 'Hoàn thành',
};

let state = { regions: [], members: [], supplies: [], logs: [], summary: {} };
let builtCells = [];
let selectedId = 'R1C1';
let focusedBotName = '';
let filterStatus = '';
const botTrails = new Map();
let mapZoom = 1;
let mapPanX = 0;
let mapPanY = 0;
let reloadTimer = null;
let reloadInFlight = false;
let reloadQueued = false;
const speedHistory = [];
let lastSpeedSampleTs = 0;
let soundEnabled = false;
let sharedAudioCtx = null;
let lastAlertSig = '';
let lastDoneCount = -1;
let botSearchQuery = '';
let onlineOnlyFilter = false;
let mapDragMoved = false;

const el = (id) => document.getElementById(id);

function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

let toastTimer = null;
function showToast(msg) {
  const t = el('toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2200);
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

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

let activeTab = 'team';
let renderRafId = null;
let renderFlags = { all: false, live: false, logs: false };

function scheduleRender(kind = 'live') {
  if (kind === 'all') renderFlags.all = true;
  else if (kind === 'logs') renderFlags.logs = true;
  else renderFlags.live = true;
  if (renderRafId) return;
  renderRafId = requestAnimationFrame(() => {
    renderRafId = null;
    const f = renderFlags;
    renderFlags = { all: false, live: false, logs: false };
    if (f.all) {
      renderAll();
      return;
    }
    if (f.live) {
      renderLivePatch();
    }
    if (f.logs && activeTab === 'logs') {
      renderLogs();
    }
  });
}

function appendFlatCells(flat) {
  if (!Array.isArray(flat) || flat.length < 2) return;
  for (let i = 0; i + 1 < flat.length; i += 2) {
    builtCells.push([flat[i], flat[i + 1]]);
  }
}

function applyLivePatch(msg) {
  if (msg.summary) {
    state.summary = msg.summary;
  }
  if (Array.isArray(msg.members) && msg.members.length > 0) {
    const byName = new Map(state.members.map((m, idx) => [m.name, idx]));
    for (const incoming of msg.members) {
      const idx = byName.get(incoming.name);
      if (idx !== undefined) {
        state.members[idx] = incoming;
      } else {
        byName.set(incoming.name, state.members.length);
        state.members.push(incoming);
      }
    }
  }
  if (Array.isArray(msg.regions) && msg.regions.length > 0) {
    const byId = new Map(state.regions.map((r, idx) => [r.id, idx]));
    for (const incoming of msg.regions) {
      const idx = byId.get(incoming.id);
      if (idx !== undefined) {
        state.regions[idx] = incoming;
      }
    }
  }
  if (Array.isArray(msg.cells_flat) && msg.cells_flat.length > 0) {
    appendFlatCells(msg.cells_flat);
  } else if (Array.isArray(msg.cells) && msg.cells.length > 0) {
    builtCells.push(...msg.cells);
  }
  scheduleRender('live');
}

async function loadState(includeCells = true) {
  if (reloadInFlight) {
    reloadQueued = true;
    return;
  }
  reloadInFlight = true;
  try {
    if (includeCells) {
      const boot = await api('/api/bootstrap');
      builtCells = [];
      if (Array.isArray(boot.cells_flat)) {
        appendFlatCells(boot.cells_flat);
        delete boot.cells_flat;
      } else if (Array.isArray(boot.cells)) {
        builtCells = boot.cells;
        delete boot.cells;
      }
      state = boot;
      builtCanvasDirty = true;
    } else {
      state = await api('/api/state');
    }
    try {
      localStorage.setItem('eye_logo_state_v1', JSON.stringify(state));
    } catch {}
    scheduleRender('all');
  } finally {
    reloadInFlight = false;
    if (reloadQueued) {
      reloadQueued = false;
      scheduleReload(200, false);
    }
  }
}

function hydrateFromCache() {
  try {
    const raw = localStorage.getItem('eye_logo_state_v1');
    if (!raw) return;
    const cached = JSON.parse(raw);
    if (cached && Array.isArray(cached.regions) && cached.regions.length > 0) {
      state = cached;
      builtCanvasDirty = true;
      renderAll();
    }
  } catch {}
}

function scheduleReload(delayMs = 900, includeCells = false) {
  if (reloadTimer) return;
  reloadTimer = setTimeout(() => {
    reloadTimer = null;
    loadState(includeCells).catch(() => {});
  }, delayMs);
}

function isBotOnline(m) {
  if (!m || m.status === 'offline' || !m.last_seen) return false;
  const ts = Date.parse(m.last_seen);
  return !Number.isNaN(ts) && (Date.now() - ts) < 25000;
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

function formatDurationMinutes(totalMinutes) {
  if (!Number.isFinite(totalMinutes) || totalMinutes <= 0) return '-';
  if (totalMinutes < 60) return `~${Math.ceil(totalMinutes)} phút`;
  const h = Math.floor(totalMinutes / 60);
  const m = Math.round(totalMinutes % 60);
  return m > 0 ? `~${h}g ${m}p` : `~${h} giờ`;
}

function renderLivePatch() {
  renderSummary();
  renderAlerts();
  renderGrid();
  renderBuiltCanvas();
  renderTrailCanvas();
  renderMarkers();
  renderInspector();
  if (activeTab === 'team') renderMembers();
  else if (activeTab === 'regions') renderRegionsBreakdown();
}

function renderAll() {
  renderSummary();
  renderAlerts();
  renderGrid();
  renderBuiltCanvas();
  renderTrailCanvas();
  renderMarkers();
  renderInspector();
  renderMembers();
  if (activeTab === 'regions') renderRegionsBreakdown();
  if (activeTab === 'logs') renderLogs();
}

function renderTrailCanvas() {
  const canvas = el('trailCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  for (const m of state.members) {
    if (m.pos_x == null || m.pos_z == null) continue;
    const px = ((m.pos_x + 2816) / 5632) * w;
    const pz = ((m.pos_z + 1856) / 3712) * h;
    let pts = botTrails.get(m.name);
    if (!pts) {
      pts = [];
      botTrails.set(m.name, pts);
    }
    const last = pts[pts.length - 1];
    if (!last || Math.hypot(last[0] - px, last[1] - pz) >= 1.5) {
      pts.push([px, pz]);
      if (pts.length > 24) pts.shift();
    }
    if (pts.length >= 2) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.strokeStyle = isBotOnline(m) ? 'rgba(34, 211, 238, 0.7)' : 'rgba(148, 163, 184, 0.35)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.restore();
    }
    const tele = getTele(m);
    if (isBotOnline(m) && tele.target) {
      const parts = String(tele.target).split(',').map(Number);
      if (parts.length >= 3 && Number.isFinite(parts[0]) && Number.isFinite(parts[2])) {
        const tx = ((parts[0] + 2816) / 5632) * w;
        const tz = ((parts[2] + 1856) / 3712) * h;
        ctx.save();
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(px, pz);
        ctx.lineTo(tx, tz);
        ctx.strokeStyle = 'rgba(250, 204, 21, 0.85)';
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.restore();
      }
    }
  }
}

function renderRegionsBreakdown() {
  const list = el('regionsBreakdownList');
  if (!list) return;
  list.innerHTML = '';
  const sorted = [...state.regions].sort((a, b) => {
    const pa = a.total_blocks > 0 ? a.placed_blocks / a.total_blocks : 0;
    const pb = b.total_blocks > 0 ? b.placed_blocks / b.total_blocks : 0;
    return pb - pa;
  });
  for (const r of sorted) {
    const pct = r.total_blocks > 0 ? ((r.placed_blocks / r.total_blocks) * 100).toFixed(1) : '0.0';
    const rem = Math.max(0, r.total_blocks - r.placed_blocks);
    const remBoxes = Math.ceil(rem / 1728);
    const row = document.createElement('div');
    row.className = 'region-bar-row';
    row.innerHTML = `
      <div class="region-bar-head">
        <span><strong>${r.id}</strong> <span class="status-pill ${r.status}">${STATUS_LABEL[r.status] || r.status}</span></span>
        <span><strong>${pct}%</strong> (${fmt(r.placed_blocks)} / ${fmt(r.total_blocks)})</span>
      </div>
      <div class="progress-track"><div class="progress-fill" style="width:${Math.min(100, Number(pct))}%"></div></div>
      <div class="item-sub">Còn lại: ${fmt(rem)} block (~${fmt(remBoxes)} Shulker)</div>
    `;
    row.addEventListener('click', () => {
      selectedId = r.id;
      renderGrid();
      renderInspector();
    });
    list.appendChild(row);
  }
}

let maskCanvas = null;
let brightImgCanvas = null;
let builtCanvasDirty = true;
let renderedCellCount = 0;
let lastDoneSig = '';

function ensureBrightImg(img, w, h) {
  if (brightImgCanvas) return brightImgCanvas;
  brightImgCanvas = document.createElement('canvas');
  brightImgCanvas.width = w;
  brightImgCanvas.height = h;
  const bctx = brightImgCanvas.getContext('2d');
  bctx.filter = 'brightness(1.45) saturate(1.35)';
  bctx.drawImage(img, 0, 0, w, h);
  return brightImgCanvas;
}

function renderBuiltCanvas() {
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

  const mctx = maskCanvas.getContext('2d');
  mctx.fillStyle = '#ffffff';

  if (builtCanvasDirty) {
    mctx.clearRect(0, 0, w, h);
    for (const r of state.regions) {
      if (r.status === 'done') {
        const x0 = Math.floor(((r.min_x + 2816) / 5632) * w);
        const z0 = Math.floor(((r.min_z + 1856) / 3712) * h);
        const rw = Math.ceil((r.width / 5632) * w);
        const rh = Math.ceil((r.height / 3712) * h);
        mctx.fillRect(x0, z0, rw, rh);
      }
    }
    for (let i = 0; i < builtCells.length; i++) {
      const c = builtCells[i];
      mctx.fillRect(c[0], c[1], 1, 1);
    }
    builtCanvasDirty = false;
  } else {
    for (let i = renderedCellCount; i < builtCells.length; i++) {
      const c = builtCells[i];
      mctx.fillRect(c[0], c[1], 1, 1);
    }
  }
  renderedCellCount = builtCells.length;

  const bright = ensureBrightImg(img, w, h);
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  ctx.save();
  ctx.drawImage(maskCanvas, 0, 0);
  ctx.globalCompositeOperation = 'source-in';
  ctx.drawImage(bright, 0, 0);
  ctx.restore();
}

function renderSummary() {
  const s = state.summary || {};
  el('kpiProgress').textContent = `${fmt(s.placedBlocks)} / ${fmt(s.totalBlocks)}`;
  el('kpiBar').style.width = `${s.percent || 0}%`;
  el('kpiPercent').textContent = `${s.percent || 0}% hoàn thành`;

  const onlineBots = state.members.filter(isBotOnline);
  const totalBpm = onlineBots.reduce((acc, m) => acc + getTele(m).bpm, 0);
  const remaining = Math.max(0, (s.totalBlocks || 0) - (s.placedBlocks || 0));
  el('kpiSpeed').textContent = `${fmt(Math.round(totalBpm))} b/phút`;
  const nowTs = Date.now();
  if (speedHistory.length === 0 || nowTs - lastSpeedSampleTs >= 4000) {
    lastSpeedSampleTs = nowTs;
    speedHistory.push(Math.round(totalBpm));
    if (speedHistory.length > 30) speedHistory.shift();
  }
  renderSpeedSparkline();
  if (onlineBots.length === 0) {
    el('kpiEta').textContent = `${state.members.length} bot offline`;
  } else if (totalBpm > 0 && remaining > 0) {
    el('kpiEta').textContent = `${onlineBots.length} bot online • ETA ${formatDurationMinutes(remaining / totalBpm)}`;
  } else {
    el('kpiEta').textContent = `${onlineBots.length} bot online • ${fmt(Math.round(totalBpm * 60))} b/giờ`;
  }

  if (lastDoneCount >= 0 && (s.doneRegions || 0) > lastDoneCount) {
    playBeep('done');
  }
  lastDoneCount = s.doneRegions || 0;

  el('kpiRegions').textContent = `${s.doneRegions || 0} / ${s.totalRegions || 16}`;
  el('kpiRegionsSub').textContent = `${s.activeRegions || 0} khu đang build / chờ duyệt`;

  el('kpiObs').textContent = fmt(s.totalObs);
  el('kpiObsShulkers').textContent = `~${fmt(s.obsShulkersTotal)} Shulker (1.728/box)`;

  el('kpiCry').textContent = fmt(s.totalCry);
  el('kpiCryShulkers').textContent = `~${fmt(s.cryShulkersTotal)} Shulker (1.728/box)`;
}

function renderAlerts() {
  const strip = el('alertStrip');
  if (!strip) return;
  const alerts = [];
  for (const m of state.members) {
    const t = getTele(m);
    const ts = m.last_seen ? Date.parse(m.last_seen) : NaN;
    const staleSec = Number.isNaN(ts) ? 9999 : Math.floor((Date.now() - ts) / 1000);
    const safeName = esc(m.name);
    if (m.status !== 'offline' && staleSec >= 25 && staleSec < 600) {
      alerts.push(`⚠️ <strong>${safeName}</strong> mất tín hiệu ${staleSec}s (${esc(m.current_region || '?')})`);
    }
    if (!isBotOnline(m)) continue;
    if (t.hp !== undefined && Number(t.hp) > 0 && Number(t.hp) <= 10) {
      alerts.push(`❤️ <strong>${safeName}</strong> máu thấp (${t.hp}/20)`);
    }
    if (t.totems !== undefined && Number(t.totems) === 0) {
      alerts.push(`🛡️ <strong>${safeName}</strong> hết Totem`);
    }
    if (t.echests !== undefined && Number(t.echests) === 0) {
      alerts.push(`🟪 <strong>${safeName}</strong> hết EChest`);
    }
    if (t.elytra !== undefined && t.elytra >= 0 && t.elytra <= 20) {
      alerts.push(`🪽 <strong>${safeName}</strong> Elytra thấp (${t.elytra}%)`);
    }
    if (t.shulkers !== undefined && t.shulkers <= 1) {
      alerts.push(`📦 <strong>${safeName}</strong> sắp hết Shulker (${t.shulkers})`);
    }
    if (t.fireworks !== undefined && t.fireworks < 16) {
      alerts.push(`🎆 <strong>${safeName}</strong> thiếu pháo (${t.fireworks})`);
    }
  }
  if (alerts.length === 0) {
    strip.classList.add('hidden');
    strip.innerHTML = '';
    lastAlertSig = '';
  } else {
    strip.classList.remove('hidden');
    strip.innerHTML = alerts.slice(0, 6).join(' <span>•</span> ');
    const sig = alerts.join('|');
    if (sig !== lastAlertSig) {
      lastAlertSig = sig;
      playBeep('warn');
    }
  }
}

function renderSpeedSparkline() {
  const canvas = el('speedSparkline');
  if (!canvas || speedHistory.length < 2) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  const maxVal = Math.max(10, ...speedHistory);
  ctx.beginPath();
  for (let i = 0; i < speedHistory.length; i++) {
    const x = (i / (speedHistory.length - 1)) * (w - 4) + 2;
    const y = h - 3 - (speedHistory[i] / maxVal) * (h - 6);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 1.8;
  ctx.stroke();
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
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.22);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.23);
  } catch {}
}

function renderGrid() {
  const container = el('gridOverlay');
  container.innerHTML = '';

  for (const r of state.regions) {
    const activeBots = state.members
      .filter((m) => m.current_region === r.id && m.status !== 'offline')
      .map((m) => m.name);

    const pct = r.total_blocks > 0 ? Math.round((r.placed_blocks / r.total_blocks) * 100) : 0;
    const cell = document.createElement('div');
    const dimCls = filterStatus && r.status !== filterStatus ? ' dimmed' : '';
    cell.className = `cell status-${r.status}${r.id === selectedId ? ' selected' : ''}${dimCls}`;
    cell.innerHTML = `
      <div class="cell-top">
        <span class="cell-id">${esc(r.id)}</span>
        <span class="cell-pct">${pct}%</span>
      </div>
      <div class="cell-bottom">
        ${activeBots.length > 0 ? `<div class="cell-assignee">${activeBots.map(esc).join(', ')}</div>` : ''}
      </div>
    `;
    cell.addEventListener('click', () => {
      if (mapDragMoved) return;
      selectedId = r.id;
      renderGrid();
      renderInspector();
    });
    container.appendChild(cell);
  }
}

function renderMarkers() {
  const layer = el('markersLayer');
  layer.innerHTML = '';
  for (const m of state.members) {
    if (m.pos_x == null || m.pos_z == null) continue;
    const leftPct = ((m.pos_x + 2816) / 5632) * 100;
    const topPct = ((m.pos_z + 1856) / 3712) * 100;
    if (leftPct < 0 || leftPct > 100 || topPct < 0 || topPct > 100) continue;

    const dot = document.createElement('div');
    const online = isBotOnline(m);
    const stateCls = !online ? ' offline' : (m.status === 'refilling' ? ' refilling' : '');
    dot.className = `bot-marker${stateCls}${m.name === focusedBotName ? ' pulse-focus' : ''}`;
    dot.style.left = `${leftPct}%`;
    dot.style.top = `${topPct}%`;
    const posStr = `X:${m.pos_x} Y:${m.pos_y ?? 319} Z:${m.pos_z}`;
    dot.title = `${m.name} | ${posStr} | Khu: ${m.current_region || '-'} | Tổng build: ${fmt(m.total_built)} block | Lần cuối: ${formatLastSeen(m.last_seen)}`;
    dot.innerHTML = `<span>${esc(m.name)} • ${fmt(m.total_built)}b</span>`;
    dot.addEventListener('click', (ev) => {
      ev.stopPropagation();
      focusedBotName = m.name;
      if (m.current_region) selectedId = m.current_region;
      renderGrid();
      renderMarkers();
      renderInspector();
    });
    layer.appendChild(dot);
  }
}

function renderInspector() {
  const r = state.regions.find((x) => x.id === selectedId);
  if (!r) {
    el('inspTitle').textContent = 'Chọn 1 khu vực';
    el('inspBody').classList.add('hidden');
    el('copyCoordBtn')?.classList.add('hidden');
    return;
  }

  el('inspBody').classList.remove('hidden');
  el('copyCoordBtn')?.classList.remove('hidden');
  el('inspTitle').textContent = `Khu vực ${r.id} (${r.width}×${r.height})`;

  const badge = el('inspStatusBadge');
  badge.textContent = STATUS_LABEL[r.status] || r.status;
  badge.className = `status-pill ${r.status}`;

  el('inspCoords').innerHTML = `
    <div><strong>Tọa độ góc (Y=${r.y}):</strong> X [${r.min_x} → ${r.max_x}] | Z [${r.min_z} → ${r.max_z}]</div>
    <div><strong>Tâm khu:</strong> X: ${r.center_x}, Y: ${r.y}, Z: ${r.center_z}</div>
  `;

  const obsBoxes = Math.ceil(r.obsidian / 1728);
  const cryBoxes = Math.ceil(r.crying_obsidian / 1728);
  el('inspMats').innerHTML = `
    <div class="mat-cell"><span class="obs-text">Obsidian</span><strong>${fmt(r.obsidian)}</strong><span class="item-sub">${fmt(obsBoxes)} box</span></div>
    <div class="mat-cell"><span class="cry-text">Crying Obs</span><strong>${fmt(r.crying_obsidian)}</strong><span class="item-sub">${fmt(cryBoxes)} box</span></div>
    <div class="mat-cell"><span>Tổng khu</span><strong>${fmt(r.total_blocks)}</strong><span class="item-sub">${fmt(obsBoxes + cryBoxes)} box</span></div>
  `;

  const warn = el('inspNoteBanner');
  if (r.note) {
    warn.textContent = r.note;
    warn.classList.remove('hidden');
  } else {
    warn.classList.add('hidden');
  }

  const pct = r.total_blocks > 0 ? ((r.placed_blocks / r.total_blocks) * 100).toFixed(1) : '0.0';
  const regionOnlineBots = state.members.filter((m) => m.current_region === r.id && isBotOnline(m));
  const regionBpm = regionOnlineBots.reduce((acc, m) => acc + getTele(m).bpm, 0);
  const regionRemaining = Math.max(0, r.total_blocks - r.placed_blocks);
  const regionEta = regionBpm > 0 && regionRemaining > 0 ? ` • ETA ${formatDurationMinutes(regionRemaining / regionBpm)}` : '';
  const activeBots = regionOnlineBots.map((m) => esc(m.name));
  el('inspProgressBox').innerHTML = `
    ${activeBots.length > 0 ? `<div><strong>Bot đang ở khu:</strong> ${activeBots.join(', ')} (${fmt(Math.round(regionBpm))} b/phút${regionEta})</div>` : ''}
    <div><strong>Tiến độ:</strong> ${fmt(r.placed_blocks)} / ${fmt(r.total_blocks)} (${pct}%)</div>
    <div class="progress-track"><div class="progress-fill" style="width:${Math.min(100, Number(pct))}%"></div></div>
  `;

  const statusSel = el('inspStatusSelect');
  const noteInp = el('inspNoteInput');
  if (statusSel && document.activeElement !== statusSel) statusSel.value = r.status || 'todo';
  if (noteInp && document.activeElement !== noteInp) noteInp.value = r.note || '';
}

function renderMembers() {
  el('cntMembers').textContent = state.members.length;
  const list = el('membersList');
  list.innerHTML = '';

  const sorted = [...state.members]
    .filter((m) => {
      if (onlineOnlyFilter && !isBotOnline(m)) return false;
      if (!botSearchQuery) return true;
      const q = botSearchQuery.toLowerCase();
      return (m.name || '').toLowerCase().includes(q) || (m.current_region || '').toLowerCase().includes(q);
    })
    .sort((a, b) => {
      const oa = isBotOnline(a) ? 1 : 0;
      const ob = isBotOnline(b) ? 1 : 0;
      if (ob !== oa) return ob - oa;
      return (b.total_built || 0) - (a.total_built || 0);
    });

  if (sorted.length === 0) {
    list.innerHTML = `<div class="empty-state">${onlineOnlyFilter ? 'Chưa có bot nào đang online.' : 'Chưa có bot nào gửi dữ liệu lên hệ thống.'}</div>`;
    return;
  }

  sorted.forEach((m, idx) => {
    const t = getTele(m);
    const online = isBotOnline(m);
    const posText = m.pos_x != null ? `X:${m.pos_x} Y:${m.pos_y ?? 319} Z:${m.pos_z}` : 'Chưa có tọa độ';
    const item = document.createElement('div');
    item.className = `bot-card${m.name === focusedBotName ? ' focused' : ''}`;

    const chips = [];
    chips.push(`<span class="stat-chip">🏆 Tổng build: ${fmt(m.total_built)}</span>`);
    if (t.bpm > 0) chips.push(`<span class="stat-chip">⚡ ${fmt(t.bpm)} b/phút</span>`);
    if (t.session_placed !== undefined) chips.push(`<span class="stat-chip">🧱 Phiên: ${fmt(t.session_placed)}</span>`);
    if (t.hp !== undefined) {
      const hpCls = Number(t.hp) <= 10 ? ' bad' : (Number(t.hp) <= 14 ? ' warn' : '');
      chips.push(`<span class="stat-chip${hpCls}">❤️ ${t.hp}/20</span>`);
    }
    if (t.totems !== undefined) {
      const totCls = Number(t.totems) === 0 ? ' bad' : (Number(t.totems) === 1 ? ' warn' : '');
      chips.push(`<span class="stat-chip${totCls}">🛡️ Totem: ${t.totems}</span>`);
    }
    if (t.echests !== undefined) {
      const ecCls = Number(t.echests) === 0 ? ' bad' : (Number(t.echests) <= 1 ? ' warn' : '');
      chips.push(`<span class="stat-chip${ecCls}">🟪 EChest: ${t.echests}</span>`);
    }
    if (t.obs !== undefined) chips.push(`<span class="stat-chip obs-text">Obs: ${fmt(t.obs)}</span>`);
    if (t.cry !== undefined) chips.push(`<span class="stat-chip cry-text">Cry: ${fmt(t.cry)}</span>`);
    if (t.shulkers !== undefined) chips.push(`<span class="stat-chip${t.shulkers <= 1 ? ' warn' : ''}">📦 Shulker: ${t.shulkers}</span>`);
    if (t.fireworks !== undefined) chips.push(`<span class="stat-chip${t.fireworks < 32 ? ' warn' : ''}">🎆 FW: ${t.fireworks}</span>`);
    if (t.egaps !== undefined) chips.push(`<span class="stat-chip${t.egaps < 4 ? ' warn' : ''}">🍎 Egap: ${t.egaps}</span>`);
    if (t.elytra !== undefined && t.elytra >= 0) {
      const cls = t.elytra <= 20 ? ' bad' : (t.elytra <= 50 ? ' warn' : '');
      chips.push(`<span class="stat-chip${cls}">🪽 Elytra: ${t.elytra}%</span>`);
    }
    if (t.ping !== undefined && Number(t.ping) >= 0) {
      const pCls = Number(t.ping) >= 250 ? ' warn' : '';
      chips.push(`<span class="stat-chip${pCls}">📶 ${t.ping}ms</span>`);
    }
    if (online && m.status === 'building' && t.bpm === 0) {
      chips.push(`<span class="stat-chip warn">⏸ Đang đứng yên</span>`);
    }

    const rankCls = idx === 0 ? ' top1' : (idx === 1 ? ' top2' : (idx === 2 ? ' top3' : ''));
    const pillCls = !online ? 'todo' : (m.status === 'building' ? 'in_progress' : (m.status === 'refilling' ? 'review' : 'todo'));
    const statusLabel = !online ? 'offline' : (t.state_text || m.status);

    item.innerHTML = `
      <div class="bot-head">
        <div>
          <span class="rank-badge${rankCls}">#${idx + 1}</span>
          <strong>${esc(m.name)}</strong>
          <span class="status-pill ${pillCls}">${esc(statusLabel)}</span>
        </div>
        <button class="btn-danger" data-del-member="${Number(m.id)}">Xóa</button>
      </div>
      <div class="item-sub">📍 Lần cuối: ${m.current_region ? `<strong>${esc(m.current_region)}</strong>` : 'Ngoài vùng'} (${esc(posText)}) • ${esc(formatLastSeen(m.last_seen))}</div>
      ${t.target ? `<div class="item-sub">🎯 Mục tiêu hiện tại: ${esc(t.target)}</div>` : ''}
      <div class="bot-stats">${chips.join('')}</div>
    `;
    item.addEventListener('click', (ev) => {
      if (ev.target.closest('button')) return;
      focusedBotName = m.name;
      if (m.current_region) selectedId = m.current_region;
      renderGrid();
      renderMarkers();
      renderInspector();
      if (focusMapOnPos && mapZoom > 1 && m.pos_x != null && m.pos_z != null) {
        focusMapOnPos(m.pos_x, m.pos_z, mapZoom);
      }
    });
    item.addEventListener('dblclick', () => {
      if (focusMapOnPos && m.pos_x != null && m.pos_z != null) {
        focusMapOnPos(m.pos_x, m.pos_z, 2.8);
      }
    });
    list.appendChild(item);
  });
}

function renderLogs() {
  const list = el('logsList');
  list.innerHTML = '';
  if (!state.logs || state.logs.length === 0) {
    list.innerHTML = '<div class="empty-state">Chưa có nhật ký hoạt động nào.</div>';
    return;
  }
  for (const l of state.logs) {
    const t = new Date(l.created_at).toLocaleTimeString('vi-VN', { hour12: false });
    const item = document.createElement('div');
    item.className = 'list-item';
    item.innerHTML = `
      <div>
        <strong>${esc(l.actor)}</strong> ${l.region_id ? `[${esc(l.region_id)}]` : ''} <span class="item-sub">${esc(l.detail)}</span>
      </div>
      <span class="item-sub">${esc(t)}</span>
    `;
    list.appendChild(item);
  }
}

document.addEventListener('click', async (e) => {
  const delM = e.target.getAttribute('data-del-member');
  if (delM) {
    await api(`/api/members/${delM}`, { method: 'DELETE' });
    await loadState();
  }
});

document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-pane').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    activeTab = btn.dataset.tab || 'team';
    el(`tab-${activeTab}`).classList.add('active');
    if (activeTab === 'team') renderMembers();
    else if (activeTab === 'regions') renderRegionsBreakdown();
    else if (activeTab === 'logs') renderLogs();
  });
});

document.querySelectorAll('#legendFilter .filter-pill').forEach((pill) => {
  pill.addEventListener('click', () => {
    const st = pill.dataset.filter || '';
    filterStatus = filterStatus === st ? '' : st;
    document.querySelectorAll('#legendFilter .filter-pill').forEach((p) => {
      p.classList.toggle('active', p.dataset.filter === filterStatus);
    });
    renderGrid();
  });
});

let hadSseDisconnect = false;
function connectSSE() {
  const es = new EventSource('/api/events');
  es.onopen = () => {
    el('liveBadge').classList.add('ok');
    el('liveText').textContent = 'Live Sync';
    if (hadSseDisconnect) {
      hadSseDisconnect = false;
      loadState(true).catch(() => {});
    }
  };
  es.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'patch') {
      applyLivePatch(msg);
      return;
    }
    if (msg.type === 'sync') {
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
        builtCells.push(...msg.cells);
      }
      scheduleReload(350, msg.reason === 'region');
    }
  };
  es.onerror = () => {
    hadSseDisconnect = true;
    el('liveBadge').classList.remove('ok');
    el('liveText').textContent = 'Mất kết nối, đang thử lại...';
  };
}

let focusMapOnPos = null;
function setupMapInteractions() {
  const stage = el('mapStage');
  const viewport = el('mapViewport');
  const hud = el('mapHud');
  const zoomLabel = el('zoomLabel');
  if (!stage || !viewport) return;

  function clampPan() {
    const sw = stage.clientWidth;
    const sh = stage.clientHeight;
    const minX = sw - sw * mapZoom;
    const minY = sh - sh * mapZoom;
    mapPanX = Math.min(0, Math.max(minX, mapPanX));
    mapPanY = Math.min(0, Math.max(minY, mapPanY));
  }

  let rafPending = false;
  function applyTransform() {
    clampPan();
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      viewport.style.transform = `translate3d(${mapPanX}px, ${mapPanY}px, 0) scale(${mapZoom})`;
      if (zoomLabel) zoomLabel.textContent = `${mapZoom.toFixed(1)}×`;
    });
  }

  function zoomAt(nextZoom, clientX, clientY) {
    const rect = stage.getBoundingClientRect();
    const ox = clientX - rect.left;
    const oy = clientY - rect.top;
    const clamped = Math.max(1, Math.min(6, nextZoom));
    const ratio = clamped / mapZoom;
    mapPanX = ox - (ox - mapPanX) * ratio;
    mapPanY = oy - (oy - mapPanY) * ratio;
    mapZoom = clamped;
    applyTransform();
  }

  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.2 : 1 / 1.2;
    zoomAt(mapZoom * factor, e.clientX, e.clientY);
  }, { passive: false });

  let dragging = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let panStartX = 0;
  let panStartY = 0;

  stage.addEventListener('mousedown', (e) => {
    mapDragMoved = false;
    if (mapZoom <= 1) return;
    dragging = true;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    panStartX = mapPanX;
    panStartY = mapPanY;
    stage.classList.add('dragging');
  });

  window.addEventListener('mousemove', (e) => {
    if (dragging) {
      const dx = e.clientX - dragStartX;
      const dy = e.clientY - dragStartY;
      if (Math.hypot(dx, dy) > 5) mapDragMoved = true;
      mapPanX = panStartX + dx;
      mapPanY = panStartY + dy;
      applyTransform();
    }
    const rect = stage.getBoundingClientRect();
    if (e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom) {
      const u = (e.clientX - rect.left - mapPanX) / (rect.width * mapZoom);
      const v = (e.clientY - rect.top - mapPanY) / (rect.height * mapZoom);
      if (u >= 0 && u <= 1 && v >= 0 && v <= 1 && hud) {
        const wx = Math.round(-2816 + u * 5631);
        const wz = Math.round(-1856 + v * 3711);
        const col = Math.min(4, Math.max(1, Math.floor(u * 4) + 1));
        const row = Math.min(4, Math.max(1, Math.floor(v * 4) + 1));
        hud.textContent = `X: ${wx} | Y: 319 | Z: ${wz} • Khu: R${row}C${col}`;
      }
    }
  });

  window.addEventListener('mouseup', () => {
    if (dragging) {
      dragging = false;
      stage.classList.remove('dragging');
    }
  });

  el('zoomInBtn')?.addEventListener('click', () => {
    const r = stage.getBoundingClientRect();
    zoomAt(mapZoom * 1.4, r.left + r.width / 2, r.top + r.height / 2);
  });
  el('zoomOutBtn')?.addEventListener('click', () => {
    const r = stage.getBoundingClientRect();
    zoomAt(mapZoom / 1.4, r.left + r.width / 2, r.top + r.height / 2);
  });
  el('zoomResetBtn')?.addEventListener('click', () => {
    mapZoom = 1;
    mapPanX = 0;
    mapPanY = 0;
    applyTransform();
  });

  focusMapOnPos = (wx, wz, targetZoom = 2.6) => {
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const u = Math.min(1, Math.max(0, (wx + 2816) / 5632));
    const v = Math.min(1, Math.max(0, (wz + 1856) / 3712));
    mapZoom = Math.max(mapZoom, targetZoom);
    mapPanX = rect.width * 0.5 - u * rect.width * mapZoom;
    mapPanY = rect.height * 0.5 - v * rect.height * mapZoom;
    applyTransform();
  };
}

el('mapBgImg')?.addEventListener('load', () => {
  brightImgCanvas = null;
  builtCanvasDirty = true;
  renderBuiltCanvas();
});

el('soundToggleBtn')?.addEventListener('click', () => {
  soundEnabled = !soundEnabled;
  const btn = el('soundToggleBtn');
  btn.textContent = soundEnabled ? 'Âm báo: Bật' : 'Âm báo: Tắt';
  btn.classList.toggle('active', soundEnabled);
  if (soundEnabled) playBeep('done');
});

el('copyCoordBtn')?.addEventListener('click', async () => {
  const r = state.regions.find((x) => x.id === selectedId);
  if (!r) return;
  const text = `${r.center_x} ${r.y} ${r.center_z}`;
  try {
    await navigator.clipboard.writeText(text);
    const btn = el('copyCoordBtn');
    btn.textContent = 'Đã copy';
    showToast(`Đã copy tọa độ tâm ${r.id}: ${text}`);
    setTimeout(() => { btn.textContent = 'Copy tọa độ'; }, 1200);
  } catch {}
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

  let gridHidden = false;
  el('gridToggleBtn')?.addEventListener('click', () => {
    gridHidden = !gridHidden;
    el('gridOverlay')?.classList.toggle('hidden-grid', gridHidden);
    el('gridToggleBtn')?.classList.toggle('active', !gridHidden);
  });

  let labelsHidden = false;
  el('labelsToggleBtn')?.addEventListener('click', () => {
    labelsHidden = !labelsHidden;
    el('markersLayer')?.classList.toggle('hide-labels', labelsHidden);
    el('labelsToggleBtn')?.classList.toggle('active', !labelsHidden);
  });

  let trailHidden = false;
  el('trailToggleBtn')?.addEventListener('click', () => {
    trailHidden = !trailHidden;
    el('trailCanvas')?.classList.toggle('hidden-layer', trailHidden);
    el('trailToggleBtn')?.classList.toggle('active', !trailHidden);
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
    }
  });
})();

el('botSearchInput')?.addEventListener('input', (e) => {
  botSearchQuery = (e.target.value || '').trim();
  renderMembers();
});

el('onlineOnlyBtn')?.addEventListener('click', () => {
  onlineOnlyFilter = !onlineOnlyFilter;
  el('onlineOnlyBtn')?.classList.toggle('active', onlineOnlyFilter);
  renderMembers();
});

el('regionQuickForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!selectedId) return;
  const status = el('inspStatusSelect')?.value || 'todo';
  const note = (el('inspNoteInput')?.value || '').trim();
  try {
    await api(`/api/regions/${encodeURIComponent(selectedId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status, note, actor: 'Manager' }),
    });
    showToast(`Đã cập nhật ${selectedId} → ${STATUS_LABEL[status] || status}`);
    await loadState(true);
  } catch (err) {
    showToast(`Lỗi lưu ${selectedId}: ${err.message}`);
  }
});

setupMapInteractions();
hydrateFromCache();
loadState();
connectSSE();
setInterval(() => {
  renderSummary();
  renderAlerts();
  renderMembers();
}, 5000);
