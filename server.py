#!/usr/bin/env python3
"""Ghi âm & chép lời trực tiếp — máy chủ chạy trên máy Mac.

- Phục vụ giao diện web trong thư mục ./web
- /api/chunk      : nhận một đoạn âm thanh ngắn, chép lời bằng Whisper large-v3-turbo (CPU)
- /api/final      : chép lại toàn bộ (chip đồ họa, dò kỹ) + tách người nói -> các lượt hội thoại
- /api/summarize  : tóm tắt bằng Claude nếu có ANTHROPIC_API_KEY trong file .env
- /api/save       : lưu buổi ghi (âm thanh + lời + ghi chú) vào ./sessions

Chạy:  ./start.sh   (HTTP cổng 8765 cho máy Mac, HTTPS cổng 8766 cho điện thoại)
"""
import json
import platform
import socket
import os
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request

import diarize

online = diarize.OnlineSpeakers()
from datetime import datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
WEB = ROOT / "web"
SESSIONS = ROOT / "sessions"
SESSIONS.mkdir(exist_ok=True)

TURBO = "deepdml/faster-whisper-large-v3-turbo-ct2"  # Whisper large-v3-turbo: đúng tiếng Việt hơn hẳn, có dấu câu
LIVE_MODEL = os.environ.get("LIVE_MODEL", TURBO)  # chép trực tiếp: chạy CPU cho ổn định
IS_APPLE_SILICON = sys.platform == "darwin" and platform.machine() == "arm64"


def _default_device():
    if IS_APPLE_SILICON:
        return "mps"  # chip đồ họa của Mac
    try:
        import ctranslate2
        if ctranslate2.get_cuda_device_count() > 0:
            return "cuda"  # card NVIDIA
    except Exception:  # noqa: BLE001
        pass
    return "cpu"


def _has_mlx():
    if not IS_APPLE_SILICON:
        return False
    try:
        import importlib.util
        return importlib.util.find_spec("mlx_whisper") is not None
    except Exception:  # noqa: BLE001
        return False


DEVICE = os.environ.get("WHISPER_DEVICE", _default_device())
USE_MLX = os.environ.get("USE_MLX", "1") == "1" and _has_mlx()
PORT = int(os.environ.get("PORT", "8765"))
HTTPS_PORT = int(os.environ.get("HTTPS_PORT", "8766"))
FINAL_MODEL = os.environ.get("FINAL_MODEL", TURBO)  # chép lại cuối buổi: chip đồ họa, dò kỹ hơn


def load_env():
    env_file = ROOT / ".env"
    if env_file.exists():
        for line in env_file.read_text().splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


load_env()
API_KEY = os.environ.get("ANTHROPIC_API_KEY", "")
CLAUDE_MODEL = os.environ.get("CLAUDE_MODEL", "claude-sonnet-5-5")

# ---------------- Whisper ----------------
class Worker:
    """Một tiến trình Whisper riêng; bị treo quá thời hạn thì tắt và mở lại."""

    def __init__(self, device):
        self.device, self.proc, self.lock = device, None, threading.Lock()

    def _ensure(self):
        if self.proc is None or self.proc.poll() is not None:
            self.proc = subprocess.Popen(
                [sys.executable, str(ROOT / "worker.py"), self.device],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1,
            )

    def kill(self):
        if self.proc:
            self.proc.kill()
            self.proc = None

    def call(self, req, timeout):
        with self.lock:
            self._ensure()
            self.proc.stdin.write(json.dumps(req) + "\n")
            result = {}
            t = threading.Thread(target=lambda: result.update(line=self.proc.stdout.readline()), daemon=True)
            t.start()
            t.join(timeout)
            if t.is_alive() or not result.get("line"):
                print(f"[whisper] {self.device} quá {timeout:.0f}s không trả lời, khởi động lại", flush=True)
                self.kill()
                return None
            return json.loads(result["line"])


