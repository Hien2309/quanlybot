const STATUS_LABEL = {
  todo: 'Chưa làm',
  in_progress: 'Đang build',
  review: 'Chờ duyệt',
  done: 'Hoàn thành',
};

const ITEM_LABEL = {
  obsidian_shulker: 'Shulker Obsidian',
  crying_shulker: 'Shulker Crying Obs',
  fireworks: 'Firework Rockets',
  egaps: 'Egap',
  other: 'Khác',
};

let state = { regions: [], members: [], supplies: [], logs: [], summary: {} };
let builtCells = [];
let selectedId = 'R1C1';

const el = (id) => document.getElementById(id);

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

async function loadState() {
  const [st, bc] = await Promise.all([api('/api/state'), api('/api/built-cells')]);
  state = st;
  builtCells = bc.cells || [];
  renderAll();
}

function renderAll() {
  renderSummary();
  renderGrid();
  renderBuiltCanvas();
  renderMarkers();
  renderInspector();
  renderMembers();
  renderSupplies();
  renderLogs();
}

function renderBuiltCanvas() {
  const canvas = el('builtCanvas');
  const img = el('mapBgImg');
  if (!canvas || !img || !img.complete || img.naturalWidth === 0) return;

  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  // Build mask of built pixels (from bot cells + completed regions)
  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = w;
  maskCanvas.height = h;
  const mctx = maskCanvas.getContext('2d');
  mctx.fillStyle = '#ffffff';

  for (const r of state.regions) {
    if (r.status === 'done') {
      const x0 = Math.floor(((r.min_x + 2816) / 5632) * w);
      const z0 = Math.floor(((r.min_z + 1856) / 3712) * h);
      const rw = Math.ceil((r.width / 5632) * w);
      const rh = Math.ceil((r.height / 3712) * h);
      mctx.fillRect(x0, z0, rw, rh);
    }
  }
  for (const [px, pz] of builtCells) {
    mctx.fillRect(px, pz, 1, 1);
  }

  ctx.save();
  ctx.drawImage(maskCanvas, 0, 0);
  ctx.globalCompositeOperation = 'source-in';
  ctx.filter = 'brightness(2.1) saturate(1.6) drop-shadow(0 0 2px #c084fc)';
  ctx.drawImage(img, 0, 0, w, h);
  ctx.restore();
}

function renderSummary() {
  const s = state.summary || {};
  el('kpiProgress').textContent = `${fmt(s.placedBlocks)} / ${fmt(s.totalBlocks)}`;
  el('kpiBar').style.width = `${s.percent || 0}%`;
  el('kpiPercent').textContent = `${s.percent || 0}% hoàn thành`;

  el('kpiRegions').textContent = `${s.doneRegions || 0} / ${s.totalRegions || 16}`;
  el('kpiRegionsSub').textContent = `${s.activeRegions || 0} khu đang build / chờ duyệt`;

  el('kpiObs').textContent = fmt(s.totalObs);
  el('kpiObsShulkers').textContent = `~${fmt(s.obsShulkersTotal)} Shulker (1.728/box)`;

  el('kpiCry').textContent = fmt(s.totalCry);
  el('kpiCryShulkers').textContent = `~${fmt(s.cryShulkersTotal)} Shulker (1.728/box)`;
}

function renderGrid() {
  const container = el('gridOverlay');
  container.innerHTML = '';

  const sRegion = el('sRegion');
  const prevSupplyRegion = sRegion.value;
  sRegion.innerHTML = '';

  for (const r of state.regions) {
    const opt = document.createElement('option');
    opt.value = r.id;
    opt.textContent = r.id;
    sRegion.appendChild(opt);

    const activeBots = state.members
      .filter((m) => m.current_region === r.id && m.status !== 'offline')
      .map((m) => m.name);

    const pct = r.total_blocks > 0 ? Math.round((r.placed_blocks / r.total_blocks) * 100) : 0;
    const cell = document.createElement('div');
    cell.className = `cell status-${r.status}${r.id === selectedId ? ' selected' : ''}`;
    cell.innerHTML = `
      <div class="cell-top">
        <span class="cell-id">${r.id}</span>
        <span class="cell-pct">${pct}%</span>
      </div>
      <div class="cell-bottom">
        ${activeBots.length > 0 ? `<div class="cell-assignee">${activeBots.join(', ')}</div>` : ''}
      </div>
    `;
    cell.addEventListener('click', () => {
      selectedId = r.id;
      renderGrid();
      renderInspector();
    });
    container.appendChild(cell);
  }
  if (prevSupplyRegion) sRegion.value = prevSupplyRegion;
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
    dot.className = `bot-marker${m.status === 'offline' ? ' offline' : ''}`;
    dot.style.left = `${leftPct}%`;
    dot.style.top = `${topPct}%`;
    const posStr = `X:${m.pos_x} Y:${m.pos_y ?? 319} Z:${m.pos_z}`;
    dot.title = `${m.name} | ${posStr} | Khu: ${m.current_region || '-'} | Tổng build: ${fmt(m.total_built)} block | Lần cuối: ${formatLastSeen(m.last_seen)}`;
    dot.innerHTML = `<span>${m.name} • ${fmt(m.total_built)}b</span>`;
    layer.appendChild(dot);
  }
}

