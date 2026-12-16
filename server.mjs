import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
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
  await addLog('System', 'INIT', '', `Khởi tạo ${seed.length} khu vực Logo Con Mắt (44×29 map)`);
}

async function addLog(actor, action, regionId, detail) {
  await db.run(
    'INSERT INTO activity_logs (actor, action, region_id, detail, created_at) VALUES (?, ?, ?, ?, ?)',
    [actor || 'System', action, regionId || '', detail || '', nowIso()]
  );
}

await seedRegionsIfEmpty();

// In-memory caches to minimize Supabase roundtrips under 16-bot load
const regionBoundsCache = (await db.all('SELECT id, min_x, max_x, min_z, max_z FROM regions')).map((r) => ({
  id: r.id,
  minX: Number(r.min_x),
  maxX: Number(r.max_x),
  minZ: Number(r.min_z),
  maxZ: Number(r.max_z),
}));
const builtCellMap = new Map();
for (const r of await db.all('SELECT cell_key, px, pz FROM built_cells')) {
  builtCellMap.set(Number(r.cell_key), [Number(r.px), Number(r.pz)]);
}

let stateCache = null;
let stateCacheTs = 0;
function invalidateStateCache() {
  stateCache = null;
  stateCacheTs = 0;
}

stateCache = await getFullState();
stateCacheTs = Date.now();

function detectRegionFast(x, z) {
  for (const b of regionBoundsCache) {
    if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ) return b.id;
  }
  return '';
}

