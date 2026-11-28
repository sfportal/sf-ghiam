"""Tiến trình phụ chạy Whisper. Nhận yêu cầu JSON từng dòng qua stdin, trả JSON qua stdout.
Tách riêng để máy chủ có thể dừng và khởi động lại nếu Whisper bị treo."""
import json
import sys
import time

from faster_whisper import WhisperModel

device = sys.argv[1]
models = {}
MLX_REPO = "mlx-community/whisper-large-v3-turbo"


def transcribe_mlx(req):
    """Chạy Whisper turbo bằng MLX (chip Mac): ~0,8 giây cho đoạn 7 giây, không bị treo như ctranslate2 trên MPS."""
    import mlx_whisper
    from faster_whisper.audio import decode_audio
    from faster_whisper.vad import VadOptions, get_speech_timestamps

    audio = decode_audio(req["wav"])
    dur = len(audio) / 16000
    ts = get_speech_timestamps(audio, VadOptions(threshold=0.35, min_silence_duration_ms=400))
    speech = sum(t["end"] - t["start"] for t in ts) / 16000
    if speech < 0.3:  # im lặng: không gọi Whisper để khỏi "bịa" chữ
        return {"segments": [], "dur": dur, "speech": speech}
    lang = None if req.get("lang") in (None, "", "auto") else req["lang"]
    r = mlx_whisper.transcribe(audio, path_or_hf_repo=MLX_REPO, language=lang, condition_on_previous_text=False,
                               initial_prompt=req.get("prompt") or None, verbose=None)
    out = [{"start": round(x["start"], 2), "end": round(x["end"], 2), "text": x["text"].strip()}
           for x in r["segments"]
           if x["text"].strip() and x.get("no_speech_prob", 0) <= 0.75
           and x.get("compression_ratio", 1) < 2.4 and not junk(x["text"])]
    return {"segments": out, "dur": dur, "speech": speech}


def model(name):
    if name not in models:
        t = time.time()
        models[name] = WhisperModel(name, device=device, compute_type="float16" if device in ("mps", "cuda") else "int8", cpu_threads=8)
        print(f"[whisper] nạp {name} ({device}) {time.time()-t:.1f}s", file=sys.stderr, flush=True)
    return models[name]


# những câu Whisper hay "bịa" ra khi im lặng hoặc hết tiếng (học từ phụ đề YouTube)
JUNK = ("subscribe", "đăng ký kênh", "đăng kí kênh", "ghiền mì gõ", "cảm ơn các bạn đã theo dõi",
        "hẹn gặp lại các bạn", "like và share", "bấm chuông", "la la school", "thanks for watching",
        "字幕", "请不吝点赞", "amara.org", "video mới nhất", "video tiếp theo", "theo dõi kênh",
        "nhấn nút đăng ký", "ủng hộ kênh", "kênh của chúng mình")


def junk(text):
    t = text.lower()
    return any(j in t for j in JUNK)


for line in sys.stdin:
    req = json.loads(line)
    try:
        if device == "mlx":
            if req.get("warmup"):
                import numpy as np
                import mlx_whisper
                mlx_whisper.transcribe(np.zeros(16000, dtype=np.float32), path_or_hf_repo=MLX_REPO, language="vi", verbose=None)
                print(json.dumps({"ok": True}), flush=True)
            else:
                print(json.dumps(transcribe_mlx(req)), flush=True)
            continue
        m = model(req["model"])
        if req.get("warmup"):
            print(json.dumps({"ok": True}), flush=True)
            continue
        segs, info = m.transcribe(
            req["wav"], language=(None if req.get("lang") in (None, "", "auto") else req["lang"]), beam_size=req.get("beam", 1), vad_filter=True,
            vad_parameters={"min_silence_duration_ms": 400, "threshold": 0.35},
            # trên chip đồ họa (mps), initial_prompt làm Whisper treo ở lần gọi sau, nên chỉ dùng trên CPU
            initial_prompt=(req.get("prompt") or None) if device != "mps" else None,
            condition_on_previous_text=False,
        )
        out = [{"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip()}
               for s in segs if s.text.strip() and s.no_speech_prob <= 0.75 and s.compression_ratio < 2.4 and not junk(s.text)]
        print(json.dumps({"segments": out, "dur": info.duration, "speech": info.duration_after_vad}), flush=True)
    except Exception as e:  # noqa: BLE001
        print(json.dumps({"error": str(e)}), flush=True)
