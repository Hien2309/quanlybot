# Thiết kế: Nâng cấp độ bền đường truyền cho Web (`team-build-manager` — Phương án A)

- **Ngày:** 2026-12-20
- **Phạm vi:** Chỉ sửa phía web (`db.mjs`, `server.mjs`, `public/app.js`, `public/index.html`, `public/styles.css`). Không sửa `TeamSyncClient.java` hay mod jar.

## Mục tiêu
Giữ dashboard theo dõi đội bot ổn định, không treo UI, không nháy offline giả và giảm tối đa dữ liệu tải lại khi mạng trình duyệt ↔ server hoặc server ↔ DB bị chập chờn/trễ nhịp.

## Ngoài phạm vi / Ràng buộc
- Không thay đổi contract `POST /api/bot/heartbeat` (tương thích ngược 100% với `TeamSyncClient.java`).
- Không xóa/sửa schema DB hay đụng tới `data/teambuild.db`.
- Không sửa `TeamSyncClient.java` (người dùng đã chọn Phương án A).
- Không thêm lại tab Supplies hay các nút region nhanh đã bỏ (`877debd`).

## Các phương án đã cân nhắc
- **Phương án A (đã chọn):** Chỉ nâng cấp Web (`server.mjs`, `db.mjs`, `public/*`). Triển khai ngay lên Render không cần tắt Minecraft để cập nhật mod. Đánh đổi: phía bot vẫn giữ timeout `5s` hiện tại.
- **Phương án B (không chọn):** Sửa cả Web lẫn `TeamSyncClient.java` trong mod. Giảm thêm `HttpTimeoutException` phía bot nhưng cần chờ tắt game để chép jar mới.

## Thiết kế chi tiết

### 1. Database (`db.mjs`)
- Bổ sung vào `new Pool(...)` (PostgreSQL):
  - `statement_timeout: 10000`
  - `query_timeout: 12000`
  - `keepAlive: true`
- Mục tiêu: tránh treo kết nối DB làm `flushInFlight` trong `server.mjs` kẹt `true` vĩnh viễn.

### 2. Server (`server.mjs`)
- Nâng `BOT_ONLINE_WINDOW_MS` từ `25000` lên `45000` (khớp ngưỡng cảnh báo mất tín hiệu `45s` của Discord, giảm nháy offline do Render/mạng trễ).
- `readJsonBody(req)`: gắn timeout idle `15000ms` (hủy listener sạch khi xong, trả HTTP `408` nếu body treo quá hạn).
- **SSE có `id:`, `retry: 3000`, `event: ping` và Replay Ring Buffer:**
  - Tăng dần `sseEventId`; lưu các khung `patch`, `speed`, `sync` vào `sseReplayBuffer` (giới hạn `180` event và `<= 512 KB`).
  - `GET /api/events` gửi `retry: 3000\n\n`; nếu client gửi header `Last-Event-ID` hoặc query `?since=`:
    - Còn nằm trong buffer (`since >= earliestId - 1 && since <= sseEventId`): phát lại ngay các khung bị lỡ kèm `id:`.
    - Quá cũ hoặc server vừa restart (`since > sseEventId`): gửi `data: {"type":"resync","event_id":...,"cells_version":...}\n\n`.
  - Định kỳ mỗi `15s` gửi `event: ping\ndata: {"ts":...,"event_id":...,"cells_version":...}\n\n` (dùng named event thay vì comment `: ping` vì trình duyệt `EventSource` không chuyển comment sang JS `onmessage` để watchdog đo được!).
  - Event `connected` trả thêm `event_id` và `cells_version`.
- **Delta sync cho `built_cells` (`cells_version`):**
  - Theo dõi `cellsVersion` tăng dần và `recentCellsLog` (tối đa `8000` ô mới nhất).
  - `GET /api/bootstrap?cells_since=<v>` và `GET /api/built-cells?since=<v>`:
    - Khi `<v>` hợp lệ và nằm trong `recentCellsLog`: trả `cells_mode: "delta"`, `cells_version`, và chỉ các cặp ô mới.
    - Ngược lại (hoặc không truyền `cells_since`): trả `cells_mode: "full"`, `cells_version`, và toàn bộ `cells_flat` (giữ nguyên tương thích ngược).
- **Diagnostics `/health`:** thêm `eventId`, `cellsVersion`, `replayBufferSize`, `dirtyMembers`, `dirtyRegions`, `dirtyCells`, `flushInFlight`.

