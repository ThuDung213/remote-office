# Remote Office (MVP)

Văn phòng làm việc ảo dạng bản đồ 2D: mỗi người là một avatar di chuyển bằng phím
mũi tên/WASD, khi đến gần nhau (trong bán kính ~140px) video call sẽ **tự động bật**
qua WebRTC (peer-to-peer, không qua server media — phù hợp nhóm nhỏ dưới ~10 người).

## Tính năng đã có
- Vào phòng bằng tên + chọn màu avatar (không cần tài khoản, phù hợp để thử với bạn bè trước)
- Bản đồ 2D, di chuyển bằng WASD / phím mũi tên
- 3 phòng: Sảnh chính, Phòng họp A, Góc thư giãn — chuyển phòng bằng tab trên cùng
- Video/audio tự động kết nối khi 2 avatar ở gần nhau, tự ngắt khi rời xa
- Trạng thái hiện diện: Online / Đang họp / Tập trung / Vắng mặt, hiển thị real-time cho cả phòng
- Danh sách người đang có mặt trong phòng ở sidebar

## Chạy thử local

```bash
npm install
npm start
```

Mở `http://localhost:3000`. Mở thêm vài tab/trình duyệt khác (hoặc gửi link cho bạn bè
nếu máy bạn public được ra ngoài) để thử với nhiều người.

> Lưu ý: trình duyệt chỉ cho phép truy cập camera/mic qua **HTTPS** hoặc **localhost**.
> Nếu deploy lên domain thật, bắt buộc phải có HTTPS (xem phần Deploy bên dưới).

## Chạy bằng Docker

```bash
docker build -t remote-office .
docker run -p 3000:3000 remote-office
```

## Gợi ý deploy (khi sẵn sàng dùng thật)

- **Nhanh gọn, ít cấu hình**: Render.com hoặc Railway.app — kéo thả repo Node.js này lên,
  tự cấp domain HTTPS miễn phí, phù hợp để cả team dùng thử ngay.
- **Tự chủ hạ tầng công ty**: build Docker image ở trên rồi chạy trên VPS/server nội bộ,
  đặt Nginx/Caddy phía trước để có HTTPS + domain riêng (VD: office.congty.com).
- **Miễn phí để thử với bạn bè**: Render/Railway free tier hoặc Fly.io là đủ cho vài
  người dùng thử.

## Kiến trúc hiện tại (đơn giản, dễ mở rộng)

- `server/index.js`: Express phục vụ file tĩnh + Socket.io lo 3 việc — đồng bộ vị trí
  avatar, phát trạng thái hiện diện, và làm "trạm chuyển tiếp" tín hiệu WebRTC (server
  không hề chạm vào audio/video, chỉ giúp 2 trình duyệt tìm thấy nhau).
- `public/`: toàn bộ frontend (canvas vẽ bản đồ, logic WebRTC mesh) — thuần HTML/CSS/JS,
  không cần build step.
- State hiện đang lưu trong bộ nhớ (mất khi restart server) — đủ cho bản thử nghiệm.

## Đường mở rộng khi cần (không phải làm ngay)

1. **Đông người hơn (>10-15 người cùng lúc)**: mesh P2P sẽ tốn băng thông máy người dùng
   rất nhanh (mỗi người phải gửi video cho tất cả người khác). Lúc đó nên chuyển sang
   SFU (Selective Forwarding Unit) như **LiveKit** (có bản self-host mã nguồn mở) hoặc
   **mediasoup** — server sẽ nhận 1 luồng từ mỗi người rồi phân phối lại, giảm tải nhiều.
2. **Tài khoản thật**: thêm đăng nhập (email công ty / SSO), lưu user vào database
   (Postgres/MySQL) thay vì bộ nhớ tạm.
3. **Lịch làm việc**: tích hợp Google Calendar/Outlook để hiển thị "đang họp" tự động
   thay vì tự chọn trạng thái.
4. **Tùy biến không gian**: cho admin tự vẽ layout phòng (thay vì hard-code trong code),
   ví dụ lưu layout dạng JSON và có UI kéo-thả để chỉnh.
5. **Tích hợp Slack/Zoom**: đồng bộ trạng thái, hoặc cho phép "gọi Zoom" từ trong phòng
   nếu ai đó không muốn dùng video call tích hợp sẵn.

Bản hiện tại cố tình giữ đơn giản để chạy thử được ngay — các mục trên chỉ cần làm khi
thật sự cần mở rộng.