gpu = Worker(DEVICE)
mlx = Worker("mlx")  # chép trực tiếp: Whisper turbo qua MLX trên chip Mac, nhanh gấp ~5 lần CPU
cpu = Worker("cpu") if DEVICE != "cpu" else gpu
gpu_state = {"fails": 0}
mlx_state = {"fails": 0 if USE_MLX else 99}


def get_model(name):
    if USE_MLX:
        mlx.call({"model": name, "warmup": True}, 300)
    cpu.call({"model": name, "warmup": True}, 120)


def to_wav(data: bytes) -> str:
    src = tempfile.NamedTemporaryFile(delete=False, suffix=".bin")
    src.write(data)
    src.close()
    dst = src.name + ".wav"
    subprocess.run(
        # highpass bỏ tiếng ù; loudnorm nâng giọng nhỏ lên mức chuẩn (không khuếch đại tiếng ồn như dynaudnorm)
        ["ffmpeg", "-loglevel", "error", "-y", "-i", src.name, "-ac", "1", "-ar", "16000",
         "-af", "highpass=f=80,loudnorm=I=-20:TP=-2", dst],
        check=True,
    )
    os.unlink(src.name)
    return dst


def transcribe(data: bytes, model_name: str, prompt: str = "", lane: str = "live", beam: int = 1, lang: str = "vi", wav: str = None):
    (ROOT / ".debug").mkdir(exist_ok=True)
    (ROOT / ".debug" / f"{lane}-last.bin").write_bytes(data)
    own = wav is None
    wav = wav or to_wav(data)
    try:
        secs = max(1.0, (os.path.getsize(wav) - 44) / 32000)
        t0 = time.time()
        req = {"wav": wav, "model": model_name, "beam": beam, "prompt": prompt[-200:], "lang": lang}
        res = None
        # chép trực tiếp luôn chạy CPU (chip đồ họa thỉnh thoảng bị kẹt); bản chép lại cuối buổi thử chip đồ họa trước
        if lane == "final" and (gpu_state["fails"] < 2 or gpu is cpu):
            # bình thường chip đồ họa chép xong trong ~2 giây; quá hạn nghĩa là bị kẹt
            res = gpu.call(req, (12 + secs * 0.5) if lane == "live" else (60 + secs))
            if res is None:
                gpu_state["fails"] += 1
                if gpu_state["fails"] >= 2:
                    print("[whisper] chip đồ họa kẹt nhiều lần, từ giờ chạy bằng CPU", flush=True)
        if lane == "live" and mlx_state["fails"] < 3:
            res = mlx.call(req, 30 + secs)
            if res is None or "error" in res:
                mlx_state["fails"] += 1
                print(f"[mlx] lỗi lần {mlx_state['fails']}: {res}", flush=True)
        if res is None or "error" in res:
            # dự phòng: chạy trên CPU (đoạn ngắn dùng mô hình nhỏ cho nhanh)
            res = cpu.call(req, 60 + secs * 3)
        if res is None or "error" in res:
            raise RuntimeError((res or {}).get("error", "Whisper không trả lời"))
        print(f"[{lane}] {time.time()-t0:.1f}s xử lý | {res['dur']:.1f}s âm thanh, tiếng nói {res['speech']:.1f}s -> {len(res['segments'])} câu", flush=True)
        transcribe.last_speech = res["speech"]
        return res["segments"]
    finally:
        if own:
            os.unlink(wav)


