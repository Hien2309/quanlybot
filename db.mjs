import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const { Pool } = pg;

const PG_MAX_PARAMS = 30000;
const PG_BUILT_CELL_COLS = 6;
const PG_BUILT_CELL_CHUNK = Math.min(2500, Math.floor(PG_MAX_PARAMS / PG_BUILT_CELL_COLS));
const PG_MEMBER_COLS = 10;
const PG_MEMBER_CHUNK = Math.min(500, Math.floor(PG_MAX_PARAMS / PG_MEMBER_COLS));
const PG_REGION_COLS = 5;
const PG_REGION_CHUNK = Math.min(500, Math.floor(PG_MAX_PARAMS / PG_REGION_COLS));
const PG_MAP_TILE_COLS = 6;
const PG_MAP_TILE_CHUNK = Math.min(100, Math.floor(PG_MAX_PARAMS / PG_MAP_TILE_COLS));
const PG_MAP_TILE_MAX_BYTES = 4 * 1024 * 1024;
const SQLITE_STMT_CACHE_MAX = 64;

function toPgSql(sql) {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

function toInt(v, fallback = 0) {
  if (v == null || v === '' || typeof v === 'boolean') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : fallback;
}

function toNonNegInt(v, fallback = 0) {
  return Math.max(0, toInt(v, fallback));
}

function toNullableInt(v) {
  if (v == null || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : null;
}

function toFiniteNum(v, fallback = 0) {
  if (v == null || v === '' || typeof v === 'boolean') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function toSafeLimit(v, fallback, max = 10000) {
  const n = toInt(v, fallback);
  if (n <= 0) return fallback;
  return Math.min(max, n);
}

function toSafeId(v) {
  if (v == null || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function toSafeStr(v, maxLen = 0) {
  if (v == null) return '';
  const s = String(v);
  return maxLen > 0 && s.length > maxLen ? s.slice(0, maxLen) : s;
}

function normalizeBuiltCellEntries(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return [];
  const out = [];
  const seenKeys = new Set();
  for (const entry of entries) {
    if (!Array.isArray(entry)) continue;
    const px = entry[0];
    const pz = entry[1];
    if (!Number.isInteger(px) || !Number.isInteger(pz) || px < 0 || px >= 704 || pz < 0 || pz >= 464) continue;
    const key = (px << 10) | pz;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const rawSeq = entry.length >= 3 ? entry[2] : null;
    const seqNum = rawSeq != null && rawSeq !== '' && typeof rawSeq !== 'boolean' ? Number(rawSeq) : NaN;
    const builtSeq = Number.isFinite(seqNum) ? Math.trunc(seqNum) : null;
    const builtAt = entry.length >= 4 && entry[3] ? String(entry[3]) : null;
    const builder = entry.length >= 5 && entry[4] ? toSafeStr(entry[4], 64) : '';
    out.push([key, px, pz, builtSeq, builtAt, builder]);
  }
  return out;
}

function normalizeMemberRow(m) {
  if (!m || typeof m.name !== 'string' || !m.name) return null;
  const rawTel = m.telemetryJson;
  const telemetryJson = typeof rawTel === 'string' && rawTel.length > 0 ? rawTel : '{}';
  return {
    id: m.id,
    name: m.name,
    status: toSafeStr(m.status || 'offline'),
    current_region: toSafeStr(m.current_region),
    pos_x: toNullableInt(m.pos_x),
    pos_y: toNullableInt(m.pos_y),
    pos_z: toNullableInt(m.pos_z),
    detail: toSafeStr(m.detail),
    telemetryJson,
    total_built: toNonNegInt(m.total_built, 0),
    last_seen: toSafeStr(m.last_seen || new Date().toISOString()),
  };
}

function dedupeMembers(members) {
  if (!Array.isArray(members) || members.length === 0) return [];
  const byName = new Map();
  for (const raw of members) {
    const m = normalizeMemberRow(raw);
    if (!m) continue;
    const prev = byName.get(m.name);
    if (!prev) {
      byName.set(m.name, m);
    } else {
      byName.set(m.name, {
        id: m.id ?? prev.id,
        name: m.name,
        status: m.status,
        current_region: m.current_region !== '' ? m.current_region : prev.current_region,
        pos_x: m.pos_x != null ? m.pos_x : prev.pos_x,
        pos_y: m.pos_y != null ? m.pos_y : prev.pos_y,
        pos_z: m.pos_z != null ? m.pos_z : prev.pos_z,
        detail: m.detail !== '' ? m.detail : prev.detail,
        telemetryJson: m.telemetryJson !== '{}' ? m.telemetryJson : prev.telemetryJson,
        total_built: Math.max(prev.total_built, m.total_built),
        last_seen: m.last_seen,
      });
    }
  }
  return Array.from(byName.values());
}

function normalizeRegionRow(r) {
  if (!r || typeof r.id !== 'string' || !r.id) return null;
  return {
    id: r.id,
    placed_blocks: toNonNegInt(r.placed_blocks, 0),
    status: toSafeStr(r.status || 'todo'),
    assignee: toSafeStr(r.assignee),
    updated_at: toSafeStr(r.updated_at || new Date().toISOString()),
  };
}

function dedupeRegions(regions) {
  if (!Array.isArray(regions) || regions.length === 0) return [];
  const byId = new Map();
  for (const raw of regions) {
    const r = normalizeRegionRow(raw);
    if (r) byId.set(r.id, r);
  }
  return Array.from(byId.values());
}

function normalizeMapTile(t) {
  if (!t || t.data == null) return null;
  const tileKey = toNullableInt(t.tile_key);
  const tx = toNullableInt(t.tx);
  const tz = toNullableInt(t.tz);
  if (tileKey == null || tx == null || tz == null) return null;
  const data = Buffer.isBuffer(t.data) || t.data instanceof Uint8Array ? t.data : Buffer.from(t.data);
  return {
    tile_key: tileKey,
    tx,
    tz,
    data,
    block_count: toNonNegInt(t.block_count, 0),
    updated_at: toSafeStr(t.updated_at || new Date().toISOString()),
  };
}

function dedupeMapTiles(tiles) {
  if (!Array.isArray(tiles) || tiles.length === 0) return [];
  const byKey = new Map();
  for (const raw of tiles) {
    const t = normalizeMapTile(raw);
    if (t) byKey.set(t.tile_key, t);
  }
  return Array.from(byKey.values());
}

function formatMapSnapshotMeta(r) {
  return {
    id: Number(r.id),
    label: r.label || '',
    kind: r.kind || 'auto',
    created_at: r.created_at,
    total_blocks_1x1: Number(r.total_blocks_1x1 || 0),
    placed_blocks: Number(r.placed_blocks || 0),
    percent: Number(r.percent || 0),
  };
}

function isTransientPoolErr(err) {
  const msg = String(err?.message || err || '');
  return err?.code === '53300'
    || err?.code === '57P01'
    || err?.code === '57P02'
    || err?.code === '57P03'
    || err?.code === '40001'
    || err?.code === '40P01'
    || err?.code === '08000'
    || err?.code === '08001'
    || err?.code === '08003'
    || err?.code === '08004'
    || err?.code === '08006'
    || err?.code === 'ECONNRESET'
    || err?.code === 'ETIMEDOUT'
    || err?.code === 'EPIPE'
    || err?.code === 'EAI_AGAIN'
    || msg.includes('EMAXCONNSESSION')
    || msg.includes('max clients reached')
    || msg.includes('remaining connection slots')
    || msg.includes('timeout exceeded when trying to connect')
    || msg.includes('Connection terminated unexpectedly')
    || msg.includes('Client has encountered a connection error')
    || msg.includes('ECONNRESET')
    || msg.includes('ETIMEDOUT')
    || msg.includes('EAI_AGAIN');
}

async function withDbRetry(fn, attempts = 5) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (!isTransientPoolErr(err) || i === attempts - 1) throw err;
      const baseDelay = 1200 * (i + 1);
      const delayMs = Math.round(baseDelay * (0.8 + Math.random() * 0.4));
      console.warn(`Postgres pool busy (${err?.message || err}); retrying in ${delayMs}ms (${i + 1}/${attempts})...`);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastErr;
}

export async function createDb({ dataDir }) {
  const databaseUrl = (process.env.DATABASE_URL || '').trim();

  if (databaseUrl) {
    const poolMax = Math.max(1, Math.min(10, Number(process.env.PG_POOL_MAX) || 3));
    const pool = new Pool({
      connectionString: databaseUrl,
      ssl: { rejectUnauthorized: false },
      max: poolMax,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 10000,
      statement_timeout: 10000,
      query_timeout: 12000,
      keepAlive: true,
    });
    pool.on('error', (err) => {
      console.error('Postgres pool error:', err?.message || err);
    });

    await withDbRetry(() => pool.query(`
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
      CREATE INDEX IF NOT EXISTS idx_regions_row_col ON regions (row, col);

      CREATE TABLE IF NOT EXISTS members (
        id SERIAL PRIMARY KEY,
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
        id SERIAL PRIMARY KEY,
        region_id TEXT NOT NULL,
        requester TEXT NOT NULL,
        item_type TEXT NOT NULL,
        quantity INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'pending',
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_supply_requests_status_id ON supply_requests (status ASC, id DESC);

      CREATE TABLE IF NOT EXISTS activity_logs (
        id SERIAL PRIMARY KEY,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        region_id TEXT NOT NULL DEFAULT '',
        detail TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_activity_logs_created_at ON activity_logs (created_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_activity_logs_region_id ON activity_logs (region_id, id DESC);

      CREATE TABLE IF NOT EXISTS built_cells (
        cell_key INTEGER PRIMARY KEY,
        px INTEGER NOT NULL,
        pz INTEGER NOT NULL,
        built_seq BIGINT,
        built_at TEXT,
        builder TEXT NOT NULL DEFAULT ''
      );

      ALTER TABLE built_cells ADD COLUMN IF NOT EXISTS built_seq BIGINT;
      ALTER TABLE built_cells ADD COLUMN IF NOT EXISTS built_at TEXT;
      ALTER TABLE built_cells ADD COLUMN IF NOT EXISTS builder TEXT NOT NULL DEFAULT '';
      CREATE INDEX IF NOT EXISTS idx_built_cells_seq ON built_cells (built_seq);
      CREATE INDEX IF NOT EXISTS idx_built_cells_seq_key ON built_cells (built_seq, cell_key);
      CREATE INDEX IF NOT EXISTS idx_built_cells_null_key ON built_cells (cell_key) WHERE built_seq IS NULL;

      CREATE TABLE IF NOT EXISTS progress_snapshots (
        id SERIAL PRIMARY KEY,
        ts TEXT NOT NULL,
        bpm INTEGER NOT NULL DEFAULT 0,
        online INTEGER NOT NULL DEFAULT 0,
        building INTEGER NOT NULL DEFAULT 0,
        refilling INTEGER NOT NULL DEFAULT 0,
        placed INTEGER NOT NULL DEFAULT 0
      );

      CREATE INDEX IF NOT EXISTS idx_progress_snapshots_ts ON progress_snapshots (ts);

      CREATE TABLE IF NOT EXISTS waypoints (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'note',
        x INTEGER NOT NULL,
        y INTEGER NOT NULL DEFAULT 319,
        z INTEGER NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL DEFAULT 'Manager',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_waypoints_kind_id ON waypoints (kind, id);

      CREATE TABLE IF NOT EXISTS map_tiles (
        tile_key INTEGER PRIMARY KEY,
        tx INTEGER NOT NULL,
        tz INTEGER NOT NULL,
        data BYTEA NOT NULL,
        block_count INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_map_tiles_tx_tz ON map_tiles (tx, tz);

      CREATE TABLE IF NOT EXISTS map_snapshots (
        id SERIAL PRIMARY KEY,
        label TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL DEFAULT 'auto',
        created_at TEXT NOT NULL,
        total_blocks_1x1 INTEGER NOT NULL DEFAULT 0,
        placed_blocks INTEGER NOT NULL DEFAULT 0,
        percent REAL NOT NULL DEFAULT 0,
        overview_data BYTEA NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_map_snapshots_created ON map_snapshots (created_at, id);
      CREATE INDEX IF NOT EXISTS idx_map_snapshots_kind_created ON map_snapshots (kind, created_at DESC, id DESC);
    `));

    // Non-destructive batched backfill for legacy built_cells using physical insertion order (ctid)
    const missingSeqPg = await withDbRetry(() => pool.query('SELECT 1 FROM built_cells WHERE built_seq IS NULL LIMIT 1'));
    if (missingSeqPg.rowCount > 0) {
      const BACKFILL_CHUNK = 25000;
      while (true) {
        const upd = await withDbRetry(() => pool.query(`
          WITH base AS (
            SELECT COALESCE(MAX(built_seq), 0) AS max_seq FROM built_cells
          ),
          batch AS (
            SELECT cell_key, ctid
            FROM built_cells
            WHERE built_seq IS NULL
            ORDER BY ctid ASC
            LIMIT $1
          ),
          ordered AS (
            SELECT b.cell_key, base.max_seq + ROW_NUMBER() OVER (ORDER BY b.ctid ASC) AS rn
            FROM batch b
            CROSS JOIN base
          )
          UPDATE built_cells tgt
          SET built_seq = ordered.rn
          FROM ordered
          WHERE tgt.cell_key = ordered.cell_key
        `, [BACKFILL_CHUNK]));
        if (!upd.rowCount || upd.rowCount < BACKFILL_CHUNK) break;
      }
    }

    let pgClosed = false;

    async function insertBuiltCellsPg(entries) {
      const normalized = normalizeBuiltCellEntries(entries);
      if (!normalized.length) return;
      for (let start = 0; start < normalized.length; start += PG_BUILT_CELL_CHUNK) {
        const slice = normalized.slice(start, start + PG_BUILT_CELL_CHUNK);
        const values = new Array(slice.length * PG_BUILT_CELL_COLS);
        const placeholders = new Array(slice.length);
        let p = 0;
        for (let idx = 0; idx < slice.length; idx++) {
          const row = slice[idx];
          placeholders[idx] = `($${p + 1}, $${p + 2}, $${p + 3}, $${p + 4}, $${p + 5}, $${p + 6})`;
          values[p++] = row[0];
          values[p++] = row[1];
          values[p++] = row[2];
          values[p++] = row[3];
          values[p++] = row[4];
          values[p++] = row[5];
        }
        const sql = `INSERT INTO built_cells (cell_key, px, pz, built_seq, built_at, builder)
           VALUES ${placeholders.join(', ')}
           ON CONFLICT (cell_key) DO NOTHING`;
        await withDbRetry(() => pool.query(sql, values), 3);
      }
    }

    return {
      mode: 'postgres',
      async all(sql, params = []) {
        const res = await withDbRetry(() => pool.query(toPgSql(sql), params), 3);
        return res.rows;
      },
      async get(sql, params = []) {
        const res = await withDbRetry(() => pool.query(toPgSql(sql), params), 3);
        return res.rows[0] || undefined;
      },
      async run(sql, params = []) {
        return withDbRetry(() => pool.query(toPgSql(sql), params), 3);
      },
      async listBuiltCellsOrdered() {
        const PAGE_SIZE = 50000;
        const allRows = [];
        let hasCursor = false;
        let lastSeq = 0;
        let lastKey = 0;
        while (true) {
          const res = await withDbRetry(() => (hasCursor
            ? pool.query(
              `SELECT cell_key, px, pz, built_seq, built_at, builder
               FROM built_cells
               WHERE built_seq IS NOT NULL
                 AND (built_seq > $1 OR (built_seq = $1 AND cell_key > $2))
               ORDER BY built_seq ASC, cell_key ASC
               LIMIT $3`,
              [lastSeq, lastKey, PAGE_SIZE]
            )
            : pool.query(
              `SELECT cell_key, px, pz, built_seq, built_at, builder
               FROM built_cells
               WHERE built_seq IS NOT NULL
               ORDER BY built_seq ASC, cell_key ASC
               LIMIT $1`,
              [PAGE_SIZE]
            )), 4);
          if (res.rows.length === 0) break;
          for (const row of res.rows) allRows.push(row);
          if (res.rows.length < PAGE_SIZE) break;
          const tail = res.rows[res.rows.length - 1];
          lastSeq = Number(tail.built_seq);
          lastKey = Number(tail.cell_key);
          hasCursor = true;
        }
        let hasNullCursor = false;
        let lastNullKey = 0;
        while (true) {
          const res = await withDbRetry(() => (hasNullCursor
            ? pool.query(
              `SELECT cell_key, px, pz, built_seq, built_at, builder
               FROM built_cells
               WHERE built_seq IS NULL AND cell_key > $1
               ORDER BY cell_key ASC
               LIMIT $2`,
              [lastNullKey, PAGE_SIZE]
            )
            : pool.query(
              `SELECT cell_key, px, pz, built_seq, built_at, builder
               FROM built_cells
               WHERE built_seq IS NULL
               ORDER BY cell_key ASC
               LIMIT $1`,
              [PAGE_SIZE]
            )), 4);
          if (res.rows.length === 0) break;
          for (const row of res.rows) allRows.push(row);
          if (res.rows.length < PAGE_SIZE) break;
          lastNullKey = Number(res.rows[res.rows.length - 1].cell_key);
          hasNullCursor = true;
        }
        return allRows;
      },
      insertBuiltCells: insertBuiltCellsPg,
      flushBuiltCells: insertBuiltCellsPg,
      async upsertMemberHeartbeat(m) {
        const clean = normalizeMemberRow(m);
        if (!clean) return m?.id;
        const res = await withDbRetry(() => pool.query(
          `INSERT INTO members (name, role, status, current_region, pos_x, pos_y, pos_z, detail, telemetry, total_built, last_seen)
           VALUES ($1, 'Builder', $2, $3, $4, $5, $6, $7, $8, $9, $10)
           ON CONFLICT(name) DO UPDATE SET
             status = excluded.status,
             current_region = CASE WHEN excluded.current_region != '' THEN excluded.current_region ELSE members.current_region END,
             pos_x = COALESCE(excluded.pos_x, members.pos_x),
             pos_y = COALESCE(excluded.pos_y, members.pos_y),
             pos_z = COALESCE(excluded.pos_z, members.pos_z),
             detail = CASE WHEN excluded.detail != '' THEN excluded.detail ELSE members.detail END,
             telemetry = CASE WHEN excluded.telemetry != '{}' THEN excluded.telemetry ELSE members.telemetry END,
             total_built = GREATEST(members.total_built, excluded.total_built),
             last_seen = excluded.last_seen
           RETURNING id`,
          [clean.name, clean.status, clean.current_region, clean.pos_x, clean.pos_y, clean.pos_z, clean.detail, clean.telemetryJson, clean.total_built, clean.last_seen]
        ), 3);
        return res.rows[0]?.id ?? clean.id;
      },
      async upsertMembers(members) {
        const batch = dedupeMembers(members);
        if (!batch.length) return [];
        const results = [];
        for (let start = 0; start < batch.length; start += PG_MEMBER_CHUNK) {
          const slice = batch.slice(start, start + PG_MEMBER_CHUNK);
          const values = new Array(slice.length * PG_MEMBER_COLS);
          const placeholders = new Array(slice.length);
          let p = 0;
          for (let idx = 0; idx < slice.length; idx++) {
            const m = slice[idx];
            placeholders[idx] = `($${p + 1}, 'Builder', $${p + 2}, $${p + 3}, $${p + 4}, $${p + 5}, $${p + 6}, $${p + 7}, $${p + 8}, $${p + 9}, $${p + 10})`;
            values[p++] = m.name;
            values[p++] = m.status;
            values[p++] = m.current_region;
            values[p++] = m.pos_x;
            values[p++] = m.pos_y;
            values[p++] = m.pos_z;
            values[p++] = m.detail;
            values[p++] = m.telemetryJson;
            values[p++] = m.total_built;
            values[p++] = m.last_seen;
          }
          const sql = `INSERT INTO members (name, role, status, current_region, pos_x, pos_y, pos_z, detail, telemetry, total_built, last_seen)
             VALUES ${placeholders.join(', ')}
             ON CONFLICT(name) DO UPDATE SET
               status = excluded.status,
               current_region = CASE WHEN excluded.current_region != '' THEN excluded.current_region ELSE members.current_region END,
               pos_x = COALESCE(excluded.pos_x, members.pos_x),
               pos_y = COALESCE(excluded.pos_y, members.pos_y),
               pos_z = COALESCE(excluded.pos_z, members.pos_z),
               detail = CASE WHEN excluded.detail != '' THEN excluded.detail ELSE members.detail END,
               telemetry = CASE WHEN excluded.telemetry != '{}' THEN excluded.telemetry ELSE members.telemetry END,
               total_built = GREATEST(members.total_built, excluded.total_built),
               last_seen = excluded.last_seen
             RETURNING id, name`;
          const res = await withDbRetry(() => pool.query(sql, values), 3);
          for (const row of res.rows) results.push({ id: Number(row.id), name: row.name });
        }
        return results;
      },
      async syncRegionSnapshot(r) {
        const clean = normalizeRegionRow(r);
        if (!clean) return;
        await withDbRetry(() => pool.query(
          `UPDATE regions
           SET placed_blocks = LEAST(total_blocks, $1),
               status = $2,
               assignee = $3,
               updated_at = $4
           WHERE id = $5`,
          [clean.placed_blocks, clean.status, clean.assignee, clean.updated_at, clean.id]
        ), 3);
      },
      async upsertRegions(regions) {
        const batch = dedupeRegions(regions);
        if (!batch.length) return;
        for (let start = 0; start < batch.length; start += PG_REGION_CHUNK) {
          const slice = batch.slice(start, start + PG_REGION_CHUNK);
          const values = new Array(slice.length * PG_REGION_COLS);
          const placeholders = new Array(slice.length);
          let p = 0;
          for (let idx = 0; idx < slice.length; idx++) {
            const r = slice[idx];
            placeholders[idx] = `($${p + 1}::text, $${p + 2}::integer, $${p + 3}::text, $${p + 4}::text, $${p + 5}::text)`;
            values[p++] = r.id;
            values[p++] = r.placed_blocks;
            values[p++] = r.status;
            values[p++] = r.assignee;
            values[p++] = r.updated_at;
          }
          const sql = `UPDATE regions AS r
             SET placed_blocks = LEAST(r.total_blocks, v.placed_blocks),
                 status = v.status,
                 assignee = v.assignee,
                 updated_at = v.updated_at
             FROM (VALUES ${placeholders.join(', ')}) AS v(id, placed_blocks, status, assignee, updated_at)
             WHERE r.id = v.id`;
          await withDbRetry(() => pool.query(sql, values), 3);
        }
      },
      async insertActivityLog(entry) {
        const res = await withDbRetry(() => pool.query(
          `INSERT INTO activity_logs (actor, action, region_id, detail, created_at)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [toSafeStr(entry?.actor || 'System'), toSafeStr(entry?.action), toSafeStr(entry?.region_id), toSafeStr(entry?.detail), toSafeStr(entry?.created_at || new Date().toISOString())]
        ), 3);
        return Number(res.rows[0]?.id || Date.now());
      },
      async insertSnapshot(s) {
        await withDbRetry(() => pool.query(
          `INSERT INTO progress_snapshots (ts, bpm, online, building, refilling, placed)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [toSafeStr(s?.ts || new Date().toISOString()), toNonNegInt(s?.bpm), toNonNegInt(s?.online), toNonNegInt(s?.building), toNonNegInt(s?.refilling), toNonNegInt(s?.placed)]
        ), 3);
      },
      async getSnapshotsSince(sinceIso, limit = 1500) {
        const safeLimit = toSafeLimit(limit, 1500, 10000);
        const res = await withDbRetry(() => pool.query(
          `SELECT ts, bpm, online, building, refilling, placed
           FROM (
             SELECT ts, bpm, online, building, refilling, placed
             FROM progress_snapshots
             WHERE ts >= $1
             ORDER BY ts DESC
             LIMIT $2
           ) sub
           ORDER BY ts ASC`,
          [toSafeStr(sinceIso), safeLimit]
        ), 3);
        return res.rows;
      },
      async pruneSnapshots(beforeIso) {
        await withDbRetry(() => pool.query('DELETE FROM progress_snapshots WHERE ts < $1', [toSafeStr(beforeIso)]), 3);
      },
      async listWaypoints() {
        const res = await withDbRetry(() => pool.query('SELECT * FROM waypoints ORDER BY id ASC LIMIT 200'), 3);
        return res.rows;
      },
      async insertWaypoint(wp) {
        const res = await withDbRetry(() => pool.query(
          `INSERT INTO waypoints (name, kind, x, y, z, note, created_by, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING *`,
          [toSafeStr(wp?.name), toSafeStr(wp?.kind || 'note'), toInt(wp?.x, 0), toInt(wp?.y, 319), toInt(wp?.z, 0), toSafeStr(wp?.note), toSafeStr(wp?.created_by || 'Manager'), toSafeStr(wp?.created_at || new Date().toISOString())]
        ), 3);
        return res.rows[0];
      },
      async updateWaypoint(id, wp) {
        const safeId = toSafeId(id);
        if (safeId == null) return null;
        const res = await withDbRetry(() => pool.query(
          `UPDATE waypoints
           SET name = $1, kind = $2, x = $3, y = $4, z = $5, note = $6
           WHERE id = $7
           RETURNING *`,
          [toSafeStr(wp?.name), toSafeStr(wp?.kind || 'note'), toInt(wp?.x, 0), toInt(wp?.y, 319), toInt(wp?.z, 0), toSafeStr(wp?.note), safeId]
        ), 3);
        return res.rows[0] || null;
      },
      async deleteWaypoint(id) {
        const safeId = toSafeId(id);
        if (safeId == null) return null;
        const res = await withDbRetry(() => pool.query('DELETE FROM waypoints WHERE id = $1 RETURNING *', [safeId]), 3);
        return res.rows[0] || null;
      },
      async listMapTiles() {
        const res = await withDbRetry(() => pool.query(
          'SELECT tile_key, tx, tz, data, block_count, updated_at FROM map_tiles ORDER BY tile_key ASC'
        ), 3);
        return res.rows;
      },
      async upsertMapTile(t) {
        const clean = normalizeMapTile(t);
        if (!clean) return;
        await withDbRetry(() => pool.query(
          `INSERT INTO map_tiles (tile_key, tx, tz, data, block_count, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (tile_key) DO UPDATE SET
             data = excluded.data,
             block_count = excluded.block_count,
             updated_at = excluded.updated_at`,
          [clean.tile_key, clean.tx, clean.tz, clean.data, clean.block_count, clean.updated_at]
        ), 3);
      },
      async upsertMapTiles(tiles) {
        const batch = dedupeMapTiles(tiles);
        if (!batch.length) return;
        let idx = 0;
        while (idx < batch.length) {
          const slice = [];
          let byteSum = 0;
          while (idx < batch.length && slice.length < PG_MAP_TILE_CHUNK) {
            const tile = batch[idx];
            const byteLen = tile.data.byteLength || tile.data.length || 0;
            if (slice.length > 0 && byteSum + byteLen > PG_MAP_TILE_MAX_BYTES) break;
            slice.push(tile);
            byteSum += byteLen;
            idx++;
          }
          const values = new Array(slice.length * PG_MAP_TILE_COLS);
          const placeholders = new Array(slice.length);
          let p = 0;
          for (let j = 0; j < slice.length; j++) {
            const t = slice[j];
            placeholders[j] = `($${p + 1}, $${p + 2}, $${p + 3}, $${p + 4}, $${p + 5}, $${p + 6})`;
            values[p++] = t.tile_key;
            values[p++] = t.tx;
            values[p++] = t.tz;
            values[p++] = t.data;
            values[p++] = t.block_count;
            values[p++] = t.updated_at;
          }
          const sql = `INSERT INTO map_tiles (tile_key, tx, tz, data, block_count, updated_at)
             VALUES ${placeholders.join(', ')}
             ON CONFLICT (tile_key) DO UPDATE SET
               data = excluded.data,
               block_count = excluded.block_count,
               updated_at = excluded.updated_at`;
          await withDbRetry(() => pool.query(sql, values), 3);
        }
      },
      async listMapSnapshotsMeta(limit = 80) {
        const safeLimit = toSafeLimit(limit, 80, 1000);
        const res = await withDbRetry(() => pool.query(
          `SELECT id, label, kind, created_at, total_blocks_1x1, placed_blocks, percent
           FROM (
             SELECT id, label, kind, created_at, total_blocks_1x1, placed_blocks, percent
             FROM map_snapshots
             ORDER BY created_at DESC, id DESC
             LIMIT $1
           ) sub
           ORDER BY created_at ASC, id ASC`,
          [safeLimit]
        ), 3);
        return res.rows.map(formatMapSnapshotMeta);
      },
      async getMapSnapshotById(id) {
        const safeId = toSafeId(id);
        if (safeId == null) return null;
        const res = await withDbRetry(() => pool.query(
          'SELECT id, label, kind, created_at, total_blocks_1x1, placed_blocks, percent, overview_data FROM map_snapshots WHERE id = $1',
          [safeId]
        ), 3);
        return res.rows[0] || null;
      },
      async insertMapSnapshot(snap) {
        const res = await withDbRetry(() => pool.query(
          `INSERT INTO map_snapshots (label, kind, created_at, total_blocks_1x1, placed_blocks, percent, overview_data)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id, label, kind, created_at, total_blocks_1x1, placed_blocks, percent`,
          [toSafeStr(snap?.label), toSafeStr(snap?.kind || 'auto'), toSafeStr(snap?.created_at || new Date().toISOString()), toNonNegInt(snap?.total_blocks_1x1, 0), toNonNegInt(snap?.placed_blocks, 0), toFiniteNum(snap?.percent, 0), snap?.overview_data]
        ), 3);
        return formatMapSnapshotMeta(res.rows[0]);
      },
      async deleteMapSnapshot(id) {
        const safeId = toSafeId(id);
        if (safeId == null) return null;
        const res = await withDbRetry(() => pool.query(
          'DELETE FROM map_snapshots WHERE id = $1 RETURNING id, label, kind, created_at, total_blocks_1x1, placed_blocks, percent',
          [safeId]
        ), 3);
        const r = res.rows[0];
        return r ? formatMapSnapshotMeta(r) : null;
      },
      async pruneAutoMapSnapshots(maxKeep = 48) {
        const safeKeep = toNonNegInt(maxKeep, 48);
        await withDbRetry(() => pool.query(
          `DELETE FROM map_snapshots
           WHERE kind = 'auto'
             AND id NOT IN (
               SELECT id FROM map_snapshots
               WHERE kind = 'auto'
               ORDER BY created_at DESC, id DESC
               LIMIT $1
             )`,
          [safeKeep]
        ), 3);
      },
      async close() {
        if (pgClosed) return;
        pgClosed = true;
        await pool.end();
      },
    };
  }

  // Local SQLite fallback
  const { DatabaseSync } = await import('node:sqlite');
  fs.mkdirSync(dataDir, { recursive: true });
  const sqlite = new DatabaseSync(path.join(dataDir, 'teambuild.db'));

  sqlite.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA cache_size = -16000;
    PRAGMA temp_store = MEMORY;
    PRAGMA busy_timeout = 5000;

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
    CREATE INDEX IF NOT EXISTS idx_regions_row_col ON regions (row, col);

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
    CREATE INDEX IF NOT EXISTS idx_supply_requests_status_id ON supply_requests (status ASC, id DESC);

    CREATE TABLE IF NOT EXISTS activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      region_id TEXT NOT NULL DEFAULT '',
      detail TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_activity_logs_created_at ON activity_logs (created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_activity_logs_region_id ON activity_logs (region_id, id DESC);

    CREATE TABLE IF NOT EXISTS built_cells (
      cell_key INTEGER PRIMARY KEY,
      px INTEGER NOT NULL,
      pz INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS progress_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts TEXT NOT NULL,
      bpm INTEGER NOT NULL DEFAULT 0,
      online INTEGER NOT NULL DEFAULT 0,
      building INTEGER NOT NULL DEFAULT 0,
      refilling INTEGER NOT NULL DEFAULT 0,
      placed INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_progress_snapshots_ts ON progress_snapshots (ts);

    CREATE TABLE IF NOT EXISTS waypoints (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'note',
      x INTEGER NOT NULL,
      y INTEGER NOT NULL DEFAULT 319,
      z INTEGER NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT 'Manager',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_waypoints_kind_id ON waypoints (kind, id);

    CREATE TABLE IF NOT EXISTS map_tiles (
      tile_key INTEGER PRIMARY KEY,
      tx INTEGER NOT NULL,
      tz INTEGER NOT NULL,
      data BLOB NOT NULL,
      block_count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_map_tiles_tx_tz ON map_tiles (tx, tz);

    CREATE TABLE IF NOT EXISTS map_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      label TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL DEFAULT 'auto',
      created_at TEXT NOT NULL,
      total_blocks_1x1 INTEGER NOT NULL DEFAULT 0,
      placed_blocks INTEGER NOT NULL DEFAULT 0,
      percent REAL NOT NULL DEFAULT 0,
      overview_data BLOB NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_map_snapshots_created ON map_snapshots (created_at, id);
    CREATE INDEX IF NOT EXISTS idx_map_snapshots_kind_created ON map_snapshots (kind, created_at DESC, id DESC);
  `);

  try { sqlite.exec("ALTER TABLE members ADD COLUMN telemetry TEXT NOT NULL DEFAULT '{}'"); } catch {}
  try { sqlite.exec('ALTER TABLE members ADD COLUMN total_built INTEGER NOT NULL DEFAULT 0'); } catch {}
  try { sqlite.exec('ALTER TABLE built_cells ADD COLUMN built_seq INTEGER'); } catch {}
  try { sqlite.exec('ALTER TABLE built_cells ADD COLUMN built_at TEXT'); } catch {}
  try { sqlite.exec("ALTER TABLE built_cells ADD COLUMN builder TEXT NOT NULL DEFAULT ''"); } catch {}
  try { sqlite.exec('CREATE INDEX IF NOT EXISTS idx_built_cells_seq ON built_cells (built_seq)'); } catch {}
  try { sqlite.exec('CREATE INDEX IF NOT EXISTS idx_built_cells_seq_key ON built_cells (built_seq, cell_key)'); } catch {}
  try { sqlite.exec('CREATE INDEX IF NOT EXISTS idx_built_cells_null_key ON built_cells (cell_key) WHERE built_seq IS NULL'); } catch {}

  function runInSqliteTx(fn) {
    sqlite.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      sqlite.exec('COMMIT');
      return out;
    } catch (err) {
      try { sqlite.exec('ROLLBACK'); } catch {}
      throw err;
    }
  }

  const missingSeqSqlite = sqlite.prepare('SELECT 1 FROM built_cells WHERE built_seq IS NULL LIMIT 1').get();
  if (missingSeqSqlite) {
    const maxRow = sqlite.prepare('SELECT COALESCE(MAX(built_seq), 0) AS max_seq FROM built_cells').get();
    let seqCursor = Number(maxRow?.max_seq || 0);
    const legacyRows = sqlite.prepare('SELECT cell_key FROM built_cells WHERE built_seq IS NULL ORDER BY rowid ASC').all();
    const upd = sqlite.prepare('UPDATE built_cells SET built_seq = ? WHERE cell_key = ?');
    runInSqliteTx(() => {
      for (const r of legacyRows) {
        upd.run(++seqCursor, r.cell_key);
      }
    });
  }

  const stmtCache = new Map();
  function getCachedStmt(sql) {
    let stmt = stmtCache.get(sql);
    if (stmt) {
      stmtCache.delete(sql);
      stmtCache.set(sql, stmt);
      return stmt;
    }
    stmt = sqlite.prepare(sql);
    if (stmtCache.size >= SQLITE_STMT_CACHE_MAX) {
      const oldestKey = stmtCache.keys().next().value;
      stmtCache.delete(oldestKey);
    }
    stmtCache.set(sql, stmt);
    return stmt;
  }

  const stmts = {
    listBuiltCellsOrdered: sqlite.prepare(
      `SELECT cell_key, px, pz, built_seq, built_at, builder
       FROM built_cells
       ORDER BY CASE WHEN built_seq IS NULL THEN 1 ELSE 0 END ASC, built_seq ASC, rowid ASC`
    ),
    insertBuiltCell: sqlite.prepare(
      'INSERT OR IGNORE INTO built_cells (cell_key, px, pz, built_seq, built_at, builder) VALUES (?, ?, ?, ?, ?, ?)'
    ),
    upsertMemberHeartbeat: sqlite.prepare(
      `INSERT INTO members (name, role, status, current_region, pos_x, pos_y, pos_z, detail, telemetry, total_built, last_seen)
       VALUES (?, 'Builder', ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET
         status = excluded.status,
         current_region = CASE WHEN excluded.current_region != '' THEN excluded.current_region ELSE members.current_region END,
         pos_x = COALESCE(excluded.pos_x, members.pos_x),
         pos_y = COALESCE(excluded.pos_y, members.pos_y),
         pos_z = COALESCE(excluded.pos_z, members.pos_z),
         detail = CASE WHEN excluded.detail != '' THEN excluded.detail ELSE members.detail END,
         telemetry = CASE WHEN excluded.telemetry != '{}' THEN excluded.telemetry ELSE members.telemetry END,
         total_built = MAX(members.total_built, excluded.total_built),
         last_seen = excluded.last_seen
       RETURNING id`
    ),
    syncRegionSnapshot: sqlite.prepare(
      `UPDATE regions
       SET placed_blocks = MIN(total_blocks, ?),
           status = ?,
           assignee = ?,
           updated_at = ?
       WHERE id = ?`
    ),
    insertActivityLog: sqlite.prepare(
      `INSERT INTO activity_logs (actor, action, region_id, detail, created_at)
       VALUES (?, ?, ?, ?, ?) RETURNING id`
    ),
    insertSnapshot: sqlite.prepare(
      `INSERT INTO progress_snapshots (ts, bpm, online, building, refilling, placed)
       VALUES (?, ?, ?, ?, ?, ?)`
    ),
    getSnapshotsSince: sqlite.prepare(
      `SELECT ts, bpm, online, building, refilling, placed
       FROM (
         SELECT ts, bpm, online, building, refilling, placed
         FROM progress_snapshots
         WHERE ts >= ?
         ORDER BY ts DESC
         LIMIT ?
       ) sub
       ORDER BY ts ASC`
    ),
    pruneSnapshots: sqlite.prepare('DELETE FROM progress_snapshots WHERE ts < ?'),
    listWaypoints: sqlite.prepare('SELECT * FROM waypoints ORDER BY id ASC LIMIT 200'),
    insertWaypoint: sqlite.prepare(
      `INSERT INTO waypoints (name, kind, x, y, z, note, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       RETURNING *`
    ),
    updateWaypoint: sqlite.prepare(
      `UPDATE waypoints
       SET name = ?, kind = ?, x = ?, y = ?, z = ?, note = ?
       WHERE id = ?
       RETURNING *`
    ),
    deleteWaypoint: sqlite.prepare('DELETE FROM waypoints WHERE id = ? RETURNING *'),
    listMapTiles: sqlite.prepare(
      'SELECT tile_key, tx, tz, data, block_count, updated_at FROM map_tiles ORDER BY tile_key ASC'
    ),
    upsertMapTile: sqlite.prepare(
      `INSERT INTO map_tiles (tile_key, tx, tz, data, block_count, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(tile_key) DO UPDATE SET
         data = excluded.data,
         block_count = excluded.block_count,
         updated_at = excluded.updated_at`
    ),
    listMapSnapshotsMeta: sqlite.prepare(
      `SELECT id, label, kind, created_at, total_blocks_1x1, placed_blocks, percent
       FROM (
         SELECT id, label, kind, created_at, total_blocks_1x1, placed_blocks, percent
         FROM map_snapshots
         ORDER BY created_at DESC, id DESC
         LIMIT ?
       ) sub
       ORDER BY created_at ASC, id ASC`
    ),
    getMapSnapshotById: sqlite.prepare(
      'SELECT id, label, kind, created_at, total_blocks_1x1, placed_blocks, percent, overview_data FROM map_snapshots WHERE id = ?'
    ),
    insertMapSnapshot: sqlite.prepare(
      `INSERT INTO map_snapshots (label, kind, created_at, total_blocks_1x1, placed_blocks, percent, overview_data)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       RETURNING id, label, kind, created_at, total_blocks_1x1, placed_blocks, percent`
    ),
    deleteMapSnapshot: sqlite.prepare(
      'DELETE FROM map_snapshots WHERE id = ? RETURNING id, label, kind, created_at, total_blocks_1x1, placed_blocks, percent'
    ),
    pruneAutoMapSnapshots: sqlite.prepare(
      `DELETE FROM map_snapshots
       WHERE kind = 'auto'
         AND id NOT IN (
           SELECT id FROM map_snapshots
           WHERE kind = 'auto'
           ORDER BY created_at DESC, id DESC
           LIMIT ?
         )`
    ),
  };

  let sqliteClosed = false;

  async function insertBuiltCellsSqlite(entries) {
    const normalized = normalizeBuiltCellEntries(entries);
    if (!normalized.length) return;
    runInSqliteTx(() => {
      for (const row of normalized) {
        stmts.insertBuiltCell.run(row[0], row[1], row[2], row[3], row[4], row[5]);
      }
    });
  }

  return {
    mode: 'sqlite',
    async all(sql, params = []) {
      return getCachedStmt(sql).all(...params);
    },
    async get(sql, params = []) {
      return getCachedStmt(sql).get(...params);
    },
    async run(sql, params = []) {
      return getCachedStmt(sql).run(...params);
    },
    async listBuiltCellsOrdered() {
      return stmts.listBuiltCellsOrdered.all();
    },
    insertBuiltCells: insertBuiltCellsSqlite,
    flushBuiltCells: insertBuiltCellsSqlite,
    async upsertMemberHeartbeat(m) {
      const clean = normalizeMemberRow(m);
      if (!clean) return m?.id;
      const row = stmts.upsertMemberHeartbeat.get(
        clean.name, clean.status, clean.current_region, clean.pos_x, clean.pos_y, clean.pos_z, clean.detail, clean.telemetryJson, clean.total_built, clean.last_seen
      );
      return row?.id ?? clean.id;
    },
    async upsertMembers(members) {
      const batch = dedupeMembers(members);
      if (!batch.length) return [];
      return runInSqliteTx(() => {
        const results = [];
        for (const m of batch) {
          const row = stmts.upsertMemberHeartbeat.get(
            m.name, m.status, m.current_region, m.pos_x, m.pos_y, m.pos_z, m.detail, m.telemetryJson, m.total_built, m.last_seen
          );
          if (row?.id != null) results.push({ id: Number(row.id), name: m.name });
        }
        return results;
      });
    },
    async syncRegionSnapshot(r) {
      const clean = normalizeRegionRow(r);
      if (!clean) return;
      stmts.syncRegionSnapshot.run(clean.placed_blocks, clean.status, clean.assignee, clean.updated_at, clean.id);
    },
    async upsertRegions(regions) {
      const batch = dedupeRegions(regions);
      if (!batch.length) return;
      runInSqliteTx(() => {
        for (const r of batch) {
          stmts.syncRegionSnapshot.run(r.placed_blocks, r.status, r.assignee, r.updated_at, r.id);
        }
      });
    },
    async insertActivityLog(entry) {
      const row = stmts.insertActivityLog.get(
        toSafeStr(entry?.actor || 'System'), toSafeStr(entry?.action), toSafeStr(entry?.region_id), toSafeStr(entry?.detail), toSafeStr(entry?.created_at || new Date().toISOString())
      );
      return Number(row?.id || Date.now());
    },
    async insertSnapshot(s) {
      stmts.insertSnapshot.run(
        toSafeStr(s?.ts || new Date().toISOString()), toNonNegInt(s?.bpm), toNonNegInt(s?.online), toNonNegInt(s?.building), toNonNegInt(s?.refilling), toNonNegInt(s?.placed)
      );
    },
    async getSnapshotsSince(sinceIso, limit = 1500) {
      return stmts.getSnapshotsSince.all(toSafeStr(sinceIso), toSafeLimit(limit, 1500, 10000));
    },
    async pruneSnapshots(beforeIso) {
      stmts.pruneSnapshots.run(toSafeStr(beforeIso));
    },
    async listWaypoints() {
      return stmts.listWaypoints.all();
    },
    async insertWaypoint(wp) {
      return stmts.insertWaypoint.get(
        toSafeStr(wp?.name), toSafeStr(wp?.kind || 'note'), toInt(wp?.x, 0), toInt(wp?.y, 319), toInt(wp?.z, 0), toSafeStr(wp?.note), toSafeStr(wp?.created_by || 'Manager'), toSafeStr(wp?.created_at || new Date().toISOString())
      );
    },
    async updateWaypoint(id, wp) {
      const safeId = toSafeId(id);
      if (safeId == null) return null;
      return stmts.updateWaypoint.get(
        toSafeStr(wp?.name), toSafeStr(wp?.kind || 'note'), toInt(wp?.x, 0), toInt(wp?.y, 319), toInt(wp?.z, 0), toSafeStr(wp?.note), safeId
      ) || null;
    },
    async deleteWaypoint(id) {
      const safeId = toSafeId(id);
      if (safeId == null) return null;
      return stmts.deleteWaypoint.get(safeId) || null;
    },
    async listMapTiles() {
      return stmts.listMapTiles.all();
    },
    async upsertMapTile(t) {
      const clean = normalizeMapTile(t);
      if (!clean) return;
      stmts.upsertMapTile.run(clean.tile_key, clean.tx, clean.tz, clean.data, clean.block_count, clean.updated_at);
    },
    async upsertMapTiles(tiles) {
      const batch = dedupeMapTiles(tiles);
      if (!batch.length) return;
      runInSqliteTx(() => {
        for (const t of batch) {
          stmts.upsertMapTile.run(t.tile_key, t.tx, t.tz, t.data, t.block_count, t.updated_at);
        }
      });
    },
    async listMapSnapshotsMeta(limit = 80) {
      return stmts.listMapSnapshotsMeta.all(toSafeLimit(limit, 80, 1000)).map(formatMapSnapshotMeta);
    },
    async getMapSnapshotById(id) {
      const safeId = toSafeId(id);
      if (safeId == null) return null;
      return stmts.getMapSnapshotById.get(safeId) || null;
    },
    async insertMapSnapshot(snap) {
      const r = stmts.insertMapSnapshot.get(
        toSafeStr(snap?.label), toSafeStr(snap?.kind || 'auto'), toSafeStr(snap?.created_at || new Date().toISOString()), toNonNegInt(snap?.total_blocks_1x1, 0), toNonNegInt(snap?.placed_blocks, 0), toFiniteNum(snap?.percent, 0), snap?.overview_data
      );
      return formatMapSnapshotMeta(r);
    },
    async deleteMapSnapshot(id) {
      const safeId = toSafeId(id);
      if (safeId == null) return null;
      const r = stmts.deleteMapSnapshot.get(safeId);
      return r ? formatMapSnapshotMeta(r) : null;
    },
    async pruneAutoMapSnapshots(maxKeep = 48) {
      stmts.pruneAutoMapSnapshots.run(toNonNegInt(maxKeep, 48));
    },
    async close() {
      if (sqliteClosed) return;
      sqliteClosed = true;
      stmtCache.clear();
      sqlite.close();
    },
  };
}
