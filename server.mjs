import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';
import { createDb } from './db.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3080);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUBLIC_DIR = path.join(__dirname, 'public');
const SEED_PATH = path.join(__dirname, 'data', 'regions_seed.json');

const db = await createDb({ dataDir: DATA_DIR });

function nowIso() {
  return new Date().toISOString();
}

function safeParseTelemetry(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

async function seedRegionsIfEmpty() {
  const row = await db.get('SELECT COUNT(*) AS cnt FROM regions');
  if (Number(row?.cnt || 0) > 0) return;
  if (!fs.existsSync(SEED_PATH)) {
    console.warn('Missing seed file:', SEED_PATH);
    return;
  }
  const seed = JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'));
  const ts = nowIso();
  for (const r of seed) {
    await db.run(`
      INSERT INTO regions (
        id, row, col, width, height, min_x, max_x, min_z, max_z,
        center_x, center_z, y, obsidian, crying_obsidian, other_blocks,
        total_blocks, placed_blocks, status, assignee, note, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'todo', '', ?, ?)
    `, [
      r.id, r.row, r.col, r.width, r.height,
      r.minX, r.maxX, r.minZ, r.maxZ,
      r.centerX, r.centerZ, r.y,
      r.obsidian, r.cryingObsidian, r.otherBlocks,
      r.totalBlocks, r.note || '', ts
    ]);
  }
  await db.run(
    'INSERT INTO activity_logs (actor, action, region_id, detail, created_at) VALUES (?, ?, ?, ?, ?)',
    ['System', 'INIT', '', `Khởi tạo ${seed.length} khu vực Logo Con Mắt (44×29 map)`, nowIso()]
  );
}

await seedRegionsIfEmpty();

// ==================== HOT IN-MEMORY STATE (ZERO-WAIT READS & INSTANT SSE PATCHES) ====================

const regionsList = [];
const regionsMap = new Map();
const membersMap = new Map();
const builtCellMap = new Map();
let suppliesCache = [];
let logsCache = [];
let nextTempMemberId = -1;

async function hydrateMemoryFromDb() {
  const [regionsRows, membersRows, suppliesRows, logsRows, cellRows] = await Promise.all([
    db.all('SELECT * FROM regions ORDER BY row ASC, col ASC'),
    db.all('SELECT * FROM members ORDER BY name ASC'),
    db.all('SELECT * FROM supply_requests ORDER BY status ASC, id DESC LIMIT 100'),
    db.all('SELECT * FROM activity_logs ORDER BY id DESC LIMIT 50'),
    db.all('SELECT cell_key, px, pz FROM built_cells'),
  ]);

  regionsList.length = 0;
  regionsMap.clear();
  for (const r of regionsRows) {
    const item = {
      ...r,
      row: Number(r.row),
      col: Number(r.col),
      width: Number(r.width),
      height: Number(r.height),
      min_x: Number(r.min_x),
      max_x: Number(r.max_x),
      min_z: Number(r.min_z),
      max_z: Number(r.max_z),
      center_x: Number(r.center_x),
      center_z: Number(r.center_z),
      y: Number(r.y),
      obsidian: Number(r.obsidian),
      crying_obsidian: Number(r.crying_obsidian),
      other_blocks: Number(r.other_blocks),
      total_blocks: Number(r.total_blocks),
      placed_blocks: Number(r.placed_blocks || 0),
    };
    regionsList.push(item);
    regionsMap.set(item.id, item);
  }

  membersMap.clear();
  for (const m of membersRows) {
    membersMap.set(m.name, {
      id: Number(m.id),
      name: m.name,
      role: m.role || 'Builder',
      status: m.status || 'offline',
      current_region: m.current_region || '',
      pos_x: m.pos_x != null ? Number(m.pos_x) : null,
      pos_y: m.pos_y != null ? Number(m.pos_y) : null,
      pos_z: m.pos_z != null ? Number(m.pos_z) : null,
      detail: m.detail || '',
      telemetry: safeParseTelemetry(m.telemetry),
      total_built: Number(m.total_built || 0),
      last_seen: m.last_seen || nowIso(),
    });
  }

  suppliesCache = suppliesRows;
  logsCache = logsRows;

  builtCellMap.clear();
  for (const c of cellRows) {
    builtCellMap.set(Number(c.cell_key), [Number(c.px), Number(c.pz)]);
  }
}

await hydrateMemoryFromDb();

function computeSummary() {
  let totalBlocks = 0;
  let placedBlocks = 0;
  let totalObs = 0;
  let totalCry = 0;
  let doneRegions = 0;
  let activeRegions = 0;

  for (const r of regionsList) {
    totalBlocks += r.total_blocks;
    placedBlocks += Math.min(r.placed_blocks, r.total_blocks);
    totalObs += r.obsidian;
    totalCry += r.crying_obsidian;
    if (r.status === 'done') doneRegions++;
    else if (r.status === 'in_progress' || r.status === 'review') activeRegions++;
  }

  return {
    totalBlocks,
    placedBlocks,
    percent: totalBlocks > 0 ? Number(((placedBlocks / totalBlocks) * 100).toFixed(2)) : 0,
    totalObs,
    totalCry,
    obsShulkersTotal: Math.ceil(totalObs / 1728),
    cryShulkersTotal: Math.ceil(totalCry / 1728),
    doneRegions,
    activeRegions,
    totalRegions: regionsList.length,
  };
}

function getMemoryState() {
  const members = Array.from(membersMap.values()).sort((a, b) => a.name.localeCompare(b.name));
  return {
    regions: regionsList,
    members,
    supplies: suppliesCache,
    logs: logsCache,
    summary: computeSummary(),
  };
}

function getFlatBuiltCells() {
  const flat = new Array(builtCellMap.size * 2);
  let i = 0;
  for (const [px, pz] of builtCellMap.values()) {
    flat[i++] = px;
    flat[i++] = pz;
  }
  return flat;
}

async function addLog(actor, action, regionId, detail) {
  const ts = nowIso();
  await db.run(
    'INSERT INTO activity_logs (actor, action, region_id, detail, created_at) VALUES (?, ?, ?, ?, ?)',
    [actor || 'System', action, regionId || '', detail || '', ts]
  );
  logsCache.unshift({
    id: Date.now(),
    actor: actor || 'System',
    action,
    region_id: regionId || '',
    detail: detail || '',
    created_at: ts,
  });
  if (logsCache.length > 50) logsCache.length = 50;
}

function detectRegionFast(x, z) {
  for (const r of regionsList) {
    if (x >= r.min_x && x <= r.max_x && z >= r.min_z && z <= r.max_z) return r.id;
  }
  return '';
}

// ==================== ASYNC BATCHED DB FLUSHER (CUTS SUPABASE QUERIES BY ~90%) ====================

const dirtyMembers = new Set();
const dirtyRegions = new Set();
const dirtyCells = [];
let flushInFlight = false;
let flushTimer = null;

function scheduleDbFlush(delayMs = 1200) {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushDirtyToDb().catch((err) => console.error('DB flush error:', err?.message || err));
  }, delayMs);
}