def final_pass(data: bytes, lang: str, speakers: int):
    """Chép lại toàn bộ + tách người nói (chạy song song), rồi ghép thành các lượt hội thoại."""
    wav = to_wav(data)
    try:
        turns, err = [], {}
        if speakers != 1 and diarize.available():
            def run_diar():
                try:
                    t = time.time()
                    turns.extend(diarize.diarize(wav, speakers if speakers < 5 else 0))
                    print(f"[diar] {len(set(x[2] for x in turns))} người, {time.time()-t:.1f}s", flush=True)
                except Exception as e:  # noqa: BLE001
                    err["diar"] = str(e)
                    print("[diar] lỗi", e, flush=True)
            th = threading.Thread(target=run_diar)
            th.start()
        else:
            th = None
        segs = transcribe(data, FINAL_MODEL, "", "final", beam=5, lang=lang, wav=wav)
        if th:
            th.join()
        if turns:
            return diarize.assign(segs, turns)
        return diarize.assign(segs, [(0, 1e9, 0)])
    finally:
        os.unlink(wav)


# ---------------- Claude summary ----------------
SUMMARY_PROMPT = """Bạn là thư ký cuộc họp chuyên nghiệp. Dưới đây là bản chép lời tự động của một cuộc họp, mỗi đoạn có tên người nói (do máy nhận dạng, có thể sai chính tả hoặc nhầm người).
Hãy viết GHI CHÚ CUỘC HỌP bằng tiếng Việt chuẩn mực, dạng Markdown, đúng các mục sau:

## Tóm tắt điều hành
3 đến 5 câu: cuộc họp bàn gì, kết quả chính.

## Nội dung chính
Chia theo từng chủ đề. Mỗi chủ đề một dòng in đậm, dưới đó là các gạch đầu dòng ý chính, ghi rõ ai nêu nếu biết (ví dụ: "Người 2 đề xuất...").

## Quyết định đã thống nhất
Gạch đầu dòng. Nếu không có, ghi "Chưa có quyết định rõ ràng."

## Việc cần làm
Bảng Markdown 4 cột: | Việc cần làm | Người phụ trách | Hạn | Ghi chú |. Không rõ thì ghi "Chưa rõ".

## Vấn đề và rủi ro cần lưu ý

## Câu hỏi còn mở

## Bước tiếp theo

Quy tắc: chỉ dựa vào nội dung trong bản chép, không bịa thêm số liệu, tên hay ngày tháng; sửa lỗi chính tả do máy nghe nhầm khi chắc chắn; câu ngắn gọn, văn phong công việc; mục nào không có nội dung thì ghi "Không có". Không viết lời mở đầu hay kết thúc ngoài các mục trên.

Bản chép lời:
\"\"\"
{text}
\"\"\""""

PART_PROMPT = """Đây là phần {i}/{n} của bản chép lời một cuộc họp dài. Hãy ghi lại ngắn gọn bằng tiếng Việt, dạng gạch đầu dòng: các chủ đề đã bàn, ý chính (ghi ai nói), quyết định, việc cần làm (ai, việc gì, hạn), vấn đề và câu hỏi còn mở. Chỉ dựa vào nội dung bên dưới.

\"\"\"
{text}
\"\"\""""

LLM_REPO = os.environ.get("NOTES_MODEL", "mlx-community/Qwen3-8B-4bit")


def _llm_ready():
    if not IS_APPLE_SILICON or os.environ.get("USE_LOCAL_AI", "1") != "1":
        return False
    try:
        import importlib.util
        if importlib.util.find_spec("mlx_lm") is None:
            return False
        from huggingface_hub import snapshot_download
        snapshot_download(LLM_REPO, local_files_only=True)
        return True
    except Exception:  # noqa: BLE001
        return False


LOCAL_AI = _llm_ready()


class LLMWorker(Worker):
    def _ensure(self):
        if self.proc is None or self.proc.poll() is not None:
            self.proc = subprocess.Popen([sys.executable, str(ROOT / "notes_llm.py"), LLM_REPO],
                                         stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)


llm = LLMWorker("llm")


def summarize_local(text: str) -> str:
    try:
        res = llm.call({"prompt": SUMMARY_PROMPT, "part_prompt": PART_PROMPT, "text": text}, 900)
    finally:
        llm.kill()  # trả lại ~5 GB bộ nhớ cho phần chép lời; lần sau nạp lại chỉ mất vài giây
    if not res or "error" in res:
        raise RuntimeError((res or {}).get("error", "AI trên máy không trả lời"))
    return res["markdown"]


