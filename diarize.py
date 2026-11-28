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


class OnlineSpeakers:
    """Nhận diện người nói ngay trong lúc ghi: mỗi đoạn âm thanh lấy "dấu vân giọng",
    so với những người đã gặp trong buổi; giống thì gán cùng người, khác thì thêm người mới."""

    def __init__(self, threshold=0.5):
        self.threshold = threshold
        self.ex = None
        self.sessions = {}  # mã buổi -> {"cent": [vector], "n": [số đoạn], "last": người gần nhất, "t": giờ dùng}
        self.lock = __import__("threading").Lock()

    def _embed(self, audio, sr):
        if self.ex is None:
            self.ex = sherpa_onnx.SpeakerEmbeddingExtractor(
                sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=str(EMB), num_threads=2))
        st = self.ex.create_stream()
        st.accept_waveform(sr, audio)
        st.input_finished()
        e = np.array(self.ex.compute(st), dtype=np.float32)
        return e / (np.linalg.norm(e) + 1e-9)

    def assign(self, session, wav_path, speech_secs, max_speakers=0):
        import time as _t
        with self.lock:
            now = _t.time()
            for k in [k for k, v in self.sessions.items() if now - v["t"] > 6 * 3600]:
                del self.sessions[k]  # dọn buổi cũ
            ss = self.sessions.setdefault(session, {"cent": [], "n": [], "last": 0, "t": now})
            ss["t"] = now
            if max_speakers == 1:
                return 0
            if speech_secs < 1.5 and ss["cent"]:
                return ss["last"]  # đoạn quá ngắn, dấu vân giọng không đáng tin: coi như người vừa nói
            audio, sr = sf.read(wav_path, dtype="float32", always_2d=True)
            e = self._embed(np.ascontiguousarray(audio[:, 0]), sr)
            if ss["cent"]:
                sims = [float(c @ e) for c in ss["cent"]]
                best = int(np.argmax(sims))
                full = 0 < max_speakers < 5 and len(ss["cent"]) >= max_speakers
                if sims[best] >= self.threshold or full:
                    n = ss["n"][best]
                    c = ss["cent"][best] * n + e
                    ss["cent"][best] = c / (np.linalg.norm(c) + 1e-9)
                    ss["n"][best] = n + 1
                    ss["last"] = best
                    return best
            ss["cent"].append(e)
            ss["n"].append(1)
            ss["last"] = len(ss["cent"]) - 1
            return ss["last"]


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
            t = turns_out[-1]
            para = t["text"].rsplit("\n\n", 1)[-1]
            # xuống đoạn khi người nói ngừng lâu hoặc đoạn đã dài, cho dễ đọc
            sep = "\n\n" if (s["start"] - t["end"] > 1.2 or len(para) > 350) else " "
            t["text"] += sep + s["text"]
            t["end"] = s["end"]
        else:
            turns_out.append({"speaker": spk, "start": s["start"], "end": s["end"], "text": s["text"]})
    return turns_out
