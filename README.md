# Ghi âm & chép lời trực tiếp

Ứng dụng web ghi âm cuộc họp, hiện chữ ngay trong lúc nói (tiếng Việt, English, 中文), sau khi dừng thì tự tách thành **hội thoại theo từng người** và viết **ghi chú tóm tắt**. Mọi thứ chạy trên máy của bạn: miễn phí, giọng nói không gửi ra ngoài.

![Giao diện hội thoại](docs/giao-dien.png)

![Ghi chú cuộc họp tự động](docs/ghi-chu.png)

**Dùng thử ngay, không cần cài:** https://sfportal.github.io/sf-ghiam/
Bản này chép lời bằng nhận dạng giọng nói của trình duyệt (Chrome máy tính, Android; Safari iPhone), chưa tách người nói. Muốn chính xác hơn, tách hội thoại và giữ giọng nói riêng tư, hãy cài bản đầy đủ theo hướng dẫn bên dưới.

## Tính năng
- Bấm một nút để ghi; chữ hiện sau vài giây (máy Mac chip M: khoảng 4 đến 6 giây).
- Chọn ngôn ngữ, đổi được ngay khi đang ghi.
- **Nhận diện từng người nói ngay trong lúc ghi**, chữ chia theo lượt nói và xuống đoạn cho dễ đọc. Sau khi dừng, máy chép lại kỹ và tách người nói chính xác hơn (hoặc chọn sẵn 1 đến 5 người); đổi tên "Người 1" thành tên thật; bấm vào giờ để nghe lại đúng đoạn đó; sửa chữ trực tiếp.
- **Ghi chú cuộc họp chuyên nghiệp tự động**: tóm tắt điều hành, nội dung theo chủ đề, quyết định, bảng việc cần làm (ai, hạn), rủi ro, câu hỏi mở, bước tiếp theo. Trên Mac chip M do AI chạy ngay trên máy viết (Qwen3-8B, không cần Internet).
- Ghi tiếng micro, tiếng phát trên máy (họp Zoom/Meet, video), hoặc cả hai (Chrome máy tính).
- Dùng được trên điện thoại cùng mạng Wi-Fi.
- Tải về hoặc lưu lại: âm thanh, hội thoại (.txt, .json), ghi chú (.md).

## Máy cần có
| | Tối thiểu | Khuyên dùng |
|---|---|---|
| Máy | RAM 8 GB, còn trống 5 GB | Mac chip M1 trở lên, hoặc máy có card NVIDIA |
| Phần mềm | Python 3.10+, ffmpeg | |

Trên máy chỉ có CPU (Windows/Linux thường) app vẫn chạy được, chữ hiện chậm hơn (khoảng 10 đến 15 giây).

## Cài đặt (một lần)

**Mac / Linux**
```bash
# Mac: brew install ffmpeg   |   Ubuntu: sudo apt install ffmpeg python3-venv
git clone https://github.com/sfportal/sf-ghiam.git
cd sf-ghiam
./install.sh
```

**Windows**
1. Cài [Python 3.11](https://www.python.org/downloads/) (nhớ tích "Add Python to PATH") và ffmpeg (mở PowerShell, gõ `winget install ffmpeg`).
2. Tải kho này về (nút **Code → Download ZIP**), giải nén.
3. Bấm đúp `install.bat`.

Lần đầu máy tải khoảng 1,7 GB mô hình (Mac chip M tải thêm 1,6 GB bản nhanh), mất vài phút tùy mạng.

**Docker** (Linux/Windows, dùng CPU)
```bash
docker build -t ghi-am .
docker run -p 8765:8765 -p 8766:8766 -v ghi-am-data:/app/sessions ghi-am
```

## Sử dụng
- Mac: bấm đúp `Mo-ghi-am.command` (hoặc `./start.sh`). Windows: bấm đúp `start.bat`. Linux: `./start.sh`.
- Mở **http://localhost:8765**.
- **Trên điện thoại**: cùng Wi-Fi với máy đang chạy app, mở địa chỉ `https://<IP>:8766` in ra khi khởi động. Trình duyệt sẽ báo "không an toàn" vì chứng chỉ tự tạo: chọn Chi tiết → Vẫn truy cập. Máy tính phải bật trong lúc dùng.

### Mẹo để chép đúng
- Nói cách micro khoảng nửa mét, chỗ bớt ồn. Micro tai nghe Bluetooth thường thu kém, nên dùng micro của máy.
- Tiếng phát ra tai nghe (YouTube, cuộc họp online) **không** vào micro: chọn "Micro + tiếng phát trên máy" trong Cài đặt thêm.
- Nếu hiện dòng "(có tiếng nhưng nghe không rõ)", hãy nói gần hơn hoặc kiểm tra micro.

## Ghi chú cuộc họp bằng AI
- **Mac chip M**: mặc định dùng AI chạy trên máy (Qwen3-8B qua MLX, tải 4,6 GB khi cài, cần RAM 16 GB). Mất khoảng 40 giây đến vài phút tùy độ dài buổi họp. Không muốn tải: cài bằng `SKIP_AI=1 ./install.sh`.
- **Dùng Claude** (mọi máy, tốn phí theo lượt, khoảng vài nghìn đồng mỗi giờ ghi, viết hay hơn): chép `.env.example` thành `.env`, điền `ANTHROPIC_API_KEY=` khóa của bạn, khởi động lại. Có khóa thì app ưu tiên Claude.
- Không có cả hai: app tóm tắt đơn giản (chọn câu theo từ khóa). Có thể bấm **Sao chép để hỏi Claude** rồi dán vào Claude.

## Cách hoạt động
- Chép lời: [Whisper large-v3-turbo](https://huggingface.co/deepdml/faster-whisper-large-v3-turbo-ct2) qua [faster-whisper](https://github.com/SYSTRAN/faster-whisper); trên Mac chip M dùng [mlx-whisper](https://github.com/ml-explore/mlx-examples) cho phần chép trực tiếp.
- Ghi chú: [mlx-lm](https://github.com/ml-explore/mlx-lm) với Qwen3-8B, hoặc Claude API.
- Tách người nói: [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (pyannote segmentation 3.0 + 3D-Speaker).
- Máy chủ Python thuần (`server.py`), Whisper chạy ở tiến trình riêng (`worker.py`) có hẹn giờ, bị kẹt thì tự khởi động lại.

## Tùy chỉnh (biến môi trường)
| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `PORT`, `HTTPS_PORT` | 8765, 8766 | Cổng web |
| `WHISPER_DEVICE` | tự chọn (`mps`, `cuda`, `cpu`) | Nơi chạy bản hoàn thiện |
| `USE_MLX` | 1 | 0 để tắt MLX trên Mac |
| `LIVE_MODEL`, `FINAL_MODEL` | large-v3-turbo | Mô hình Whisper |
| `CLAUDE_MODEL` | claude-sonnet-5-5 | Mô hình Claude viết ghi chú |
| `NOTES_MODEL` | mlx-community/Qwen3-8B-4bit | AI trên máy viết ghi chú |
| `USE_LOCAL_AI` | 1 | 0 để tắt AI trên máy |

## Giấy phép
MIT. Các mô hình đi kèm theo giấy phép riêng của từng tác giả.