### 3. Frontend (`public/app.js`, `public/index.html`, `public/styles.css`)
- `BOT_ONLINE_MS = 45000`, thêm `BOT_DELAYED_MS = 15000` (trạng thái bot im 15–45s hiện cảnh báo vàng nhẹ `"Trễ tín hiệu"` thay vì nhảy sang offline).
- `api(path, options)`: thêm `AbortController` timeout (`10s` mặc định, `15s` cho `/api/bootstrap`), thông báo lỗi tiếng Việt rõ ràng khi quá hạn hoặc mất mạng.
- **Tải lại & bootstrap có retry + delta:**
  - Theo dõi `lastSyncAt`, `lastEventId`, `lastCellsVersion`.
  - Khi `loadState(true)` đã có `builtCells` và `lastCellsVersion > 0`, gọi `/api/bootstrap?cells_since=<v>`; nếu server trả `cells_mode: "full"` thì thay toàn bộ, nếu `"delta"` thì nối thêm.
  - Nếu lần tải đầu thất bại (cold-start / rớt gói), tự thử lại với backoff + jitter (`2s -> 4s -> 8s -> 15s`) thay vì nuốt lỗi im lặng.
- **SSE watchdog, reconnect có jitter & chế độ Polling dự phòng:**
  - Lắng nghe `event: ping`, `onopen`, `onmessage` để cập nhật `lastSseActivityAt` và `lastEventId`.
  - Watchdog mỗi `5s`: nếu đang dùng SSE mà quá `38s` không nhận khung nào → coi là kết nối chết im, đóng và nối lại theo backoff + jitter (`1.5s -> 3s -> 6s -> 12s -> 20s`).
  - Truyền `?since=<lastEventId>` khi reconnect để server phát bù khung bị lỡ mà không phải tải lại full bootstrap.
  - Sau `3` lỗi SSE liên tiếp: tự chuyển sang **Polling dự phòng** (`/api/state` + `/api/built-cells?since=<v>`, mỗi `5s` khi mở tab và `15s` khi ẩn tab), đồng thời thăm dò SSE nền mỗi `25s` để tự quay về Live Sync khi mạng ổn định.
  - Xử lý đầy đủ `window.offline`, `window.online`, và `document.visibilitychange`.
- **Trạng thái `#liveBadge`:**
  - Xanh `"Live Sync"` (`<= 15s`), vàng `"Live • trễ Xs"` (`15–45s`) hoặc `"Dự phòng (Polling)"`, đỏ `"Mất kết nối, thử lại..."` / `"Ngoại tuyến"`.
- **Chống dồn request phụ:**
  - `refreshBotDetail` chặn chồng chéo (`detailInFlight`) và bỏ qua tick khi `document.hidden`.
  - `regionQuickForm` cập nhật trực tiếp `res.region` trả về từ `PATCH` (bỏ `loadState(false)` thừa ngay sau khi lưu).
- **Cache-bust:** tăng `?v=7` cho `/app.js?v=7` và `/styles.css?v=7` trong `public/index.html`.

## Kiểm thử dự kiến
- `node --check server.mjs db.mjs public/app.js`
- Chạy lại `scratch/web_e2e_test.mjs` (đảm bảo không phá vỡ tính năng cũ) và thêm `scratch/web_resilience_test.mjs` kiểm chứng:
  - SSE `event: ping`, `id:`, `retry: 3000`, replay khi `Last-Event-ID`/`since` còn trong buffer và `resync` khi quá cũ/mới hơn.
  - Delta `/api/bootstrap?cells_since=` và `/api/built-cells?since=` trả đúng `"delta"` vs `"full"`.
  - `/health` có đủ trường chẩn đoán mới.
  - Tương thích ngược `POST /api/bot/heartbeat`.
  - `BOT_ONLINE_WINDOW_MS = 45000`, `statement_timeout`, `query_timeout`, `AbortController`, watchdog & polling fallback.

## Phần quyết định mặc định (có thể chỉnh lại nếu bạn muốn)
- Ngưỡng watchdog chết im: `38s` (trên 2 chu kỳ `15s` ping + biên trễ `8s`).
- Ngưỡng chuyển polling fallback: `3` lần lỗi SSE liên tiếp; chu kỳ polling `5s` (tab mở) / `15s` (tab ẩn); probe SSE lại mỗi `25s`.
- Dung lượng replay buffer: `180` event / `512 KB`; log delta cells: `8000` ô gần nhất.