// SSE clients for real-time updates
const sseClients = new Set();
function broadcastSync(reason = 'update', extra = null) {
  invalidateStateCache();
  const payload = `data: ${JSON.stringify({ type: 'sync', reason, ts: nowIso(), ...(extra || {}) })}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

async function getFullState() {
  const [regions, membersRaw, supplies, logs] = await Promise.all([
    db.all('SELECT * FROM regions ORDER BY row ASC, col ASC'),
    db.all('SELECT * FROM members ORDER BY name ASC'),
    db.all('SELECT * FROM supply_requests ORDER BY status ASC, id DESC LIMIT 100'),
    db.all('SELECT * FROM activity_logs ORDER BY id DESC LIMIT 50'),
  ]);
  const members = membersRaw.map((m) => {
    let parsedTelemetry = {};
    try {
      parsedTelemetry = m.telemetry ? JSON.parse(m.telemetry) : {};
    } catch {
      parsedTelemetry = {};
    }
    return { ...m, telemetry: parsedTelemetry };
  });

  let totalBlocks = 0;
  let placedBlocks = 0;
  let totalObs = 0;
  let totalCry = 0;
  let doneRegions = 0;
  let activeRegions = 0;

  for (const r of regions) {
    totalBlocks += r.total_blocks;
    placedBlocks += Math.min(r.placed_blocks, r.total_blocks);
    totalObs += r.obsidian;
    totalCry += r.crying_obsidian;
    if (r.status === 'done') doneRegions++;
    else if (r.status === 'in_progress' || r.status === 'review') activeRegions++;
  }

  return {
    regions,
    members,
    supplies,
    logs,
    summary: {
      totalBlocks,
      placedBlocks,
      percent: totalBlocks > 0 ? Number(((placedBlocks / totalBlocks) * 100).toFixed(2)) : 0,
      totalObs,
      totalCry,
      obsShulkersTotal: Math.ceil(totalObs / 1728),
      cryShulkersTotal: Math.ceil(totalCry / 1728),
      doneRegions,
      activeRegions,
      totalRegions: regions.length,
    },
  };
}

function sendJson(res, status, data, req = null) {
  const body = JSON.stringify(data);
  const acceptGzip = req && String(req.headers['accept-encoding'] || '').includes('gzip');
  if (acceptGzip && body.length > 512) {
    const gz = gzipSync(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Encoding': 'gzip',
      'Vary': 'Accept-Encoding',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    });
    return res.end(gz);
  }
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) {
        reject(new Error('Body too large'));
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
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
  const gz = COMPRESSIBLE_EXTS.has(ext) && body.length > 512 ? gzipSync(body) : null;
  const cacheControl = (ext === '.png' || ext === '.jpg')
    ? 'public, max-age=86400, stale-while-revalidate=604800'
    : 'public, max-age=30, must-revalidate';
  const entry = {
    body,
    gz,
    mime: MIME_TYPES[ext] || 'application/octet-stream',
    etag,
    cacheControl,
  };
  staticCache.set(fullPath, entry);
  return entry;
}

function serveStatic(req, res, pathname) {
  let relPath = pathname === '/' ? '/index.html' : pathname;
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
      'ETag': entry.etag,
      'Cache-Control': entry.cacheControl,
    });
    return res.end();
  }
  const acceptGzip = String(req.headers['accept-encoding'] || '').includes('gzip');
  if (acceptGzip && entry.gz) {
    res.writeHead(200, {
      'Content-Type': entry.mime,
      'Content-Encoding': 'gzip',
      'Vary': 'Accept-Encoding',
      'ETag': entry.etag,
      'Cache-Control': entry.cacheControl,
    });
    return res.end(entry.gz);
  }
  res.writeHead(200, {
    'Content-Type': entry.mime,
    'ETag': entry.etag,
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
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      });
      res.write(`data: ${JSON.stringify({ type: 'connected', ts: nowIso() })}\n\n`);
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    if (method === 'GET' && pathname === '/api/bootstrap') {
      const now = Date.now();
      if (!stateCache || now - stateCacheTs > 1000) {
        stateCache = await getFullState();
        stateCacheTs = now;
      }
      return sendJson(res, 200, {
        ...stateCache,
        cells: Array.from(builtCellMap.values()),
      }, req);
    }

    if (method === 'GET' && pathname === '/api/state') {
      const now = Date.now();
      if (!stateCache || now - stateCacheTs > 1000) {
        stateCache = await getFullState();
        stateCacheTs = now;
      }
      return sendJson(res, 200, stateCache, req);
    }

    if (method === 'GET' && pathname === '/api/built-cells') {
      return sendJson(res, 200, { cells: Array.from(builtCellMap.values()) }, req);
    }

    if (method === 'PATCH' && pathname.startsWith('/api/regions/')) {
      const id = decodeURIComponent(pathname.slice('/api/regions/'.length)).toUpperCase();
      const existing = await db.get('SELECT * FROM regions WHERE id = ?', [id]);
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

      await db.run(`
        UPDATE regions
        SET status = ?, assignee = ?, placed_blocks = ?, note = ?, updated_at = ?
        WHERE id = ?
      `, [nextStatus, nextAssignee, nextPlaced, nextNote, nowIso(), id]);

      const actor = String(body.actor || nextAssignee || 'Manager').trim();
      const changes = [];
      if (nextStatus !== existing.status) changes.push(`trạng thái → ${nextStatus}`);
      if (nextAssignee !== existing.assignee) changes.push(`phụ trách → ${nextAssignee || '(trống)'}`);
      if (nextPlaced !== existing.placed_blocks) changes.push(`tiến độ → ${nextPlaced.toLocaleString()}/${existing.total_blocks.toLocaleString()}`);
      if (nextNote !== existing.note) changes.push('cập nhật ghi chú');
      if (changes.length > 0) {
        await addLog(actor, 'REGION_UPDATE', id, changes.join(', '));
      }

      broadcastSync('region');
      return sendJson(res, 200, { ok: true, region: await db.get('SELECT * FROM regions WHERE id = ?', [id]) });
    }

    if (method === 'POST' && pathname === '/api/members') {
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim();
      if (!name) return sendJson(res, 400, { error: 'Member name is required' });
      const role = String(body.role || 'Builder').trim();
      const status = String(body.status || 'online').trim();
      const currentRegion = String(body.current_region || '').trim();

      await db.run(`
        INSERT INTO members (name, role, status, current_region, last_seen)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(name) DO UPDATE SET
          role = excluded.role,
          status = excluded.status,
          current_region = excluded.current_region,
          last_seen = excluded.last_seen
      `, [name, role, status, currentRegion, nowIso()]);

      await addLog(name, 'MEMBER_JOIN', currentRegion, `Vai trò: ${role}`);
      broadcastSync('member');
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'DELETE' && pathname.startsWith('/api/members/')) {
      const id = Number(pathname.slice('/api/members/'.length));
      const existing = await db.get('SELECT * FROM members WHERE id = ?', [id]);
      if (existing) {
        await db.run('DELETE FROM members WHERE id = ?', [id]);
        await addLog('Manager', 'MEMBER_REMOVE', '', `Xóa thành viên ${existing.name}`);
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

      await addLog(requester, 'SUPPLY_REQ', regionId, `Yêu cầu ${quantity}× ${itemType}${note ? ` (${note})` : ''}`);
      broadcastSync('supply');
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'PATCH' && pathname.startsWith('/api/supplies/')) {
      const id = Number(pathname.slice('/api/supplies/'.length));
      const body = await readJsonBody(req);
      const status = body.status === 'fulfilled' ? 'fulfilled' : 'pending';
      const existing = await db.get('SELECT * FROM supply_requests WHERE id = ?', [id]);
      if (!existing) return sendJson(res, 404, { error: 'Supply request not found' });

      await db.run('UPDATE supply_requests SET status = ? WHERE id = ?', [status, id]);
      await addLog(String(body.actor || 'Logistics'), 'SUPPLY_STATUS', existing.region_id, `${existing.item_type} → ${status}`);
      broadcastSync('supply');
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'DELETE' && pathname.startsWith('/api/supplies/')) {
      const id = Number(pathname.slice('/api/supplies/'.length));
      await db.run('DELETE FROM supply_requests WHERE id = ?', [id]);
      broadcastSync('supply');
      return sendJson(res, 200, { ok: true });
    }

    // Real-time bot/account heartbeat endpoint
    if (method === 'POST' && pathname === '/api/bot/heartbeat') {
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim();
      if (!name) return sendJson(res, 400, { error: 'Bot/player name required' });

      const x = body.x !== undefined ? Math.round(Number(body.x)) : null;
      const y = body.y !== undefined ? Math.round(Number(body.y)) : null;
      const z = body.z !== undefined ? Math.round(Number(body.z)) : null;
      let regionId = String(body.region_id || '').trim().toUpperCase();

      if (!regionId && x !== null && z !== null) {
        regionId = detectRegionFast(x, z);
      }

      const botStatus = String(body.status || 'building').trim();
      const detail = String(body.detail || '').trim();
      const delta = Math.max(0, Number(body.placed_delta) || 0);
      const telemetryJson = body.telemetry && typeof body.telemetry === 'object'
        ? JSON.stringify(body.telemetry)
        : '{}';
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
            }
          }
        }
      }

      const dbOps = [
        db.run(`
          INSERT INTO members (name, role, status, current_region, pos_x, pos_y, pos_z, detail, telemetry, total_built, last_seen)
          VALUES (?, 'Builder', ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(name) DO UPDATE SET
            status = excluded.status,
            current_region = CASE WHEN excluded.current_region != '' THEN excluded.current_region ELSE members.current_region END,
            pos_x = COALESCE(excluded.pos_x, members.pos_x),
            pos_y = COALESCE(excluded.pos_y, members.pos_y),
            pos_z = COALESCE(excluded.pos_z, members.pos_z),
            detail = CASE WHEN excluded.detail != '' THEN excluded.detail ELSE members.detail END,
            telemetry = CASE WHEN excluded.telemetry != '{}' THEN excluded.telemetry ELSE members.telemetry END,
            total_built = members.total_built + excluded.total_built,
            last_seen = excluded.last_seen
        `, [name, botStatus, regionId, x, y, z, detail, telemetryJson, delta, ts]),
      ];

      if (regionId) {
        dbOps.push(db.updateRegionHeartbeat({
          regionId,
          delta,
          placedBlocks: body.placed_blocks,
          botStatus,
          botName: name,
          updatedAt: ts,
        }));
      }
      if (newPairs.length > 0) {
        dbOps.push(db.insertBuiltCells(newPairs));
      }

      await Promise.all(dbOps);
      broadcastSync('heartbeat', newPairs.length > 0 ? { cells: newPairs } : null);
      return sendJson(res, 200, { ok: true, detected_region: regionId });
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

server.listen(PORT, () => {
  console.log(`Eye Logo Team Build Manager running at http://localhost:${PORT}`);
});
