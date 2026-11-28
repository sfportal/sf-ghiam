"""Viết ghi chú cuộc họp bằng mô hình ngôn ngữ chạy ngay trên máy Mac (MLX, Qwen3-8B), không cần Internet.
Chạy như một tiến trình riêng: nhận JSON từng dòng qua stdin, trả JSON qua stdout."""
import json
import re
import sys
import time

LLM_REPO = sys.argv[1] if len(sys.argv) > 1 else "mlx-community/Qwen3-8B-4bit"
PART_CHARS = 40000  # buổi họp rất dài: chia phần, tóm từng phần rồi gộp

model = tok = None


def load():
    global model, tok
    if model is None:
        from mlx_lm import load as _load
        t = time.time()
        model, tok = _load(LLM_REPO)
        print(f"[ghi chú AI] nạp {LLM_REPO} {time.time()-t:.1f}s", file=sys.stderr, flush=True)


def ask(prompt, max_tokens=2500):
    from mlx_lm import generate
    from mlx_lm.sample_utils import make_sampler
    msgs = [{"role": "user", "content": prompt}]
    try:
        p = tok.apply_chat_template(msgs, add_generation_prompt=True, enable_thinking=False, tokenize=False)
    except TypeError:
        p = tok.apply_chat_template(msgs, add_generation_prompt=True, tokenize=False)
    out = generate(model, tok, prompt=p, max_tokens=max_tokens, sampler=make_sampler(temp=0.3, top_p=0.9))
    return re.sub(r"<think>.*?</think>", "", out, flags=re.S).strip()


def notes(prompt_tpl, part_tpl, text):
    load()
    if len(text) <= PART_CHARS:
        return ask(prompt_tpl.format(text=text))
    parts = [text[i:i + PART_CHARS] for i in range(0, len(text), PART_CHARS)]
    digests = [ask(part_tpl.format(i=k + 1, n=len(parts), text=p), 1200) for k, p in enumerate(parts)]
    return ask(prompt_tpl.format(text="\n\n".join(f"[Phần {k+1}]\n{d}" for k, d in enumerate(digests))))


for line in sys.stdin:
    req = json.loads(line)
    try:
        if req.get("warmup"):
            load()
            print(json.dumps({"ok": True}), flush=True)
            continue
        t = time.time()
        md = notes(req["prompt"], req["part_prompt"], req["text"])
        print(f"[ghi chú AI] {len(req['text'])} ký tự -> {len(md)} ký tự, {time.time()-t:.0f}s", file=sys.stderr, flush=True)
        print(json.dumps({"markdown": md}), flush=True)
    except Exception as e:  # noqa: BLE001
        print(json.dumps({"error": str(e)}), flush=True)
