# ĐỀ TÀI 14: HỆ THỐNG XỬ LÍ VIDEO BẤT ĐỒNG BỘ

Hệ thống tiếp nhận video (upload file hoặc đăng ký qua URL) và phân phối các tác vụ xử lý nền (`thumbnail`, `metadata`, `transcode`) thông qua **RabbitMQ** tới **Media Worker**, lưu kết quả vào **File Storage** và cập nhật trạng thái/tiến trình trong **Database (SQLite)**.

## 1. Kiến trúc hệ thống

```text
Client (Web UI / REST) -> Media API (Express) -> RabbitMQ -> Media Worker -> File Storage
                               |                                  |
                               +----------> SQLite DB <-----------+
```

### Thành phần chính
- **Client (`public/`)**: Giao diện web quản lý video, gửi job xử lý và theo dõi tiến trình real-time (polling).
- **Media API (`src/api/`)**: Tiếp nhận video (`POST /videos`), tạo & đẩy job vào queue (`POST /videos/:id/jobs`), tra cứu video & job (`GET /videos`, `GET /videos/:id`, `GET /jobs/:id`), phục vụ file đầu ra (`/storage/*`).
- **Message Queue (`src/queue/`)**:
  - `RabbitMqBroker` (`amqplib`): kết nối RabbitMQ với durable queue `video.jobs` và dead-letter queue `video.jobs.dlq`.
  - `LocalQueueBroker`: queue cục bộ dùng cho unit/integration test hoặc chạy dev nhanh khi chưa bật RabbitMQ.
- **Media Worker (`src/worker/`)**: Nhận message từ queue, cập nhật tiến trình `0% -> 100%`, tạo ảnh đại diện SVG (`thumbnail`), trích xuất metadata (`metadata.json`), chuyển mã video thật bằng FFmpeg (`transcode`) cho file đã upload, lưu file vào File Storage và cập nhật DB.
- **Database (`src/db/`)**: SQLite (`node:sqlite`, WAL mode) với 3 bảng `videos`, `jobs`, `outputs`.
- **File Storage (`src/storage/`)**: Lưu video upload tại `data/storage/uploads/` và kết quả xử lý tại `data/storage/outputs/<videoId>/<jobId>/`.

---

## 2. API tối thiểu & mở rộng

| Method | Endpoint | Mô tả |
|---|---|---|
| `POST` | `/videos` | Upload video (`multipart/form-data` field `video`) hoặc đăng ký qua JSON (`title`, `sourceUrl`) |
| `POST` | `/videos/:id/jobs` | Tạo job (`taskType`: `thumbnail` \| `metadata` \| `transcode`) và đẩy vào RabbitMQ |
| `GET` | `/videos` | Danh sách video (hỗ trợ `?processed=true`, `?status=PROCESSED`, `?limit=50&offset=0`) |
| `GET` | `/videos/:id` | Chi tiết video kèm danh sách `jobs` và `outputs` |
| `GET` | `/jobs/:id` | Tra cứu trạng thái, tiến trình (`progress`), giai đoạn (`stage`) và kết quả job |
| `GET` | `/jobs` | Danh sách các job gần đây |
| `GET` | `/health` | Kiểm tra trạng thái Media API, Queue broker và thống kê hệ thống |

### Ví dụ payload tạo job (`POST /videos/{id}/jobs`)

```json
{
  "taskType": "transcode",
  "params": {
    "targetResolution": "720p",
    "format": "mp4",
    "preset": "balanced"
  }
}
```

Các `taskType` hỗ trợ:
- `thumbnail`: `{ "timestampSec": 5 }`
- `metadata`: `{}`
- `transcode`: `{ "targetResolution": "360p" | "480p" | "720p" | "1080p", "format": "mp4" | "webm" }`

Trong thẻ video, file upload có nút **Tải video gốc**; video đăng ký bằng URL có liên kết **Mở video nguồn**. Job `transcode` yêu cầu video được upload thành file cục bộ; video URL chưa được tải về. Sau khi chuyển mã thành công, nút **Tải video** xuất hiện ở kết quả để tải file đã xử lý.

### Xác thực người dùng

- `POST /auth/register`: đăng ký bằng `username`, `email`, `displayName` và `password`.
- `POST /auth/login`: đăng nhập bằng `login` (tên đăng nhập hoặc email) và `password`.
- `GET /auth/me`: kiểm tra phiên đăng nhập hiện tại.
- `POST /auth/logout`: kết thúc phiên đăng nhập.

Mật khẩu được lưu bằng `scrypt`; phiên đăng nhập sử dụng cookie `HttpOnly` và được lưu trong SQLite.
Dashboard vẫn hiển thị ở chế độ xem trước; khi gửi upload, tạo job, lọc dữ liệu hoặc tải file, người dùng được yêu cầu đăng nhập/đăng ký. Các API `/videos`, `/jobs` và file trong `/storage` cũng được bảo vệ ở phía máy chủ. Trang giao diện và `/health` vẫn công khai.

---

## 3. Hướng dẫn cài đặt & chạy

### Yêu cầu
- Node.js >= 22 (đã kiểm thử với Node.js v24)
- Docker & Docker Compose (để chạy kèm RabbitMQ Management)

### Cách 1: Chạy đầy đủ với Docker Compose (Media API + RabbitMQ + Media Worker)

```bash
docker compose up --build
```

- Web UI & Media API: `http://localhost:3000`
- RabbitMQ Management UI: `http://localhost:15672` (`guest` / `guest`)

### Cách 2: Chạy trực tiếp trên máy (Local)

```bash
npm install
```

- Chế độ phát triển 1 lệnh (tự kết nối RabbitMQ ở `localhost:5672`, hoặc tự fallback sang `LocalQueueBroker` nếu chưa bật RabbitMQ):
  ```bash
  npm run start:dev
  ```
- Hoặc chạy tách 2 tiến trình với RabbitMQ thật:
  ```bash
  npm run start:api
  npm run start:worker
  ```

---

## 4. Chạy kiểm thử tự động

```bash
npm test
```

Bộ test trong `tests/api-worker.test.js` kiểm tra toàn bộ luồng bất đồng bộ:
1. Đăng ký video qua JSON và upload file qua `multipart/form-data`.
2. Tạo lần lượt 3 loại job (`metadata`, `thumbnail`, `transcode`) qua `POST /videos/:id/jobs`.
3. Worker xử lý bất đồng bộ, cập nhật tiến trình và sinh file thực tế trong File Storage.
4. Tra cứu `GET /jobs/:id`, `GET /videos/:id`, `GET /videos?processed=true` và tải file kết quả qua `/storage/...`.
5. Kiểm tra xử lý lỗi (404 khi không tìm thấy video/job, 400 khi `taskType` không hợp lệ).