async function flushDirtyToDb() {
  if (flushInFlight) return;
  if (dirtyMembers.size === 0 && dirtyRegions.size === 0 && dirtyCells.length === 0) return;
  flushInFlight = true;

  const memberNames = Array.from(dirtyMembers);
  dirtyMembers.clear();
  const regionIds = Array.from(dirtyRegions);
  dirtyRegions.clear();
  const cellsBatch = dirtyCells.splice(0, dirtyCells.length);

  try {
    const ops = [];
    for (const name of memberNames) {
      const m = membersMap.get(name);
      if (!m) continue;
      ops.push(
        db.upsertMemberHeartbeat({
          ...m,
          telemetryJson: JSON.stringify(m.telemetry || {}),
        }).then((realId) => {
          if (realId && m.id !== Number(realId)) {
            m.id = Number(realId);
          }
        })
      );
    }
    for (const id of regionIds) {
      const r = regionsMap.get(id);
      if (!r) continue;
      ops.push(db.syncRegionSnapshot(r));
    }
    if (cellsBatch.length > 0) {
      ops.push(db.insertBuiltCells(cellsBatch));
    }
    await Promise.all(ops);
  } catch (err) {
    for (const n of memberNames) dirtyMembers.add(n);
    for (const id of regionIds) dirtyRegions.add(id);
    if (cellsBatch.length > 0) dirtyCells.push(...cellsBatch);
    console.error('Batched DB flush failed (re-queued):', err?.message || err);
  } finally {
    flushInFlight = false;
    if (dirtyMembers.size > 0 || dirtyRegions.size > 0 || dirtyCells.length > 0) {
      scheduleDbFlush(1500);
    }
  }
}