def summarize_with_claude(text: str) -> str:
    body = json.dumps(
        {
            "model": CLAUDE_MODEL,
            "max_tokens": 3000,
            "messages": [{"role": "user", "content": SUMMARY_PROMPT.format(text=text[:150000])}],
        }
    ).encode()
    req = urllib.request.Request(
        "https://api.anthropic.com/v1/messages",
        data=body,
        headers={
            "content-type": "application/json",
            "x-api-key": API_KEY,
            "anthropic-version": "2023-06-01",
        },
    )
    with urllib.request.urlopen(req, timeout=120) as r:
        res = json.loads(r.read())
    return "".join(b.get("text", "") for b in res.get("content", []))


# ---------------- HTTP ----------------
class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(WEB), **kw)

    def log_message(self, fmt, *args):
        if args and "/api/" in str(args[0]):
            sys.stderr.write("[web] " + (fmt % args) + "\n")

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _json(self, obj, code=200):
        data = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _body(self):
        n = int(self.headers.get("Content-Length", 0))
        return self.rfile.read(n) if n else b""

    def do_GET(self):
        if self.path == "/api/status":
            return self._json(
                {"whisper": True, "live_model": LIVE_MODEL, "final_model": FINAL_MODEL, "claude": bool(API_KEY), "ai": bool(API_KEY) or LOCAL_AI, "ai_by": "Claude" if API_KEY else ("AI trên máy" if LOCAL_AI else ""), "diarize": diarize.available(), "fast": USE_MLX or DEVICE == "cuda"}
            )
        return super().do_GET()

    def do_POST(self):
        try:
            path = self.path.split("?")[0]
            if path == "/api/chunk":
                prompt = urllib.request.unquote(self.headers.get("X-Prompt", ""))
                lang = self.headers.get("X-Lang", "vi")
                data = self._body()
                wav = to_wav(data)
                try:
                    segs = transcribe(data, LIVE_MODEL, prompt, "live", beam=1, lang=lang, wav=wav)
                    heard = getattr(transcribe, "last_speech", 0)
                    spk = None
                    if segs and diarize.available():
                        try:
                            spk = online.assign(self.headers.get("X-Session", "x"), wav, heard,
                                                int(self.headers.get("X-Speakers", "0") or 0))
                        except Exception as e:  # noqa: BLE001
                            print("[người nói] lỗi", e, flush=True)
                finally:
                    os.unlink(wav)
                return self._json({"text": " ".join(s["text"] for s in segs), "heard": heard, "speaker": spk,
                                   "lead": segs[0]["start"] if segs else 0})
            if path == "/api/final":
                lang = self.headers.get("X-Lang", "vi")
                speakers = int(self.headers.get("X-Speakers", "0") or 0)
                turns = final_pass(self._body(), lang, speakers)
                return self._json({"turns": turns})
            if path == "/api/summarize":
                text = json.loads(self._body()).get("text", "")
                if API_KEY:
                    return self._json({"markdown": summarize_with_claude(text), "by": "Claude"})
                if LOCAL_AI:
                    return self._json({"markdown": summarize_local(text), "by": "AI trên máy"})
                return self._json({"error": "no_ai"}, 400)
            if path == "/api/save":
                return self._save()
            return self._json({"error": "not_found"}, 404)
        except Exception as e:  # noqa: BLE001
            print("[lỗi]", repr(e), flush=True)
            return self._json({"error": str(e)}, 500)

    def _save(self):
        # thân yêu cầu = [JSON thông tin][âm thanh], độ dài JSON ghi ở header X-Meta-Length
        body = self._body()
        n = int(self.headers.get("X-Meta-Length", 0))
        meta = json.loads(body[:n].decode("utf-8"))
        stamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
        title = "".join(c for c in meta.get("title", "") if c.isalnum() or c in " -_").strip()[:60]
        d = SESSIONS / (stamp + (f"_{title}" if title else ""))
        d.mkdir(parents=True, exist_ok=True)
        audio = body[n:]
        if audio:
            ext = "m4a" if "mp4" in meta.get("mime", "") else "webm"
            (d / f"ghi-am.{ext}").write_bytes(audio)
        (d / "hoi-thoai.txt").write_text(meta.get("transcript", ""), encoding="utf-8")
        (d / "ghi-chu.md").write_text(meta.get("notes", ""), encoding="utf-8")
        if meta.get("turns"):
            (d / "hoi-thoai.json").write_text(json.dumps({"names": meta.get("names"), "turns": meta["turns"]}, ensure_ascii=False, indent=1), encoding="utf-8")
        return self._json({"folder": str(d)})


