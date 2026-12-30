const POLL_MS = 15000;
let pollTimer = null;
let lastUpdatedAt = 0;

function fmtNum(n) {
  return Number(n || 0).toLocaleString('vi-VN');
}

function regionColor(pct) {
  if (pct >= 99.9) return { bg: 'rgba(16, 185, 129, 0.16)', bd: 'rgba(52, 211, 153, 0.45)', tx: '#6ee7b7' };
  if (pct >= 60)   return { bg: 'rgba(34, 211, 238, 0.13)', bd: 'rgba(34, 211, 238, 0.40)', tx: '#67e8f9' };
  if (pct >= 20)   return { bg: 'rgba(168, 85, 247, 0.14)', bd: 'rgba(192, 132, 252, 0.35)', tx: '#d8b4fe' };
  if (pct > 0)     return { bg: 'rgba(168, 85, 247, 0.08)', bd: 'rgba(168, 85, 247, 0.22)', tx: '#c4b5fd' };
  return { bg: 'rgba(255, 255, 255, 0.02)', bd: 'rgba(255, 255, 255, 0.07)', tx: '#6e7681' };
}

function drawGrid(gw, gh, b64) {
  const canvas = document.getElementById('scanCanvas');
  if (!canvas || !gw || !gh || !b64) return;
  if (canvas.width !== gw || canvas.height !== gh) {
    canvas.width = gw;
    canvas.height = gh;
  }
  const ctx = canvas.getContext('2d');
  const bin = atob(b64);
  const img = ctx.createImageData(gw, gh);
  const out = img.data;
  const n = Math.min(gw * gh, bin.length);
  for (let i = 0; i < n; i++) {
    const v = bin.charCodeAt(i);
    const o = i * 4;
    if (v === 2) {
      out[o] = 34; out[o + 1] = 211; out[o + 2] = 238; out[o + 3] = 255; // #22d3ee scanned
    } else if (v === 3) {
      out[o] = 52; out[o + 1] = 211; out[o + 2] = 153; out[o + 3] = 255; // #34d399 100% cell
    } else if (v === 1) {
      out[o] = 91; out[o + 1] = 33; out[o + 2] = 182; out[o + 3] = 255;  // #5b21b6 unscanned logo
    } else {
      out[o] = 15; out[o + 1] = 20; out[o + 2] = 32; out[o + 3] = 255;   // #0f1420 bg
    }
  }
  ctx.putImageData(img, 0, 0);
}

function updateStatusPill() {
  const pill = document.getElementById('statusPill');
  const txt = document.getElementById('statusText');
  if (!lastUpdatedAt) {
    pill.className = 'pill';
    txt.textContent = 'Đợi đồng bộ...';
    return;
  }
  const ageSec = Math.max(0, Math.round((Date.now() - lastUpdatedAt) / 1000));
  if (ageSec <= 65) {
    pill.className = 'pill live';
    txt.textContent = `Live • ${ageSec}s trước`;
  } else {
    pill.className = 'pill stale';
    const mins = Math.round(ageSec / 60);
    txt.textContent = ageSec < 120 ? `Cập nhật ${ageSec}s trước` : `Cập nhật ${mins}p trước`;
  }
}

function render(data) {
  if (!data) {
    updateStatusPill();
    return;
  }
  lastUpdatedAt = data.updated_at || Date.now();
  const pct = Number(data.percent || 0);
  document.getElementById('kpiPct').textContent = `${pct.toFixed(1)}%`;
  document.getElementById('kpiLogoChunks').textContent =
    `${fmtNum(data.logo_scanned_chunks)} / ${fmtNum(data.logo_total_chunks)} chunk`;
  document.getElementById('barFill').style.width = `${Math.min(100, Math.max(0, pct))}%`;

  const rate = Number(data.rate_chunks_per_min || 0);
  document.getElementById('kpiRate').textContent = rate > 0 ? `${rate.toFixed(0)} c/p` : '-- c/p';
  const miss = Number(data.logo_missing_chunks || 0);
  if (data.eta_minutes !== null && data.eta_minutes !== undefined && rate > 0) {
    const eta = Number(data.eta_minutes);
    const etaStr = eta >= 60 ? `${(eta / 60).toFixed(1)}g` : `${Math.round(eta)}p`;
    document.getElementById('kpiEta').textContent = `Còn ${fmtNum(miss)} chunk • ETA ~${etaStr}`;
  } else {
    document.getElementById('kpiEta').textContent = `Còn thiếu: ${fmtNum(miss)} chunk`;
  }

  document.getElementById('kpiDb').textContent = `${Number(data.db_size_mb || 0).toFixed(2)} MB`;
  document.getElementById('kpiTotalChunks').textContent = `Tổng đã lưu: ${fmtNum(data.total_chunks)} chunk`;
  document.getElementById('updatedSub').textContent = new Date(lastUpdatedAt).toLocaleTimeString('vi-VN');

  if (data.grid_b64 && data.grid_w && data.grid_h) {
    drawGrid(data.grid_w, data.grid_h, data.grid_b64);
  }

  const grid = document.getElementById('regionsGrid');
  const regs = Array.isArray(data.regions) ? data.regions : [];
  grid.innerHTML = regs.map((r) => {
    const c = regionColor(Number(r.percent || 0));
    return `<div class="reg" style="background:${c.bg};border-color:${c.bd}">
      <div class="reg-id">${r.id}</div>
      <div class="reg-pct" style="color:${c.tx}">${Number(r.percent || 0).toFixed(1)}%</div>
      <div class="reg-cnt">${fmtNum(r.scanned)}/${fmtNum(r.total)}</div>
    </div>`;
  }).join('');

  updateStatusPill();
}

async function fetchState() {
  if (document.hidden) return;
  try {
    const resp = await fetch('/api/logorender', { cache: 'no-store' });
    if (!resp.ok) return;
    const json = await resp.json();
    if (json && json.ok) render(json.data);
  } catch {}
}

function startPolling() {
  stopPolling();
  fetchState();
  pollTimer = setInterval(fetchState, POLL_MS);
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopPolling();
  else startPolling();
});
setInterval(updateStatusPill, 5000);
startPolling();
