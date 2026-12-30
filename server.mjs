import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompress, brotliCompressSync, constants as zlibConstants, gunzipSync, gzip, gzipSync } from 'node:zlib';
import { createDb } from './db.mjs';

const brotliCompressAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3080);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const LOGORENDER_FILE = path.join(DATA_DIR, 'logorender.json');
let logoRenderState = null;
try {
  if (fs.existsSync(LOGORENDER_FILE)) {
    logoRenderState = JSON.parse(fs.readFileSync(LOGORENDER_FILE, 'utf8'));
  }
} catch {
  logoRenderState = null;
}
const PUBLIC_DIR = path.join(__dirname, 'public');
const SEED_PATH = path.join(__dirname, 'data', 'regions_seed.json');

const MAP_IMG_W = 704;
const MAP_IMG_H = 464;
const MAP_MIN_X = -2816;
const MAP_MIN_Z = -1856;
const MAP_W = 5632;
const MAP_H = 3712;
const TILE_SIZE = 256;
const TILES_X = 22;
const TILES_Z = 15;
const TILE_BYTES = 65536; // 256*256 * 1 byte (r8: colorId<<2 | shade)
const LEGACY_TILE_BYTES_V1 = 16384; // legacy 2-bit format
const OVERVIEW_SCALE = 4;
const OVERVIEW_W = MAP_W / OVERVIEW_SCALE; // 1408
const OVERVIEW_H = MAP_H / OVERVIEW_SCALE; // 928
const MAX_HEARTBEAT_BLOCKS = 6000;
const MAX_SSE_PATCH_BLOCKS = 120;
const MAX_HEARTBEAT_CHUNKS = 96;
const MAX_RAW_BODY_BYTES = 1024 * 1024;
const MAX_DECOMPRESSED_BODY_BYTES = 2 * 1024 * 1024;
const MAX_SURFACE_CHUNKS_GZ_BYTES = 256 * 1024;
const MAX_BATCH_TILES = 16;
const TILE_GZIP_LEVEL = 4;
const TILE_BROTLI_QUALITY = 5;
const TILE_BATCH_BROTLI_QUALITY = 4;
const TILE_BATCH_CACHE_MAX = 16;
const HISTORY_CACHE_RANGES = 3;
const BOT_HISTORY_CACHE_MAX = 64;
const FAST_FLUSH_DELAY_MS = 1200;
const TILE_FLUSH_MIN_INTERVAL_MS = 3500;
const LEGACY_CODE_TO_R8 = new Uint8Array([0, 253, 250, 45]);
const BOT_ONLINE_WINDOW_MS = 45000;
const SSE_PING_INTERVAL_MS = 30000;
const SSE_PATCH_COALESCE_MS = 800;
const SSE_REPLAY_MAX_EVENTS = 180;
const SSE_REPLAY_MAX_BYTES = 512 * 1024;
const MAX_SSE_CLIENTS = 64;
const MAX_HEARTBEAT_CELLS = 3000;
const CELLS_LOG_MAX = 8000;
const BODY_READ_TIMEOUT_MS = 15000;
const SPEED_SAMPLE_INTERVAL_MS = 30000;
const SPEED_HISTORY_MAX = 60;
const SNAPSHOT_INTERVAL_MS = 60000;
const SNAPSHOT_RETENTION_MS = 24 * 60 * 60 * 1000;
const OFFLINE_BOT_PRUNE_MS = 24 * 60 * 60 * 1000;
const HEALTH_DB_FORCE_THROTTLE_MS = 30_000;
const SERVER_BOOT_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const DISCORD_WEBHOOK_URL = (process.env.DISCORD_WEBHOOK_URL || '').trim();
const DISCORD_ALERT_COOLDOWN_MS = 5 * 60 * 1000;
const MANAGER_PIN = (process.env.MANAGER_PIN || '').trim();
const BOT_TOKEN = (process.env.BOT_TOKEN || '').trim();
const ALLOWED_ORIGINS = new Set(
  (process.env.ALLOWED_ORIGIN || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean)
);
const PUBLIC_ROOT = path.resolve(PUBLIC_DIR) + path.sep;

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
const mapTiles = new Map(); // tileKey -> { tile_key, tx, tz, buf: Uint8Array(65536), blockCount, version, updatedAt, gzipCache, brCache }
const tileGzInFlight = new Map();
const tileBrInFlight = new Map();
const tileBatchEncodedCache = new Map(); // canonicalKey -> { etag, br, gz, tileCount }
const tileBatchCompressInFlight = new Map();
let cachedTileIndexResp = null; // { etag, raw, br, gz }
const dirtyMembers = new Set();
const dirtyRegions = new Set();
const dirtyCells = new Map();
const dirtyTiles = new Set();
let totalBlocks1x1 = 0;
const overviewBuf = new Uint8Array(OVERVIEW_W * OVERVIEW_H);
const dirtyOverviewTiles = new Set();
const overviewFreqScratch = new Uint8Array(256);
const overviewTouchedScratch = new Uint8Array(OVERVIEW_SCALE * OVERVIEW_SCALE);
let overviewGzipCache = null;
let overviewBrCache = null;
let overviewVersion = 0;
const AUTO_SNAPSHOT_INTERVAL_MS = 2 * 60 * 60 * 1000;
const AUTO_SNAPSHOT_MIN_DELTA_BLOCKS = 2048;
const MAX_AUTO_MAP_SNAPSHOTS = 48;
const MAX_MANUAL_MAP_SNAPSHOTS = 30;
const MAP_SNAPSHOT_BLOB_CACHE_MAX = 4;
let mapSnapshotsMeta = [];
const mapSnapshotBlobCache = new Map();
let lastAutoSnapshotMs = 0;
let lastAutoSnapshotBlocks = 0;
let lastAutoSnapshotPlaced = 0;
let autoSnapshotInFlight = false;
const explicitOfflineAtMap = new Map();
const STRANGER_TTL_MS = 45_000;
const STRANGER_LOG_COOLDOWN_MS = 5 * 60 * 1000;
const MAX_NEARBY_PLAYERS_PER_HB = 24;
const nearbyStrangersMap = new Map(); // lowerName -> { name, x, y, z, dist, region_id, spotted_by, last_seen, last_seen_ms }
const strangerLogCooldowns = new Map(); // lowerName -> lastLoggedMs

function getKnownMemberNamesLower() {
  const set = new Set();
  for (const key of membersMap.keys()) {
    set.add(String(key).toLowerCase());
  }
  return set;
}

function getActiveStrangers(nowMs = Date.now()) {
  if (nearbyStrangersMap.size === 0) return [];
  const knownLower = getKnownMemberNamesLower();
  const list = [];
  for (const [k, s] of nearbyStrangersMap.entries()) {
    if (!s || (nowMs - s.last_seen_ms) > STRANGER_TTL_MS || knownLower.has(String(s.name || '').trim().toLowerCase())) {
      nearbyStrangersMap.delete(k);
      continue;
    }
    list.push({
      name: s.name,
      x: s.x,
      y: s.y,
      z: s.z,
      dist: s.dist,
      region_id: s.region_id,
      spotted_by: s.spotted_by,
      last_seen: s.last_seen,
    });
  }
  list.sort((a, b) => a.name.localeCompare(b.name));
  return list;
}
const builtTimelineFlat = []; // stride 4: [px, pz, tsMs (0 = legacy), builderIdx (0 = legacy/unknown)]
const builderDict = [''];
const builderIdxMap = new Map([['', 0]]);
const builderCountsMap = new Map();
let maxBuiltSeq = 0;
let timelineTimedCount = 0;
let timelineLegacyCount = 0;
let timelineFirstTs = 0;
let timelineLastTs = 0;
let cellsVersion = 0;
const recentCellsLog = [];
let cachedFullCellsFlat = null;
let cachedFullCellsFlatVersion = -1;
let cachedFlatCellsJson = null;
let cachedFlatCellsJsonVersion = -1;
let cachedBootstrapFullResp = null;
let cachedBuiltCellsFullResp = null;
let cachedStateResp = null;
let cachedDailyDayCounts = null;
let cachedDailyDayCountsVersion = -1;
let cachedDailyDayCountsLegacy = -1;
let cachedDailyDayCountsTimed = -1;
let lastBroadcastSummaryKey = '';
let lastBroadcastLogId = 0;
let lastSpeedBroadcastActive = false;
const replayEncodedCache = new Map();
const REPLAY_CACHE_MAX = 12;
const historyEncodedCache = new Map(); // range -> { etag, version, remBlocks, raw, br, gz }
const botHistoryEncodedCache = new Map(); // botName -> { etag, ver, online, raw, br, gz }
const botMetaVerMap = new Map(); // botName -> integer version (bumped on member mutation or sample push)
let speedHistoryVersion = 0;
let stateRevision = 0;
let suppliesCache = [];
let logsCache = [];
let waypointsCache = [];
let longSnapshots = [];
let nextTempMemberId = -1;

async function hydrateMemoryFromDb() {
  const since24h = new Date(Date.now() - SNAPSHOT_RETENTION_MS).toISOString();
  // Sequential reads use only 1 pooled connection on startup (prevents Supabase EMAXCONNSESSION during Render rolling deploys)
  const regionsRows = await db.all('SELECT * FROM regions ORDER BY row ASC, col ASC');
  const membersRows = await db.all('SELECT * FROM members ORDER BY name ASC');
  const suppliesRows = await db.all('SELECT * FROM supply_requests ORDER BY status ASC, id DESC LIMIT 100');
  const logsRows = await db.all('SELECT * FROM activity_logs ORDER BY id DESC LIMIT 50');
  const cellRows = typeof db.listBuiltCellsOrdered === 'function'
    ? await db.listBuiltCellsOrdered()
    : await db.all('SELECT cell_key, px, pz FROM built_cells');
  const wpRows = typeof db.listWaypoints === 'function' ? await db.listWaypoints() : [];
  const snapRows = typeof db.getSnapshotsSince === 'function' ? await db.getSnapshotsSince(since24h, 1500) : [];
  const tileRows = typeof db.listMapTiles === 'function' ? await db.listMapTiles() : [];
  const mapSnapRows = typeof db.listMapSnapshotsMeta === 'function' ? await db.listMapSnapshotsMeta(80) : [];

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
  lastBroadcastLogId = logsRows.reduce((mx, l) => Math.max(mx, Number(l?.id) || 0), 0);

  builtCellMap.clear();
  builtTimelineFlat.length = 0;
  builderDict.length = 1;
  builderDict[0] = '';
  builderIdxMap.clear();
  builderIdxMap.set('', 0);
  builderCountsMap.clear();
  maxBuiltSeq = 0;
  timelineTimedCount = 0;
  timelineLegacyCount = 0;
  timelineFirstTs = 0;
  timelineLastTs = 0;
  recentCellsLog.length = 0;
  for (const c of cellRows) {
    const px = Number(c.px);
    const pz = Number(c.pz);
    builtCellMap.set(Number(c.cell_key), [px, pz]);
    const seq = c.built_seq != null && Number.isFinite(Number(c.built_seq)) ? Number(c.built_seq) : 0;
    if (seq > maxBuiltSeq) maxBuiltSeq = seq;
    const rawTs = c.built_at ? Date.parse(c.built_at) : NaN;
    const tsMs = !Number.isNaN(rawTs) && rawTs > 0 ? Math.floor(rawTs) : 0;
    const builder = c.builder ? String(c.builder).trim().slice(0, 64) : '';
    const bIdx = getOrAddBuilderIdx(builder);
    builtTimelineFlat.push(px, pz, tsMs, bIdx);
    if (tsMs > 0) {
      timelineTimedCount++;
      if (timelineFirstTs === 0 || tsMs < timelineFirstTs) timelineFirstTs = tsMs;
      if (tsMs > timelineLastTs) timelineLastTs = tsMs;
    } else {
      timelineLegacyCount++;
    }
    if (builder) {
      builderCountsMap.set(builder, (builderCountsMap.get(builder) || 0) + 1);
    }
  }
  cellsVersion = builtCellMap.size > 0 ? 1 : 0;

  mapTiles.clear();
  totalBlocks1x1 = 0;
  overviewBuf.fill(0);
  dirtyOverviewTiles.clear();
  for (const row of tileRows) {
    try {
      const tx = Number(row.tx);
      const tz = Number(row.tz);
      if (!Number.isInteger(tx) || !Number.isInteger(tz) || tx < 0 || tx >= TILES_X || tz < 0 || tz >= TILES_Z) continue;
      const rawGz = Buffer.from(row.data);
      const raw = gunzipSync(rawGz);
      const tileKey = (tx << 5) | tz;
      if (raw.length === TILE_BYTES) {
        const buf = new Uint8Array(TILE_BYTES);
        buf.set(raw);
        let bc = 0;
        for (let i = 0; i < TILE_BYTES; i++) {
          if (buf[i] !== 0) bc++;
        }
        if (bc <= 0) continue;
        mapTiles.set(tileKey, {
          tile_key: tileKey,
          tx,
          tz,
          buf,
          blockCount: bc,
          version: 1,
          updatedAt: row.updated_at || nowIso(),
          gzipCache: rawGz,
          brCache: null,
        });
        totalBlocks1x1 += bc;
        dirtyOverviewTiles.add(tileKey);
      } else if (raw.length === LEGACY_TILE_BYTES_V1) {
        const upgraded = upgradeLegacyTileV1ToR8(raw);
        if (upgraded.blockCount <= 0) continue;
        mapTiles.set(tileKey, {
          tile_key: tileKey,
          tx,
          tz,
          buf: upgraded.buf,
          blockCount: upgraded.blockCount,
          version: 1,
          updatedAt: row.updated_at || nowIso(),
          gzipCache: null,
          brCache: null,
        });
        totalBlocks1x1 += upgraded.blockCount;
        dirtyTiles.add(tileKey);
        dirtyOverviewTiles.add(tileKey);
      }
    } catch (err) {
      console.warn('Skipping corrupt map_tile row:', row?.tile_key, err?.message || err);
    }
  }
  overviewGzipCache = null;
  overviewBrCache = null;
  overviewVersion = totalBlocks1x1 > 0 ? 1 : 0;

  waypointsCache = wpRows.map((w) => ({
    id: Number(w.id),
    name: w.name,
    kind: w.kind || 'note',
    x: Number(w.x),
    y: Number(w.y ?? 319),
    z: Number(w.z),
    note: w.note || '',
    created_by: w.created_by || 'Manager',
    created_at: w.created_at || nowIso(),
  }));

  longSnapshots = snapRows.map((s) => ({
    ts: s.ts,
    bpm: Number(s.bpm || 0),
    online: Number(s.online || 0),
    building: Number(s.building || 0),
    refilling: Number(s.refilling || 0),
    placed: Number(s.placed || 0),
  }));

  mapSnapshotsMeta = Array.isArray(mapSnapRows) ? mapSnapRows : [];
  lastAutoSnapshotMs = 0;
  lastAutoSnapshotBlocks = 0;
  lastAutoSnapshotPlaced = 0;
  for (let i = mapSnapshotsMeta.length - 1; i >= 0; i--) {
    const sn = mapSnapshotsMeta[i];
    if (sn.kind === 'auto') {
      const tsParsed = Date.parse(sn.created_at || '');
      lastAutoSnapshotMs = Number.isNaN(tsParsed) ? 0 : tsParsed;
      lastAutoSnapshotBlocks = Number(sn.total_blocks_1x1 || 0);
      lastAutoSnapshotPlaced = Number(sn.placed_blocks || 0);
      break;
    }
  }
}

await hydrateMemoryFromDb();

function cacheSnapshotBlob(id, gzBuf) {
  const key = Number(id);
  if (mapSnapshotBlobCache.has(key)) mapSnapshotBlobCache.delete(key);
  mapSnapshotBlobCache.set(key, gzBuf);
  while (mapSnapshotBlobCache.size > MAP_SNAPSHOT_BLOB_CACHE_MAX) {
    const firstKey = mapSnapshotBlobCache.keys().next().value;
    mapSnapshotBlobCache.delete(firstKey);
  }
}

let overviewGzipPromise = null;
let overviewGzipPromiseVer = -1;

async function ensureOverviewGzipAsync() {
  const buf = rebuildWorldOverviewIfNeeded();
  if (overviewGzipCache) return overviewGzipCache;
  const ver = overviewVersion;
  if (overviewGzipPromise && overviewGzipPromiseVer === ver) {
    return overviewGzipPromise;
  }
  const p = gzipAsync(buf, { level: TILE_GZIP_LEVEL }).then((gz) => {
    if (overviewVersion === ver && dirtyOverviewTiles.size === 0) {
      overviewGzipCache = gz;
    }
    return gz;
  }).finally(() => {
    if (overviewGzipPromise === p) {
      overviewGzipPromise = null;
      overviewGzipPromiseVer = -1;
    }
  });
  overviewGzipPromise = p;
  overviewGzipPromiseVer = ver;
  return p;
}

let overviewBrPromise = null;
let overviewBrPromiseVer = -1;

async function ensureOverviewBrotliAsync() {
  const buf = rebuildWorldOverviewIfNeeded();
  if (overviewBrCache) return overviewBrCache;
  const ver = overviewVersion;
  if (overviewBrPromise && overviewBrPromiseVer === ver) {
    return overviewBrPromise;
  }
  const p = brotliCompressAsync(buf, {
    params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 },
  }).then((br) => {
    if (overviewVersion === ver && dirtyOverviewTiles.size === 0) {
      overviewBrCache = br;
    }
    return br;
  }).finally(() => {
    if (overviewBrPromise === p) {
      overviewBrPromise = null;
      overviewBrPromiseVer = -1;
    }
  });
  overviewBrPromise = p;
  overviewBrPromiseVer = ver;
  return p;
}

function bumpBotMetaVer(name) {
  if (!name) return;
  botMetaVerMap.set(name, (botMetaVerMap.get(name) || 0) + 1);
}

function touchLruMap(map, key, val, maxEntries) {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= maxEntries) {
    const firstKey = map.keys().next().value;
    if (firstKey !== undefined) map.delete(firstKey);
  }
  map.set(key, val);
}

function ensureTileGzipAsync(tile, verAtStart = tile.version) {
  if (tile.gzipCache && tile.version === verAtStart) {
    return Promise.resolve(tile.gzipCache);
  }
  const key = `${tile.tile_key}:${verAtStart}`;
  const existing = tileGzInFlight.get(key);
  if (existing) return existing;
  const bufSnap = Buffer.from(tile.buf);
  const p = gzipAsync(bufSnap, { level: TILE_GZIP_LEVEL })
    .then((gz) => {
      if (tile.version === verAtStart && mapTiles.get(tile.tile_key) === tile) {
        tile.gzipCache = gz;
      }
      return gz;
    })
    .finally(() => {
      if (tileGzInFlight.get(key) === p) tileGzInFlight.delete(key);
    });
  tileGzInFlight.set(key, p);
  return p;
}

function ensureTileBrotliAsync(tile, verAtStart = tile.version) {
  if (tile.brCache && tile.version === verAtStart) {
    return Promise.resolve(tile.brCache);
  }
  const key = `${tile.tile_key}:${verAtStart}`;
  const existing = tileBrInFlight.get(key);
  if (existing) return existing;
  const bufSnap = Buffer.from(tile.buf);
  const p = brotliCompressAsync(bufSnap, {
    params: { [zlibConstants.BROTLI_PARAM_QUALITY]: TILE_BROTLI_QUALITY },
  })
    .then((br) => {
      if (tile.version === verAtStart && mapTiles.get(tile.tile_key) === tile) {
        tile.brCache = br;
      }
      return br;
    })
    .finally(() => {
      if (tileBrInFlight.get(key) === p) tileBrInFlight.delete(key);
    });
  tileBrInFlight.set(key, p);
  return p;
}

async function ensureTileBatchEncodedAsync(batchTagKey, etag, foundTiles, enc) {
  let cached = tileBatchEncodedCache.get(batchTagKey);
  if (cached) {
    touchLruMap(tileBatchEncodedCache, batchTagKey, cached, TILE_BATCH_CACHE_MAX);
    if (enc === 'br' && cached.br) return cached.br;
    if (enc === 'gzip' && cached.gz) return cached.gz;
  }
  const inflightKey = `${batchTagKey}\0${enc}`;
  const existing = tileBatchCompressInFlight.get(inflightKey);
  if (existing) return existing;
  const p = (async () => {
    const entryStride = 6 + TILE_BYTES;
    const out = Buffer.allocUnsafe(2 + foundTiles.length * entryStride);
    out.writeUInt16BE(foundTiles.length, 0);
    let off = 2;
    for (const tile of foundTiles) {
      out[off] = tile.tx;
      out[off + 1] = tile.tz;
      out.writeUInt32BE(tile.version >>> 0, off + 2);
      out.set(tile.buf, off + 6);
      off += entryStride;
    }
    const compressed = enc === 'br'
      ? await brotliCompressAsync(out, {
        params: { [zlibConstants.BROTLI_PARAM_QUALITY]: TILE_BATCH_BROTLI_QUALITY },
      })
      : await gzipAsync(out, { level: TILE_GZIP_LEVEL });
    let entry = tileBatchEncodedCache.get(batchTagKey);
    if (!entry) {
      entry = { etag, br: null, gz: null, tileCount: foundTiles.length };
    }
    if (enc === 'br') entry.br = compressed;
    else entry.gz = compressed;
    touchLruMap(tileBatchEncodedCache, batchTagKey, entry, TILE_BATCH_CACHE_MAX);
    return compressed;
  })().finally(() => {
    if (tileBatchCompressInFlight.get(inflightKey) === p) tileBatchCompressInFlight.delete(inflightKey);
  });
  tileBatchCompressInFlight.set(inflightKey, p);
  return p;
}

