import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const { Pool } = pg;

function toPgSql(sql) {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

function isTransientPoolErr(err) {
  const msg = String(err?.message || err || '');
  return err?.code === '53300'
    || err?.code === '57P01'
    || err?.code === '57P03'
    || err?.code === '08000'
    || err?.code === '08003'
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

      CREATE TABLE IF NOT EXISTS activity_logs (
        id SERIAL PRIMARY KEY,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        region_id TEXT NOT NULL DEFAULT '',
        detail TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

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

      CREATE TABLE IF NOT EXISTS map_tiles (
        tile_key INTEGER PRIMARY KEY,
        tx INTEGER NOT NULL,
        tz INTEGER NOT NULL,
        data BYTEA NOT NULL,
        block_count INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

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
      async insertBuiltCells(entries) {
        if (!entries.length) return;
        const CHUNK = 400;
        for (let start = 0; start < entries.length; start += CHUNK) {
          const slice = entries.slice(start, start + CHUNK);
          const values = [];
          const placeholders = [];
          let i = 0;
          for (const entry of slice) {
            const px = entry[0];
            const pz = entry[1];
            if (!Number.isInteger(px) || !Number.isInteger(pz) || px < 0 || px >= 704 || pz < 0 || pz >= 464) continue;
            const key = (px << 10) | pz;
            const builtSeq = entry.length >= 3 && entry[2] != null && entry[2] !== '' && typeof entry[2] !== 'boolean' && Number.isFinite(Number(entry[2]))
              ? Number(entry[2])
              : null;
            const builtAt = entry.length >= 4 && entry[3] ? String(entry[3]) : null;
            const builder = entry.length >= 5 && entry[4] ? String(entry[4]).slice(0, 64) : '';
            placeholders.push(`($${++i}, $${++i}, $${++i}, $${++i}, $${++i}, $${++i})`);
            values.push(key, px, pz, builtSeq, builtAt, builder);
          }
          if (!values.length) continue;
          const sql = `INSERT INTO built_cells (cell_key, px, pz, built_seq, built_at, builder)
             VALUES ${placeholders.join(', ')}
             ON CONFLICT (cell_key) DO NOTHING`;
          await withDbRetry(() => pool.query(sql, values), 3);
        }
      },
      async upsertMemberHeartbeat(m) {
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
          [m.name, m.status, m.current_region, m.pos_x, m.pos_y, m.pos_z, m.detail, m.telemetryJson, m.total_built, m.last_seen]
        ), 3);
        return res.rows[0]?.id ?? m.id;
      },
      async syncRegionSnapshot(r) {
        await withDbRetry(() => pool.query(
          `UPDATE regions
           SET placed_blocks = LEAST(total_blocks, $1),
               status = $2,
               assignee = $3,
               updated_at = $4
           WHERE id = $5`,
          [Math.round(Math.max(0, Number(r.placed_blocks) || 0)), r.status, r.assignee || '', r.updated_at, r.id]
        ), 3);
      },
      async insertActivityLog(entry) {
        const res = await withDbRetry(() => pool.query(
          `INSERT INTO activity_logs (actor, action, region_id, detail, created_at)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [entry.actor, entry.action, entry.region_id, entry.detail, entry.created_at]
        ), 3);
        return Number(res.rows[0]?.id || Date.now());
      },
      async insertSnapshot(s) {
        await withDbRetry(() => pool.query(
          `INSERT INTO progress_snapshots (ts, bpm, online, building, refilling, placed)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [s.ts, s.bpm, s.online, s.building, s.refilling, s.placed]
        ), 3);
      },
      async getSnapshotsSince(sinceIso, limit = 1500) {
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
          [sinceIso, limit]
        ), 3);
        return res.rows;
      },
      async pruneSnapshots(beforeIso) {
        await withDbRetry(() => pool.query('DELETE FROM progress_snapshots WHERE ts < $1', [beforeIso]), 3);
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
          [wp.name, wp.kind, wp.x, wp.y, wp.z, wp.note, wp.created_by, wp.created_at]
        ), 3);
        return res.rows[0];
      },
      async updateWaypoint(id, wp) {
        const res = await withDbRetry(() => pool.query(
          `UPDATE waypoints
           SET name = $1, kind = $2, x = $3, y = $4, z = $5, note = $6
           WHERE id = $7
           RETURNING *`,
          [wp.name, wp.kind, wp.x, wp.y, wp.z, wp.note, id]
        ), 3);
        return res.rows[0] || null;
      },
      async deleteWaypoint(id) {
        const res = await withDbRetry(() => pool.query('DELETE FROM waypoints WHERE id = $1 RETURNING *', [id]), 3);
        return res.rows[0] || null;
      },
      async listMapTiles() {
        const res = await withDbRetry(() => pool.query(
          'SELECT tile_key, tx, tz, data, block_count, updated_at FROM map_tiles ORDER BY tile_key ASC'
        ), 3);
        return res.rows;
      },
      async upsertMapTile(t) {
        await withDbRetry(() => pool.query(
          `INSERT INTO map_tiles (tile_key, tx, tz, data, block_count, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (tile_key) DO UPDATE SET
             data = excluded.data,
             block_count = excluded.block_count,
             updated_at = excluded.updated_at`,
          [t.tile_key, t.tx, t.tz, t.data, t.block_count, t.updated_at]
        ), 3);
      },
      async listMapSnapshotsMeta(limit = 80) {
        const res = await withDbRetry(() => pool.query(
          `SELECT id, label, kind, created_at, total_blocks_1x1, placed_blocks, percent
           FROM (
             SELECT id, label, kind, created_at, total_blocks_1x1, placed_blocks, percent
             FROM map_snapshots
             ORDER BY created_at DESC, id DESC
             LIMIT $1
           ) sub
           ORDER BY created_at ASC, id ASC`,
          [limit]
        ), 3);
        return res.rows.map((r) => ({
          id: Number(r.id),
          label: r.label || '',
          kind: r.kind || 'auto',
          created_at: r.created_at,
          total_blocks_1x1: Number(r.total_blocks_1x1 || 0),
          placed_blocks: Number(r.placed_blocks || 0),
          percent: Number(r.percent || 0),
        }));
      },
      async getMapSnapshotById(id) {
        const res = await withDbRetry(() => pool.query(
          'SELECT id, label, kind, created_at, total_blocks_1x1, placed_blocks, percent, overview_data FROM map_snapshots WHERE id = $1',
          [id]
        ), 3);
        return res.rows[0] || null;
      },
      async insertMapSnapshot(snap) {
        const res = await withDbRetry(() => pool.query(
          `INSERT INTO map_snapshots (label, kind, created_at, total_blocks_1x1, placed_blocks, percent, overview_data)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id, label, kind, created_at, total_blocks_1x1, placed_blocks, percent`,
          [snap.label || '', snap.kind || 'auto', snap.created_at, snap.total_blocks_1x1 || 0, snap.placed_blocks || 0, snap.percent || 0, snap.overview_data]
        ), 3);
        const r = res.rows[0];
        return {
          id: Number(r.id),
          label: r.label || '',
          kind: r.kind || 'auto',
          created_at: r.created_at,
          total_blocks_1x1: Number(r.total_blocks_1x1 || 0),
          placed_blocks: Number(r.placed_blocks || 0),
          percent: Number(r.percent || 0),
        };
      },
      async deleteMapSnapshot(id) {
        const res = await withDbRetry(() => pool.query(
          'DELETE FROM map_snapshots WHERE id = $1 RETURNING id, label, kind, created_at, total_blocks_1x1, placed_blocks, percent',
          [id]
        ), 3);
        const r = res.rows[0];
        if (!r) return null;
        return {
          id: Number(r.id),
          label: r.label || '',
          kind: r.kind || 'auto',
          created_at: r.created_at,
          total_blocks_1x1: Number(r.total_blocks_1x1 || 0),
          placed_blocks: Number(r.placed_blocks || 0),
          percent: Number(r.percent || 0),
        };
      },
      async pruneAutoMapSnapshots(maxKeep = 48) {
        await withDbRetry(() => pool.query(
          `DELETE FROM map_snapshots
           WHERE kind = 'auto'
             AND id NOT IN (
               SELECT id FROM map_snapshots
               WHERE kind = 'auto'
               ORDER BY created_at DESC, id DESC
               LIMIT $1
             )`,
          [maxKeep]
        ), 3);
      },
      async close() {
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

    CREATE TABLE IF NOT EXISTS map_tiles (
      tile_key INTEGER PRIMARY KEY,
      tx INTEGER NOT NULL,
      tz INTEGER NOT NULL,
      data BLOB NOT NULL,
      block_count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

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
  `);

  try { sqlite.exec("ALTER TABLE members ADD COLUMN telemetry TEXT NOT NULL DEFAULT '{}'"); } catch {}
  try { sqlite.exec('ALTER TABLE members ADD COLUMN total_built INTEGER NOT NULL DEFAULT 0'); } catch {}
  try { sqlite.exec('ALTER TABLE built_cells ADD COLUMN built_seq INTEGER'); } catch {}
  try { sqlite.exec('ALTER TABLE built_cells ADD COLUMN built_at TEXT'); } catch {}
  try { sqlite.exec("ALTER TABLE built_cells ADD COLUMN builder TEXT NOT NULL DEFAULT ''"); } catch {}
  try { sqlite.exec('CREATE INDEX IF NOT EXISTS idx_built_cells_seq ON built_cells (built_seq)'); } catch {}

  const missingSeqSqlite = sqlite.prepare('SELECT 1 FROM built_cells WHERE built_seq IS NULL LIMIT 1').get();
  if (missingSeqSqlite) {
    const maxRow = sqlite.prepare('SELECT COALESCE(MAX(built_seq), 0) AS max_seq FROM built_cells').get();
    let seqCursor = Number(maxRow?.max_seq || 0);
    const legacyRows = sqlite.prepare('SELECT cell_key FROM built_cells WHERE built_seq IS NULL ORDER BY rowid ASC').all();
    const upd = sqlite.prepare('UPDATE built_cells SET built_seq = ? WHERE cell_key = ?');
    sqlite.exec('BEGIN');
    try {
      for (const r of legacyRows) {
        upd.run(++seqCursor, r.cell_key);
      }
      sqlite.exec('COMMIT');
    } catch (err) {
      sqlite.exec('ROLLBACK');
      throw err;
    }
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

  return {
    mode: 'sqlite',
    async all(sql, params = []) {
      return sqlite.prepare(sql).all(...params);
    },
    async get(sql, params = []) {
      return sqlite.prepare(sql).get(...params);
    },
    async run(sql, params = []) {
      return sqlite.prepare(sql).run(...params);
    },
    async listBuiltCellsOrdered() {
      return stmts.listBuiltCellsOrdered.all();
    },
    async insertBuiltCells(entries) {
      if (!entries.length) return;
      sqlite.exec('BEGIN');
      try {
        for (const entry of entries) {
          const px = entry[0];
          const pz = entry[1];
          if (!Number.isInteger(px) || !Number.isInteger(pz) || px < 0 || px >= 704 || pz < 0 || pz >= 464) continue;
          const builtSeq = entry.length >= 3 && entry[2] != null && entry[2] !== '' && typeof entry[2] !== 'boolean' && Number.isFinite(Number(entry[2]))
            ? Number(entry[2])
            : null;
          const builtAt = entry.length >= 4 && entry[3] ? String(entry[3]) : null;
          const builder = entry.length >= 5 && entry[4] ? String(entry[4]).slice(0, 64) : '';
          stmts.insertBuiltCell.run((px << 10) | pz, px, pz, builtSeq, builtAt, builder);
        }
        sqlite.exec('COMMIT');
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },
    async upsertMemberHeartbeat(m) {
      const row = stmts.upsertMemberHeartbeat.get(
        m.name, m.status, m.current_region, m.pos_x, m.pos_y, m.pos_z, m.detail, m.telemetryJson, m.total_built, m.last_seen
      );
      return row?.id ?? m.id;
    },
    async syncRegionSnapshot(r) {
      stmts.syncRegionSnapshot.run(Math.round(Math.max(0, Number(r.placed_blocks) || 0)), r.status, r.assignee || '', r.updated_at, r.id);
    },
    async insertActivityLog(entry) {
      const row = stmts.insertActivityLog.get(entry.actor, entry.action, entry.region_id, entry.detail, entry.created_at);
      return Number(row?.id || Date.now());
    },
    async insertSnapshot(s) {
      stmts.insertSnapshot.run(s.ts, s.bpm, s.online, s.building, s.refilling, s.placed);
    },
    async getSnapshotsSince(sinceIso, limit = 1500) {
      return stmts.getSnapshotsSince.all(sinceIso, limit);
    },
    async pruneSnapshots(beforeIso) {
      stmts.pruneSnapshots.run(beforeIso);
    },
    async listWaypoints() {
      return stmts.listWaypoints.all();
    },
    async insertWaypoint(wp) {
      return stmts.insertWaypoint.get(wp.name, wp.kind, wp.x, wp.y, wp.z, wp.note, wp.created_by, wp.created_at);
    },
    async updateWaypoint(id, wp) {
      return stmts.updateWaypoint.get(wp.name, wp.kind, wp.x, wp.y, wp.z, wp.note, id) || null;
    },
    async deleteWaypoint(id) {
      return stmts.deleteWaypoint.get(id) || null;
    },
    async listMapTiles() {
      return stmts.listMapTiles.all();
    },
    async upsertMapTile(t) {
      stmts.upsertMapTile.run(t.tile_key, t.tx, t.tz, t.data, t.block_count, t.updated_at);
    },
    async listMapSnapshotsMeta(limit = 80) {
      return stmts.listMapSnapshotsMeta.all(limit).map((r) => ({
        id: Number(r.id),
        label: r.label || '',
        kind: r.kind || 'auto',
        created_at: r.created_at,
        total_blocks_1x1: Number(r.total_blocks_1x1 || 0),
        placed_blocks: Number(r.placed_blocks || 0),
        percent: Number(r.percent || 0),
      }));
    },
    async getMapSnapshotById(id) {
      return stmts.getMapSnapshotById.get(id) || null;
    },
    async insertMapSnapshot(snap) {
      const r = stmts.insertMapSnapshot.get(
        snap.label || '', snap.kind || 'auto', snap.created_at, snap.total_blocks_1x1 || 0, snap.placed_blocks || 0, snap.percent || 0, snap.overview_data
      );
      return {
        id: Number(r.id),
        label: r.label || '',
        kind: r.kind || 'auto',
        created_at: r.created_at,
        total_blocks_1x1: Number(r.total_blocks_1x1 || 0),
        placed_blocks: Number(r.placed_blocks || 0),
        percent: Number(r.percent || 0),
      };
    },
    async deleteMapSnapshot(id) {
      const r = stmts.deleteMapSnapshot.get(id);
      if (!r) return null;
      return {
        id: Number(r.id),
        label: r.label || '',
        kind: r.kind || 'auto',
        created_at: r.created_at,
        total_blocks_1x1: Number(r.total_blocks_1x1 || 0),
        placed_blocks: Number(r.placed_blocks || 0),
        percent: Number(r.percent || 0),
      };
    },
    async pruneAutoMapSnapshots(maxKeep = 48) {
      stmts.pruneAutoMapSnapshots.run(maxKeep);
    },
    async close() {
      sqlite.close();
    },
  };
}