function renderInspector() {
  const r = state.regions.find((x) => x.id === selectedId);
  if (!r) {
    el('inspTitle').textContent = 'Chọn 1 khu vực';
    el('inspBody').classList.add('hidden');
    return;
  }

  el('inspBody').classList.remove('hidden');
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
    <div><span class="obs-text">Obsidian:</span> <strong>${fmt(r.obsidian)}</strong> (${obsBoxes} box)</div>
    <div><span class="cry-text">Crying:</span> <strong>${fmt(r.crying_obsidian)}</strong> (${cryBoxes} box)</div>
    <div>Tổng: <strong>${fmt(r.total_blocks)}</strong></div>
  `;

  const warn = el('inspNoteBanner');
  if (r.note) {
    warn.textContent = r.note;
    warn.classList.remove('hidden');
  } else {
    warn.classList.add('hidden');
  }

  const pct = r.total_blocks > 0 ? ((r.placed_blocks / r.total_blocks) * 100).toFixed(1) : '0.0';
  const activeBots = state.members
    .filter((m) => m.current_region === r.id && m.status !== 'offline')
    .map((m) => m.name);
  el('inspProgressBox').innerHTML = `
    ${activeBots.length > 0 ? `<div><strong>Bot đang ở khu:</strong> ${activeBots.join(', ')}</div>` : ''}
    <div><strong>Tiến độ:</strong> ${fmt(r.placed_blocks)} / ${fmt(r.total_blocks)} (${pct}%)</div>
    <div class="progress-track"><div class="progress-fill" style="width:${Math.min(100, Number(pct))}%"></div></div>
  `;
}

function renderMembers() {
  el('cntMembers').textContent = state.members.length;
  const list = el('membersList');
  list.innerHTML = '';

  for (const m of state.members) {

    const t = m.telemetry || {};
    const posText = m.pos_x != null ? `X:${m.pos_x} Y:${m.pos_y ?? 319} Z:${m.pos_z}` : 'Chưa có tọa độ';
    const item = document.createElement('div');
    item.className = 'bot-card';

    const chips = [];
    chips.push(`<span class="stat-chip">🏆 Tổng build: ${fmt(m.total_built)}</span>`);
    if (t.bpm !== undefined) chips.push(`<span class="stat-chip">⚡ ${fmt(t.bpm)} b/phút</span>`);
    if (t.session_placed !== undefined) chips.push(`<span class="stat-chip">🧱 Phiên: ${fmt(t.session_placed)}</span>`);
    if (t.obs !== undefined) chips.push(`<span class="stat-chip obs-text">Obs: ${fmt(t.obs)}</span>`);
    if (t.cry !== undefined) chips.push(`<span class="stat-chip cry-text">Cry: ${fmt(t.cry)}</span>`);
    if (t.shulkers !== undefined) chips.push(`<span class="stat-chip${t.shulkers <= 1 ? ' warn' : ''}">📦 Shulker: ${t.shulkers}</span>`);
    if (t.fireworks !== undefined) chips.push(`<span class="stat-chip${t.fireworks < 32 ? ' warn' : ''}">🎆 FW: ${t.fireworks}</span>`);
    if (t.egaps !== undefined) chips.push(`<span class="stat-chip${t.egaps < 4 ? ' warn' : ''}">🍎 Egap: ${t.egaps}</span>`);
    if (t.elytra !== undefined && t.elytra >= 0) {
      const cls = t.elytra <= 20 ? ' bad' : (t.elytra <= 50 ? ' warn' : '');
      chips.push(`<span class="stat-chip${cls}">🪽 Elytra: ${t.elytra}%</span>`);
    }

    item.innerHTML = `
      <div class="bot-head">
        <div>
          <strong>${m.name}</strong>
          <span class="status-pill ${m.status === 'building' ? 'in_progress' : (m.status === 'refilling' ? 'review' : 'todo')}">${t.state_text || m.status}</span>
        </div>
        <button class="btn-danger" data-del-member="${m.id}">Xóa</button>
      </div>
      <div class="item-sub">📍 Lần cuối: ${m.current_region ? `<strong>${m.current_region}</strong>` : 'Ngoài vùng'} (${posText}) • ${formatLastSeen(m.last_seen)}</div>
      ${t.target ? `<div class="item-sub">🎯 Mục tiêu hiện tại: ${t.target}</div>` : ''}
      <div class="bot-stats">${chips.join('')}</div>
    `;
    list.appendChild(item);
  }
}

function renderSupplies() {
  const pendingCount = state.supplies.filter((s) => s.status === 'pending').length;
  el('cntSupplies').textContent = pendingCount;
  const list = el('suppliesList');
  list.innerHTML = '';

  for (const s of state.supplies) {
    const item = document.createElement('div');
    item.className = 'list-item';
    item.innerHTML = `
      <div>
        <strong>[${s.region_id}] ${s.quantity}× ${ITEM_LABEL[s.item_type] || s.item_type}</strong>
        <div class="item-sub">Người cần: ${s.requester}${s.note ? ` • ${s.note}` : ''} • ${s.status === 'fulfilled' ? 'Đã giao' : 'Đang chờ'}</div>
      </div>
      <div style="display:flex;gap:4px">
        ${s.status === 'pending' ? `<button class="btn-ok" data-fulfill="${s.id}">Đã giao</button>` : ''}
        <button class="btn-danger" data-del-supply="${s.id}">×</button>
      </div>
    `;
    list.appendChild(item);
  }
}

function renderLogs() {
  const list = el('logsList');
  list.innerHTML = '';
  for (const l of state.logs) {
    const t = new Date(l.created_at).toLocaleTimeString('vi-VN', { hour12: false });
    const item = document.createElement('div');
    item.className = 'list-item';
    item.innerHTML = `
      <div>
        <strong>${l.actor}</strong> ${l.region_id ? `[${l.region_id}]` : ''} <span class="item-sub">${l.detail}</span>
      </div>
      <span class="item-sub">${t}</span>
    `;
    list.appendChild(item);
  }
}

// Form handlers
el('supplyForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  await api('/api/supplies', {
    method: 'POST',
    body: JSON.stringify({
      region_id: el('sRegion').value,
      requester: el('sRequester').value,
      item_type: el('sItem').value,
      quantity: Number(el('sQty').value),
      note: el('sNote').value,
    }),
  });
  el('sNote').value = '';
  await loadState();
});

document.addEventListener('click', async (e) => {
  const delM = e.target.getAttribute('data-del-member');
  if (delM) {
    await api(`/api/members/${delM}`, { method: 'DELETE' });
    await loadState();
  }
  const fulfill = e.target.getAttribute('data-fulfill');
  if (fulfill) {
    await api(`/api/supplies/${fulfill}`, { method: 'PATCH', body: JSON.stringify({ status: 'fulfilled' }) });
    await loadState();
  }
  const delS = e.target.getAttribute('data-del-supply');
  if (delS) {
    await api(`/api/supplies/${delS}`, { method: 'DELETE' });
    await loadState();
  }
});

document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-pane').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    el(`tab-${btn.dataset.tab}`).classList.add('active');
  });
});

function connectSSE() {
  const es = new EventSource('/api/events');
  es.onopen = () => {
    el('liveBadge').classList.add('ok');
    el('liveText').textContent = 'Live Sync';
  };
  es.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'sync') loadState();
  };
  es.onerror = () => {
    el('liveBadge').classList.remove('ok');
    el('liveText').textContent = 'Mất kết nối, đang thử lại...';
  };
}

el('mapBgImg')?.addEventListener('load', () => renderBuiltCanvas());

loadState();
connectSSE();