function computeRemainingBlocks() {
  let totalBlocks = 0;
  let placedBlocks = 0;
  for (const r of regionsList) {
    totalBlocks += r.total_blocks;
    placedBlocks += Math.min(r.placed_blocks, r.total_blocks);
  }
  return Math.max(0, totalBlocks - placedBlocks);
}

function getSummarySignature(s) {
  const sc = s.statusCounts || {};
  return `${s.totalBlocks}|${s.placedBlocks}|${s.obsPlaced}|${s.cryPlaced}|${s.doneRegions}|${s.activeRegions}|${sc.todo || 0},${sc.in_progress || 0},${sc.review || 0},${sc.done || 0}|${s.onlineBots}|${s.buildingBots}|${s.refillingBots}|${s.totalBpm}|${s.etaMinutes ?? ''}|${s.totalObsCarried}|${s.totalCryCarried}|${s.totalShulkersCarried}|${s.totalFireworksCarried}|${s.avgPing ?? ''}|${s.avgElytra ?? ''}|${s.minElytra ?? ''}|${s.avgHp ?? ''}|${s.lowSupplyBots}|${s.builtCellsCount}`;
}

async function captureMapSnapshot({ kind = 'auto', label = '' } = {}) {
  if (typeof db.insertMapSnapshot !== 'function' || totalBlocks1x1 <= 0) {
    return null;
  }
  const s = computeSummary();
  const placed = Number(s.placedBlocks || 0);
  const normKind = kind === 'manual' ? 'manual' : 'auto';
  const blocksAtSnap = totalBlocks1x1;
  const gzData = await ensureOverviewGzipAsync();
  const gzBuf = Buffer.from(gzData);
  const created = await db.insertMapSnapshot({
    label: String(label || '').trim().slice(0, 80),
    kind: normKind,
    created_at: nowIso(),
    total_blocks_1x1: blocksAtSnap,
    placed_blocks: placed,
    percent: s.percent,
    overview_data: gzBuf,
  });
  if (normKind === 'auto') {
    lastAutoSnapshotMs = Date.now();
    lastAutoSnapshotBlocks = blocksAtSnap;
    lastAutoSnapshotPlaced = placed;
  }
  mapSnapshotsMeta.push(created);
  cacheSnapshotBlob(created.id, gzBuf);
  if (created.kind === 'auto') {
    if (typeof db.pruneAutoMapSnapshots === 'function') {
      await db.pruneAutoMapSnapshots(MAX_AUTO_MAP_SNAPSHOTS);
      if (typeof db.listMapSnapshotsMeta === 'function') {
        mapSnapshotsMeta = await db.listMapSnapshotsMeta(80);
      }
    }
  }
  return created;
}

function buildDailyBuiltEras() {
  if (timelineTimedCount <= 0) return [];
  const s = computeSummary();
  const totalBlocks = Number(s.totalBlocks || 0);
  const totalCells = timelineLegacyCount + timelineTimedCount;
  const livePct = Number(s.percent || 0);
  const calcPct = (cumCells) => {
    if (totalCells > 0 && livePct > 0) {
      return Number(Math.min(100, (cumCells / totalCells) * livePct).toFixed(2));
    }
    if (totalBlocks > 0) {
      return Number(Math.min(100, ((cumCells * 64) / totalBlocks) * 100).toFixed(2));
    }
    return 0;
  };
  let days = cachedDailyDayCounts;
  if (
    !days
    || cachedDailyDayCountsVersion !== cellsVersion
    || cachedDailyDayCountsLegacy !== timelineLegacyCount
    || cachedDailyDayCountsTimed !== timelineTimedCount
  ) {
    const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
    const MS_PER_DAY = 86_400_000;
    const dayCounts = new Map(); // dayEpochIdx -> { count, maxTs }
    for (let i = 0; i + 3 < builtTimelineFlat.length; i += 4) {
      const tsMs = builtTimelineFlat[i + 2];
      if (tsMs <= 0) continue;
      const dayIdx = Math.floor((tsMs + VN_OFFSET_MS) / MS_PER_DAY);
      const cur = dayCounts.get(dayIdx);
      if (!cur) {
        dayCounts.set(dayIdx, { count: 1, maxTs: tsMs });
      } else {
        cur.count++;
        if (tsMs > cur.maxTs) cur.maxTs = tsMs;
      }
    }
    days = Array.from(dayCounts.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([dayIdx, info]) => {
        const day = new Date(dayIdx * MS_PER_DAY).toISOString().slice(0, 10);
        return [day, info];
      });
    cachedDailyDayCounts = days;
    cachedDailyDayCountsVersion = cellsVersion;
    cachedDailyDayCountsLegacy = timelineLegacyCount;
    cachedDailyDayCountsTimed = timelineTimedCount;
  }
  const eras = [];
  let cumulative = 0;
  if (timelineLegacyCount > 0) {
    cumulative += timelineLegacyCount;
    eras.push({
      day: 'legacy',
      label: 'Trước ghi giờ',
      cutoff_ms: 0,
      cells_count: cumulative,
      percent: calcPct(cumulative),
    });
  }
  const slice = days.length > 60 ? days.slice(days.length - 60) : days;
  if (days.length > 60) {
    for (let i = 0; i < days.length - 60; i++) cumulative += days[i][1].count;
  }
  for (const [day, info] of slice) {
    cumulative += info.count;
    const [, mm, dd] = day.split('-');
    eras.push({
      day,
      label: `${dd}/${mm}`,
      cutoff_ms: info.maxTs,
      cells_count: cumulative,
      percent: calcPct(cumulative),
    });
  }
  return eras;
}

async function cleanupDuplicateAutoSnapshots() {
  if (mapSnapshotsMeta.length <= 1 || typeof db.deleteMapSnapshot !== 'function') return;
  const toDelete = [];
  let prevAuto = null;
  for (const sn of mapSnapshotsMeta) {
    if (sn.kind !== 'auto') continue;
    const curTs = Date.parse(sn.created_at || '');
    if (prevAuto && !sn.label && Number(sn.total_blocks_1x1 || 0) === Number(prevAuto.total_blocks_1x1 || 0)) {
      const prevTs = Date.parse(prevAuto.created_at || '');
      if (!Number.isNaN(curTs) && !Number.isNaN(prevTs) && Math.abs(curTs - prevTs) < 60_000) {
        toDelete.push(Number(sn.id));
        continue;
      }
    }
    prevAuto = sn;
  }
  if (toDelete.length === 0) return;
  const delSet = new Set(toDelete);
  for (const id of toDelete) {
    try {
      await db.deleteMapSnapshot(id);
      mapSnapshotBlobCache.delete(id);
    } catch {}
  }
  mapSnapshotsMeta = mapSnapshotsMeta.filter((sn) => !delSet.has(Number(sn.id)));
}

await cleanupDuplicateAutoSnapshots();

if (totalBlocks1x1 > 0 && mapSnapshotsMeta.length === 0 && typeof db.insertMapSnapshot === 'function') {
  autoSnapshotInFlight = true;
  captureMapSnapshot({ kind: 'auto', label: 'Mốc khởi tạo' })
    .catch((err) => {
      console.warn('Baseline map snapshot failed:', err?.message || err);
    })
    .finally(() => {
      autoSnapshotInFlight = false;
    });
}

function isBotOnlineServer(m, nowMs = Date.now()) {
  if (!m || m.status === 'offline' || !m.last_seen) return false;
  const ts = Date.parse(m.last_seen);
  return !Number.isNaN(ts) && (nowMs - ts) < BOT_ONLINE_WINDOW_MS;
}

function getTelemetryNum(m, ...keys) {
  const t = m?.telemetry;
  if (!t || typeof t !== 'object') return 0;
  for (const k of keys) {
    if (t[k] !== undefined && t[k] !== null && Number.isFinite(Number(t[k]))) {
      return Number(t[k]);
    }
  }
  return 0;
}

function computeSummary() {
  let totalBlocks = 0;
  let placedBlocks = 0;
  let totalObs = 0;
  let totalCry = 0;
  let obsRemaining = 0;
  let cryRemaining = 0;
  let doneRegions = 0;
  let activeRegions = 0;
  const statusCounts = { todo: 0, in_progress: 0, review: 0, done: 0 };

  for (const r of regionsList) {
    const cappedPlaced = Math.min(r.placed_blocks, r.total_blocks);
    totalBlocks += r.total_blocks;
    placedBlocks += cappedPlaced;
    totalObs += r.obsidian;
    totalCry += r.crying_obsidian;
    const remRatio = r.total_blocks > 0 ? Math.max(0, (r.total_blocks - cappedPlaced) / r.total_blocks) : 0;
    obsRemaining += Math.round(r.obsidian * remRatio);
    cryRemaining += Math.round(r.crying_obsidian * remRatio);
    if (statusCounts[r.status] !== undefined) statusCounts[r.status]++;
    if (r.status === 'done') doneRegions++;
    else if (r.status === 'in_progress' || r.status === 'review') activeRegions++;
  }

  const nowMs = Date.now();
  let onlineBots = 0;
  let buildingBots = 0;
  let refillingBots = 0;
  let totalBpm = 0;
  let totalObsCarried = 0;
  let totalCryCarried = 0;
  let totalShulkersCarried = 0;
  let totalFireworksCarried = 0;
  let pingSum = 0;
  let pingCnt = 0;
  let elytraSum = 0;
  let elytraCnt = 0;
  let minElytra = null;
  let hpSum = 0;
  let hpCnt = 0;
  let lowSupplyBots = 0;

  for (const m of membersMap.values()) {
    if (!isBotOnlineServer(m, nowMs)) continue;
    onlineBots++;
    if (m.status === 'building') buildingBots++;
    else if (m.status === 'refilling') refillingBots++;
    totalBpm += getTelemetryNum(m, 'bpm', 'speedBpm');
    totalObsCarried += getTelemetryNum(m, 'obs');
    totalCryCarried += getTelemetryNum(m, 'cry');
    const sh = getTelemetryNum(m, 'shulkers');
    const fw = getTelemetryNum(m, 'fireworks', 'fw');
    totalShulkersCarried += sh;
    totalFireworksCarried += fw;
    const t = m.telemetry || {};
    if (t.ping !== undefined && Number.isFinite(Number(t.ping)) && Number(t.ping) >= 0) {
      pingSum += Number(t.ping);
      pingCnt++;
    }
    const ely = t.elytra !== undefined ? Number(t.elytra) : (t.elytraPct !== undefined ? Number(t.elytraPct) : NaN);
    if (Number.isFinite(ely) && ely >= 0) {
      elytraSum += ely;
      elytraCnt++;
      if (minElytra === null || ely < minElytra) minElytra = Math.round(ely);
    }
    if (t.hp !== undefined && Number.isFinite(Number(t.hp)) && Number(t.hp) > 0) {
      hpSum += Number(t.hp);
      hpCnt++;
    }
    const totems = t.totems !== undefined ? Number(t.totems) : NaN;
    const echests = t.echests !== undefined ? Number(t.echests) : NaN;
    const egaps = t.egaps !== undefined ? Number(t.egaps) : (t.egap !== undefined ? Number(t.egap) : NaN);
    if ((Number.isFinite(totems) && totems === 0)
      || (Number.isFinite(echests) && echests === 0)
      || (t.fireworks !== undefined && fw < 16)
      || (Number.isFinite(egaps) && egaps <= 2)
      || (Number.isFinite(ely) && ely >= 0 && ely <= 20)
      || (t.hp !== undefined && Number(t.hp) > 0 && Number(t.hp) <= 10)) {
      lowSupplyBots++;
    }
  }

  const obsPlaced = Math.max(0, totalObs - obsRemaining);
  const cryPlaced = Math.max(0, totalCry - cryRemaining);
  const remainingBlocks = Math.max(0, totalBlocks - placedBlocks);
  const roundedBpm = Math.round(totalBpm);
  const etaMinutes = roundedBpm > 0 && remainingBlocks > 0
    ? Number((remainingBlocks / roundedBpm).toFixed(1))
    : null;

  return {
    totalBlocks,
    placedBlocks,
    remainingBlocks,
    percent: totalBlocks > 0 ? Number(((placedBlocks / totalBlocks) * 100).toFixed(2)) : 0,
    totalObs,
    totalCry,
    obsPlaced,
    cryPlaced,
    obsRemaining,
    cryRemaining,
    obsPercent: totalObs > 0 ? Number(((obsPlaced / totalObs) * 100).toFixed(2)) : 0,
    cryPercent: totalCry > 0 ? Number(((cryPlaced / totalCry) * 100).toFixed(2)) : 0,
    obsShulkersTotal: Math.ceil(totalObs / 1728),
    cryShulkersTotal: Math.ceil(totalCry / 1728),
    obsShulkersRemaining: Math.ceil(obsRemaining / 1728),
    cryShulkersRemaining: Math.ceil(cryRemaining / 1728),
    doneRegions,
    activeRegions,
    totalRegions: regionsList.length,
    statusCounts,
    onlineBots,
    buildingBots,
    refillingBots,
    totalBpm: roundedBpm,
    etaMinutes,
    totalObsCarried,
    totalCryCarried,
    totalShulkersCarried,
    totalFireworksCarried,
    avgPing: pingCnt > 0 ? Math.round(pingSum / pingCnt) : null,
    avgElytra: elytraCnt > 0 ? Math.round(elytraSum / elytraCnt) : null,
    minElytra,
    avgHp: hpCnt > 0 ? Number((hpSum / hpCnt).toFixed(1)) : null,
    lowSupplyBots,
    builtCellsCount: builtCellMap.size,
  };
}

let speedHistory = [];
const botHistoryMap = new Map();
const BOT_HISTORY_MAX = 60;
let lastDbSnapshotMs = 0;
let lastPruneMs = 0;
let lastBotCachePruneMs = 0;
const discordAlertCooldowns = new Map();
const seenOnlineBotsForAlert = new Set();

function pruneStaleBotCaches(nowMs = Date.now()) {
  for (const name of botHistoryMap.keys()) {
    const m = membersMap.get(name);
    if (!m) {
      botHistoryMap.delete(name);
      continue;
    }
    const ts = m.last_seen ? Date.parse(m.last_seen) : NaN;
    if (!isBotOnlineServer(m, nowMs) && (Number.isNaN(ts) || (nowMs - ts) > OFFLINE_BOT_PRUNE_MS)) {
      botHistoryMap.delete(name);
      botHistoryEncodedCache.delete(name);
      botMetaVerMap.delete(name);
    }
  }
  for (const name of botHistoryEncodedCache.keys()) {
    if (!membersMap.has(name) && !botHistoryMap.has(name)) {
      botHistoryEncodedCache.delete(name);
      botMetaVerMap.delete(name);
    }
  }
  for (const name of seenOnlineBotsForAlert) {
    const m = membersMap.get(name);
    if (!m) {
      seenOnlineBotsForAlert.delete(name);
      continue;
    }
    const ts = m.last_seen ? Date.parse(m.last_seen) : NaN;
    if (!isBotOnlineServer(m, nowMs) && (Number.isNaN(ts) || (nowMs - ts) > OFFLINE_BOT_PRUNE_MS)) {
      seenOnlineBotsForAlert.delete(name);
    }
  }
  for (const [name, rec] of explicitOfflineAtMap.entries()) {
    if (!rec || (nowMs - rec.tsMs) > 60_000) {
      explicitOfflineAtMap.delete(name);
    }
  }
  for (const [k, tsMs] of strangerLogCooldowns.entries()) {
    if ((nowMs - tsMs) > STRANGER_LOG_COOLDOWN_MS * 2) {
      strangerLogCooldowns.delete(k);
    }
  }
  getActiveStrangers(nowMs);
}

function sendDiscordWebhook(title, description, color = 0xa855f7) {
  if (!DISCORD_WEBHOOK_URL) return;
  try {
    fetch(DISCORD_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        embeds: [{
          title,
          description,
          color,
          timestamp: nowIso(),
          footer: { text: 'Eye Logo Command • 2y2c.org' },
        }],
      }),
      signal: AbortSignal.timeout(5000),
    }).catch((err) => console.error('Discord webhook error:', err?.message || err));
  } catch {}
}

function maybeSendDiscordAlert(key, title, description, color) {
  if (!DISCORD_WEBHOOK_URL) return;
  const now = Date.now();
  const prev = discordAlertCooldowns.get(key) || 0;
  if (now - prev < DISCORD_ALERT_COOLDOWN_MS) return;
  if (discordAlertCooldowns.size > 500) {
    for (const [k, ts] of discordAlertCooldowns.entries()) {
      if (now - ts >= DISCORD_ALERT_COOLDOWN_MS) discordAlertCooldowns.delete(k);
    }
    if (discordAlertCooldowns.size > 500) discordAlertCooldowns.clear();
  }
  discordAlertCooldowns.set(key, now);
  sendDiscordWebhook(title, description, color);
}

const TELEMETRY_NUM_KEYS = new Set([
  'bpm', 'speedBpm', 'session_placed', 'obs', 'cry', 'shulkers',
  'fireworks', 'fw', 'egaps', 'egap', 'totems', 'echests',
  'hp', 'food', 'ping', 'elytra', 'elytraPct',
]);
const TELEMETRY_STR_KEYS = new Set(['state_text', 'refillState', 'target']);

function parseFiniteNum(v) {
  if (v === undefined || v === null || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function sanitizeTelemetry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (TELEMETRY_NUM_KEYS.has(k)) {
      const n = parseFiniteNum(v);
      if (n !== null) out[k] = n;
    } else if (TELEMETRY_STR_KEYS.has(k)) {
      if (v !== null && v !== undefined) out[k] = String(v).slice(0, 120);
    }
  }
  return out;
}

function checkDiscordFleetAlerts() {
  if (!DISCORD_WEBHOOK_URL) return;
  const now = Date.now();
  for (const m of membersMap.values()) {
    const online = isBotOnlineServer(m, now);
    if (online) {
      seenOnlineBotsForAlert.add(m.name);
      const t = m.telemetry || {};
      const hp = t.hp !== undefined ? Number(t.hp) : NaN;
      const totems = t.totems !== undefined ? Number(t.totems) : NaN;
      const echests = t.echests !== undefined ? Number(t.echests) : NaN;
      const elytra = t.elytra !== undefined ? Number(t.elytra) : (t.elytraPct !== undefined ? Number(t.elytraPct) : NaN);
      const reg = m.current_region || 'ngoài vùng';
      if (Number.isFinite(hp) && hp > 0 && hp <= 8) {
        maybeSendDiscordAlert(`${m.name}:hp`, `⚠️ ${m.name} máu thấp (${hp}/20)`, `Khu: **${reg}** • Tọa độ: \`${m.pos_x ?? '?'}, ${m.pos_y ?? 319}, ${m.pos_z ?? '?'}\``, 0xef4444);
      }
      if (Number.isFinite(totems) && totems === 0) {
        maybeSendDiscordAlert(`${m.name}:totem`, `🛡️ ${m.name} hết Totem`, `Khu: **${reg}**`, 0xef4444);
      }
      if (Number.isFinite(echests) && echests === 0) {
        maybeSendDiscordAlert(`${m.name}:echest`, `🟪 ${m.name} hết Ender Chest`, `Khu: **${reg}**`, 0xf59e0b);
      }
      if (Number.isFinite(elytra) && elytra >= 0 && elytra <= 15) {
        maybeSendDiscordAlert(`${m.name}:elytra`, `🪽 ${m.name} Elytra yếu (${elytra}%)`, `Khu: **${reg}**`, 0xf59e0b);
      }
    } else if (seenOnlineBotsForAlert.has(m.name) && m.status !== 'offline') {
      const ts = Date.parse(m.last_seen || '');
      const staleSec = Number.isNaN(ts) ? 0 : Math.floor((now - ts) / 1000);
      if (staleSec >= 45 && staleSec < 600) {
        maybeSendDiscordAlert(`${m.name}:lost`, `📡 ${m.name} mất tín hiệu (${staleSec}s)`, `Khu gần nhất: **${m.current_region || '?'}**`, 0xef4444);
      }
    }
  }
}