def make_cert():
    cert, key = ROOT / ".cert" / "cert.pem", ROOT / ".cert" / "key.pem"
    if not cert.exists():
        cert.parent.mkdir(exist_ok=True)
        try:
            subprocess.run(
                ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "825",
                 "-keyout", str(key), "-out", str(cert), "-subj", "/CN=ghi-am-realtime"],
                check=True, capture_output=True,
            )
        except (FileNotFoundError, subprocess.CalledProcessError):
            _make_cert_python(cert, key)  # Windows thường không có openssl
    return cert, key


def _make_cert_python(cert, key):
    import datetime as dt

    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID

    k = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "ghi-am-realtime")])
    now = dt.datetime.now(dt.timezone.utc)
    c = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(k.public_key())
         .serial_number(x509.random_serial_number()).not_valid_before(now)
         .not_valid_after(now + dt.timedelta(days=825)).sign(k, hashes.SHA256()))
    key.write_bytes(k.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.TraditionalOpenSSL,
                                    serialization.NoEncryption()))
    cert.write_bytes(c.public_bytes(serialization.Encoding.PEM))


def lan_ip():
    """Địa chỉ của máy trong mạng nội bộ (chạy được trên Mac, Windows, Linux)."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("10.255.255.255", 1))  # không gửi gói tin nào, chỉ để hệ điều hành chọn đường
            return s.getsockname()[0]
    except OSError:
        return "IP-cua-may"


def main():
    http = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    https = ThreadingHTTPServer(("0.0.0.0", HTTPS_PORT), Handler)
    cert, key = make_cert()
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(cert, key)
    https.socket = ctx.wrap_socket(https.socket, server_side=True)
    threading.Thread(target=https.serve_forever, daemon=True).start()
    # nạp sẵn mô hình nhanh để lần bấm đầu không phải chờ
    threading.Thread(target=get_model, args=(LIVE_MODEL,), daemon=True).start()
    ip = lan_ip()
    print("=" * 60)
    print(" Ghi âm & chép lời đang chạy")
    print(f"   Trên máy này : http://localhost:{PORT}")
    if os.path.exists("/.dockerenv"):  # trong Docker, IP in ra là của container, không dùng được từ điện thoại
        print(f"   Trên điện thoại (cùng Wi-Fi): https://<IP của máy chạy Docker>:{HTTPS_PORT}")
    else:
        print(f"   Trên điện thoại (cùng Wi-Fi): https://{ip}:{HTTPS_PORT}")
    print(f"   Chạy Whisper bằng: {'MLX (chip Mac)' if USE_MLX else DEVICE.upper()}")
    print(f"   Ghi chú cuộc họp: {'Claude' if API_KEY else ('AI trên máy (' + LLM_REPO + ')' if LOCAL_AI else 'tóm tắt đơn giản (chưa có AI)')}")
    print("   Dừng: bấm Ctrl+C")
    print("=" * 60, flush=True)
    try:
        http.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
