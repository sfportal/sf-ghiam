"""Tải các mô hình cần thiết (chạy một lần, khoảng 1,7 GB; trên Mac chip M thêm 1,6 GB bản MLX và 4,6 GB AI viết ghi chú)."""
import os
import platform
import sys
import tarfile
import urllib.request
from pathlib import Path

os.environ.setdefault("HF_HUB_DISABLE_XET", "1")  # cách tải mới của Hugging Face đôi khi bị kẹt
from huggingface_hub import snapshot_download  # noqa: E402

ROOT = Path(__file__).resolve().parent
MODELS = ROOT / "models"
MODELS.mkdir(exist_ok=True)
SHERPA = "https://github.com/k2-fsa/sherpa-onnx/releases/download"


def fetch(url, dst):
    if dst.exists():
        return
    print("  tải", url.rsplit("/", 1)[-1], flush=True)
    tmp = dst.with_suffix(dst.suffix + ".part")
    urllib.request.urlretrieve(url, tmp)
    tmp.rename(dst)


print("1/3 Whisper large-v3-turbo (chép lời)…", flush=True)
snapshot_download("deepdml/faster-whisper-large-v3-turbo-ct2")

if sys.platform == "darwin" and platform.machine() == "arm64":
    print("2/3 Whisper turbo bản MLX cho chip Mac (chữ hiện nhanh hơn)…", flush=True)
    snapshot_download("mlx-community/whisper-large-v3-turbo")
else:
    print("2/3 Bỏ qua bản MLX (chỉ dành cho Mac chip M)", flush=True)

print("3/3 Mô hình tách người nói…", flush=True)
seg_dir = MODELS / "sherpa-onnx-pyannote-segmentation-3-0"
if not (seg_dir / "model.onnx").exists():
    tar = MODELS / "seg.tar.bz2"
    fetch(f"{SHERPA}/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2", tar)
    with tarfile.open(tar) as t:
        t.extractall(MODELS)
    tar.unlink()
fetch(f"{SHERPA}/speaker-recongition-models/3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx",
      MODELS / "3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx")
if sys.platform == "darwin" and platform.machine() == "arm64" and os.environ.get("SKIP_AI") != "1":
    print("4/4 AI viết ghi chú cuộc họp chạy trên máy (Qwen3-8B, khoảng 4,6 GB; bỏ qua: SKIP_AI=1)…", flush=True)
    snapshot_download("mlx-community/Qwen3-8B-4bit")
print("Xong. Chạy app: ./start.sh (Mac/Linux) hoặc start.bat (Windows)")