function buildHistoryResponse(range = '10m', remBlocksOverride = null) {
  const norm = (range === '1h' || range === '24h') ? range : '10m';
  let samples;
  if (norm === '10m') {
    samples = speedHistory;
  } else {
    const windowMs = norm === '1h' ? 60 * 60 * 1000 : SNAPSHOT_RETENTION_MS;
    const cutoff = Date.now() - windowMs;
    const filtered = longSnapshots.filter((s) => Date.parse(s.ts) >= cutoff);
    if (norm === '24h' && filtered.length > 240) {
      const step = Math.ceil(filtered.length / 240);
      samples = [];
      for (let i = 0; i < filtered.length; i += step) {
        samples.push(filtered[i]);
      }
      if (samples[samples.length - 1] !== filtered[filtered.length - 1]) {
        samples.push(filtered[filtered.length - 1]);
      }
    } else {
      samples = filtered;
    }
    if (samples.length === 0) samples = speedHistory;
  }

  let sumBpm = 0;
  let peakBpm = 0;
  for (const s of samples) {
    const b = Number(s.bpm || 0);
    sumBpm += b;
    if (b > peakBpm) peakBpm = b;
  }
  const avgBpm = samples.length > 0 ? Math.round(sumBpm / samples.length) : 0;
  const deltaPlaced = samples.length >= 2
    ? Math.max(0, Number(samples[samples.length - 1].placed || 0) - Number(samples[0].placed || 0))
    : 0;
  const spanMin = samples.length >= 2
    ? Math.max(1 / 6, (Date.parse(samples[samples.length - 1].ts) - Date.parse(samples[0].ts)) / 60000)
    : 0;
  const sustainedBpm = deltaPlaced > 0 && spanMin >= 1 ? Math.round(deltaPlaced / spanMin) : avgBpm;
  const rem = remBlocksOverride !== null ? remBlocksOverride : computeRemainingBlocks();
  const sustainedEtaMinutes = sustainedBpm > 0 && rem > 0 ? Number((rem / sustainedBpm).toFixed(1)) : null;

  return {
    range: norm,
    speed_history: speedHistory,
    samples,
    stats: {
      avgBpm,
      peakBpm,
      deltaPlaced,
      sustainedBpm,
      sustainedEtaMinutes,
      totalSnapshots: longSnapshots.length,
    },
  };
}

function recordSpeedSample() {
  const s = computeSummary();
  const sample = {
    ts: nowIso(),
    bpm: s.totalBpm,
    online: s.onlineBots,
    building: s.buildingBots,
    refilling: s.refillingBots,
    placed: s.placedBlocks,
  };
  speedHistory.push(sample);
  if (speedHistory.length > SPEED_HISTORY_MAX) {
    speedHistory.shift();
  }
  const nowMs = Date.now();
  for (const m of membersMap.values()) {
    if (!isBotOnlineServer(m, nowMs)) continue;
    const t = m.telemetry || {};
    let arr = botHistoryMap.get(m.name);
    if (!arr) {
      arr = [];
      botHistoryMap.set(m.name, arr);
    }
    arr.push({
      ts: sample.ts,
      bpm: Math.round(getTelemetryNum(m, 'bpm', 'speedBpm')),
      obs: Math.round(getTelemetryNum(m, 'obs')),
      cry: Math.round(getTelemetryNum(m, 'cry')),
      hp: t.hp !== undefined && Number.isFinite(Number(t.hp)) ? Number(t.hp) : null,
      elytra: t.elytra !== undefined ? Number(t.elytra) : (t.elytraPct !== undefined ? Number(t.elytraPct) : null),
      ping: t.ping !== undefined && Number.isFinite(Number(t.ping)) ? Number(t.ping) : null,
      status: m.status,
      region: m.current_region || '',
    });
    if (arr.length > BOT_HISTORY_MAX) arr.shift();
    bumpBotMetaVer(m.name);
  }
  speedHistoryVersion++;
  if (nowMs - lastDbSnapshotMs >= SNAPSHOT_INTERVAL_MS && typeof db.insertSnapshot === 'function') {
    lastDbSnapshotMs = nowMs;
    longSnapshots.push(sample);
    if (longSnapshots.length > 1500) longSnapshots.shift();
    db.insertSnapshot(sample).catch((err) => console.error('Snapshot insert error:', err?.message || err));
    if (nowMs - lastPruneMs >= 15 * 60 * 1000 && typeof db.pruneSnapshots === 'function') {
      lastPruneMs = nowMs;
      const before = new Date(nowMs - SNAPSHOT_RETENTION_MS).toISOString();
      db.pruneSnapshots(before).catch(() => {});
    }
  }
  if (nowMs - lastBotCachePruneMs >= 15 * 60 * 1000) {
    lastBotCachePruneMs = nowMs;
    pruneStaleBotCaches(nowMs);
  }
  const strangerCountBefore = nearbyStrangersMap.size;
  getActiveStrangers(nowMs);
  if (nearbyStrangersMap.size !== strangerCountBefore) {
    queueHeartbeatPatch('', '', null, null, null, true, false);
  }
  if (totalBlocks1x1 > 0
      && !autoSnapshotInFlight
      && typeof db.insertMapSnapshot === 'function'
      && (nowMs - lastAutoSnapshotMs) >= AUTO_SNAPSHOT_INTERVAL_MS
      && (Math.abs(totalBlocks1x1 - lastAutoSnapshotBlocks) >= AUTO_SNAPSHOT_MIN_DELTA_BLOCKS
          || Math.abs((s.placedBlocks || 0) - lastAutoSnapshotPlaced) >= 500)) {
    autoSnapshotInFlight = true;
    captureMapSnapshot({ kind: 'auto', label: '' })
      .then((snap) => {
        if (snap) pushSseEvent({ type: 'sync', reason: 'snapshots' });
      })
      .catch((err) => console.warn('Auto map snapshot error:', err?.message || err))
      .finally(() => { autoSnapshotInFlight = false; });
  }
  stateRevision++;
  checkDiscordFleetAlerts();
  const isActiveSpeed = s.onlineBots > 0 || s.totalBpm > 0;
  if (sseClients.size > 0 && (isActiveSpeed || lastSpeedBroadcastActive)) {
    const summaryKey = getSummarySignature(s);
    const includeSummary = summaryKey !== lastBroadcastSummaryKey;
    if (includeSummary) lastBroadcastSummaryKey = summaryKey;
    pushSseEvent({
      type: 'speed',
      sample,
      ...(includeSummary ? { summary: s } : {}),
    });
  }
  lastSpeedBroadcastActive = isActiveSpeed;
}

function getNormalizedMembers(nowMs = Date.now()) {
  return Array.from(membersMap.values())
    .map((m) => (!isBotOnlineServer(m, nowMs) && m.status !== 'offline' ? { ...m, status: 'offline', stale_offline: true } : m))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function getMemoryState() {
  const members = getNormalizedMembers();
  return {
    regions: regionsList,
    members,
    strangers: getActiveStrangers(),
    supplies: suppliesCache,
    logs: logsCache,
    waypoints: waypointsCache,
    summary: computeSummary(),
    speed_history: speedHistory,
  };
}

function getFlatBuiltCells() {
  if (cachedFullCellsFlat && cachedFullCellsFlatVersion === cellsVersion) {
    return cachedFullCellsFlat;
  }
  const flat = new Array(builtCellMap.size * 2);
  let i = 0;
  for (const [px, pz] of builtCellMap.values()) {
    flat[i++] = px;
    flat[i++] = pz;
  }
  cachedFullCellsFlat = flat;
  cachedFullCellsFlatVersion = cellsVersion;
  return flat;
}

function getFlatBuiltCellsJson() {
  if (cachedFlatCellsJson !== null && cachedFlatCellsJsonVersion === cellsVersion) {
    return cachedFlatCellsJson;
  }
  cachedFlatCellsJson = JSON.stringify(getFlatBuiltCells());
  cachedFlatCellsJsonVersion = cellsVersion;
  return cachedFlatCellsJson;
}

function isKnownReplayBuilder(builderFilter) {
  const norm = builderFilter ? String(builderFilter).trim().toLowerCase() : '';
  if (!norm || norm === '__legacy__') return true;
  for (let i = 1; i < builderDict.length; i++) {
    if (builderDict[i].toLowerCase() === norm) return true;
  }
  return false;
}

function getOrAddBuilderIdx(name) {
  const safe = name ? String(name).trim().slice(0, 64) : '';
  if (!safe) return 0;
  let idx = builderIdxMap.get(safe);
  if (idx === undefined) {
    idx = builderDict.length;
    builderDict.push(safe);
    builderIdxMap.set(safe, idx);
  }
  return idx;
}

function recordBuiltCell(px, pz, builderName = '', builtAtIso = nowIso()) {
  const key = (px << 10) | pz;
  if (builtCellMap.has(key)) return null;
  const pt = [px, pz];
  const safeBuilder = builderName ? String(builderName).trim().slice(0, 64) : '';
  const seq = ++maxBuiltSeq;
  const parsedTs = Date.parse(builtAtIso);
  const tsMs = !Number.isNaN(parsedTs) && parsedTs > 0 ? Math.floor(parsedTs) : Date.now();
  const bIdx = getOrAddBuilderIdx(safeBuilder);
  builtCellMap.set(key, pt);
  dirtyCells.set(key, [px, pz, seq, builtAtIso, safeBuilder]);
  builtTimelineFlat.push(px, pz, tsMs, bIdx);
  timelineTimedCount++;
  if (timelineFirstTs === 0 || tsMs < timelineFirstTs) timelineFirstTs = tsMs;
  if (tsMs > timelineLastTs) timelineLastTs = tsMs;
  if (safeBuilder) {
    builderCountsMap.set(safeBuilder, (builderCountsMap.get(safeBuilder) || 0) + 1);
  }
  cellsVersion++;
  recentCellsLog.push({ v: cellsVersion, px, pz });
  if (recentCellsLog.length > CELLS_LOG_MAX) {
    recentCellsLog.splice(0, recentCellsLog.length - CELLS_LOG_MAX);
  }
  return pt;
}

function buildReplayResponse(builderFilter = '', onlyTimed = false) {
  const targetBuilder = builderFilter ? String(builderFilter).trim().toLowerCase() : '';
  const builderCounts = Object.fromEntries(builderCountsMap.entries());
  const totalAll = builtTimelineFlat.length / 4;
  const sourceNote = 'Ô cũ chưa có giờ đặt được xếp theo thứ tự lưu DB (ctid/rowid); ô mới ghi chính xác thời gian & tên bot.';

  const filteredBuilderCounts = {};
  let filteredTimedCount = 0;
  let filteredLegacyCount = 0;
  let timedStartIdx = -1;

  if (!targetBuilder && !onlyTimed) {
    for (let i = 0; i + 3 < builtTimelineFlat.length; i += 4) {
      if (builtTimelineFlat[i + 2] > 0) {
        timedStartIdx = i / 4;
        break;
      }
    }
    return {
      total: totalAll,
      total_all: totalAll,
      timed_count: timelineTimedCount,
      legacy_count: timelineLegacyCount,
      filtered_timed_count: timelineTimedCount,
      filtered_legacy_count: timelineLegacyCount,
      timed_start_idx: timedStartIdx,
      builders: builderDict,
      builder_counts: builderCounts,
      filtered_builder_counts: { ...builderCounts },
      first_ts: timelineFirstTs || null,
      last_ts: timelineLastTs || null,
      source_note: sourceNote,
      cells_version: cellsVersion,
      frames: builtTimelineFlat,
    };
  }

  const matchIdx = targetBuilder
    ? builderDict.findIndex((b, idx) => idx > 0 && b.toLowerCase() === targetBuilder)
    : -1;
  const wantLegacy = targetBuilder === '__legacy__';
  if ((targetBuilder && !wantLegacy && matchIdx === -1) || (wantLegacy && onlyTimed)) {
    for (let i = 0; i + 3 < builtTimelineFlat.length; i += 4) {
      const ts = builtTimelineFlat[i + 2];
      if (onlyTimed && ts <= 0) continue;
      const bIdx = builtTimelineFlat[i + 3];
      const bName = bIdx > 0 ? builderDict[bIdx] : '';
      if (bName) filteredBuilderCounts[bName] = (filteredBuilderCounts[bName] || 0) + 1;
    }
    return {
      total: 0,
      total_all: totalAll,
      timed_count: timelineTimedCount,
      legacy_count: timelineLegacyCount,
      filtered_timed_count: 0,
      filtered_legacy_count: 0,
      timed_start_idx: -1,
      builders: builderDict,
      builder_counts: builderCounts,
      filtered_builder_counts: filteredBuilderCounts,
      first_ts: null,
      last_ts: null,
      source_note: sourceNote,
      cells_version: cellsVersion,
      frames: [],
    };
  }
  const frames = [];
  let firstTs = 0;
  let lastTs = 0;
  for (let i = 0; i + 3 < builtTimelineFlat.length; i += 4) {
    const px = builtTimelineFlat[i];
    const pz = builtTimelineFlat[i + 1];
    const ts = builtTimelineFlat[i + 2];
    const bIdx = builtTimelineFlat[i + 3];
    if (onlyTimed && ts <= 0) continue;
    const bName = bIdx > 0 ? builderDict[bIdx] : '';
    if (bName) filteredBuilderCounts[bName] = (filteredBuilderCounts[bName] || 0) + 1;
    if (wantLegacy && bIdx !== 0) continue;
    if (!wantLegacy && targetBuilder && bIdx !== matchIdx) continue;
    const frameIdx = frames.length / 4;
    frames.push(px, pz, ts, bIdx);
    if (ts > 0) {
      filteredTimedCount++;
      if (timedStartIdx === -1) timedStartIdx = frameIdx;
      if (firstTs === 0 || ts < firstTs) firstTs = ts;
      if (ts > lastTs) lastTs = ts;
    } else {
      filteredLegacyCount++;
    }
  }
  return {
    total: frames.length / 4,
    total_all: totalAll,
    timed_count: timelineTimedCount,
    legacy_count: timelineLegacyCount,
    filtered_timed_count: filteredTimedCount,
    filtered_legacy_count: filteredLegacyCount,
    timed_start_idx: timedStartIdx,
    builders: builderDict,
    builder_counts: builderCounts,
    filtered_builder_counts: filteredBuilderCounts,
    first_ts: firstTs || null,
    last_ts: lastTs || null,
    source_note: sourceNote,
    cells_version: cellsVersion,
    frames,
  };
}

function getBuiltCellsPayload(sinceRaw) {
  if (sinceRaw === null || sinceRaw === undefined || sinceRaw === '') {
    return { cells_mode: 'full', cells_version: cellsVersion, cells_flat: getFlatBuiltCells() };
  }
  const since = Number(sinceRaw);
  if (!Number.isInteger(since) || since < 0 || since > cellsVersion) {
    return { cells_mode: 'full', cells_version: cellsVersion, cells_flat: getFlatBuiltCells() };
  }
  if (since === cellsVersion) {
    return { cells_mode: 'delta', cells_version: cellsVersion, cells_flat: [] };
  }
  if (recentCellsLog.length === 0 || since < recentCellsLog[0].v - 1) {
    return { cells_mode: 'full', cells_version: cellsVersion, cells_flat: getFlatBuiltCells() };
  }
  const flat = [];
  for (const entry of recentCellsLog) {
    if (entry.v > since) {
      flat.push(entry.px, entry.pz);
    }
  }
  return { cells_mode: 'delta', cells_version: cellsVersion, cells_flat: flat };
}

async function addLog(actor, action, regionId, detail) {
  const ts = nowIso();
  const entry = {
    actor: String(actor || 'System').slice(0, 64),
    action: String(action || 'UPDATE').slice(0, 32),
    region_id: String(regionId || '').slice(0, 16),
    detail: String(detail || '').slice(0, 240),
    created_at: ts,
  };
  let id = Date.now();
  try {
    if (typeof db.insertActivityLog === 'function') {
      id = await db.insertActivityLog(entry);
    } else {
      await db.run(
        'INSERT INTO activity_logs (actor, action, region_id, detail, created_at) VALUES (?, ?, ?, ?, ?)',
        [entry.actor, entry.action, entry.region_id, entry.detail, entry.created_at]
      );
    }
  } catch (err) {
    console.error('Activity log insert error:', err?.message || err);
  }
  logsCache.unshift({ id, ...entry });
  if (logsCache.length > 50) logsCache.length = 50;
}

function normalizeIncomingBlockCode(rawCode) {
  const n = Number(rawCode) | 0;
  if (n >= 0 && n <= 3) return LEGACY_CODE_TO_R8[n];
  return n & 0xFF;
}

function upgradeLegacyTileV1ToR8(raw16k) {
  const buf = new Uint8Array(TILE_BYTES);
  let blockCount = 0;
  for (let i = 0; i < LEGACY_TILE_BYTES_V1; i++) {
    const b = raw16k[i];
    if (b === 0) continue;
    const base = i << 2;
    const c0 = LEGACY_CODE_TO_R8[b & 3];
    const c1 = LEGACY_CODE_TO_R8[(b >>> 2) & 3];
    const c2 = LEGACY_CODE_TO_R8[(b >>> 4) & 3];
    const c3 = LEGACY_CODE_TO_R8[(b >>> 6) & 3];
    if (c0) { buf[base] = c0; blockCount++; }
    if (c1) { buf[base + 1] = c1; blockCount++; }
    if (c2) { buf[base + 2] = c2; blockCount++; }
    if (c3) { buf[base + 3] = c3; blockCount++; }
  }
  return { buf, blockCount };
}

function setMapTileBlock(wx, wz, rawCode, ts = nowIso()) {
  if (!Number.isInteger(wx) || !Number.isInteger(wz)) return null;
  const rx = wx - MAP_MIN_X;
  const rz = wz - MAP_MIN_Z;
  if (rx < 0 || rx >= MAP_W || rz < 0 || rz >= MAP_H) return null;
  const c = normalizeIncomingBlockCode(rawCode);
  const tx = rx >> 8;
  const tz = rz >> 8;
  if (tx < 0 || tx >= TILES_X || tz < 0 || tz >= TILES_Z) return null;
  const tileKey = (tx << 5) | tz;
  let tile = mapTiles.get(tileKey);
  if (!tile) {
    if (c === 0) return null;
    tile = {
      tile_key: tileKey,
      tx,
      tz,
      buf: new Uint8Array(TILE_BYTES),
      blockCount: 0,
      version: 0,
      updatedAt: ts,
      gzipCache: null,
      brCache: null,
    };
    mapTiles.set(tileKey, tile);
  }
  const lx = rx & 255;
  const lz = rz & 255;
  const idx = (lz << 8) | lx;
  const prev = tile.buf[idx];
  if (prev === c) return null;
  tile.buf[idx] = c;
  if (prev === 0 && c > 0) {
    tile.blockCount++;
    totalBlocks1x1++;
  } else if (prev > 0 && c === 0) {
    tile.blockCount = Math.max(0, tile.blockCount - 1);
    totalBlocks1x1 = Math.max(0, totalBlocks1x1 - 1);
  }
  tile.version++;
  tile.gzipCache = null;
  tile.brCache = null;
  tile.updatedAt = ts;
  dirtyTiles.add(tileKey);
  dirtyOverviewTiles.add(tileKey);
  overviewGzipCache = null;
  overviewBrCache = null;
  overviewVersion++;
  return { tx, tz, version: tile.version, wx, wz, code: c };
}

function applyMapSurfaceChunk(cx, cz, raw256, ts = nowIso(), changedTileVersions = null) {
  if (!Number.isInteger(cx) || !Number.isInteger(cz) || !raw256 || raw256.length !== 256) return null;
  const rx0 = (cx << 4) - MAP_MIN_X;
  const rz0 = (cz << 4) - MAP_MIN_Z;
  if (rx0 < 0 || rx0 >= MAP_W || rz0 < 0 || rz0 >= MAP_H) return null;
  const tx = rx0 >> 8;
  const tz = rz0 >> 8;
  if (tx < 0 || tx >= TILES_X || tz < 0 || tz >= TILES_Z) return null;
  const tileKey = (tx << 5) | tz;
  let tile = mapTiles.get(tileKey);
  if (!tile) {
    let hasNonZero = false;
    for (let i = 0; i < 256; i++) {
      if (raw256[i] !== 0) {
        hasNonZero = true;
        break;
      }
    }
    if (!hasNonZero) return null;
    tile = {
      tile_key: tileKey,
      tx,
      tz,
      buf: new Uint8Array(TILE_BYTES),
      blockCount: 0,
      version: 0,
      updatedAt: ts,
      gzipCache: null,
      brCache: null,
    };
    mapTiles.set(tileKey, tile);
  }
  const tbuf = tile.buf;
  const baseLx = rx0 & 255;
  const baseLz = rz0 & 255;
  let modified = false;
  let countDelta = 0;
  for (let lz = 0; lz < 16; lz++) {
    const rowOff = ((baseLz + lz) << 8) | baseLx;
    const srcRow = lz << 4;
    for (let lx = 0; lx < 16; lx++) {
      const c = raw256[srcRow | lx] & 0xFF;
      const idx = rowOff + lx;
      const prev = tbuf[idx];
      if (prev === c) continue;
      tbuf[idx] = c;
      modified = true;
      if (prev === 0 && c > 0) countDelta++;
      else if (prev > 0 && c === 0) countDelta--;
    }
  }
  if (!modified) return null;
  if (countDelta !== 0) {
    tile.blockCount = Math.max(0, tile.blockCount + countDelta);
    totalBlocks1x1 = Math.max(0, totalBlocks1x1 + countDelta);
  }
  tile.version++;
  tile.gzipCache = null;
  tile.brCache = null;
  tile.updatedAt = ts;
  dirtyTiles.add(tileKey);
  dirtyOverviewTiles.add(tileKey);
  overviewGzipCache = null;
  overviewBrCache = null;
  overviewVersion++;
  const keyStr = `${tx},${tz}`;
  if (changedTileVersions) {
    changedTileVersions.set(keyStr, tile.version);
    return changedTileVersions;
  }
  return new Map([[keyStr, tile.version]]);
}

function rebuildWorldOverviewIfNeeded() {
  if (dirtyOverviewTiles.size === 0) return overviewBuf;
  const cellsPerTile = TILE_SIZE / OVERVIEW_SCALE; // 64
  for (const tileKey of dirtyOverviewTiles) {
    const tx = tileKey >> 5;
    const tz = tileKey & 31;
    const baseOx = tx * cellsPerTile;
    const baseOz = tz * cellsPerTile;
    if (baseOx >= OVERVIEW_W || baseOz >= OVERVIEW_H) continue;
    const tile = mapTiles.get(tileKey);
    if (!tile || tile.blockCount <= 0) {
      const rowLen = Math.min(cellsPerTile, OVERVIEW_W - baseOx);
      for (let oz = 0; oz < cellsPerTile; oz++) {
        const goz = baseOz + oz;
        if (goz >= OVERVIEW_H) break;
        const dstRow = goz * OVERVIEW_W + baseOx;
        overviewBuf.fill(0, dstRow, dstRow + rowLen);
      }
      continue;
    }
    const tbuf = tile.buf;
    for (let oz = 0; oz < cellsPerTile; oz++) {
      const goz = baseOz + oz;
      if (goz >= OVERVIEW_H) break;
      const dstRow = goz * OVERVIEW_W + baseOx;
      const sz0 = oz * OVERVIEW_SCALE;
      for (let ox = 0; ox < cellsPerTile; ox++) {
        const gox = baseOx + ox;
        if (gox >= OVERVIEW_W) break;
        const sx0 = ox * OVERVIEW_SCALE;
        let cryingByte = 0;
        let cryingCount = 0;
        let obsByte = 0;
        let obsCount = 0;
        let bestTerrain = 0;
        let bestCount = 0;
        let touchedCount = 0;
        for (let dy = 0; dy < OVERVIEW_SCALE; dy++) {
          const rowOff = (sz0 + dy) << 8;
          for (let dx = 0; dx < OVERVIEW_SCALE; dx++) {
            const b = tbuf[rowOff | (sx0 + dx)];
            if (b === 0) continue;
            const cid = b >>> 2;
            if (cid === 62) {
              if (!cryingByte) cryingByte = b;
              cryingCount++;
            } else if (cid === 63) {
              if (!obsByte) obsByte = b;
              obsCount++;
            } else {
              const prev = overviewFreqScratch[b];
              if (prev === 0) overviewTouchedScratch[touchedCount++] = b;
              const cnt = prev + 1;
              overviewFreqScratch[b] = cnt;
              if (cnt > bestCount) {
                bestCount = cnt;
                bestTerrain = b;
              }
            }
          }
        }
        for (let ti = 0; ti < touchedCount; ti++) {
          overviewFreqScratch[overviewTouchedScratch[ti]] = 0;
        }
        let chosen = bestTerrain;
        if (cryingCount > 0 && obsCount > 0) {
          chosen = cryingCount >= obsCount ? cryingByte : obsByte;
        } else if (cryingCount > 0) {
          chosen = cryingByte;
        } else if (obsCount > 0) {
          chosen = obsByte;
        }
        overviewBuf[dstRow + ox] = chosen;
      }
    }
  }
  dirtyOverviewTiles.clear();
  overviewGzipCache = null;
  overviewBrCache = null;
  return overviewBuf;
}

function detectRegionFast(x, z) {
  for (const r of regionsList) {
    if (x >= r.min_x && x <= r.max_x && z >= r.min_z && z <= r.max_z) return r.id;
  }
  return '';
}

function hasBuiltCellsInRegion(region) {
  if (!region) return false;
  const minX = Number(region.min_x);
  const maxX = Number(region.max_x);
  const minZ = Number(region.min_z);
  const maxZ = Number(region.max_z);
  for (const [px, pz] of builtCellMap.values()) {
    const wx = -2816 + px * 8;
    const wz = -1856 + pz * 8;
    if (wx >= minX && wx <= maxX && wz >= minZ && wz <= maxZ) {
      return true;
    }
  }
  return false;
}

// ==================== ASYNC BATCHED DB FLUSHER (CUTS SUPABASE QUERIES BY ~90%) ====================

const deletedMembersInFlight = new Set();
const regionWriteRev = new Map();
let flushInFlight = false;
let flushInFlightPromise = null;
let flushTimer = null;
let tileFlushTimer = null;
let lastTileFlushAt = 0;
let forceNextTileFlush = false;
let shuttingDown = false;

async function runWithConcurrency(taskFns, maxConcurrency = 2) {
  if (taskFns.length === 0) return;
  let nextIdx = 0;
  let firstErr = null;
  const workerCount = Math.min(maxConcurrency, taskFns.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (nextIdx < taskFns.length) {
      const idx = nextIdx++;
      try {
        await taskFns[idx]();
      } catch (err) {
        if (!firstErr) firstErr = err;
      }
    }
  });
  await Promise.all(workers);
  if (firstErr) throw firstErr;
}