// Graceful shutdown flush
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    try {
      await flushDirtyToDb();
    } finally {
      process.exit(0);
    }
  });
}

// Idempotency maps: session_id -> last processed seq & last counted cumulative session_placed
const sessionLastSeq = new Map();
const sessionLastPlaced = new Map();

function recordSessionMap(map, key, value) {
  if (map.size > 500 && !map.has(key)) {
    const firstKey = map.keys().next().value;
    map.delete(firstKey);
  }
  map.set(key, value);
}

function isStaleSeq(sessionId, seq) {
  if (!sessionId || !Number.isInteger(seq) || seq <= 0) return false;
  const prev = sessionLastSeq.get(sessionId);
  return prev !== undefined && seq <= prev;
}

function advanceSessionSeq(sessionId, seq) {
  if (!sessionId || !Number.isInteger(seq) || seq <= 0) return;
  const prev = sessionLastSeq.get(sessionId);
  if (prev === undefined || seq > prev) {
    recordSessionMap(sessionLastSeq, sessionId, seq);
  }
}

// ==================== INSTANT SSE PATCH STREAM (100ms COALESCE, ZERO EXTRA HTTP FETCHES) ====================

const sseClients = new Set();
let pendingPatchTimer = null;
const pendingPatchMembers = new Set();
const pendingPatchRegions = new Set();
let pendingPatchCellsFlat = [];

