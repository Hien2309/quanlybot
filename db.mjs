import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const { Pool } = pg;

function toPgSql(sql) {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

export async function createDb({ dataDir }) {
  const databaseUrl = (process.env.DATABASE_URL || '').trim();

  if (databaseUrl) {
    const pool = new Pool({
      connectionString: databaseUrl,
      ssl: { rejectUnauthorized: false },
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    });
    pool.on('error', (err) => {
      console.error('Postgres pool error:', err?.message || err);
    });

    await pool.query(`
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
        pz INTEGER NOT NULL
      );
    `);

    return {
      mode: 'postgres',
      async all(sql, params = []) {
        const res = await pool.query(toPgSql(sql), params);
        return res.rows;
      },
      async get(sql, params = []) {
        const res = await pool.query(toPgSql(sql), params);
        return res.rows[0] || undefined;
      },
      async run(sql, params = []) {
        return pool.query(toPgSql(sql), params);
      },
      async insertBuiltCells(pairs) {
        if (!pairs.length) return;
        const CHUNK = 500;
        for (let start = 0; start < pairs.length; start += CHUNK) {
          const slice = pairs.slice(start, start + CHUNK);
          const values = [];
          const placeholders = [];
          let i = 0;
          for (const [px, pz] of slice) {
            const key = (px << 10) | pz;
            placeholders.push(`($${++i}, $${++i}, $${++i})`);
            values.push(key, px, pz);
          }
          await pool.query(
            `INSERT INTO built_cells (cell_key, px, pz) VALUES ${placeholders.join(', ')} ON CONFLICT (cell_key) DO NOTHING`,
            values
          );
        }
      },
      async updateRegionHeartbeat({ regionId, delta, placedBlocks, botStatus, botName, updatedAt }) {
        if (placedBlocks !== undefined) {
          const clamped = Math.max(0, Number(placedBlocks) || 0);
          const res = await pool.query(
            `UPDATE regions
             SET placed_blocks = LEAST(total_blocks, $1),
                 status = CASE WHEN LEAST(total_blocks, $1) >= total_blocks THEN 'done'
                               WHEN $2 = 'building' AND status = 'todo' THEN 'in_progress'
                               ELSE status END,
                 assignee = CASE WHEN assignee = '' AND $2 = 'building' THEN $3 ELSE assignee END,
                 updated_at = $4
             WHERE id = $5
             RETURNING id, placed_blocks, total_blocks, status`,
            [clamped, botStatus, botName, updatedAt, regionId]
          );
          return res.rows[0] || null;
        } else {
          const d = Math.max(0, Number(delta) || 0);
          const res = await pool.query(
            `UPDATE regions
             SET placed_blocks = LEAST(total_blocks, placed_blocks + $1),
                 status = CASE WHEN LEAST(total_blocks, placed_blocks + $1) >= total_blocks THEN 'done'
                               WHEN $2 = 'building' AND status = 'todo' THEN 'in_progress'
                               ELSE status END,
                 assignee = CASE WHEN assignee = '' AND $2 = 'building' THEN $3 ELSE assignee END,
                 updated_at = $4
             WHERE id = $5
             RETURNING id, placed_blocks, total_blocks, status`,
            [d, botStatus, botName, updatedAt, regionId]
          );
          return res.rows[0] || null;
        }
      },
    };
  }

  // Local SQLite fallback
  const { DatabaseSync } = await import('node:sqlite');
  fs.mkdirSync(dataDir, { recursive: true });
  const sqlite = new DatabaseSync(path.join(dataDir, 'teambuild.db'));

  sqlite.exec(`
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

  try { sqlite.exec("ALTER TABLE members ADD COLUMN telemetry TEXT NOT NULL DEFAULT '{}'"); } catch {}
  try { sqlite.exec('ALTER TABLE members ADD COLUMN total_built INTEGER NOT NULL DEFAULT 0'); } catch {}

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
    async insertBuiltCells(pairs) {
      if (!pairs.length) return;
      const stmt = sqlite.prepare('INSERT OR IGNORE INTO built_cells (cell_key, px, pz) VALUES (?, ?, ?)');
      sqlite.exec('BEGIN');
      try {
        for (const [px, pz] of pairs) {
          stmt.run((px << 10) | pz, px, pz);
        }
        sqlite.exec('COMMIT');
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },
    async updateRegionHeartbeat({ regionId, delta, placedBlocks, botStatus, botName, updatedAt }) {
      if (placedBlocks !== undefined) {
        const clamped = Math.max(0, Number(placedBlocks) || 0);
        sqlite.prepare(
          `UPDATE regions
           SET placed_blocks = MIN(total_blocks, ?),
               status = CASE WHEN MIN(total_blocks, ?) >= total_blocks THEN 'done'
                             WHEN ? = 'building' AND status = 'todo' THEN 'in_progress'
                             ELSE status END,
               assignee = CASE WHEN assignee = '' AND ? = 'building' THEN ? ELSE assignee END,
               updated_at = ?
           WHERE id = ?`
        ).run(clamped, clamped, botStatus, botStatus, botName, updatedAt, regionId);
      } else {
        const d = Math.max(0, Number(delta) || 0);
        sqlite.prepare(
          `UPDATE regions
           SET placed_blocks = MIN(total_blocks, placed_blocks + ?),
               status = CASE WHEN MIN(total_blocks, placed_blocks + ?) >= total_blocks THEN 'done'
                             WHEN ? = 'building' AND status = 'todo' THEN 'in_progress'
                             ELSE status END,
               assignee = CASE WHEN assignee = '' AND ? = 'building' THEN ? ELSE assignee END,
               updated_at = ?
           WHERE id = ?`
        ).run(d, d, botStatus, botStatus, botName, updatedAt, regionId);
      }
      return sqlite.prepare('SELECT id, placed_blocks, total_blocks, status FROM regions WHERE id = ?').get(regionId) || null;
    },
  };
}
