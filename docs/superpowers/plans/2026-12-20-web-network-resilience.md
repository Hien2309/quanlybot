# Web Network Resilience Implementation Plan

> **For agentic workers:** Implementing inline (native) in this session, task-by-task.

**Goal:** Harden `team-build-manager` against flaky browser↔server and server↔DB connections using DB timeouts, SSE replay + named ping events, built-cell delta sync, frontend request timeouts, dead-socket watchdog, and automatic polling fallback.

**Architecture:** Server maintains bounded in-memory replay (`sseReplayBuffer`) and cell-version (`recentCellsLog`) ring buffers so reconnects replay missed SSE frames or fetch only new cells instead of full `/api/bootstrap`. Frontend wraps every `fetch` in `AbortController`, tracks `event: ping` for a `38s` zombie watchdog, backs off with jitter, switches cleanly to polling after `3` consecutive SSE errors (probing SSE every `25s`), and exposes live lag/offline states.

**Tech Stack:** Node.js 22 (`node:http`, `node:sqlite`, `pg`), vanilla JS/CSS/HTML, SSE (`EventSource`).

**Spec:** `docs/superpowers/specs/2026-12-20-web-network-resilience-design.md`

## Global Constraints
- 100% backward compatible with `POST /api/bot/heartbeat` and `TeamSyncClient.java`.
- Never drop/wipe DB tables or modify/stage `data/teambuild.db`.
- Do not modify `TeamSyncClient.java` or any mod Java file.
- Do not re-add removed Supplies tab or quick region buttons (`877debd`).

## Review Focus
1. **Stalled DB socket:** `pool.query` hanging in `flushDirtyToDb()` must time out (`12000ms`) so `flushInFlight` always resets in `finally`.
2. **Stalled POST body:** `readJsonBody()` on a half-open socket must time out (`15000ms`) and return HTTP `408` without leaking listeners.
3. **Browser `EventSource` ignores SSE comment lines:** Keepalive must emit named `event: ping` frames (not just `: ping`) so the frontend watchdog detects dead sockets.
4. **Evicted / post-restart `Last-Event-ID`:** If `?since=` / `Last-Event-ID` is older than buffer or greater than `sseEventId`, server emits `type: "resync"` so the browser catches up without looping.
5. **Initial bootstrap failure / hung fetch:** `api()` must abort on timeout so `reloadInFlight` unlocks, and failed first loads must retry with backoff + jitter instead of staying stuck silently.

---

### Task 1: DB Query Timeouts (`db.mjs`)
- Add `statement_timeout: 10000`, `query_timeout: 12000`, and `keepAlive: true` to PostgreSQL `new Pool({...})`.
- Keep SQLite fallback unchanged.

### Task 2: Server Resilience, SSE Replay & Delta Cells (`server.mjs`)
- Raise `BOT_ONLINE_WINDOW_MS = 45000`.
- Add `readJsonBody(req, timeoutMs = 15000)` using `req.setTimeout` + clean listener teardown; map `err.code === 'REQUEST_TIMEOUT'` to HTTP `408` with `Connection: close`.
- Track `sseEventId`, `sseReplayBuffer` (max `180` events / `512 * 1024` bytes), `pushSseEvent(obj)`.
- Track `cellsVersion`, `recentCellsLog` (max `8000` entries of `{ v, px, pz }`), `recordBuiltCell(px, pz)`, `getBuiltCellsDelta(sinceRaw)`.
- Change SSE keepalive interval from `25000` to `15000` and emit `event: ping\ndata: {"ts":...,"event_id":...,"cells_version":...}\n\n`.
- Update `GET /api/events`: send `retry: 3000\n\n`, emit `connected` with `event_id` and `cells_version`, replay missed frames from `Last-Event-ID` / `?since=` or emit `resync` when evicted/ahead of server `sseEventId`.
- Update `GET /api/bootstrap` (`?cells_since=<v>`) and `GET /api/built-cells` (`?since=<v>`) to return `cells_mode: "delta" | "full"`, `cells_version`, `cells_flat`, and (on bootstrap) `event_id`.
- Expose `eventId`, `cellsVersion`, `replayBufferSize`, `dirtyMembers`, `dirtyRegions`, `dirtyCells`, `flushInFlight` in `/health`.

### Task 3: Frontend Timeout, Watchdog, Polling Fallback & Bot Delay UI (`public/app.js`, `public/index.html`, `public/styles.css`)
- Add `BOT_ONLINE_MS = 45000`, `BOT_DELAYED_MS = 15000`.
- Wrap `api(path, options)` with `AbortController` timeout (`10000ms` default, `15000ms` for `/api/bootstrap`) and clear Vietnamese error messages on timeout/offline.
- Track `lastSyncAt`, `lastEventId`, `lastCellsVersion`, `lastSseActivityAt`, `sseFailCount`, `usingPolling`, `sseRetryTimer`, `pollingTimer`, `sseProbeTimer`, `bootstrapRetryTimer`, `bootstrapFailCount`, `detailInFlight`.
- Support delta `cells_since` in `loadState(true)` and backoff+jitter retry on failed initial bootstrap.
- Add `updateLiveBadge()`, `startPollingFallback()`, `stopPollingFallback()`, `scheduleSseReconnect()`, SSE `ping` listener, `resync` handler, `38s` watchdog (`5s` interval), `window.offline`, `window.online`, `document.visibilitychange`.
- Show amber `"Trễ Xs"` chip on online bots silent `15–45s`, lower stale warning threshold in `hasBotWarning` from `25s` to `15s`.
- Guard `refreshBotDetail` with `detailInFlight` and skip ticks when `document.hidden`.
- Merge `res.region` directly in `regionQuickForm` submit handler instead of firing a redundant `loadState(false)`.
- Style `.live-badge.warn` and `.live-badge.bad` in `public/styles.css`; bump `?v=7` for `logo-preview.png`, `styles.css`, `app.js` in `public/index.html`.

### Task 4: Automated Verification (`web_e2e_test.mjs`, `web_resilience_test.mjs`)
- Run `node --check server.mjs db.mjs public/app.js`.
- Update `v=6` asset assertions in `scratch/web_e2e_test.mjs` to `v=7` and run all existing E2E checks.
- Add and run `scratch/web_resilience_test.mjs` verifying SSE `retry: 3000`, `event: ping`, `id:`, `Last-Event-ID` replay, `resync` on stale/future `since`, delta vs full `/api/bootstrap?cells_since=` and `/api/built-cells?since=`, `/health` diagnostic fields, heartbeat backward compatibility, and DB/frontend source contracts.