function scheduleDbFlush(delayMs = FAST_FLUSH_DELAY_MS) {
  if (flushTimer || shuttingDown) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushDirtyToDb().catch((err) => console.error('DB flush error:', err?.message || err));
  }, delayMs);
}

function scheduleTileFlush() {
  if (tileFlushTimer || shuttingDown || dirtyTiles.size === 0) return;
  const elapsed = Date.now() - lastTileFlushAt;
  const delayMs = elapsed >= TILE_FLUSH_MIN_INTERVAL_MS
    ? FAST_FLUSH_DELAY_MS
    : Math.max(200, TILE_FLUSH_MIN_INTERVAL_MS - elapsed);
  tileFlushTimer = setTimeout(() => {
    tileFlushTimer = null;
    flushDirtyToDb().catch((err) => console.error('DB tile flush error:', err?.message || err));
  }, delayMs);
}

if (dirtyTiles.size > 0) {
  scheduleTileFlush();
}

async function flushDirtyToDb({ forceTiles = false } = {}) {
  if (flushInFlight) return flushInFlightPromise;
  const nowMs = Date.now();
  const shouldFlushTiles = dirtyTiles.size > 0 && (
    forceTiles || forceNextTileFlush || shuttingDown || (nowMs - lastTileFlushAt) >= TILE_FLUSH_MIN_INTERVAL_MS
  );
  if (dirtyMembers.size === 0 && dirtyRegions.size === 0 && dirtyCells.size === 0 && !shouldFlushTiles) {
    if (!shuttingDown && dirtyTiles.size > 0) scheduleTileFlush();
    return;
  }
  flushInFlight = true;

  const memberNames = Array.from(dirtyMembers);
  dirtyMembers.clear();
  const regionIds = Array.from(dirtyRegions);
  dirtyRegions.clear();
  const cellsEntries = Array.from(dirtyCells.entries());
  dirtyCells.clear();
  const cellsBatch = cellsEntries.map(([, pt]) => pt);
  let tileKeys = [];
  if (shouldFlushTiles) {
    if (tileFlushTimer) {
      clearTimeout(tileFlushTimer);
      tileFlushTimer = null;
    }
    forceNextTileFlush = false;
    lastTileFlushAt = nowMs;
    tileKeys = Array.from(dirtyTiles);
    dirtyTiles.clear();
  }

  const failedMembers = [];
  const failedRegions = [];
  const failedTiles = [];
  let cellsFailed = false;

  const runPromise = (async () => {
    try {
      const taskFns = [];
      for (const name of memberNames) {
        const m = membersMap.get(name);
        if (!m || deletedMembersInFlight.has(name)) continue;
        const memberRef = m;
        const memberSnap = {
          ...memberRef,
          telemetryJson: JSON.stringify(memberRef.telemetry || {}),
        };
        taskFns.push(async () => {
          if (deletedMembersInFlight.has(name) || membersMap.get(name) !== memberRef) return;
          try {
            const realId = await db.upsertMemberHeartbeat(memberSnap);
            if (realId && membersMap.get(name) === memberRef && !deletedMembersInFlight.has(name) && memberRef.id !== Number(realId)) {
              memberRef.id = Number(realId);
            }
          } catch (err) {
            failedMembers.push(name);
            throw err;
          }
        });
      }
      for (const id of regionIds) {
        const r = regionsMap.get(id);
        if (!r) continue;
        const revAtSnapshot = regionWriteRev.get(id) || 0;
        const regionSnap = {
          id: r.id,
          placed_blocks: r.placed_blocks,
          status: r.status,
          assignee: r.assignee || '',
          updated_at: r.updated_at,
        };
        taskFns.push(async () => {
          if ((regionWriteRev.get(id) || 0) !== revAtSnapshot) return;
          try {
            await db.syncRegionSnapshot(regionSnap);
          } catch (err) {
            if ((regionWriteRev.get(id) || 0) === revAtSnapshot) {
              failedRegions.push(id);
            }
            throw err;
          }
        });
      }
      if (cellsBatch.length > 0) {
        taskFns.push(async () => {
          try {
            await db.insertBuiltCells(cellsBatch);
          } catch (err) {
            cellsFailed = true;
            throw err;
          }
        });
      }
      if (typeof db.upsertMapTile === 'function' && tileKeys.length > 0) {
        for (const tk of tileKeys) {
          const tile = mapTiles.get(tk);
          if (!tile) continue;
          const verAtSnap = tile.version;
          const cachedGz = tile.gzipCache;
          const bufSnap = cachedGz ? null : Buffer.from(tile.buf);
          const blockCountSnap = tile.blockCount;
          const updatedAtSnap = tile.updatedAt;
          const tileKeySnap = tile.tile_key;
          const txSnap = tile.tx;
          const tzSnap = tile.tz;
          taskFns.push(async () => {
            try {
              const gzData = cachedGz || await gzipAsync(bufSnap, { level: TILE_GZIP_LEVEL });
              if (!cachedGz && tile.version === verAtSnap && mapTiles.get(tk) === tile) {
                tile.gzipCache = gzData;
              }
              await db.upsertMapTile({
                tile_key: tileKeySnap,
                tx: txSnap,
                tz: tzSnap,
                data: gzData,
                block_count: blockCountSnap,
                updated_at: updatedAtSnap,
              });
            } catch (err) {
              failedTiles.push(tk);
              throw err;
            }
          });
        }
      }
      await runWithConcurrency(taskFns, 2);
    } catch (err) {
      for (const n of failedMembers) {
        if (membersMap.has(n) && !deletedMembersInFlight.has(n)) dirtyMembers.add(n);
      }
      for (const id of failedRegions) dirtyRegions.add(id);
      for (const tk of failedTiles) dirtyTiles.add(tk);
      if (cellsFailed) {
        for (const [k, pt] of cellsEntries) {
          if (!dirtyCells.has(k)) dirtyCells.set(k, pt);
        }
      }
      console.error('Batched DB flush failed (re-queued):', err?.message || err);
    } finally {
      flushInFlight = false;
      if (!shuttingDown) {
        if (dirtyMembers.size > 0 || dirtyRegions.size > 0 || dirtyCells.size > 0) {
          scheduleDbFlush(1500);
        }
        if (dirtyTiles.size > 0) {
          scheduleTileFlush();
        }
      }
    }
  })();

  flushInFlightPromise = runPromise;
  try {
    await runPromise;
  } finally {
    if (flushInFlightPromise === runPromise) {
      flushInFlightPromise = null;
    }
  }
}

// Graceful shutdown flush (zero dropped heartbeats during live Render/host restarts)
let speedSampleTimer = null;
let ssePingTimer = null;
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (speedSampleTimer) clearInterval(speedSampleTimer);
    if (ssePingTimer) clearInterval(ssePingTimer);
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (tileFlushTimer) {
      clearTimeout(tileFlushTimer);
      tileFlushTimer = null;
    }
    if (pendingPatchTimer) {
      clearTimeout(pendingPatchTimer);
      pendingPatchTimer = null;
    }
    const hardExit = setTimeout(() => process.exit(0), 12000);
    hardExit.unref();
    try {
      for (const res of sseClients) {
        try { res.end(); } catch {}
        try { res.destroy(); } catch {}
      }
      sseClients.clear();
      const closePromise = new Promise((resolve) => server.close(() => resolve()));
      if (typeof server.closeIdleConnections === 'function') {
        try { server.closeIdleConnections(); } catch {}
      }
      while (flushInFlight && flushInFlightPromise) {
        await flushInFlightPromise;
      }
      await flushDirtyToDb({ forceTiles: true });
      await Promise.race([
        closePromise,
        new Promise((r) => setTimeout(r, 3000)),
      ]);
      while (flushInFlight && flushInFlightPromise) {
        await flushInFlightPromise;
      }
      await flushDirtyToDb({ forceTiles: true });
      if (typeof db.close === 'function') await db.close();
    } catch (err) {
      console.error('Shutdown error:', err?.message || err);
    } finally {
      process.exit(0);
    }
  });
}

// Idempotency maps: session_id -> last processed seq & last counted cumulative session_placed
const sessionLastSeq = new Map();
const sessionLastPlaced = new Map();

function recordSessionMap(map, key, value) {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= 500) {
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
const sseReplayBuffer = [];
let sseReplayBytes = 0;
let sseEventId = 0;
let pendingPatchTimer = null;
const pendingPatchMembers = new Set();
const pendingPatchRegions = new Set();
let pendingPatchCellsFlat = [];
let pendingPatchBlocksFlat = [];
const pendingPatchTileVersions = new Map();
let pendingPatchStrangers = false;
let pendingPatchLogs = false;

speedSampleTimer = setInterval(recordSpeedSample, SPEED_SAMPLE_INTERVAL_MS);
speedSampleTimer.unref();
ssePingTimer = setInterval(() => {
  if (sseClients.size > 0) {
    const pingData = JSON.stringify({ ts: Date.now(), boot_id: SERVER_BOOT_ID, event_id: sseEventId, cells_version: cellsVersion });
    writeSse(`event: ping\ndata: ${pingData}\n\n`);
  }
}, SSE_PING_INTERVAL_MS);
ssePingTimer.unref();
recordSpeedSample();

function writeSse(payload) {
  for (const res of sseClients) {
    if (res.destroyed || res.writableEnded || res.writableLength > 512 * 1024) {
      sseClients.delete(res);
      try { res.destroy(); } catch {}
      continue;
    }
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

function pushSseEvent(eventObj) {
  const id = ++sseEventId;
  const enriched = { ...eventObj, event_id: id, cells_version: cellsVersion };
  const json = JSON.stringify(enriched);
  const frame = `id: ${id}\ndata: ${json}\n\n`;
  const byteLen = Buffer.byteLength(frame, 'utf8');
  if (byteLen <= SSE_REPLAY_MAX_BYTES) {
    sseReplayBuffer.push({ id, frame, bytes: byteLen });
    sseReplayBytes += byteLen;
    while (sseReplayBuffer.length > SSE_REPLAY_MAX_EVENTS || sseReplayBytes > SSE_REPLAY_MAX_BYTES) {
      const dropped = sseReplayBuffer.shift();
      if (dropped) sseReplayBytes -= dropped.bytes;
    }
  } else {
    sseReplayBuffer.length = 0;
    sseReplayBytes = 0;
  }
  if (sseClients.size > 0) {
    writeSse(frame);
  }
  return id;
}

function queueHeartbeatPatch(memberName, regionId, newPairs, newBlocksFlat = null, changedTileVersions = null, includeStrangers = false, includeLogs = false) {
  if (memberName) pendingPatchMembers.add(memberName);
  if (regionId) pendingPatchRegions.add(regionId);
  if (includeStrangers) pendingPatchStrangers = true;
  if (includeLogs) pendingPatchLogs = true;
  if (newPairs && newPairs.length > 0) {
    for (const [px, pz] of newPairs) {
      pendingPatchCellsFlat.push(px, pz);
    }
  }
  if (newBlocksFlat && newBlocksFlat.length > 0 && pendingPatchBlocksFlat.length < MAX_SSE_PATCH_BLOCKS * 3) {
    for (let i = 0; i + 2 < newBlocksFlat.length && pendingPatchBlocksFlat.length < MAX_SSE_PATCH_BLOCKS * 3; i += 3) {
      pendingPatchBlocksFlat.push(newBlocksFlat[i], newBlocksFlat[i + 1], newBlocksFlat[i + 2]);
    }
  }
  if (changedTileVersions) {
    for (const [k, v] of changedTileVersions.entries()) {
      pendingPatchTileVersions.set(k, v);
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
        if (r) {
          regions.push({
            id: r.id,
            placed_blocks: r.placed_blocks,
            status: r.status,
            updated_at: r.updated_at,
          });
        }
      }
      pendingPatchRegions.clear();

      const cellsFlat = pendingPatchCellsFlat;
      pendingPatchCellsFlat = [];
      const blocksFlat = pendingPatchBlocksFlat;
      pendingPatchBlocksFlat = [];
      const tileVersionsObj = pendingPatchTileVersions.size > 0
        ? Object.fromEntries(pendingPatchTileVersions)
        : null;
      pendingPatchTileVersions.clear();
      const sendStrangers = pendingPatchStrangers;
      const sendLogs = pendingPatchLogs;
      pendingPatchStrangers = false;
      pendingPatchLogs = false;

      const patchSummary = computeSummary();
      const patchSummaryKey = getSummarySignature(patchSummary);
      const includeSummary = patchSummaryKey !== lastBroadcastSummaryKey;
      if (includeSummary) lastBroadcastSummaryKey = patchSummaryKey;

      let logsDelta = null;
      if (sendLogs && logsCache.length > 0) {
        const fresh = [];
        let maxId = lastBroadcastLogId;
        for (const l of logsCache) {
          const lid = Number(l?.id) || 0;
          if (lid > lastBroadcastLogId) {
            fresh.push(l);
            if (lid > maxId) maxId = lid;
            if (fresh.length >= 10) break;
          }
        }
        if (fresh.length > 0) {
          lastBroadcastLogId = maxId;
          logsDelta = fresh;
        }
      }

      pushSseEvent({
        type: 'patch',
        ts: nowIso(),
        members,
        regions,
        ...(includeSummary ? { summary: patchSummary } : {}),
        ...(cellsFlat.length > 0 ? { cells_flat: cellsFlat } : {}),
        ...(blocksFlat.length > 0 ? { blocks_flat: blocksFlat } : {}),
        ...(tileVersionsObj ? { tile_versions: tileVersionsObj } : {}),
        ...(sendStrangers ? { strangers: getActiveStrangers() } : {}),
        ...(logsDelta ? { logs_delta: logsDelta } : {}),
      });
    }, SSE_PATCH_COALESCE_MS);
  }
}

function broadcastSync(reason = 'update', extra = null) {
  if (extra && extra.summary) {
    lastBroadcastSummaryKey = getSummarySignature(extra.summary);
  }
  pushSseEvent({
    type: 'sync',
    reason,
    ts: nowIso(),
    ...(extra || {}),
  });
}

// ==================== HTTP COMPRESSION (BROTLI + GZIP), AUTH, CORS & STATIC CACHE ====================

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
};

function safeSecretEqual(provided, expected) {
  if (!provided || !expected) return false;
  const a = createHash('sha256').update(String(provided), 'utf8').digest();
  const b = createHash('sha256').update(String(expected), 'utf8').digest();
  return timingSafeEqual(a, b);
}

function extractAuthToken(req, headerName) {
  const direct = req.headers[headerName];
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  const auth = req.headers['authorization'];
  if (typeof auth === 'string') {
    const m = auth.match(/^Bearer\s+(.+)$/i);
    if (m && m[1].trim()) return m[1].trim();
  }
  return '';
}

function requireManagerAuth(req, res) {
  if (!MANAGER_PIN) return true;
  const provided = extractAuthToken(req, 'x-manager-pin');
  if (safeSecretEqual(provided, MANAGER_PIN)) return true;
  sendJson(res, 401, { error: 'Unauthorized: valid manager PIN required' }, req);
  return false;
}

function requireBotAuth(req, res) {
  if (!BOT_TOKEN) return true;
  const provided = extractAuthToken(req, 'x-bot-token');
  if (safeSecretEqual(provided, BOT_TOKEN)) return true;
  sendJson(res, 401, { error: 'Unauthorized: valid bot token required' }, req);
  return false;
}

