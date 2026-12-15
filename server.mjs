import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3080);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUBLIC_DIR = path.join(__dirname, 'public');
const DB_PATH = path.join(DATA_DIR, 'teambuild.db');
const SEED_PATH = path.join(DATA_DIR, 'regions_seed.json');

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS regions (
    id TEXT PRIMARY KEY,
    row INTEGER NOT NULL,
    col INTEGER NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    min_x INTEGER NOT NULL,
    max_x INTEGER NOT NULL,
    min_z INTEGER NOT NULL,
    max_z INTEGER NOT NULL,
    center_x INTEGER NOT NULL,
    center_z INTEGER NOT NULL,
    y INTEGER NOT NULL,
    obsidian INTEGER NOT NULL,
    crying_obsidian INTEGER NOT NULL,
    other_blocks INTEGER NOT NULL,
    total_blocks INTEGER NOT NULL,
    placed_blocks INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'todo',
    assignee TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS members (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE NOT NULL,
    role TEXT NOT NULL DEFAULT 'Builder',
    status TEXT NOT NULL DEFAULT 'offline',
    current_region TEXT NOT NULL DEFAULT '',
    pos_x INTEGER,
    pos_y INTEGER,
    pos_z INTEGER,
    detail TEXT NOT NULL DEFAULT '',
    telemetry TEXT NOT NULL DEFAULT '{}',
    total_built INTEGER NOT NULL DEFAULT 0,
    last_seen TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS supply_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    region_id TEXT NOT NULL,
    requester TEXT NOT NULL,
    item_type TEXT NOT NULL,
    quantity INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'pending',
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS activity_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    region_id TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS built_cells (
    cell_key INTEGER PRIMARY KEY,
    px INTEGER NOT NULL,
    pz INTEGER NOT NULL
  );
`);

function nowIso() {
  return new Date().toISOString();
}

function seedRegionsIfEmpty() {
  const row = db.prepare('SELECT COUNT(*) AS cnt FROM regions').get();
  if (row.cnt > 0) return;
  if (!fs.existsSync(SEED_PATH)) {
    console.warn('Missing seed file:', SEED_PATH);
    return;
  }
  const seed = JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'));
  const insert = db.prepare(`
    INSERT INTO regions (
      id, row, col, width, height, min_x, max_x, min_z, max_z,
      center_x, center_z, y, obsidian, crying_obsidian, other_blocks,
      total_blocks, placed_blocks, status, assignee, note, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'todo', '', ?, ?)
  `);
  const ts = nowIso();
  for (const r of seed) {
    insert.run(
      r.id, r.row, r.col, r.width, r.height,
      r.minX, r.maxX, r.minZ, r.maxZ,
      r.centerX, r.centerZ, r.y,
      r.obsidian, r.cryingObsidian, r.otherBlocks,
      r.totalBlocks, r.note || '', ts
    );
  }
  addLog('System', 'INIT', '', `Khởi tạo ${seed.length} khu vực Logo Con Mắt (44×29 map)`);
}

function addLog(actor, action, regionId, detail) {
  db.prepare(
    'INSERT INTO activity_logs (actor, action, region_id, detail, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(actor || 'System', action, regionId || '', detail || '', nowIso());
}

try {
  db.exec("ALTER TABLE members ADD COLUMN telemetry TEXT NOT NULL DEFAULT '{}'");
} catch {
  // Column already exists
}
try {
  db.exec('ALTER TABLE members ADD COLUMN total_built INTEGER NOT NULL DEFAULT 0');
} catch {
  // Column already exists
}

seedRegionsIfEmpty();

// SSE clients for real-time updates
const sseClients = new Set();
function broadcastSync(reason = 'update') {
  const payload = `data: ${JSON.stringify({ type: 'sync', reason, ts: nowIso() })}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

function getFullState() {
  const regions = db.prepare('SELECT * FROM regions ORDER BY row ASC, col ASC').all();
  const members = db.prepare('SELECT * FROM members ORDER BY name ASC').all().map((m) => {
    let parsedTelemetry = {};
    try {
      parsedTelemetry = m.telemetry ? JSON.parse(m.telemetry) : {};
    } catch {
      parsedTelemetry = {};
    }
    return { ...m, telemetry: parsedTelemetry };
  });
  const supplies = db.prepare('SELECT * FROM supply_requests ORDER BY status ASC, id DESC LIMIT 100').all();
  const logs = db.prepare('SELECT * FROM activity_logs ORDER BY id DESC LIMIT 50').all();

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

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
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
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(fullPath).pipe(res);
}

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
    const payload = JSON.stringify({ ok: true, uptime: Math.floor(process.uptime()) });
    res.writeHead(200, {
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

    if (method === 'GET' && pathname === '/api/state') {
      return sendJson(res, 200, getFullState());
    }

    if (method === 'GET' && pathname === '/api/built-cells') {
      const rows = db.prepare('SELECT px, pz FROM built_cells').all();
      return sendJson(res, 200, { cells: rows.map((r) => [r.px, r.pz]) });
    }

    if (method === 'PATCH' && pathname.startsWith('/api/regions/')) {
      const id = decodeURIComponent(pathname.slice('/api/regions/'.length)).toUpperCase();
      const existing = db.prepare('SELECT * FROM regions WHERE id = ?').get(id);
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

      db.prepare(`
        UPDATE regions
        SET status = ?, assignee = ?, placed_blocks = ?, note = ?, updated_at = ?
        WHERE id = ?
      `).run(nextStatus, nextAssignee, nextPlaced, nextNote, nowIso(), id);

      const actor = String(body.actor || nextAssignee || 'Manager').trim();
      const changes = [];
      if (nextStatus !== existing.status) changes.push(`trạng thái → ${nextStatus}`);
      if (nextAssignee !== existing.assignee) changes.push(`phụ trách → ${nextAssignee || '(trống)'}`);
      if (nextPlaced !== existing.placed_blocks) changes.push(`tiến độ → ${nextPlaced.toLocaleString()}/${existing.total_blocks.toLocaleString()}`);
      if (nextNote !== existing.note) changes.push('cập nhật ghi chú');
      if (changes.length > 0) {
        addLog(actor, 'REGION_UPDATE', id, changes.join(', '));
      }

      broadcastSync('region');
      return sendJson(res, 200, { ok: true, region: db.prepare('SELECT * FROM regions WHERE id = ?').get(id) });
    }

    if (method === 'POST' && pathname === '/api/members') {
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim();
      if (!name) return sendJson(res, 400, { error: 'Member name is required' });
      const role = String(body.role || 'Builder').trim();
      const status = String(body.status || 'online').trim();
      const currentRegion = String(body.current_region || '').trim();

      db.prepare(`
        INSERT INTO members (name, role, status, current_region, last_seen)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(name) DO UPDATE SET
          role = excluded.role,
          status = excluded.status,
          current_region = excluded.current_region,
          last_seen = excluded.last_seen
      `).run(name, role, status, currentRegion, nowIso());

      addLog(name, 'MEMBER_JOIN', currentRegion, `Vai trò: ${role}`);
      broadcastSync('member');
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'DELETE' && pathname.startsWith('/api/members/')) {
      const id = Number(pathname.slice('/api/members/'.length));
      const existing = db.prepare('SELECT * FROM members WHERE id = ?').get(id);
      if (existing) {
        db.prepare('DELETE FROM members WHERE id = ?').run(id);
        addLog('Manager', 'MEMBER_REMOVE', '', `Xóa thành viên ${existing.name}`);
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

      db.prepare(`
        INSERT INTO supply_requests (region_id, requester, item_type, quantity, status, note, created_at)
        VALUES (?, ?, ?, ?, 'pending', ?, ?)
      `).run(regionId, requester, itemType, quantity, note, nowIso());

      addLog(requester, 'SUPPLY_REQ', regionId, `Yêu cầu ${quantity}× ${itemType}${note ? ` (${note})` : ''}`);
      broadcastSync('supply');
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'PATCH' && pathname.startsWith('/api/supplies/')) {
      const id = Number(pathname.slice('/api/supplies/'.length));
      const body = await readJsonBody(req);
      const status = body.status === 'fulfilled' ? 'fulfilled' : 'pending';
      const existing = db.prepare('SELECT * FROM supply_requests WHERE id = ?').get(id);
      if (!existing) return sendJson(res, 404, { error: 'Supply request not found' });

      db.prepare('UPDATE supply_requests SET status = ? WHERE id = ?').run(status, id);
      addLog(String(body.actor || 'Logistics'), 'SUPPLY_STATUS', existing.region_id, `${existing.item_type} → ${status}`);
      broadcastSync('supply');
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'DELETE' && pathname.startsWith('/api/supplies/')) {
      const id = Number(pathname.slice('/api/supplies/'.length));
      db.prepare('DELETE FROM supply_requests WHERE id = ?').run(id);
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
        const match = db.prepare(
          'SELECT id FROM regions WHERE ? BETWEEN min_x AND max_x AND ? BETWEEN min_z AND max_z LIMIT 1'
        ).get(x, z);
        if (match) regionId = match.id;
      }

      const botStatus = String(body.status || 'building').trim();
      const detail = String(body.detail || '').trim();
      const delta = Math.max(0, Number(body.placed_delta) || 0);
      const telemetryJson = body.telemetry && typeof body.telemetry === 'object'
        ? JSON.stringify(body.telemetry)
        : '{}';
      db.prepare(`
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
      `).run(name, botStatus, regionId, x, y, z, detail, telemetryJson, delta, nowIso());

      if (regionId) {
        const existing = db.prepare('SELECT total_blocks, placed_blocks, status, assignee FROM regions WHERE id = ?').get(regionId);
        if (existing) {
          let nextPlaced = existing.placed_blocks;
          if (body.placed_blocks !== undefined) {
            nextPlaced = Math.max(0, Math.min(existing.total_blocks, Number(body.placed_blocks) || 0));
          } else if (delta > 0) {
            nextPlaced = Math.min(existing.total_blocks, existing.placed_blocks + delta);
          }
          const nextStatus = nextPlaced >= existing.total_blocks
            ? 'done'
            : ((botStatus === 'building' && existing.status === 'todo') ? 'in_progress' : existing.status);
          const nextAssignee = (!existing.assignee && botStatus === 'building') ? name : existing.assignee;
          db.prepare('UPDATE regions SET placed_blocks = ?, status = ?, assignee = ?, updated_at = ? WHERE id = ?')
            .run(nextPlaced, nextStatus, nextAssignee, nowIso(), regionId);
        }
      }

      if (Array.isArray(body.cells) && body.cells.length > 0) {
        const insertCell = db.prepare('INSERT OR IGNORE INTO built_cells (cell_key, px, pz) VALUES (?, ?, ?)');
        for (const pair of body.cells) {
          if (!Array.isArray(pair) || pair.length < 2) continue;
          const px = Number(pair[0]);
          const pz = Number(pair[1]);
          if (Number.isInteger(px) && Number.isInteger(pz) && px >= 0 && px < 704 && pz >= 0 && pz < 464) {
            insertCell.run((px << 10) | pz, px, pz);
          }
        }
      }

      broadcastSync('heartbeat');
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