function writeSse(payload) {
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

function queueHeartbeatPatch(memberName, regionId, newPairs) {
  if (sseClients.size === 0) return;
  if (memberName) pendingPatchMembers.add(memberName);
  if (regionId) pendingPatchRegions.add(regionId);
  if (newPairs && newPairs.length > 0) {
    for (const [px, pz] of newPairs) {
      pendingPatchCellsFlat.push(px, pz);
    }
  }
  if (!pendingPatchTimer) {
    pendingPatchTimer = setTimeout(() => {
      pendingPatchTimer = null;
      const members = [];
      for (const name of pendingPatchMembers) {
        const m = membersMap.get(name);
        if (m) members.push(m);
      }
      pendingPatchMembers.clear();

      const regions = [];
      for (const id of pendingPatchRegions) {
        const r = regionsMap.get(id);
        if (r) regions.push(r);
      }
      pendingPatchRegions.clear();

      const cellsFlat = pendingPatchCellsFlat;
      pendingPatchCellsFlat = [];

      const payload = `data: ${JSON.stringify({
        type: 'patch',
        ts: nowIso(),
        members,
        regions,
        summary: computeSummary(),
        ...(cellsFlat.length > 0 ? { cells_flat: cellsFlat } : {}),
      })}\n\n`;
      writeSse(payload);
    }, 100);
  }
}

function broadcastSync(reason = 'update', extra = null) {
  if (sseClients.size === 0) return;
  const payload = `data: ${JSON.stringify({
    type: 'sync',
    reason,
    ts: nowIso(),
    ...(extra || {}),
  })}\n\n`;
  writeSse(payload);
}

setInterval(() => {
  if (sseClients.size > 0) {
    writeSse(`: ping ${Date.now()}\n\n`);
  }
}, 25000).unref();

// ==================== HTTP COMPRESSION (BROTLI + GZIP) & STATIC CACHE ====================

function sendJson(res, status, data, req = null) {
  const body = JSON.stringify(data);
  const acceptEnc = req ? String(req.headers['accept-encoding'] || '') : '';
  const baseHeaders = {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
  };

  if (body.length > 512) {
    if (acceptEnc.includes('br')) {
      const br = brotliCompressSync(body, {
        params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 },
      });
      res.writeHead(status, { ...baseHeaders, 'Content-Encoding': 'br', Vary: 'Accept-Encoding' });
      return res.end(br);
    }
    if (acceptEnc.includes('gzip')) {
      const gz = gzipSync(body, { level: 4 });
      res.writeHead(status, { ...baseHeaders, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
      return res.end(gz);
    }
  }
  res.writeHead(status, baseHeaders);
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      raw += chunk;
      if (raw.length > 1024 * 1024) {
        settled = true;
        req.destroy();
        reject(new Error('Body too large'));
      }
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.json': 'application/json; charset=utf-8',
};

const COMPRESSIBLE_EXTS = new Set(['.html', '.css', '.js', '.json']);
const staticCache = new Map();

function getStaticEntry(fullPath, ext) {
  const cached = staticCache.get(fullPath);
  if (cached) return cached;
  const stat = fs.statSync(fullPath);
  const body = fs.readFileSync(fullPath);
  const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
  const compressible = COMPRESSIBLE_EXTS.has(ext) && body.length > 512;
  const gz = compressible ? gzipSync(body, { level: 6 }) : null;
  const br = compressible
    ? brotliCompressSync(body, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 } })
    : null;
  const cacheControl = (ext === '.png' || ext === '.jpg')
    ? 'public, max-age=604800, stale-while-revalidate=2592000'
    : 'public, max-age=120, stale-while-revalidate=600';
  const entry = {
    body,
    gz,
    br,
    mime: MIME_TYPES[ext] || 'application/octet-stream',
    etag,
    cacheControl,
  };
  staticCache.set(fullPath, entry);
  return entry;
}

function serveStatic(req, res, pathname) {
  const relPath = pathname === '/' ? '/index.html' : pathname;
  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);
  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const ext = path.extname(fullPath).toLowerCase();
  const entry = getStaticEntry(fullPath, ext);
  if (req.headers['if-none-match'] === entry.etag) {
    res.writeHead(304, {
      ETag: entry.etag,
      'Cache-Control': entry.cacheControl,
    });
    return res.end();
  }
  const acceptEnc = String(req.headers['accept-encoding'] || '');
  if (acceptEnc.includes('br') && entry.br) {
    res.writeHead(200, {
      'Content-Type': entry.mime,
      'Content-Encoding': 'br',
      Vary: 'Accept-Encoding',
      ETag: entry.etag,
      'Cache-Control': entry.cacheControl,
    });
    return res.end(entry.br);
  }
  if (acceptEnc.includes('gzip') && entry.gz) {
    res.writeHead(200, {
      'Content-Type': entry.mime,
      'Content-Encoding': 'gzip',
      Vary: 'Accept-Encoding',
      ETag: entry.etag,
      'Cache-Control': entry.cacheControl,
    });
    return res.end(entry.gz);
  }
  res.writeHead(200, {
    'Content-Type': entry.mime,
    ETag: entry.etag,
    'Cache-Control': entry.cacheControl,
  });
  res.end(entry.body);
}