function getCorsHeaders(req) {
  if (!req) return {};
  const originRaw = req.headers['origin'];
  if (!originRaw || typeof originRaw !== 'string') return {};
  const origin = originRaw.trim().replace(/\/+$/, '');
  if (!origin) return {};
  if (ALLOWED_ORIGINS.has(origin)) {
    return { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
  }
  try {
    const parsed = new URL(origin);
    const reqHost = String(req.headers.host || '').trim().toLowerCase();
    if (reqHost && parsed.host.toLowerCase() === reqHost) {
      return { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
    }
  } catch {}
  return {};
}

function withVaryHeader(headers, extra) {
  const parts = [];
  if (headers.Vary) {
    for (const v of String(headers.Vary).split(',')) {
      const t = v.trim();
      if (t && !parts.includes(t)) parts.push(t);
    }
  }
  if (extra && !parts.includes(extra)) parts.push(extra);
  if (parts.length > 0) headers.Vary = parts.join(', ');
  return headers;
}

function safeDecodeSegment(seg) {
  try {
    return decodeURIComponent(seg);
  } catch {
    return null;
  }
}

function etagMatches(headerVal, etag) {
  if (!headerVal || !etag) return false;
  const raw = String(headerVal).trim();
  if (!raw) return false;
  if (raw === etag || raw === '*') return true;
  if (!raw.includes(',')) return false;
  return raw.split(',').some((part) => part.trim() === etag);
}

async function encodeBufferCachedAsync(raw, meta = {}) {
  const compressible = raw.length > 512;
  const brQuality = 6;
  const gzLevel = 4;
  const [br, gz] = compressible
    ? await Promise.all([
      brotliCompressAsync(raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: brQuality } }),
      gzipAsync(raw, { level: gzLevel }),
    ])
    : [null, null];
  return { version: cellsVersion, ...meta, raw, br, gz };
}

async function encodeJsonCachedAsync(data, meta = {}) {
  const raw = Buffer.from(JSON.stringify(data), 'utf8');
  return encodeBufferCachedAsync(raw, meta);
}

function sendPreencoded(res, status, entry, req = null, extraHeaders = null) {
  if (res.destroyed || res.writableEnded || res.headersSent) return;
  const acceptEnc = req ? String(req.headers['accept-encoding'] || '') : '';
  const cors = getCorsHeaders(req);
  const baseHeaders = {
    ...SECURITY_HEADERS,
    ...cors,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...(extraHeaders || {}),
  };
  if (entry.br && acceptEnc.includes('br')) {
    const h = withVaryHeader({ ...baseHeaders, 'Content-Encoding': 'br', 'Content-Length': entry.br.length }, 'Accept-Encoding');
    res.writeHead(status, h);
    return res.end(entry.br);
  }
  if (entry.gz && acceptEnc.includes('gzip')) {
    const h = withVaryHeader({ ...baseHeaders, 'Content-Encoding': 'gzip', 'Content-Length': entry.gz.length }, 'Accept-Encoding');
    res.writeHead(status, h);
    return res.end(entry.gz);
  }
  res.writeHead(status, { ...baseHeaders, 'Content-Length': entry.raw.length });
  res.end(entry.raw);
}

async function sendRawBufferCompressed(res, status, bodyBuf, contentType, req = null, extraHeaders = null) {
  if (res.destroyed || res.writableEnded || res.headersSent) return;
  try {
    const acceptEnc = req ? String(req.headers['accept-encoding'] || '') : '';
    const cors = getCorsHeaders(req);
    const baseHeaders = {
      ...SECURITY_HEADERS,
      ...cors,
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
      ...(extraHeaders || {}),
    };

    if (bodyBuf.length > 512) {
      const brQuality = bodyBuf.length > 32768 ? 2 : 4;
      const gzLevel = bodyBuf.length > 32768 ? 1 : 4;
      if (acceptEnc.includes('br')) {
        const br = await brotliCompressAsync(bodyBuf, {
          params: { [zlibConstants.BROTLI_PARAM_QUALITY]: brQuality },
        });
        if (res.destroyed || res.writableEnded || res.headersSent) return;
        const h = withVaryHeader({ ...baseHeaders, 'Content-Encoding': 'br', 'Content-Length': br.length }, 'Accept-Encoding');
        res.writeHead(status, h);
        return res.end(br);
      }
      if (acceptEnc.includes('gzip')) {
        const gz = await gzipAsync(bodyBuf, { level: gzLevel });
        if (res.destroyed || res.writableEnded || res.headersSent) return;
        const h = withVaryHeader({ ...baseHeaders, 'Content-Encoding': 'gzip', 'Content-Length': gz.length }, 'Accept-Encoding');
        res.writeHead(status, h);
        return res.end(gz);
      }
    }
    res.writeHead(status, { ...baseHeaders, 'Content-Length': bodyBuf.length });
    res.end(bodyBuf);
  } catch (err) {
    console.error('Response send error:', err?.message || err);
    if (!res.headersSent && !res.destroyed && !res.writableEnded) {
      try {
        res.writeHead(500, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Internal server error');
      } catch {}
    }
  }
}

async function sendRawJsonBuf(res, status, bodyBuf, req = null, extraHeaders = null) {
  return sendRawBufferCompressed(res, status, bodyBuf, 'application/json; charset=utf-8', req, extraHeaders);
}

function sendJson(res, status, data, req = null, extraHeaders = null) {
  if (res.destroyed || res.writableEnded || res.headersSent) return;
  const bodyBuf = Buffer.from(JSON.stringify(data), 'utf8');
  if (bodyBuf.length <= 512) {
    const cors = getCorsHeaders(req);
    res.writeHead(status, {
      ...SECURITY_HEADERS,
      ...cors,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...(extraHeaders || {}),
      'Content-Length': bodyBuf.length,
    });
    res.end(bodyBuf);
    return;
  }
  return sendRawJsonBuf(res, status, bodyBuf, req, extraHeaders);
}

function readJsonBody(req, timeoutMs = BODY_READ_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const contentEncoding = String(req.headers['content-encoding'] || '').trim().toLowerCase();
    if (contentEncoding && contentEncoding !== 'identity' && contentEncoding !== 'gzip' && contentEncoding !== 'x-gzip') {
      const err = new Error('Unsupported Content-Encoding');
      err.code = 'UNSUPPORTED_ENCODING';
      req.resume();
      return reject(err);
    }
    const declaredLen = parseFiniteNum(req.headers['content-length']);
    if (declaredLen !== null && declaredLen > MAX_RAW_BODY_BYTES) {
      req.pause();
      return reject(new Error('Body too large'));
    }
    const isGzip = contentEncoding === 'gzip' || contentEncoding === 'x-gzip';
    const chunks = [];
    let totalBytes = 0;
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      const err = new Error('Request timeout');
      err.code = 'REQUEST_TIMEOUT';
      req.pause();
      reject(err);
    }, timeoutMs);
    timer.unref?.();

    const onData = (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > MAX_RAW_BODY_BYTES) {
        settled = true;
        cleanup();
        req.pause();
        reject(new Error('Body too large'));
        return;
      }
      chunks.push(buf);
    };
    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (totalBytes === 0) return resolve({});
      let rawBuf = Buffer.concat(chunks, totalBytes);
      if (isGzip) {
        try {
          rawBuf = gunzipSync(rawBuf, { maxOutputLength: MAX_DECOMPRESSED_BODY_BYTES });
        } catch (e) {
          if (e?.code === 'ERR_BUFFER_TOO_LARGE' || /maxOutputLength|Cannot create a Buffer larger/i.test(String(e?.message || ''))) {
            return reject(new Error('Body too large'));
          }
          const gzErr = new Error('Invalid gzip body');
          gzErr.code = 'INVALID_GZIP';
          return reject(gzErr);
        }
      }
      const raw = rawBuf.toString('utf8');
      if (!raw.trim()) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const objErr = new SyntaxError('JSON body must be an object');
          return reject(objErr);
        }
        resolve(parsed);
      } catch (e) {
        reject(e);
      }
    };
    const onError = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const onClose = () => {
      if (settled || req.complete) return;
      settled = true;
      cleanup();
      const err = new Error('Client aborted request');
      err.code = 'REQUEST_ABORTED';
      reject(err);
    };
    const cleanup = () => {
      clearTimeout(timer);
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('close', onClose);
    };
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('close', onClose);
  });
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

const COMPRESSIBLE_EXTS = new Set(['.html', '.css', '.js', '.json', '.svg']);
const staticCache = new Map();

function getStaticEntry(fullPath, ext, stat) {
  const cached = staticCache.get(fullPath);
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
    return cached;
  }
  const body = fs.readFileSync(fullPath);
  const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
  const compressible = COMPRESSIBLE_EXTS.has(ext) && body.length > 512;
  const gz = compressible ? gzipSync(body, { level: 6 }) : null;
  const br = compressible
    ? brotliCompressSync(body, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 9 } })
    : null;
  const cacheControl = (ext === '.png' || ext === '.jpg' || ext === '.svg')
    ? 'public, max-age=604800, stale-while-revalidate=2592000'
    : 'public, max-age=60, must-revalidate';
  const entry = {
    body,
    gz,
    br,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    mime: MIME_TYPES[ext] || 'application/octet-stream',
    etag,
    cacheControl,
  };
  staticCache.set(fullPath, entry);
  return entry;
}

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#0f1320"/><path d="M4 16s5-8 12-8 12 8 12 8-5 8-12 8S4 16 4 16z" fill="#1e1b4b" stroke="#c084fc" stroke-width="2"/><circle cx="16" cy="16" r="4.5" fill="#a855f7"/><circle cx="16" cy="16" r="2" fill="#f5d0fe"/></svg>`;
const FAVICON_BUF = Buffer.from(FAVICON_SVG, 'utf8');
const FAVICON_ETAG = `W/"fav-${createHash('sha1').update(FAVICON_BUF).digest('hex').slice(0, 12)}"`;

for (const name of ['index.html', 'logorender.html', 'logorender.js', 'styles.css', 'app.js']) {
  const full = path.join(PUBLIC_DIR, name);
  try {
    const st = fs.statSync(full);
    if (st.isFile()) {
      getStaticEntry(full, path.extname(full).toLowerCase(), st);
    }
  } catch {}
}

function serveStatic(req, res, pathname, hasVersionQuery = false) {
  const isHead = req.method === 'HEAD';
  if (pathname === '/favicon.ico' || pathname === '/favicon.svg') {
    if (etagMatches(req.headers['if-none-match'], FAVICON_ETAG)) {
      res.writeHead(304, {
        ...SECURITY_HEADERS,
        ETag: FAVICON_ETAG,
        'Cache-Control': 'public, max-age=604800',
      });
      return res.end();
    }
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Content-Length': FAVICON_BUF.length,
      ETag: FAVICON_ETAG,
      'Cache-Control': 'public, max-age=604800',
    });
    return isHead ? res.end() : res.end(FAVICON_BUF);
  }
  const relPath = (pathname === '/' ? '/index.html' : (pathname === '/logorender' || pathname === '/logorender/' ? '/logorender.html' : pathname));
  const decoded = safeDecodeSegment(relPath);
  if (decoded === null || decoded.includes('\0')) {
    res.writeHead(400, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end(isHead ? undefined : 'Bad request');
  }
  const safePath = path.normalize(decoded).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.resolve(PUBLIC_DIR, '.' + (safePath.startsWith(path.sep) || safePath.startsWith('/') ? safePath : path.sep + safePath));
  let stat;
  if (fullPath.startsWith(PUBLIC_ROOT)) {
    try {
      stat = fs.statSync(fullPath);
    } catch {
      stat = null;
    }
  }
  if (!stat || stat.isDirectory()) {
    res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end(isHead ? undefined : 'Not found');
  }
  const ext = path.extname(fullPath).toLowerCase();
  let entry;
  try {
    entry = getStaticEntry(fullPath, ext, stat);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(isHead ? undefined : 'Not found');
    }
    console.error('Static read error:', fullPath, err?.message || err);
    res.writeHead(500, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end(isHead ? undefined : 'Internal server error');
  }
  const effCacheControl = (ext === '.js' || ext === '.css')
    ? 'public, no-cache'
    : entry.cacheControl;
  if (etagMatches(req.headers['if-none-match'], entry.etag)) {
    const h = {
      ...SECURITY_HEADERS,
      ETag: entry.etag,
      'Cache-Control': effCacheControl,
    };
    if (entry.br || entry.gz) h.Vary = 'Accept-Encoding';
    res.writeHead(304, h);
    return res.end();
  }
  const acceptEnc = String(req.headers['accept-encoding'] || '');
  if (acceptEnc.includes('br') && entry.br) {
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': entry.mime,
      'Content-Encoding': 'br',
      'Content-Length': entry.br.length,
      Vary: 'Accept-Encoding',
      ETag: entry.etag,
      'Cache-Control': effCacheControl,
    });
    return isHead ? res.end() : res.end(entry.br);
  }
  if (acceptEnc.includes('gzip') && entry.gz) {
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': entry.mime,
      'Content-Encoding': 'gzip',
      'Content-Length': entry.gz.length,
      Vary: 'Accept-Encoding',
      ETag: entry.etag,
      'Cache-Control': effCacheControl,
    });
    return isHead ? res.end() : res.end(entry.gz);
  }
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': entry.mime,
    'Content-Length': entry.body.length,
    ETag: entry.etag,
    'Cache-Control': effCacheControl,
  });
  return isHead ? res.end() : res.end(entry.body);
}

