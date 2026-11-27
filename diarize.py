"""Tách người nói (ai nói đoạn nào) chạy hoàn toàn trên máy, dùng sherpa-onnx.

Mô hình trong ./models:
- sherpa-onnx-pyannote-segmentation-3-0/model.onnx : tìm chỗ đổi người nói
- 3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx : "dấu vân giọng" của từng người
"""
from pathlib import Path

import numpy as np
import sherpa_onnx
import soundfile as sf

MODELS = Path(__file__).resolve().parent / "models"
SEG = MODELS / "sherpa-onnx-pyannote-segmentation-3-0" / "model.onnx"
EMB = MODELS / "3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx"


def available() -> bool:
    return SEG.exists() and EMB.exists()


def diarize(wav_path: str, num_speakers: int = 0, threshold: float = 0.6):
    """Trả về danh sách (bắt đầu, kết thúc, số người) theo giây. num_speakers=0: tự đoán."""
    cfg = sherpa_onnx.OfflineSpeakerDiarizationConfig(
        segmentation=sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
            pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(model=str(SEG)),
            num_threads=4,
        ),
        embedding=sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=str(EMB), num_threads=4),
        clustering=sherpa_onnx.FastClusteringConfig(
            num_clusters=num_speakers if num_speakers > 0 else -1, threshold=threshold
        ),
        min_duration_on=0.3,
        min_duration_off=0.5,
    )
    sd = sherpa_onnx.OfflineSpeakerDiarization(cfg)
    audio, sr = sf.read(wav_path, dtype="float32", always_2d=True)
    audio = audio[:, 0]
    if sr != sd.sample_rate:
        raise ValueError(f"cần âm thanh {sd.sample_rate} Hz")
    res = sd.process(np.ascontiguousarray(audio)).sort_by_start_time()
    return [(r.start, r.end, r.speaker) for r in res]


def assign(segments, turns):
    """Gán người nói cho từng câu Whisper theo phần thời gian trùng nhiều nhất,
    rồi gộp các câu liền nhau của cùng một người thành một lượt nói."""
    out = []
    for s in segments:
        best, best_ov = None, 0.0
        for a, b, spk in turns:
            ov = min(s["end"], b) - max(s["start"], a)
            if ov > best_ov:
                best, best_ov = spk, ov
        if best is None and turns:  # không trùng: lấy lượt gần nhất
            mid = (s["start"] + s["end"]) / 2
            best = min(turns, key=lambda t: min(abs(t[0] - mid), abs(t[1] - mid)))[2]
        out.append({**s, "speaker": best if best is not None else 0})
    # đánh số lại theo thứ tự xuất hiện: Người 1, Người 2...
    order = {}
    for s in out:
        order.setdefault(s["speaker"], len(order))
    turns_out = []
    for s in out:
        spk = order[s["speaker"]]
        if turns_out and turns_out[-1]["speaker"] == spk and s["start"] - turns_out[-1]["end"] < 2.5:
            turns_out[-1]["text"] += " " + s["text"]
            turns_out[-1]["end"] = s["end"]
        else:
            turns_out.append({"speaker": spk, "start": s["start"], "end": s["end"], "text": s["text"]})
    return turns_out