let lastDbPingAt = 0;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;
  const method = req.method || 'GET';

  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    return res.end();
  }

  if (pathname === '/health' && (method === 'GET' || method === 'HEAD')) {
    const now = Date.now();
    let dbOk = true;
    if (now - lastDbPingAt >= 3600_000 || url.searchParams.get('db') === '1') {
      try {
        await db.get('SELECT 1 AS ok');
        lastDbPingAt = now;
      } catch (e) {
        dbOk = false;
        console.error('Health DB ping error:', e?.message || e);
      }
    }
    const payload = JSON.stringify({
      ok: dbOk,
      db: db.mode,
      uptime: Math.floor(process.uptime()),
      sseClients: sseClients.size,
      lastDbPingAt: lastDbPingAt ? new Date(lastDbPingAt).toISOString() : null,
    });
    res.writeHead(dbOk ? 200 : 503, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    return method === 'HEAD' ? res.end() : res.end(payload);
  }

  if (pathname === '/' && method === 'HEAD') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end();
  }

  try {
    if (method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        'Access-Control-Allow-Origin': '*',
      });
      res.flushHeaders?.();
      res.write(`data: ${JSON.stringify({ type: 'connected', ts: nowIso() })}\n\n`);
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    if (method === 'GET' && pathname === '/api/bootstrap') {
      return sendJson(res, 200, {
        ...getMemoryState(),
        cells_flat: getFlatBuiltCells(),
      }, req);
    }

    if (method === 'GET' && pathname === '/api/state') {
      return sendJson(res, 200, getMemoryState(), req);
    }

    if (method === 'GET' && pathname === '/api/built-cells') {
      return sendJson(res, 200, {
        cells: Array.from(builtCellMap.values()),
        cells_flat: getFlatBuiltCells(),
      }, req);
    }

    if (method === 'PATCH' && pathname.startsWith('/api/regions/')) {
      const id = decodeURIComponent(pathname.slice('/api/regions/'.length)).toUpperCase();
      const existing = regionsMap.get(id);
      if (!existing) return sendJson(res, 404, { error: 'Region not found' });

      const body = await readJsonBody(req);
      const validStatuses = new Set(['todo', 'in_progress', 'review', 'done']);
      const nextStatus = validStatuses.has(body.status) ? body.status : existing.status;
      const nextAssignee = body.assignee !== undefined ? String(body.assignee).trim() : existing.assignee;
      let nextPlaced = existing.placed_blocks;
      if (body.placed_blocks !== undefined) {
        nextPlaced = Math.max(0, Math.min(existing.total_blocks, Number(body.placed_blocks) || 0));
      } else if (nextStatus === 'done' && existing.placed_blocks === 0) {
        nextPlaced = existing.total_blocks;
      }
      const nextNote = body.note !== undefined ? String(body.note) : existing.note;
      const ts = nowIso();

      const actor = String(body.actor || nextAssignee || 'Manager').trim();
      const changes = [];
      if (nextStatus !== existing.status) changes.push(`trạng thái → ${nextStatus}`);
      if (nextAssignee !== existing.assignee) changes.push(`phụ trách → ${nextAssignee || '(trống)'}`);
      if (nextPlaced !== existing.placed_blocks) changes.push(`tiến độ → ${nextPlaced.toLocaleString()}/${existing.total_blocks.toLocaleString()}`);
      if (nextNote !== existing.note) changes.push('cập nhật ghi chú');

      existing.status = nextStatus;
      existing.assignee = nextAssignee;
      existing.placed_blocks = nextPlaced;
      existing.note = nextNote;
      existing.updated_at = ts;
      dirtyRegions.delete(id);

      await db.run(`
        UPDATE regions
        SET status = ?, assignee = ?, placed_blocks = ?, note = ?, updated_at = ?
        WHERE id = ?
      `, [nextStatus, nextAssignee, nextPlaced, nextNote, ts, id]);

      if (changes.length > 0) {
        await addLog(actor, 'REGION_UPDATE', id, changes.join(', '));
      }

      broadcastSync('region', { region: existing, summary: computeSummary() });
      return sendJson(res, 200, { ok: true, region: existing });
    }

    if (method === 'POST' && pathname === '/api/members') {
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim();
      if (!name) return sendJson(res, 400, { error: 'Member name is required' });
      const role = String(body.role || 'Builder').trim();
      const status = String(body.status || 'online').trim();
      const currentRegion = String(body.current_region || '').trim();
      const ts = nowIso();

      await db.run(`
        INSERT INTO members (name, role, status, current_region, last_seen)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(name) DO UPDATE SET
          role = excluded.role,
          status = excluded.status,
          current_region = excluded.current_region,
          last_seen = excluded.last_seen
      `, [name, role, status, currentRegion, ts]);

      const fresh = await db.get('SELECT * FROM members WHERE name = ?', [name]);
      if (fresh) {
        membersMap.set(name, {
          id: Number(fresh.id),
          name: fresh.name,
          role: fresh.role,
          status: fresh.status,
          current_region: fresh.current_region || '',
          pos_x: fresh.pos_x != null ? Number(fresh.pos_x) : null,
          pos_y: fresh.pos_y != null ? Number(fresh.pos_y) : null,
          pos_z: fresh.pos_z != null ? Number(fresh.pos_z) : null,
          detail: fresh.detail || '',
          telemetry: safeParseTelemetry(fresh.telemetry),
          total_built: Number(fresh.total_built || 0),
          last_seen: fresh.last_seen,
        });
      }

      await addLog(name, 'MEMBER_JOIN', currentRegion, `Vai trò: ${role}`);
      broadcastSync('member');
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'DELETE' && pathname.startsWith('/api/members/')) {
      const id = Number(pathname.slice('/api/members/'.length));
      if (!Number.isInteger(id) || id === 0) return sendJson(res, 400, { error: 'Invalid member id' });

      let targetName = null;
      for (const m of membersMap.values()) {
        if (m.id === id) {
          targetName = m.name;
          break;
        }
      }
      if (targetName) {
        membersMap.delete(targetName);
        dirtyMembers.delete(targetName);
      }
      if (id > 0) {
        const existing = await db.get('SELECT name FROM members WHERE id = ?', [id]);
        if (existing) {
          targetName = targetName || existing.name;
          await db.run('DELETE FROM members WHERE id = ?', [id]);
        }
      }
      if (targetName) {
        await addLog('Manager', 'MEMBER_REMOVE', '', `Xóa thành viên ${targetName}`);
        broadcastSync('member');
      }
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && pathname === '/api/supplies') {
      const body = await readJsonBody(req);
      const regionId = String(body.region_id || '').trim().toUpperCase();
      const requester = String(body.requester || '').trim();
      const itemType = String(body.item_type || 'obsidian_shulker').trim();
      const quantity = Math.max(1, Number(body.quantity) || 1);
      const note = String(body.note || '').trim();
      if (!regionId || !requester) return sendJson(res, 400, { error: 'region_id and requester are required' });

      await db.run(`
        INSERT INTO supply_requests (region_id, requester, item_type, quantity, status, note, created_at)
        VALUES (?, ?, ?, ?, 'pending', ?, ?)
      `, [regionId, requester, itemType, quantity, note, nowIso()]);

      suppliesCache = await db.all('SELECT * FROM supply_requests ORDER BY status ASC, id DESC LIMIT 100');
      await addLog(requester, 'SUPPLY_REQ', regionId, `Yêu cầu ${quantity}× ${itemType}${note ? ` (${note})` : ''}`);
      broadcastSync('supply');
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'PATCH' && pathname.startsWith('/api/supplies/')) {
      const id = Number(pathname.slice('/api/supplies/'.length));
      if (!Number.isInteger(id) || id <= 0) return sendJson(res, 400, { error: 'Invalid supply id' });
      const body = await readJsonBody(req);
      const status = body.status === 'fulfilled' ? 'fulfilled' : 'pending';
      const existing = await db.get('SELECT * FROM supply_requests WHERE id = ?', [id]);
      if (!existing) return sendJson(res, 404, { error: 'Supply request not found' });

      await db.run('UPDATE supply_requests SET status = ? WHERE id = ?', [status, id]);
      suppliesCache = await db.all('SELECT * FROM supply_requests ORDER BY status ASC, id DESC LIMIT 100');
      await addLog(String(body.actor || 'Logistics'), 'SUPPLY_STATUS', existing.region_id, `${existing.item_type} → ${status}`);
      broadcastSync('supply');
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'DELETE' && pathname.startsWith('/api/supplies/')) {
      const id = Number(pathname.slice('/api/supplies/'.length));
      if (!Number.isInteger(id) || id <= 0) return sendJson(res, 400, { error: 'Invalid supply id' });
      await db.run('DELETE FROM supply_requests WHERE id = ?', [id]);
      suppliesCache = await db.all('SELECT * FROM supply_requests ORDER BY status ASC, id DESC LIMIT 100');
      broadcastSync('supply');
      return sendJson(res, 200, { ok: true });
    }

    // Real-time bot/account heartbeat endpoint (RAM-first + 100ms SSE patch + batched DB persistence)
    if (method === 'POST' && pathname === '/api/bot/heartbeat') {
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim().slice(0, 64);
      if (!name) return sendJson(res, 400, { error: 'Bot/player name required' });

      const sessionId = String(body.session_id || '').trim().slice(0, 64);
      const seq = Number.isInteger(Number(body.seq)) ? Number(body.seq) : 0;
      const x = body.x !== undefined && Number.isFinite(Number(body.x)) ? Math.round(Number(body.x)) : null;
      const y = body.y !== undefined && Number.isFinite(Number(body.y)) ? Math.round(Number(body.y)) : null;
      const z = body.z !== undefined && Number.isFinite(Number(body.z)) ? Math.round(Number(body.z)) : null;

      let posRegionId = String(body.region_id || '').trim().toUpperCase();
      if (!posRegionId && x !== null && z !== null) {
        posRegionId = detectRegionFast(x, z);
      }

      const pxPlaced = body.placed_x !== undefined && Number.isFinite(Number(body.placed_x)) ? Math.round(Number(body.placed_x)) : null;
      const pzPlaced = body.placed_z !== undefined && Number.isFinite(Number(body.placed_z)) ? Math.round(Number(body.placed_z)) : null;
      const placedRegionId = (pxPlaced !== null && pzPlaced !== null)
        ? (detectRegionFast(pxPlaced, pzPlaced) || posRegionId)
        : posRegionId;

      const validBotStatuses = new Set(['online', 'building', 'refilling', 'offline']);
      const rawStatus = String(body.status || 'building').trim().toLowerCase();
      const botStatus = validBotStatuses.has(rawStatus) ? rawStatus : 'online';
      const detail = String(body.detail || '').trim().slice(0, 240);
      const rawDelta = Math.max(0, Math.min(50000, Math.floor(Number(body.placed_delta) || 0)));
      const telemetryObj = body.telemetry && typeof body.telemetry === 'object' ? body.telemetry : null;
      const rawSessionPlaced = body.session_placed !== undefined
        ? Number(body.session_placed)
        : (telemetryObj && telemetryObj.session_placed !== undefined ? Number(telemetryObj.session_placed) : NaN);
      const hasSessionPlaced = Boolean(sessionId) && Number.isFinite(rawSessionPlaced) && rawSessionPlaced >= 0;
      const sessionPlacedVal = hasSessionPlaced ? Math.floor(rawSessionPlaced) : null;

      const staleSeq = isStaleSeq(sessionId, seq);
      let delta = 0;
      if (hasSessionPlaced) {
        const prevPlaced = sessionLastPlaced.get(sessionId);
        if (prevPlaced === undefined) {
          delta = rawDelta;
          recordSessionMap(sessionLastPlaced, sessionId, sessionPlacedVal);
        } else if (sessionPlacedVal > prevPlaced) {
          delta = Math.min(50000, sessionPlacedVal - prevPlaced);
          recordSessionMap(sessionLastPlaced, sessionId, sessionPlacedVal);
        } else {
          delta = 0;
        }
      } else {
        if (staleSeq) {
          return sendJson(res, 200, {
            ok: true,
            deduped: true,
            detected_region: placedRegionId || posRegionId,
            server_time: nowIso(),
          });
        }
        delta = rawDelta;
      }

      const hasIncomingCells = Array.isArray(body.cells) && body.cells.length > 0;
      if (staleSeq && delta === 0 && !hasIncomingCells) {
        return sendJson(res, 200, {
          ok: true,
          deduped: true,
          detected_region: placedRegionId || posRegionId,
          server_time: nowIso(),
        });
      }
      advanceSessionSeq(sessionId, seq);
      const ts = nowIso();

      const newPairs = [];
      if (Array.isArray(body.cells) && body.cells.length > 0) {
        for (const pair of body.cells) {
          if (!Array.isArray(pair) || pair.length < 2) continue;
          const px = Number(pair[0]);
          const pz = Number(pair[1]);
          if (Number.isInteger(px) && Number.isInteger(pz) && px >= 0 && px < 704 && pz >= 0 && pz < 464) {
            const key = (px << 10) | pz;
            if (!builtCellMap.has(key)) {
              const pt = [px, pz];
              builtCellMap.set(key, pt);
              newPairs.push(pt);
              dirtyCells.push(pt);
            }
          }
        }
      }

      const memberRegionToSave = (botStatus === 'refilling' && delta === 0) ? '' : (placedRegionId || posRegionId);
      const regionToUpdate = delta > 0 ? placedRegionId : (botStatus === 'building' ? posRegionId : '');

      let member = membersMap.get(name);
      if (!member) {
        member = {
          id: nextTempMemberId--,
          name,
          role: 'Builder',
          status: botStatus,
          current_region: memberRegionToSave,
          pos_x: x,
          pos_y: y,
          pos_z: z,
          detail,
          telemetry: telemetryObj || {},
          total_built: delta,
          last_seen: ts,
        };
        membersMap.set(name, member);
      } else {
        if (!staleSeq) {
          member.status = botStatus;
          if (memberRegionToSave) member.current_region = memberRegionToSave;
          if (x !== null) member.pos_x = x;
          if (y !== null) member.pos_y = y;
          if (z !== null) member.pos_z = z;
          if (detail) member.detail = detail;
          if (telemetryObj && Object.keys(telemetryObj).length > 0) member.telemetry = telemetryObj;
          member.last_seen = ts;
        }
        member.total_built += delta;
      }
      dirtyMembers.add(name);

      let regionProgress = null;
      if (regionToUpdate) {
        const reg = regionsMap.get(regionToUpdate);
        if (reg) {
          if (body.placed_blocks !== undefined) {
            reg.placed_blocks = Math.min(reg.total_blocks, Math.max(0, Number(body.placed_blocks) || 0));
          } else if (delta > 0) {
            reg.placed_blocks = Math.min(reg.total_blocks, reg.placed_blocks + delta);
          }
          if (reg.placed_blocks >= reg.total_blocks) {
            reg.status = 'done';
          } else if (botStatus === 'building' && reg.status === 'todo') {
            reg.status = 'in_progress';
          }
          if (!reg.assignee && botStatus === 'building') {
            reg.assignee = name;
          }
          reg.updated_at = ts;
          dirtyRegions.add(regionToUpdate);

          regionProgress = {
            id: reg.id,
            placed: reg.placed_blocks,
            total: reg.total_blocks,
            percent: reg.total_blocks > 0
              ? Number(((reg.placed_blocks / reg.total_blocks) * 100).toFixed(2))
              : 0,
            status: reg.status,
          };
        }
      }

      // Push live patch to browsers immediately (~100ms coalesce) & persist to DB asynchronously
      queueHeartbeatPatch(name, regionToUpdate, newPairs);
      scheduleDbFlush(botStatus === 'offline' ? 200 : 1200);

      return sendJson(res, 200, {
        ok: true,
        deduped: false,
        detected_region: regionToUpdate || posRegionId,
        region_progress: regionProgress,
        server_time: ts,
      });
    }

    if (method === 'GET') {
      return serveStatic(req, res, pathname);
    }

    return sendJson(res, 404, { error: 'Endpoint not found' });
  } catch (err) {
    console.error('Server error:', err);
    return sendJson(res, 500, { error: err.message || 'Internal server error' });
  }
});

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

server.listen(PORT, () => {
  console.log(`Eye Logo Team Build Manager running at http://localhost:${PORT} (mode=${db.mode})`);
});