let lastDbPingAt = 0;
let lastDbPingOk = true;
let healthDbPingPromise = null;

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  } catch {
    res.writeHead(400, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Bad request');
  }
  const pathname = url.pathname;
  const method = req.method || 'GET';

  if (method === 'OPTIONS') {
    const cors = getCorsHeaders(req);
    res.writeHead(204, {
      ...SECURITY_HEADERS,
      ...cors,
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Content-Encoding, Authorization, X-Manager-Pin, X-Bot-Token',
    });
    return res.end();
  }

  if (pathname === '/health' && (method === 'GET' || method === 'HEAD')) {
    const now = Date.now();
    const forceDb = url.searchParams.get('db') === '1';
    const retryDelay = lastDbPingOk ? 3600_000 : HEALTH_DB_FORCE_THROTTLE_MS;
    const needDbPing = (now - lastDbPingAt >= retryDelay) || (forceDb && (now - lastDbPingAt >= HEALTH_DB_FORCE_THROTTLE_MS));
    let dbOk = lastDbPingOk;
    if (needDbPing) {
      if (!healthDbPingPromise) {
        healthDbPingPromise = db.get('SELECT 1 AS ok')
          .then(() => {
            lastDbPingAt = Date.now();
            lastDbPingOk = true;
            return true;
          })
          .catch((e) => {
            lastDbPingAt = Date.now();
            lastDbPingOk = false;
            console.error('Health DB ping error:', e?.message || e);
            return false;
          })
          .finally(() => {
            healthDbPingPromise = null;
          });
      }
      dbOk = await healthDbPingPromise;
    }
    const mem = process.memoryUsage();
    let tileBrCached = 0;
    let tileGzCached = 0;
    for (const tile of mapTiles.values()) {
      if (tile.brCache) tileBrCached++;
      if (tile.gzipCache) tileGzCached++;
    }
    const payload = Buffer.from(JSON.stringify({
      ok: dbOk,
      boot_id: SERVER_BOOT_ID,
      db: db.mode,
      uptime: Math.floor(process.uptime()),
      sseClients: sseClients.size,
      eventId: sseEventId,
      cellsVersion,
      replayBufferSize: sseReplayBuffer.length,
      dirtyMembers: dirtyMembers.size,
      dirtyRegions: dirtyRegions.size,
      dirtyCells: dirtyCells.size,
      dirtyTiles: dirtyTiles.size,
      mapTilesCount: mapTiles.size,
      totalBlocks1x1,
      flushInFlight,
      snapshots: longSnapshots.length,
      waypoints: waypointsCache.length,
      discordAlerts: Boolean(DISCORD_WEBHOOK_URL),
      lastDbPingAt: lastDbPingAt ? new Date(lastDbPingAt).toISOString() : null,
      server_time: nowIso(),
      memory: {
        rssMb: Math.round((mem.rss / 1048576) * 10) / 10,
        heapUsedMb: Math.round((mem.heapUsed / 1048576) * 10) / 10,
        heapTotalMb: Math.round((mem.heapTotal / 1048576) * 10) / 10,
        externalMb: Math.round((mem.external / 1048576) * 10) / 10,
      },
      sse: {
        clients: sseClients.size,
        eventId: sseEventId,
        replayBufferSize: sseReplayBuffer.length,
        replayBufferBytes: sseReplayBytes,
        pendingMembers: pendingPatchMembers.size,
        pendingRegions: pendingPatchRegions.size,
        pendingCells: pendingPatchCellsFlat.length >> 1,
        pendingBlocks: Math.floor(pendingPatchBlocksFlat.length / 3),
      },
      cache: {
        staticEntries: staticCache.size,
        replayEntries: replayEncodedCache.size,
        historyEntries: historyEncodedCache.size,
        botHistoryEntries: botHistoryEncodedCache.size,
        tileBatchEntries: tileBatchEncodedCache.size,
        tileBrCached,
        tileGzCached,
        tileIndexCached: Boolean(cachedTileIndexResp),
        overviewBrCached: Boolean(overviewBrCache),
        overviewGzCached: Boolean(overviewGzipCache),
        snapshotBlobEntries: mapSnapshotBlobCache.size,
      },
    }), 'utf8');
    res.writeHead(dbOk ? 200 : 503, {
      ...SECURITY_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': payload.length,
      'Cache-Control': 'no-store',
    });
    return method === 'HEAD' ? res.end() : res.end(payload);
  }

  if (pathname === '/' && method === 'HEAD') {
    return serveStatic(req, res, pathname);
  }

  try {
    if (method === 'GET' && pathname === '/api/events') {
      if (sseClients.size >= MAX_SSE_CLIENTS) {
        for (const client of sseClients) {
          if (client.destroyed || client.writableEnded) sseClients.delete(client);
        }
        if (sseClients.size >= MAX_SSE_CLIENTS) {
          return sendJson(res, 503, { error: 'Too many active SSE clients' }, req);
        }
      }
      const cors = getCorsHeaders(req);
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        ...cors,
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders?.();
      res.write('retry: 3000\n');
      res.write(`data: ${JSON.stringify({ type: 'connected', boot_id: SERVER_BOOT_ID, ts: nowIso(), event_id: sseEventId, cells_version: cellsVersion })}\n\n`);
      const sinceHeader = req.headers['last-event-id'];
      const sinceRaw = sinceHeader !== undefined && String(sinceHeader).trim() !== ''
        ? String(sinceHeader).trim()
        : (url.searchParams.get('since') || '').trim();
      if (sinceRaw !== '') {
        const sinceId = Number(sinceRaw);
        if (Number.isInteger(sinceId) && sinceId >= 0) {
          if (sinceId === sseEventId) {
            // Already up-to-date
          } else if (sseReplayBuffer.length > 0 && sinceId >= sseReplayBuffer[0].id - 1 && sinceId < sseEventId) {
            for (const entry of sseReplayBuffer) {
              if (res.destroyed || res.writableEnded) return;
              if (entry.id > sinceId) {
                res.write(entry.frame);
              }
            }
          } else if (!res.destroyed && !res.writableEnded) {
            res.write(`data: ${JSON.stringify({ type: 'resync', boot_id: SERVER_BOOT_ID, ts: nowIso(), event_id: sseEventId, cells_version: cellsVersion })}\n\n`);
          }
        }
      }
      if (res.destroyed || res.writableEnded) return;
      sseClients.add(res);
      const cleanup = () => sseClients.delete(res);
      req.on('close', cleanup);
      req.on('error', cleanup);
      res.on('close', cleanup);
      res.on('error', cleanup);
      return;
    }

    if (method === 'GET' && pathname === '/api/bootstrap') {
      const sinceRaw = url.searchParams.get('cells_since');
      const cellsPayload = getBuiltCellsPayload(sinceRaw);
      if (cellsPayload.cells_mode === 'full') {
        const nowMs = Date.now();
        if (
          !cachedBootstrapFullResp
          || cachedBootstrapFullResp.version !== cellsVersion
          || cachedBootstrapFullResp.stateRev !== stateRevision
          || cachedBootstrapFullResp.eventId !== sseEventId
          || (nowMs - cachedBootstrapFullResp.cachedAt) > 2000
        ) {
          const headObj = {
            ...getMemoryState(),
            boot_id: SERVER_BOOT_ID,
            event_id: sseEventId,
            cells_mode: 'full',
            cells_version: cellsVersion,
          };
          const headJson = JSON.stringify(headObj);
          const raw = Buffer.from(`${headJson.slice(0, -1)},"cells_flat":${getFlatBuiltCellsJson()}}`, 'utf8');
          cachedBootstrapFullResp = await encodeBufferCachedAsync(raw, {
            stateRev: stateRevision,
            eventId: sseEventId,
            cachedAt: nowMs,
          });
        }
        return sendPreencoded(res, 200, cachedBootstrapFullResp, req);
      }
      return sendJson(res, 200, {
        ...getMemoryState(),
        boot_id: SERVER_BOOT_ID,
        event_id: sseEventId,
        ...cellsPayload,
      }, req);
    }

    if (method === 'GET' && pathname === '/api/state') {
      const nowMs = Date.now();
      if (
        !cachedStateResp
        || cachedStateResp.version !== cellsVersion
        || cachedStateResp.stateRev !== stateRevision
        || cachedStateResp.eventId !== sseEventId
        || (nowMs - cachedStateResp.cachedAt) > 2000
      ) {
        cachedStateResp = await encodeJsonCachedAsync({
          ...getMemoryState(),
          boot_id: SERVER_BOOT_ID,
          event_id: sseEventId,
          cells_version: cellsVersion,
        }, { stateRev: stateRevision, eventId: sseEventId, cachedAt: nowMs });
      }
      return sendPreencoded(res, 200, cachedStateResp, req);
    }

    if (method === 'GET' && pathname === '/api/history') {
      const rawRange = url.searchParams.get('range') || '10m';
      const normRange = (rawRange === '1h' || rawRange === '24h') ? rawRange : '10m';
      const remBlocks = computeRemainingBlocks();
      const etag = `"hist-${normRange}-v${speedHistoryVersion}-r${remBlocks}"`;
      if (etagMatches(req.headers['if-none-match'], etag)) {
        res.writeHead(304, { ...SECURITY_HEADERS, ...getCorsHeaders(req), ETag: etag, Vary: 'Accept-Encoding', 'Cache-Control': 'no-cache' });
        return res.end();
      }
      let entry = historyEncodedCache.get(normRange);
      if (!entry || entry.etag !== etag) {
        entry = await encodeJsonCachedAsync(buildHistoryResponse(normRange, remBlocks), {
          etag,
          ver: speedHistoryVersion,
          remBlocks,
        });
        touchLruMap(historyEncodedCache, normRange, entry, HISTORY_CACHE_RANGES);
      }
      return sendPreencoded(res, 200, entry, req, { ETag: etag, 'Cache-Control': 'no-cache' });
    }

    if (method === 'GET' && pathname.startsWith('/api/bot/') && pathname.endsWith('/history')) {
      const rawName = pathname.slice('/api/bot/'.length, -'/history'.length);
      const botName = safeDecodeSegment(rawName);
      if (!botName) return sendJson(res, 400, { error: 'Invalid bot name' }, req);
      const rawMember = membersMap.get(botName) || null;
      const samples = botHistoryMap.get(botName) || [];
      if (!rawMember && samples.length === 0) {
        return sendJson(res, 200, {
          name: botName,
          online: false,
          member: null,
          samples: [],
          stats: { avgBpm: 0, peakBpm: 0, count: 0 },
        }, req);
      }
      const online = rawMember ? isBotOnlineServer(rawMember) : false;
      const botVer = botMetaVerMap.get(botName) || 0;
      const nameHash = createHash('sha1').update(botName).digest('hex').slice(0, 10);
      const etag = `"bh-${nameHash}-v${botVer}-${online ? 1 : 0}"`;
      if (etagMatches(req.headers['if-none-match'], etag)) {
        res.writeHead(304, { ...SECURITY_HEADERS, ...getCorsHeaders(req), ETag: etag, Vary: 'Accept-Encoding', 'Cache-Control': 'no-cache' });
        return res.end();
      }
      let entry = botHistoryEncodedCache.get(botName);
      if (entry && entry.etag === etag) {
        touchLruMap(botHistoryEncodedCache, botName, entry, BOT_HISTORY_CACHE_MAX);
      } else {
        const member = rawMember && !online && rawMember.status !== 'offline'
          ? { ...rawMember, status: 'offline', stale_offline: true }
          : rawMember;
        let sumBpm = 0;
        let peakBpm = 0;
        for (const s of samples) {
          const b = Number(s.bpm || 0);
          sumBpm += b;
          if (b > peakBpm) peakBpm = b;
        }
        entry = await encodeJsonCachedAsync({
          name: botName,
          online,
          member,
          samples,
          stats: {
            avgBpm: samples.length > 0 ? Math.round(sumBpm / samples.length) : 0,
            peakBpm,
            count: samples.length,
          },
        }, { etag, ver: botVer, online });
        touchLruMap(botHistoryEncodedCache, botName, entry, BOT_HISTORY_CACHE_MAX);
      }
      return sendPreencoded(res, 200, entry, req, { ETag: etag, 'Cache-Control': 'no-cache' });
    }

    if (method === 'GET' && pathname === '/api/logs') {
      const actionFilter = (url.searchParams.get('action') || '').trim().toUpperCase();
      const actorFilter = (url.searchParams.get('actor') || '').trim().toLowerCase();
      const regionFilter = (url.searchParams.get('region') || '').trim().toUpperCase();
      const qFilter = (url.searchParams.get('q') || '').trim().toLowerCase();
      const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit')) || 100));
      const filtered = logsCache.filter((l) => {
        if (actionFilter && !String(l.action || '').toUpperCase().startsWith(actionFilter)) return false;
        if (actorFilter && !String(l.actor || '').toLowerCase().includes(actorFilter)) return false;
        if (regionFilter && String(l.region_id || '').toUpperCase() !== regionFilter) return false;
        if (qFilter) {
          const hay = `${l.actor || ''} ${l.action || ''} ${l.region_id || ''} ${l.detail || ''}`.toLowerCase();
          if (!hay.includes(qFilter)) return false;
        }
        return true;
      }).slice(0, limit);
      return sendJson(res, 200, { logs: filtered, total: logsCache.length }, req);
    }

    if (method === 'GET' && pathname === '/api/waypoints') {
      return sendJson(res, 200, { waypoints: waypointsCache }, req);
    }

    if (method === 'POST' && pathname === '/api/waypoints') {
      if (!requireManagerAuth(req, res)) return;
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim().slice(0, 48);
      const validKinds = new Set(['stash', 'echest', 'landing', 'note']);
      const kind = validKinds.has(String(body.kind || '').toLowerCase())
        ? String(body.kind).toLowerCase()
        : 'note';
      const x = parseFiniteNum(body.x);
      const y = body.y !== undefined ? parseFiniteNum(body.y) : 319;
      const z = parseFiniteNum(body.z);
      const note = String(body.note || '').trim().slice(0, 160);
      const createdBy = String(body.created_by || 'Manager').trim().slice(0, 48);
      if (!name || x === null || z === null || y === null) {
        return sendJson(res, 400, { error: 'Name and valid X/Z coordinates are required' }, req);
      }
      if (waypointsCache.length >= 200) {
        return sendJson(res, 400, { error: 'Đã đạt giới hạn 200 điểm ghim' }, req);
      }
      const rx = Math.round(x);
      const ry = Math.max(-64, Math.min(384, Math.round(y)));
      const rz = Math.round(z);
      if (Math.abs(rx) > 30000000 || Math.abs(rz) > 30000000) {
        return sendJson(res, 400, { error: 'Coordinates out of range' }, req);
      }
      const saved = await db.insertWaypoint({
        name, kind, x: rx, y: ry, z: rz, note, created_by: createdBy, created_at: nowIso(),
      });
      const wp = {
        id: Number(saved.id),
        name: saved.name,
        kind: saved.kind,
        x: Number(saved.x),
        y: Number(saved.y),
        z: Number(saved.z),
        note: saved.note || '',
        created_by: saved.created_by || createdBy,
        created_at: saved.created_at,
      };
      waypointsCache.push(wp);
      stateRevision++;
      await addLog(createdBy, 'WAYPOINT_ADD', detectRegionFast(rx, rz), `Ghim ${name} (${rx}, ${ry}, ${rz})`);
      broadcastSync('waypoint', { waypoints: waypointsCache });
      return sendJson(res, 200, { ok: true, waypoint: wp }, req);
    }

    if (method === 'PATCH' && pathname.startsWith('/api/waypoints/')) {
      if (!requireManagerAuth(req, res)) return;
      const id = Number(pathname.slice('/api/waypoints/'.length));
      if (!Number.isInteger(id) || id <= 0) return sendJson(res, 400, { error: 'Invalid waypoint id' }, req);
      const existing = waypointsCache.find((w) => w.id === id);
      if (!existing) return sendJson(res, 404, { error: 'Waypoint not found' }, req);
      const body = await readJsonBody(req);
      const name = body.name !== undefined ? String(body.name || '').trim().slice(0, 48) : existing.name;
      const validKinds = new Set(['stash', 'echest', 'landing', 'note']);
      const kind = body.kind !== undefined
        ? (validKinds.has(String(body.kind || '').toLowerCase()) ? String(body.kind).toLowerCase() : existing.kind)
        : existing.kind;
      const x = body.x !== undefined ? parseFiniteNum(body.x) : existing.x;
      const y = body.y !== undefined ? parseFiniteNum(body.y) : existing.y;
      const z = body.z !== undefined ? parseFiniteNum(body.z) : existing.z;
      const note = body.note !== undefined ? String(body.note || '').trim().slice(0, 160) : existing.note;
      if (!name || x === null || y === null || z === null) {
        return sendJson(res, 400, { error: 'Name and valid X/Y/Z coordinates are required' }, req);
      }
      const rx = Math.round(x);
      const ry = Math.max(-64, Math.min(384, Math.round(y)));
      const rz = Math.round(z);
      if (Math.abs(rx) > 30000000 || Math.abs(rz) > 30000000) {
        return sendJson(res, 400, { error: 'Coordinates out of range' }, req);
      }
      const saved = await db.updateWaypoint(id, { name, kind, x: rx, y: ry, z: rz, note });
      if (!saved) return sendJson(res, 404, { error: 'Waypoint not found' }, req);
      const updated = {
        id: Number(saved.id),
        name: saved.name,
        kind: saved.kind,
        x: Number(saved.x),
        y: Number(saved.y),
        z: Number(saved.z),
        note: saved.note || '',
        created_by: saved.created_by || existing.created_by,
        created_at: saved.created_at || existing.created_at,
      };
      waypointsCache = waypointsCache.map((w) => (w.id === id ? updated : w));
      stateRevision++;
      await addLog('Manager', 'WAYPOINT_EDIT', detectRegionFast(rx, rz), `Sửa ghim ${name} (${rx}, ${ry}, ${rz})`);
      broadcastSync('waypoint', { waypoints: waypointsCache });
      return sendJson(res, 200, { ok: true, waypoint: updated }, req);
    }

    if (method === 'DELETE' && pathname.startsWith('/api/waypoints/')) {
      if (!requireManagerAuth(req, res)) return;
      const id = Number(pathname.slice('/api/waypoints/'.length));
      if (!Number.isInteger(id) || id <= 0) return sendJson(res, 400, { error: 'Invalid waypoint id' }, req);
      const deleted = await db.deleteWaypoint(id);
      const prevLen = waypointsCache.length;
      waypointsCache = waypointsCache.filter((w) => w.id !== id);
      if (deleted || waypointsCache.length !== prevLen) {
        stateRevision++;
      }
      if (deleted) {
        await addLog('Manager', 'WAYPOINT_DEL', '', `Gỡ ghim ${deleted.name}`);
        broadcastSync('waypoint', { waypoints: waypointsCache });
      }
      return sendJson(res, 200, { ok: true }, req);
    }

    if (method === 'GET' && pathname === '/api/export') {
      const format = (url.searchParams.get('format') || 'json').toLowerCase();
      const stamp = nowIso().slice(0, 19).replace(/[:T]/g, '-');
      if (format === 'csv') {
        const csvEsc = (v) => {
          if (typeof v === 'number') return `"${v}"`;
          let s = String(v ?? '');
          if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
          return `"${s.replace(/"/g, '""')}"`;
        };
        const header = ['id', 'status', 'placed_blocks', 'total_blocks', 'percent', 'obsidian', 'crying_obsidian', 'assignee', 'center_x', 'y', 'center_z', 'note', 'updated_at'];
        const rows = regionsList.map((r) => [
          r.id,
          r.status,
          r.placed_blocks,
          r.total_blocks,
          r.total_blocks > 0 ? ((r.placed_blocks / r.total_blocks) * 100).toFixed(2) : '0.00',
          r.obsidian,
          r.crying_obsidian,
          r.assignee,
          r.center_x,
          r.y,
          r.center_z,
          r.note,
          r.updated_at,
        ].map(csvEsc).join(','));
        const csv = '\uFEFF' + [header.join(','), ...rows].join('\r\n');
        const buf = Buffer.from(csv, 'utf8');
        return sendRawBufferCompressed(res, 200, buf, 'text/csv; charset=utf-8', req, {
          'Content-Disposition': `attachment; filename="eye-logo-progress-${stamp}.csv"`,
        });
      }
      const payload = Buffer.from(JSON.stringify({
        exported_at: nowIso(),
        summary: computeSummary(),
        regions: regionsList,
        members: getNormalizedMembers(),
        waypoints: waypointsCache,
        logs: logsCache,
        built_cells_count: builtCellMap.size,
        snapshots_count: longSnapshots.length,
      }, null, 2), 'utf8');
      return sendRawBufferCompressed(res, 200, payload, 'application/json; charset=utf-8', req, {
        'Content-Disposition': `attachment; filename="eye-logo-backup-${stamp}.json"`,
      });
    }

    if (method === 'GET' && pathname === '/api/map-snapshots') {
      const s = computeSummary();
      return sendJson(res, 200, {
        snapshots: mapSnapshotsMeta,
        daily_eras: buildDailyBuiltEras(),
        live: {
          total_blocks_1x1: totalBlocks1x1,
          placed_blocks: Number(s.placedBlocks || 0),
          percent: s.percent,
          overview_version: overviewVersion,
        },
      }, req);
    }

    const snapOverviewMatch = method === 'GET' ? pathname.match(/^\/api\/map-snapshots\/(\d+)\/overview$/) : null;
    if (snapOverviewMatch) {
      const snapId = Number(snapOverviewMatch[1]);
      if (!Number.isInteger(snapId) || snapId <= 0) {
        return sendJson(res, 400, { error: 'Invalid snapshot id' }, req);
      }
      const etag = `"snap-${snapId}"`;
      if (etagMatches(req.headers['if-none-match'], etag)) {
        res.writeHead(304, { ...SECURITY_HEADERS, ...getCorsHeaders(req), ETag: etag, Vary: 'Accept-Encoding', 'Cache-Control': 'public, max-age=86400' });
        return res.end();
      }
      let gzBuf = mapSnapshotBlobCache.get(snapId);
      if (!gzBuf) {
        if (typeof db.getMapSnapshotById !== 'function') {
          return sendJson(res, 404, { error: 'Snapshot not found' }, req);
        }
        const row = await db.getMapSnapshotById(snapId);
        if (!row || !row.overview_data) {
          return sendJson(res, 404, { error: 'Snapshot not found' }, req);
        }
        gzBuf = Buffer.from(row.overview_data);
        cacheSnapshotBlob(snapId, gzBuf);
      } else {
        cacheSnapshotBlob(snapId, gzBuf);
      }
      const acceptEnc = String(req.headers['accept-encoding'] || '');
      const headers = withVaryHeader({
        ...SECURITY_HEADERS,
        ...getCorsHeaders(req),
        'Content-Type': 'application/octet-stream',
        ETag: etag,
        'X-Overview-Width': String(OVERVIEW_W),
        'X-Overview-Height': String(OVERVIEW_H),
        'X-Snapshot-Id': String(snapId),
        'Cache-Control': 'public, max-age=86400',
      }, 'Accept-Encoding');
      if (acceptEnc.includes('gzip')) {
        headers['Content-Encoding'] = 'gzip';
        headers['Content-Length'] = gzBuf.length;
        res.writeHead(200, headers);
        return res.end(gzBuf);
      }
      const rawBuf = gunzipSync(gzBuf, { maxOutputLength: OVERVIEW_W * OVERVIEW_H + 1024 });
      headers['Content-Length'] = rawBuf.length;
      res.writeHead(200, headers);
      return res.end(rawBuf);
    }

    if (method === 'POST' && pathname === '/api/map-snapshots') {
      if (!requireManagerAuth(req, res)) return;
      if (totalBlocks1x1 <= 0) {
        return sendJson(res, 400, { error: 'Chưa có dữ liệu bản đồ 1×1 để lưu mốc' }, req);
      }
      const manualCount = mapSnapshotsMeta.filter((sn) => sn.kind === 'manual').length;
      if (manualCount >= MAX_MANUAL_MAP_SNAPSHOTS) {
        return sendJson(res, 400, { error: `Đã đạt giới hạn ${MAX_MANUAL_MAP_SNAPSHOTS} mốc thủ công, hãy xóa bớt mốc cũ` }, req);
      }
      const body = await readJsonBody(req);
      const label = String(body?.label || '').trim().slice(0, 80);
      const snapshot = await captureMapSnapshot({ kind: 'manual', label });
      if (!snapshot) {
        return sendJson(res, 500, { error: 'Không thể lưu mốc bản đồ' }, req);
      }
      await addLog('Manager', 'MAP_SNAPSHOT_SAVE', '', snapshot.label || `Mốc #${snapshot.id} (${snapshot.total_blocks_1x1.toLocaleString('vi-VN')} block 1×1)`);
      pushSseEvent({ type: 'sync', reason: 'snapshots' });
      return sendJson(res, 201, { ok: true, snapshot }, req);
    }

    const snapDelMatch = method === 'DELETE' ? pathname.match(/^\/api\/map-snapshots\/(\d+)$/) : null;
    if (snapDelMatch) {
      if (!requireManagerAuth(req, res)) return;
      const snapId = Number(snapDelMatch[1]);
      if (!Number.isInteger(snapId) || snapId <= 0) {
        return sendJson(res, 400, { error: 'Invalid snapshot id' }, req);
      }
      const deleted = typeof db.deleteMapSnapshot === 'function' ? await db.deleteMapSnapshot(snapId) : null;
      if (!deleted) {
        return sendJson(res, 404, { error: 'Snapshot not found' }, req);
      }
      mapSnapshotsMeta = mapSnapshotsMeta.filter((sn) => Number(sn.id) !== snapId);
      mapSnapshotBlobCache.delete(snapId);
      pushSseEvent({ type: 'sync', reason: 'snapshots' });
      return sendJson(res, 200, { ok: true, deleted }, req);
    }

    if (method === 'GET' && pathname === '/api/tiles/index') {
      const etag = `"tidx-${SERVER_BOOT_ID}-${overviewVersion}-${totalBlocks1x1}-${mapTiles.size}"`;
      if (etagMatches(req.headers['if-none-match'], etag)) {
        res.writeHead(304, {
          ...SECURITY_HEADERS,
          ...getCorsHeaders(req),
          ETag: etag,
          Vary: 'Accept-Encoding',
          'Cache-Control': 'no-cache',
        });
        return res.end();
      }
      if (!cachedTileIndexResp || cachedTileIndexResp.etag !== etag) {
        const tiles = {};
        for (const tile of mapTiles.values()) {
          if (tile.blockCount > 0) {
            tiles[`${tile.tx},${tile.tz}`] = { v: tile.version, n: tile.blockCount };
          }
        }
        cachedTileIndexResp = await encodeJsonCachedAsync({
          format: 'r8',
          tile_bytes: TILE_BYTES,
          tile_size: TILE_SIZE,
          tiles_x: TILES_X,
          tiles_z: TILES_Z,
          overview_w: OVERVIEW_W,
          overview_h: OVERVIEW_H,
          overview_version: overviewVersion,
          map_min_x: MAP_MIN_X,
          map_min_z: MAP_MIN_Z,
          total_blocks_1x1: totalBlocks1x1,
          tiles,
        }, { etag });
      }
      return sendPreencoded(res, 200, cachedTileIndexResp, req, { ETag: etag, 'Cache-Control': 'no-cache' });
    }

    if (method === 'GET' && pathname === '/api/logorender') {
      return sendJson(res, 200, { ok: true, data: logoRenderState, server_time: Date.now() }, req);
    }
    if (method === 'POST' && pathname === '/api/logorender') {
      const body = await readJsonBody(req);
      const reqNums = ['logo_total_chunks', 'logo_scanned_chunks', 'percent', 'db_size_mb', 'total_chunks'];
      for (const k of reqNums) {
        if (typeof body?.[k] !== 'number' || !Number.isFinite(body[k]) || body[k] < 0) {
          return sendJson(res, 400, { error: `Invalid numeric field: ${k}` }, req);
        }
      }
      if (!Array.isArray(body.regions) || body.regions.length > 32) {
        return sendJson(res, 400, { error: 'Invalid regions array' }, req);
      }
      const gridB64 = typeof body.grid_b64 === 'string' && body.grid_b64.length <= 32768 ? body.grid_b64 : null;
      const updatedAt = Date.now();
      logoRenderState = {
        logo_total_chunks: Math.round(body.logo_total_chunks),
        logo_scanned_chunks: Math.round(body.logo_scanned_chunks),
        logo_missing_chunks: Math.max(0, Math.round(body.logo_total_chunks - body.logo_scanned_chunks)),
        percent: Math.min(100, Math.max(0, Number(body.percent.toFixed(2)))),
        db_size_mb: Number(body.db_size_mb.toFixed(2)),
        total_chunks: Math.round(body.total_chunks),
        rate_chunks_per_min: typeof body.rate_chunks_per_min === 'number' && Number.isFinite(body.rate_chunks_per_min)
          ? Math.max(0, Number(body.rate_chunks_per_min.toFixed(1))) : 0,
        eta_minutes: typeof body.eta_minutes === 'number' && Number.isFinite(body.eta_minutes) && body.eta_minutes >= 0
          ? Number(body.eta_minutes.toFixed(1)) : null,
        grid_w: typeof body.grid_w === 'number' && Number.isFinite(body.grid_w) ? Math.round(body.grid_w) : 0,
        grid_h: typeof body.grid_h === 'number' && Number.isFinite(body.grid_h) ? Math.round(body.grid_h) : 0,
        grid_b64: gridB64,
        regions: body.regions.slice(0, 16).map((r) => ({
          id: String(r?.id || '').slice(0, 16),
          total: Math.max(0, Math.round(Number(r?.total) || 0)),
          scanned: Math.max(0, Math.round(Number(r?.scanned) || 0)),
          percent: Math.min(100, Math.max(0, Number((Number(r?.percent) || 0).toFixed(1)))),
        })),
        updated_at: updatedAt,
      };
      try {
        fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.writeFileSync(LOGORENDER_FILE, JSON.stringify(logoRenderState));
      } catch {}
      return sendJson(res, 200, { ok: true, updated_at: updatedAt }, req);
    }

    if (method === 'GET' && pathname === '/api/tiles/overview') {
      if (totalBlocks1x1 <= 0) {
        res.writeHead(204, { ...SECURITY_HEADERS, ...getCorsHeaders(req), 'Cache-Control': 'no-cache' });
        return res.end();
      }
      const etag = `"overview-v${overviewVersion}"`;
      if (etagMatches(req.headers['if-none-match'], etag)) {
        res.writeHead(304, { ...SECURITY_HEADERS, ...getCorsHeaders(req), ETag: etag, Vary: 'Accept-Encoding', 'Cache-Control': 'no-cache' });
        return res.end();
      }
      const verAtStart = overviewVersion;
      const buf = rebuildWorldOverviewIfNeeded();
      const acceptEnc = String(req.headers['accept-encoding'] || '');
      const headers = withVaryHeader({
        ...SECURITY_HEADERS,
        ...getCorsHeaders(req),
        'Content-Type': 'application/octet-stream',
        ETag: `"overview-v${verAtStart}"`,
        'X-Overview-Width': String(OVERVIEW_W),
        'X-Overview-Height': String(OVERVIEW_H),
        'X-Overview-Version': String(verAtStart),
        'Cache-Control': 'no-cache',
      }, 'Accept-Encoding');
      if (acceptEnc.includes('br')) {
        const br = overviewBrCache || await ensureOverviewBrotliAsync();
        if (res.destroyed || res.writableEnded || res.headersSent) return;
        headers['Content-Encoding'] = 'br';
        headers['Content-Length'] = br.length;
        res.writeHead(200, headers);
        return res.end(br);
      }
      if (acceptEnc.includes('gzip')) {
        const gz = overviewGzipCache || await ensureOverviewGzipAsync();
        if (res.destroyed || res.writableEnded || res.headersSent) return;
        headers['Content-Encoding'] = 'gzip';
        headers['Content-Length'] = gz.length;
        res.writeHead(200, headers);
        return res.end(gz);
      }
      const rawBuf = Buffer.from(buf);
      headers['Content-Length'] = rawBuf.length;
      res.writeHead(200, headers);
      return res.end(rawBuf);
    }

    if (method === 'GET' && pathname === '/api/tiles/batch') {
      const keysRaw = (url.searchParams.get('keys') || '').trim();
      if (!keysRaw) {
        return sendJson(res, 400, { error: 'Missing keys parameter' }, req);
      }
      const parts = keysRaw.split(';');
      if (parts.length === 0 || parts.length > MAX_BATCH_TILES) {
        return sendJson(res, 400, { error: `Invalid or too many tile keys (max ${MAX_BATCH_TILES})` }, req);
      }
      const seenKeys = new Set();
      const foundTiles = [];
      for (const part of parts) {
        const m = part.match(/^(\d{1,2}),(\d{1,2})$/);
        if (!m) {
          return sendJson(res, 400, { error: 'Malformed tile key' }, req);
        }
        const tx = Number(m[1]);
        const tz = Number(m[2]);
        if (tx < 0 || tx >= TILES_X || tz < 0 || tz >= TILES_Z) {
          return sendJson(res, 400, { error: 'Tile coordinates out of range' }, req);
        }
        const tileKey = (tx << 5) | tz;
        if (seenKeys.has(tileKey)) continue;
        seenKeys.add(tileKey);
        const tile = mapTiles.get(tileKey);
        if (tile && tile.blockCount > 0) {
          foundTiles.push(tile);
        }
      }
      if (foundTiles.length === 0) {
        res.writeHead(204, { ...SECURITY_HEADERS, ...getCorsHeaders(req), 'Cache-Control': 'no-cache' });
        return res.end();
      }
      foundTiles.sort((a, b) => a.tile_key - b.tile_key);
      const batchTagKey = foundTiles.map((t) => `${t.tx},${t.tz}:${t.version}`).join('|');
      const batchEtag = `"tbatch-${createHash('sha1').update(batchTagKey).digest('hex').slice(0, 16)}"`;
      if (etagMatches(req.headers['if-none-match'], batchEtag)) {
        res.writeHead(304, { ...SECURITY_HEADERS, ...getCorsHeaders(req), ETag: batchEtag, Vary: 'Accept-Encoding', 'Cache-Control': 'no-cache' });
        return res.end();
      }
      const acceptEnc = String(req.headers['accept-encoding'] || '');
      const headers = withVaryHeader({
        ...SECURITY_HEADERS,
        ...getCorsHeaders(req),
        'Content-Type': 'application/octet-stream',
        ETag: batchEtag,
        'X-Tile-Format': 'r8',
        'X-Tile-Count': String(foundTiles.length),
        'Cache-Control': 'no-cache',
      }, 'Accept-Encoding');
      if (acceptEnc.includes('br')) {
        const br = await ensureTileBatchEncodedAsync(batchTagKey, batchEtag, foundTiles, 'br');
        if (res.destroyed || res.writableEnded || res.headersSent) return;
        headers['Content-Encoding'] = 'br';
        headers['Content-Length'] = br.length;
        res.writeHead(200, headers);
        return res.end(br);
      }
      if (acceptEnc.includes('gzip')) {
        const gz = await ensureTileBatchEncodedAsync(batchTagKey, batchEtag, foundTiles, 'gzip');
        if (res.destroyed || res.writableEnded || res.headersSent) return;
        headers['Content-Encoding'] = 'gzip';
        headers['Content-Length'] = gz.length;
        res.writeHead(200, headers);
        return res.end(gz);
      }
      const entryStride = 6 + TILE_BYTES;
      const out = Buffer.allocUnsafe(2 + foundTiles.length * entryStride);
      out.writeUInt16BE(foundTiles.length, 0);
      let off = 2;
      for (const tile of foundTiles) {
        out[off] = tile.tx;
        out[off + 1] = tile.tz;
        out.writeUInt32BE(tile.version >>> 0, off + 2);
        out.set(tile.buf, off + 6);
        off += entryStride;
      }
      headers['Content-Length'] = out.length;
      res.writeHead(200, headers);
      return res.end(out);
    }

    const tileMatch = method === 'GET' ? pathname.match(/^\/api\/tiles\/(\d{1,2})\/(\d{1,2})$/) : null;
    if (tileMatch) {
      const tx = Number(tileMatch[1]);
      const tz = Number(tileMatch[2]);
      if (!Number.isInteger(tx) || !Number.isInteger(tz) || tx < 0 || tx >= TILES_X || tz < 0 || tz >= TILES_Z) {
        return sendJson(res, 400, { error: 'Tile coordinates out of range' }, req);
      }
      const tile = mapTiles.get((tx << 5) | tz);
      if (!tile || tile.blockCount <= 0) {
        res.writeHead(204, { ...SECURITY_HEADERS, ...getCorsHeaders(req), 'Cache-Control': 'no-cache' });
        return res.end();
      }
      const tileVer = tile.version;
      const tileBlocks = tile.blockCount;
      const etag = `"tile-${tx}-${tz}-v${tileVer}"`;
      if (etagMatches(req.headers['if-none-match'], etag)) {
        res.writeHead(304, { ...SECURITY_HEADERS, ...getCorsHeaders(req), ETag: etag, Vary: 'Accept-Encoding', 'Cache-Control': 'no-cache' });
        return res.end();
      }
      const acceptEnc = String(req.headers['accept-encoding'] || '');
      const headers = withVaryHeader({
        ...SECURITY_HEADERS,
        ...getCorsHeaders(req),
        'Content-Type': 'application/octet-stream',
        ETag: etag,
        'X-Tile-Format': 'r8',
        'X-Tile-Version': String(tileVer),
        'X-Tile-Blocks': String(tileBlocks),
        'Cache-Control': 'no-cache',
      }, 'Accept-Encoding');
      if (acceptEnc.includes('br')) {
        const br = await ensureTileBrotliAsync(tile, tileVer);
        if (res.destroyed || res.writableEnded || res.headersSent) return;
        headers['Content-Encoding'] = 'br';
        headers['Content-Length'] = br.length;
        res.writeHead(200, headers);
        return res.end(br);
      }
      if (acceptEnc.includes('gzip')) {
        const gz = await ensureTileGzipAsync(tile, tileVer);
        if (res.destroyed || res.writableEnded || res.headersSent) return;
        headers['Content-Encoding'] = 'gzip';
        headers['Content-Length'] = gz.length;
        res.writeHead(200, headers);
        return res.end(gz);
      }
      const rawBuf = Buffer.from(tile.buf);
      headers['Content-Length'] = rawBuf.length;
      res.writeHead(200, headers);
      return res.end(rawBuf);
    }

    if (method === 'GET' && pathname === '/api/built-cells') {
      const sinceRaw = url.searchParams.get('since');
      const cellsPayload = getBuiltCellsPayload(sinceRaw);
      if (cellsPayload.cells_mode === 'full') {
        const etag = `"cells-v${cellsVersion}"`;
        if (etagMatches(req.headers['if-none-match'], etag)) {
          res.writeHead(304, { ...SECURITY_HEADERS, ...getCorsHeaders(req), ETag: etag, Vary: 'Accept-Encoding', 'Cache-Control': 'no-cache' });
          return res.end();
        }
        if (!cachedBuiltCellsFullResp || cachedBuiltCellsFullResp.version !== cellsVersion) {
          cachedBuiltCellsFullResp = await encodeJsonCachedAsync({
            cells: Array.from(builtCellMap.values()),
            ...cellsPayload,
          });
        }
        return sendPreencoded(res, 200, cachedBuiltCellsFullResp, req, { ETag: etag, 'Cache-Control': 'no-cache' });
      }
      return sendJson(res, 200, cellsPayload, req);
    }

    if (method === 'GET' && pathname === '/api/replay') {
      const builderFilter = (url.searchParams.get('builder') || '').trim();
      const onlyTimed = url.searchParams.get('timed') === '1';
      if (!isKnownReplayBuilder(builderFilter)) {
        return sendJson(res, 200, buildReplayResponse(builderFilter, onlyTimed), req);
      }
      const cacheKey = `${builderFilter.toLowerCase()}\0${onlyTimed ? '1' : '0'}`;
      const etag = `"replay-v${cellsVersion}-${createHash('sha1').update(cacheKey).digest('hex').slice(0, 12)}"`;
      if (etagMatches(req.headers['if-none-match'], etag)) {
        res.writeHead(304, { ...SECURITY_HEADERS, ...getCorsHeaders(req), ETag: etag, Vary: 'Accept-Encoding', 'Cache-Control': 'no-cache' });
        return res.end();
      }
      let entry = replayEncodedCache.get(cacheKey);
      if (entry && entry.version === cellsVersion) {
        replayEncodedCache.delete(cacheKey);
        replayEncodedCache.set(cacheKey, entry);
      } else {
        if (replayEncodedCache.has(cacheKey)) replayEncodedCache.delete(cacheKey);
        if (replayEncodedCache.size >= REPLAY_CACHE_MAX) {
          const firstKey = replayEncodedCache.keys().next().value;
          if (firstKey !== undefined) replayEncodedCache.delete(firstKey);
        }
        entry = await encodeJsonCachedAsync(buildReplayResponse(builderFilter, onlyTimed));
        replayEncodedCache.set(cacheKey, entry);
      }
      return sendPreencoded(res, 200, entry, req, { ETag: etag, 'Cache-Control': 'no-cache' });
    }

    if (method === 'PATCH' && pathname.startsWith('/api/regions/')) {
      if (!requireManagerAuth(req, res)) return;
      const decodedId = safeDecodeSegment(pathname.slice('/api/regions/'.length));
      if (!decodedId) return sendJson(res, 400, { error: 'Invalid region id' }, req);
      const id = decodedId.toUpperCase();
      const existing = regionsMap.get(id);
      if (!existing) return sendJson(res, 404, { error: 'Region not found' }, req);

      const body = await readJsonBody(req);
      // Invalidate any queued/in-flight heartbeat flush for this region and wait for active flush to finish
      regionWriteRev.set(id, (regionWriteRev.get(id) || 0) + 1);
      dirtyRegions.delete(id);
      while (flushInFlight && flushInFlightPromise) {
        await flushInFlightPromise;
      }

      const validStatuses = new Set(['todo', 'in_progress', 'review', 'done']);
      const nextStatus = validStatuses.has(body.status) ? body.status : existing.status;
      const nextAssignee = body.assignee !== undefined ? String(body.assignee).trim().slice(0, 64) : existing.assignee;
      let nextPlaced = existing.placed_blocks;
      const parsedPlaced = parseFiniteNum(body.placed_blocks);
      if (parsedPlaced !== null) {
        nextPlaced = Math.max(0, Math.min(existing.total_blocks, Math.round(parsedPlaced)));
      } else if (nextStatus === 'done' && existing.placed_blocks === 0) {
        nextPlaced = existing.total_blocks;
      } else if (nextStatus === 'todo' && existing.placed_blocks > 0 && (existing.placed_blocks >= existing.total_blocks || !hasBuiltCellsInRegion(existing))) {
        nextPlaced = 0;
      }
      const nextNote = body.note !== undefined ? String(body.note).slice(0, 240) : existing.note;
      const ts = nowIso();

      const actor = String(body.actor || nextAssignee || 'Manager').trim().slice(0, 64);
      const changes = [];
      if (nextStatus !== existing.status) changes.push(`trạng thái → ${nextStatus}`);
      if (nextAssignee !== existing.assignee) changes.push(`phụ trách → ${nextAssignee || '(trống)'}`);
      if (nextPlaced !== existing.placed_blocks) changes.push(`tiến độ → ${nextPlaced.toLocaleString()}/${existing.total_blocks.toLocaleString()}`);
      if (nextNote !== existing.note) changes.push('cập nhật ghi chú');

      const prevRegionStatus = existing.status;
      existing.status = nextStatus;
      existing.assignee = nextAssignee;
      existing.placed_blocks = nextPlaced;
      existing.note = nextNote;
      existing.updated_at = ts;
      regionWriteRev.set(id, (regionWriteRev.get(id) || 0) + 1);
      dirtyRegions.delete(id);
      stateRevision++;

      await db.run(`
        UPDATE regions
        SET status = ?, assignee = ?, placed_blocks = ?, note = ?, updated_at = ?
        WHERE id = ?
      `, [nextStatus, nextAssignee, nextPlaced, nextNote, ts, id]);

      if (prevRegionStatus !== 'done' && nextStatus === 'done') {
        maybeSendDiscordAlert(`region_done:${id}`, `✅ Hoàn thành khu ${id}!`, `Cập nhật bởi **${actor}** (${nextPlaced.toLocaleString('vi-VN')}/${existing.total_blocks.toLocaleString('vi-VN')} block).`, 0x22c55e);
      }

      if (changes.length > 0) {
        await addLog(actor, 'REGION_UPDATE', id, changes.join(', '));
      }

      broadcastSync('region', { region: existing, summary: computeSummary() });
      return sendJson(res, 200, { ok: true, region: existing }, req);
    }

    if (method === 'POST' && pathname === '/api/members') {
      if (!requireManagerAuth(req, res)) return;
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim().slice(0, 64);
      if (!name) return sendJson(res, 400, { error: 'Member name is required' }, req);
      const role = String(body.role || 'Builder').trim().slice(0, 32) || 'Builder';
      const status = String(body.status || 'online').trim().slice(0, 32) || 'online';
      const currentRegion = String(body.current_region || '').trim().toUpperCase().slice(0, 16);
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
        const prevMem = membersMap.get(name);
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
          total_built: Math.max(Number(fresh.total_built || 0), prevMem?.total_built || 0),
          last_seen: fresh.last_seen,
        });
        bumpBotMetaVer(name);
      }

      stateRevision++;
      await addLog(name, 'MEMBER_JOIN', currentRegion, `Vai trò: ${role}`);
      broadcastSync('member');
      return sendJson(res, 200, { ok: true }, req);
    }

    if (method === 'DELETE' && pathname.startsWith('/api/members/')) {
      if (!requireManagerAuth(req, res)) return;
      const id = Number(pathname.slice('/api/members/'.length));
      if (!Number.isInteger(id) || id === 0) return sendJson(res, 400, { error: 'Invalid member id' }, req);

      let targetName = null;
      for (const m of membersMap.values()) {
        if (m.id === id) {
          targetName = m.name;
          break;
        }
      }
      const guardedNames = new Set();
      if (targetName) {
        guardedNames.add(targetName);
        deletedMembersInFlight.add(targetName);
        membersMap.delete(targetName);
        dirtyMembers.delete(targetName);
      }
      try {
        while (flushInFlight && flushInFlightPromise) {
          await flushInFlightPromise;
        }
        if (id > 0) {
          const existing = await db.get('SELECT name FROM members WHERE id = ?', [id]);
          if (existing) {
            targetName = targetName || existing.name;
            guardedNames.add(existing.name);
            deletedMembersInFlight.add(existing.name);
            membersMap.delete(existing.name);
            dirtyMembers.delete(existing.name);
            await db.run('DELETE FROM members WHERE id = ?', [id]);
          }
        }
        if (targetName) {
          membersMap.delete(targetName);
          dirtyMembers.delete(targetName);
          if (id < 0) {
            await db.run('DELETE FROM members WHERE name = ?', [targetName]);
          }
        }
      } finally {
        for (const n of guardedNames) {
          deletedMembersInFlight.delete(n);
        }
      }
      if (targetName) {
        seenOnlineBotsForAlert.delete(targetName);
        botHistoryMap.delete(targetName);
        botHistoryEncodedCache.delete(targetName);
        botMetaVerMap.delete(targetName);
        for (const k of discordAlertCooldowns.keys()) {
          if (k.startsWith(`${targetName}:`)) discordAlertCooldowns.delete(k);
        }
        stateRevision++;
        await addLog('Manager', 'MEMBER_REMOVE', '', `Xóa thành viên ${targetName}`);
        broadcastSync('member');
      }
      return sendJson(res, 200, { ok: true }, req);
    }

    if (method === 'POST' && pathname === '/api/supplies') {
      if (!requireManagerAuth(req, res)) return;
      const body = await readJsonBody(req);
      const regionId = String(body.region_id || '').trim().toUpperCase().slice(0, 16);
      const requester = String(body.requester || '').trim().slice(0, 64);
      const itemType = String(body.item_type || 'obsidian_shulker').trim().slice(0, 48) || 'obsidian_shulker';
      const quantity = Math.max(1, Math.min(100000, Math.floor(Number(body.quantity) || 1)));
      const note = String(body.note || '').trim().slice(0, 240);
      if (!regionId || !requester) return sendJson(res, 400, { error: 'region_id and requester are required' }, req);

      await db.run(`
        INSERT INTO supply_requests (region_id, requester, item_type, quantity, status, note, created_at)
        VALUES (?, ?, ?, ?, 'pending', ?, ?)
      `, [regionId, requester, itemType, quantity, note, nowIso()]);

      suppliesCache = await db.all('SELECT * FROM supply_requests ORDER BY status ASC, id DESC LIMIT 100');
      stateRevision++;
      await addLog(requester, 'SUPPLY_REQ', regionId, `Yêu cầu ${quantity}× ${itemType}${note ? ` (${note})` : ''}`);
      broadcastSync('supply');
      return sendJson(res, 200, { ok: true }, req);
    }

    if (method === 'PATCH' && pathname.startsWith('/api/supplies/')) {
      if (!requireManagerAuth(req, res)) return;
      const id = Number(pathname.slice('/api/supplies/'.length));
      if (!Number.isInteger(id) || id <= 0) return sendJson(res, 400, { error: 'Invalid supply id' }, req);
      const body = await readJsonBody(req);
      const status = body.status === 'fulfilled' ? 'fulfilled' : 'pending';
      const existing = await db.get('SELECT * FROM supply_requests WHERE id = ?', [id]);
      if (!existing) return sendJson(res, 404, { error: 'Supply request not found' }, req);

      await db.run('UPDATE supply_requests SET status = ? WHERE id = ?', [status, id]);
      suppliesCache = await db.all('SELECT * FROM supply_requests ORDER BY status ASC, id DESC LIMIT 100');
      stateRevision++;
      await addLog(String(body.actor || 'Logistics').trim().slice(0, 64), 'SUPPLY_STATUS', existing.region_id, `${existing.item_type} → ${status}`);
      broadcastSync('supply');
      return sendJson(res, 200, { ok: true }, req);
    }

    if (method === 'DELETE' && pathname.startsWith('/api/supplies/')) {
      if (!requireManagerAuth(req, res)) return;
      const id = Number(pathname.slice('/api/supplies/'.length));
      if (!Number.isInteger(id) || id <= 0) return sendJson(res, 400, { error: 'Invalid supply id' }, req);
      await db.run('DELETE FROM supply_requests WHERE id = ?', [id]);
      suppliesCache = await db.all('SELECT * FROM supply_requests ORDER BY status ASC, id DESC LIMIT 100');
      stateRevision++;
      broadcastSync('supply');
      return sendJson(res, 200, { ok: true }, req);
    }

    // Real-time bot/account heartbeat endpoint (RAM-first + 100ms SSE patch + batched DB persistence)
    if (method === 'POST' && pathname === '/api/bot/heartbeat') {
      if (!requireBotAuth(req, res)) return;
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim().slice(0, 64);
      if (!name) return sendJson(res, 400, { error: 'Bot/player name required' }, req);

      const sessionId = String(body.session_id || '').trim().slice(0, 64);
      const rawSeq = parseFiniteNum(body.seq);
      const seq = rawSeq !== null && Number.isInteger(rawSeq) ? rawSeq : 0;
      const rawX = parseFiniteNum(body.x);
      const rawY = parseFiniteNum(body.y);
      const rawZ = parseFiniteNum(body.z);
      const x = rawX !== null ? Math.round(rawX) : null;
      const y = rawY !== null ? Math.round(rawY) : null;
      const z = rawZ !== null ? Math.round(rawZ) : null;

      let posRegionId = String(body.region_id || '').trim().toUpperCase().slice(0, 16);
      if (!posRegionId && x !== null && z !== null) {
        posRegionId = detectRegionFast(x, z);
      }

      const rawPlacedX = parseFiniteNum(body.placed_x);
      const rawPlacedZ = parseFiniteNum(body.placed_z);
      const pxPlaced = rawPlacedX !== null ? Math.round(rawPlacedX) : null;
      const pzPlaced = rawPlacedZ !== null ? Math.round(rawPlacedZ) : null;
      const placedRegionId = (pxPlaced !== null && pzPlaced !== null)
        ? (detectRegionFast(pxPlaced, pzPlaced) || posRegionId)
        : posRegionId;

      const validBotStatuses = new Set(['online', 'building', 'refilling', 'offline']);
      const rawStatus = String(body.status || 'building').trim().toLowerCase();
      const botStatus = validBotStatuses.has(rawStatus) ? rawStatus : 'online';
      const detail = String(body.detail || '').trim().slice(0, 240);
      const rawDelta = Math.max(0, Math.min(50000, Math.floor(parseFiniteNum(body.placed_delta) || 0)));
      const telemetryObj = sanitizeTelemetry(body.telemetry);
      const rawSessionPlaced = body.session_placed !== undefined
        ? parseFiniteNum(body.session_placed)
        : (telemetryObj && telemetryObj.session_placed !== undefined ? parseFiniteNum(telemetryObj.session_placed) : null);
      const hasSessionPlaced = Boolean(sessionId) && rawSessionPlaced !== null && rawSessionPlaced >= 0;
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
          }, req);
        }
        delta = rawDelta;
      }

      const hasIncomingCells = Array.isArray(body.cells) && body.cells.length > 0;
      const hasIncomingBlocks = Array.isArray(body.blocks) && body.blocks.length > 0;
      const hasLegacyChunks = Array.isArray(body.surface_chunks) && body.surface_chunks.length > 0;
      const hasGzChunks = typeof body.surface_chunks_gz === 'string' && body.surface_chunks_gz.length > 0;
      const hasIncomingChunks = hasLegacyChunks || hasGzChunks;
      if (staleSeq && delta === 0 && !hasIncomingCells && !hasIncomingBlocks && !hasIncomingChunks) {
        return sendJson(res, 200, {
          ok: true,
          deduped: true,
          detected_region: placedRegionId || posRegionId,
          server_time: nowIso(),
        }, req);
      }

      let surfaceChunksGzRaw = null;
      if (hasGzChunks) {
        const b64 = body.surface_chunks_gz;
        if (b64.length > 512 * 1024) {
          return sendJson(res, 413, { error: 'surface_chunks_gz payload too large' }, req);
        }
        try {
          const gzBuf = Buffer.from(b64, 'base64');
          surfaceChunksGzRaw = gunzipSync(gzBuf, { maxOutputLength: MAX_SURFACE_CHUNKS_GZ_BYTES });
        } catch (e) {
          if (e?.code === 'ERR_BUFFER_TOO_LARGE' || /maxOutputLength|Cannot create a Buffer larger/i.test(String(e?.message || ''))) {
            return sendJson(res, 413, { error: 'surface_chunks_gz decompressed payload too large' }, req);
          }
          return sendJson(res, 400, { error: 'Invalid surface_chunks_gz payload' }, req);
        }
        if (surfaceChunksGzRaw.length < 4) {
          return sendJson(res, 400, { error: 'Invalid surface_chunks_gz binary header' }, req);
        }
      }

      advanceSessionSeq(sessionId, seq);
      const ts = nowIso();

      const newPairs = [];
      if (Array.isArray(body.cells) && body.cells.length > 0) {
        const cellLimit = Math.min(body.cells.length, MAX_HEARTBEAT_CELLS);
        for (let ci = 0; ci < cellLimit; ci++) {
          const pair = body.cells[ci];
          if (!Array.isArray(pair) || pair.length < 2) continue;
          const px = parseFiniteNum(pair[0]);
          const pz = parseFiniteNum(pair[1]);
          if (px !== null && pz !== null && Number.isInteger(px) && Number.isInteger(pz) && px >= 0 && px < MAP_IMG_W && pz >= 0 && pz < MAP_IMG_H) {
            const pt = recordBuiltCell(px, pz, name, ts);
            if (pt) {
              newPairs.push(pt);
            }
          }
        }
      }

      const newBlocksFlat = [];
      const changedTileVersions = new Map();
      if (hasIncomingBlocks) {
        let applied = 0;
        if (Array.isArray(body.blocks[0])) {
          for (let bi = 0; bi < body.blocks.length && applied < MAX_HEARTBEAT_BLOCKS; bi++) {
            const entry = body.blocks[bi];
            if (!Array.isArray(entry) || entry.length < 3) continue;
            const wx = parseFiniteNum(entry[0]);
            const wz = parseFiniteNum(entry[1]);
            const code = parseFiniteNum(entry[2]);
            if (wx === null || wz === null || code === null || !Number.isInteger(wx) || !Number.isInteger(wz) || !Number.isInteger(code) || code < 0 || code > 255) continue;
            applied++;
            const ch = setMapTileBlock(wx, wz, code, ts);
            if (ch) {
              newBlocksFlat.push(ch.wx, ch.wz, ch.code);
              changedTileVersions.set(`${ch.tx},${ch.tz}`, ch.version);
              if (ch.code > 0) {
                const cpx = Math.floor((wx - MAP_MIN_X) / 8);
                const cpz = Math.floor((wz - MAP_MIN_Z) / 8);
                if (cpx >= 0 && cpx < MAP_IMG_W && cpz >= 0 && cpz < MAP_IMG_H) {
                  const pt = recordBuiltCell(cpx, cpz, name, ts);
                  if (pt) newPairs.push(pt);
                }
              }
            }
          }
        } else {
          for (let bi = 0; bi + 2 < body.blocks.length && applied < MAX_HEARTBEAT_BLOCKS; bi += 3) {
            const wx = parseFiniteNum(body.blocks[bi]);
            const wz = parseFiniteNum(body.blocks[bi + 1]);
            const code = parseFiniteNum(body.blocks[bi + 2]);
            if (wx === null || wz === null || code === null || !Number.isInteger(wx) || !Number.isInteger(wz) || !Number.isInteger(code) || code < 0 || code > 255) continue;
            applied++;
            const ch = setMapTileBlock(wx, wz, code, ts);
            if (ch) {
              newBlocksFlat.push(ch.wx, ch.wz, ch.code);
              changedTileVersions.set(`${ch.tx},${ch.tz}`, ch.version);
              if (ch.code > 0) {
                const cpx = Math.floor((wx - MAP_MIN_X) / 8);
                const cpz = Math.floor((wz - MAP_MIN_Z) / 8);
                if (cpx >= 0 && cpx < MAP_IMG_W && cpz >= 0 && cpz < MAP_IMG_H) {
                  const pt = recordBuiltCell(cpx, cpz, name, ts);
                  if (pt) newPairs.push(pt);
                }
              }
            }
          }
        }
      }

      let remainingChunkQuota = MAX_HEARTBEAT_CHUNKS;
      if (surfaceChunksGzRaw && remainingChunkQuota > 0) {
        const declaredCount = surfaceChunksGzRaw.readUInt32BE(0);
        const maxAvailable = Math.floor((surfaceChunksGzRaw.length - 4) / 264);
        const chunkLimit = Math.min(declaredCount, maxAvailable, remainingChunkQuota);
        for (let ci = 0; ci < chunkLimit; ci++) {
          const off = 4 + ci * 264;
          const cx = surfaceChunksGzRaw.readInt32BE(off);
          const cz = surfaceChunksGzRaw.readInt32BE(off + 4);
          const pixels = surfaceChunksGzRaw.subarray(off + 8, off + 264);
          applyMapSurfaceChunk(cx, cz, pixels, ts, changedTileVersions);
        }
        remainingChunkQuota -= chunkLimit;
      }

      if (hasLegacyChunks && remainingChunkQuota > 0) {
        const chunkLimit = Math.min(body.surface_chunks.length, remainingChunkQuota);
        for (let ci = 0; ci < chunkLimit; ci++) {
          const item = body.surface_chunks[ci];
          if (!Array.isArray(item) || item.length < 3) continue;
          const cx = Number(item[0]);
          const cz = Number(item[1]);
          const b64 = item[2];
          if (!Number.isInteger(cx) || !Number.isInteger(cz) || typeof b64 !== 'string' || b64.length < 340 || b64.length > 400) continue;
          let buf;
          try {
            buf = Buffer.from(b64, 'base64');
          } catch {
            continue;
          }
          if (buf.length !== 256) continue;
          applyMapSurfaceChunk(cx, cz, buf, ts, changedTileVersions);
        }
      }

      const memberRegionToSave = (botStatus === 'refilling' && delta === 0) ? '' : (placedRegionId || posRegionId);
      const regionToUpdate = (staleSeq && delta === 0)
        ? ''
        : (delta > 0 ? placedRegionId : (botStatus === 'building' ? posRegionId : ''));

      if (botStatus === 'offline' && !staleSeq) {
        seenOnlineBotsForAlert.delete(name);
        explicitOfflineAtMap.set(name, { tsMs: Date.now(), sessionId });
      }
      const offRec = explicitOfflineAtMap.get(name);
      const isTrailingCrossSession = Boolean(
        botStatus !== 'offline'
        && !staleSeq
        && offRec
        && (Date.now() - offRec.tsMs) < 3000
        && sessionId
        && offRec.sessionId
        && sessionId !== offRec.sessionId
        && seq > 1
        && delta === 0
      );

      let member = membersMap.get(name);
      let memberMutated = false;
      if (!member) {
        member = {
          id: nextTempMemberId--,
          name,
          role: 'Builder',
          status: isTrailingCrossSession ? 'offline' : botStatus,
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
        memberMutated = true;
      } else {
        if (!staleSeq) {
          if (!isTrailingCrossSession) {
            if (botStatus !== 'offline') explicitOfflineAtMap.delete(name);
            member.status = botStatus;
            if (memberRegionToSave) member.current_region = memberRegionToSave;
            if (x !== null) member.pos_x = x;
            if (y !== null) member.pos_y = y;
            if (z !== null) member.pos_z = z;
            if (detail) member.detail = detail;
            if (telemetryObj && Object.keys(telemetryObj).length > 0) member.telemetry = telemetryObj;
            member.last_seen = ts;
            memberMutated = true;
          }
        }
        if (delta > 0) {
          member.total_built += delta;
          memberMutated = true;
        }
      }
      if (memberMutated) {
        dirtyMembers.add(name);
        bumpBotMetaVer(name);
      }

      let regionProgress = null;
      if (regionToUpdate) {
        const reg = regionsMap.get(regionToUpdate);
        if (reg) {
          const parsedRegPlaced = parseFiniteNum(body.placed_blocks);
          if (parsedRegPlaced !== null) {
            reg.placed_blocks = Math.min(reg.total_blocks, Math.max(0, Math.round(parsedRegPlaced)));
          } else if (delta > 0) {
            reg.placed_blocks = Math.min(reg.total_blocks, reg.placed_blocks + delta);
          }
          const prevStatus = reg.status;
          if (reg.placed_blocks >= reg.total_blocks) {
            reg.status = 'done';
          } else if (botStatus === 'building' && reg.status === 'todo') {
            reg.status = 'in_progress';
          }
          if (prevStatus !== 'done' && reg.status === 'done') {
            maybeSendDiscordAlert(`region_done:${reg.id}`, `✅ Hoàn thành khu ${reg.id}!`, `Đã đặt đủ **${reg.total_blocks.toLocaleString('vi-VN')}** block.`, 0x22c55e);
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

      let strangersChanged = false;
      let logsAdded = false;
      const selfLower = name.toLowerCase();
      if (nearbyStrangersMap.has(selfLower)) {
        nearbyStrangersMap.delete(selfLower);
        strangersChanged = true;
      }
      if (!staleSeq && botStatus !== 'offline' && Array.isArray(body.nearby_players)) {
        const nowMs = Date.now();
        const knownLower = getKnownMemberNamesLower();
        const seenByBot = new Set();
        const maxN = Math.min(MAX_NEARBY_PLAYERS_PER_HB, body.nearby_players.length);
        for (let i = 0; i < maxN; i++) {
          const p = body.nearby_players[i];
          if (!p || typeof p !== 'object') continue;
          const pName = String(p.name || '').trim().slice(0, 64);
          if (!pName) continue;
          const key = pName.toLowerCase();
          if (key === selfLower || knownLower.has(key)) continue;
          const rawPx = parseFiniteNum(p.x);
          const rawPy = parseFiniteNum(p.y);
          const rawPz = parseFiniteNum(p.z);
          if (rawPx === null || rawPz === null) continue;
          const px = Math.round(rawPx);
          const py = rawPy !== null ? Math.round(rawPy) : 319;
          const pz = Math.round(rawPz);
          const rawDist = parseFiniteNum(p.dist);
          const dist = rawDist !== null ? Math.max(0, Math.round(rawDist)) : null;
          const pRegion = detectRegionFast(px, pz);
          seenByBot.add(key);
          nearbyStrangersMap.set(key, {
            name: pName,
            x: px,
            y: py,
            z: pz,
            dist,
            region_id: pRegion,
            spotted_by: name,
            last_seen: ts,
            last_seen_ms: nowMs,
          });
          strangersChanged = true;
          if (nowMs - (strangerLogCooldowns.get(key) || 0) >= STRANGER_LOG_COOLDOWN_MS) {
            strangerLogCooldowns.set(key, nowMs);
            const detailMsg = `Phát hiện player lạ ${pName} tại X:${px} Y:${py} Z:${pz}${dist != null ? ` (cách ${dist}m)` : ''}`;
            await addLog(name, 'STRANGER_SPOTTED', pRegion, detailMsg);
            logsAdded = true;
            maybeSendDiscordAlert(
              `stranger:${key}`,
              `🚨 Player lạ: ${pName}`,
              `Bot **${name}** phát hiện tại **${pRegion || 'ngoài vùng'}** (\`${px}, ${py}, ${pz}\`${dist != null ? `, cách ${dist}m` : ''})`,
              0xef4444
            );
          }
        }
        for (const [k, s] of nearbyStrangersMap.entries()) {
          if (s && s.spotted_by === name && !seenByBot.has(k) && (nowMs - s.last_seen_ms) > 5000) {
            nearbyStrangersMap.delete(k);
            strangersChanged = true;
          }
        }
      }

      if (memberMutated || regionToUpdate || newPairs.length > 0 || newBlocksFlat.length > 0 || changedTileVersions.size > 0 || strangersChanged || logsAdded) {
        stateRevision++;
        // Push live patch to browsers immediately (~100ms coalesce) & persist to DB asynchronously
        queueHeartbeatPatch(memberMutated ? name : '', regionToUpdate, newPairs, newBlocksFlat, changedTileVersions, strangersChanged, logsAdded);
        if (botStatus === 'offline') {
          forceNextTileFlush = true;
          if (flushTimer) {
            clearTimeout(flushTimer);
            flushTimer = null;
          }
          if (tileFlushTimer) {
            clearTimeout(tileFlushTimer);
            tileFlushTimer = null;
          }
          scheduleDbFlush(200);
        } else {
          scheduleDbFlush(FAST_FLUSH_DELAY_MS);
          if (dirtyTiles.size > 0) {
            scheduleTileFlush();
          }
        }
      }

      const activeRegion = regionToUpdate || posRegionId || '';
      const peerNowMs = Date.now();
      const peers = [];
      const activeReg = botStatus !== 'offline' && activeRegion ? regionsMap.get(activeRegion) : null;
      const canComputeTeamwork = Boolean(
        activeReg
        && name
        && Number.isFinite(activeReg.min_x)
        && Number.isFinite(activeReg.max_x)
        && Number.isFinite(activeReg.min_z)
        && Number.isFinite(activeReg.max_z)
      );
      const groupSet = canComputeTeamwork ? new Set([selfLower]) : null;
      for (const m of membersMap.values()) {
        if (!m || !m.name || m.status === 'offline') continue;
        const lsMs = m.last_seen ? Date.parse(m.last_seen) : 0;
        if (!lsMs || (peerNowMs - lsMs) >= BOT_ONLINE_WINDOW_MS) continue;
        const mLower = m.name.toLowerCase();
        if (groupSet && (m.current_region || '') === activeRegion) {
          groupSet.add(mLower);
        }
        if (mLower !== selfLower && peers.length < 16 && m.pos_x != null && m.pos_z != null) {
          const t = m.telemetry && typeof m.telemetry.target === 'string' ? m.telemetry.target : null;
          peers.push({
            n: m.name,
            x: m.pos_x,
            y: m.pos_y ?? 319,
            z: m.pos_z,
            s: m.status || 'building',
            r: m.current_region || '',
            t,
          });
        }
      }

      let teamwork = null;
      if (groupSet && groupSet.size >= 2) {
        const group = Array.from(groupSet).sort((a, b) => a.localeCompare(b));
        const idx = group.indexOf(selfLower);
        if (idx >= 0) {
          const count = group.length;
          const totalW = Math.max(1, activeReg.max_x - activeReg.min_x + 1);
          const sMinX = activeReg.min_x + Math.floor((totalW * idx) / count);
          const sMaxX = idx === count - 1 ? activeReg.max_x : activeReg.min_x + Math.floor((totalW * (idx + 1)) / count) - 1;
          teamwork = { r: activeRegion, slot: idx + 1, count, min_x: sMinX, max_x: sMaxX, min_z: activeReg.min_z, max_z: activeReg.max_z };
        }
      }

      return sendJson(res, 200, {
        ok: true,
        deduped: false,
        detected_region: regionToUpdate || posRegionId,
        region_progress: regionProgress,
        peers,
        teamwork,
        server_time: ts,
      }, req);
    }

    if (method === 'GET' || method === 'HEAD') {
      return serveStatic(req, res, pathname, url.searchParams.has('v'));
    }

    return sendJson(res, 404, { error: 'Endpoint not found' }, req);
  } catch (err) {
    if (err?.code === 'REQUEST_ABORTED') return;
    if (res.headersSent || res.destroyed || res.writableEnded) {
      console.error('Server error after response started:', err?.message || err);
      return;
    }
    if (err instanceof SyntaxError || err?.message === 'Body too large' || err?.code === 'REQUEST_TIMEOUT' || err?.code === 'INVALID_GZIP' || err?.code === 'UNSUPPORTED_ENCODING') {
      if (err?.code === 'UNSUPPORTED_ENCODING') {
        return sendJson(res, 415, { error: err.message }, req);
      }
      if (err?.code === 'REQUEST_TIMEOUT') {
        const body = Buffer.from(JSON.stringify({ error: 'Request timeout' }), 'utf8');
        res.writeHead(408, {
          ...SECURITY_HEADERS,
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': body.length,
          Connection: 'close',
        });
        res.end(body);
        req.resume();
        return;
      }
      const isTooLarge = err?.message === 'Body too large';
      if (isTooLarge) {
        const body = Buffer.from(JSON.stringify({ error: err.message }), 'utf8');
        res.writeHead(413, {
          ...SECURITY_HEADERS,
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': body.length,
          Connection: 'close',
        });
        res.end(body);
        req.resume();
        return;
      }
      return sendJson(res, 400, { error: err instanceof SyntaxError ? 'Invalid JSON body' : err.message }, req);
    }
    console.error('Server error:', err);
    return sendJson(res, 500, { error: 'Internal server error' }, req);
  }
});

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

server.listen(PORT, () => {
  console.log(`Eye Logo Team Build Manager running at http://localhost:${PORT} (mode=${db.mode})`);
});
