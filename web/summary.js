// Tóm tắt đơn giản ngay trong trình duyệt, không dùng AI (dùng khi chưa có khóa Claude).
(function () {
  const STOP = new Set((
    "và là của có cho các những một được không này đó thì mà ở với đã đang sẽ cũng như để khi " +
    "nếu vì nên trong ra vào lên xuống thế nào gì ai đâu bao rất lắm quá hơn nhất nhiều ít " +
    "anh chị em ông bà tôi mình bạn chúng ta họ nó ạ à ừ ờ vâng dạ ừm thôi rồi nhé nha nhỉ " +
    "đây kia vậy thế cái con chiếc việc người làm nói biết thấy muốn là phải lại còn đi từ " +
    "theo về bị do bởi tại hay hoặc nhưng tuy vẫn chỉ mới đều cả mọi mỗi từng ấy này kìa " +
    "the a an of to is and"
  ).split(/\s+/));

  const ACTION = /(cần|phải|sẽ|nhớ|giao cho|phụ trách|chịu trách nhiệm|hạn|deadline|trước ngày|trước thứ|tuần sau|ngày mai|gửi|liên hệ|chuẩn bị|hoàn thành|làm xong|triển khai|kiểm tra lại)/i;
  const DECISION = /(chốt|quyết định|thống nhất|đồng ý|duyệt|phê duyệt|không làm|dừng|chọn phương án)/i;
  const QUESTION = /(\?|có nên|liệu|chưa rõ|bao giờ|tại sao|như thế nào|thế nào|ai sẽ)/i;

  function sentences(text) {
    return text
      .replace(/\s+/g, " ")
      .split(/(?<=[.!?…])\s+|\n+/)
      .flatMap((s) => (s.length > 260 ? s.match(/.{1,220}(\s|$)/g) : [s]))
      .map((s) => s.trim())
      .filter((s) => s.split(" ").length >= 4);
  }

  function words(s) {
    return s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter((w) => w && !STOP.has(w));
  }

  function summarize(text) {
    const sents = sentences(text);
    if (!sents.length) return "_Chưa có đủ nội dung để tóm tắt._";
    const tf = new Map();
    const bi = new Map();
    sents.forEach((s) => {
      const w = words(s);
      w.forEach((x) => tf.set(x, (tf.get(x) || 0) + 1));
      for (let i = 0; i < w.length - 1; i++) {
        const k = w[i] + " " + w[i + 1];
        bi.set(k, (bi.get(k) || 0) + 1);
      }
    });
    const scored = sents.map((s, i) => {
      const w = words(s);
      const sc = w.reduce((a, x) => a + (tf.get(x) || 0), 0) / Math.sqrt(w.length + 1);
      return { s, i, sc };
    });
    const n = Math.min(6, Math.max(2, Math.round(sents.length / 6)));
    const top = [...scored].sort((a, b) => b.sc - a.sc).slice(0, n).sort((a, b) => a.i - b.i);
    const kw = [...bi.entries()].filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k]) => k);
    const inKw = (w) => kw.some((k) => k.split(" ").includes(w));
    const kw1 = kw.concat([...tf.entries()].filter(([w, c]) => c >= 2 && !inKw(w)).sort((a, b) => b[1] - a[1]).map(([k]) => k)).slice(0, 8);
    const acts = sents.filter((s) => ACTION.test(s)).slice(0, 10);
    const decs = sents.filter((s) => DECISION.test(s)).slice(0, 6);
    const qs = sents.filter((s) => QUESTION.test(s)).slice(0, 6);

    const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
    let md = "## Tóm tắt\n" + top.map((t) => "- " + cap(t.s)).join("\n");
    md += "\n\n## Chủ đề nhắc nhiều\n" + kw1.map((k) => "`" + k + "`").join(", ");
    if (decs.length) md += "\n\n## Có thể là quyết định\n" + decs.map((s) => "- " + cap(s)).join("\n");
    md += "\n\n## Việc cần làm (dò theo từ khóa)\n" + (acts.length ? acts.map((s) => "- [ ] " + cap(s)).join("\n") : "- Chưa thấy câu nào giống việc cần làm.");
    if (qs.length) md += "\n\n## Câu hỏi còn mở\n" + qs.map((s) => "- " + cap(s)).join("\n");
    md += "\n\n_Tóm tắt tự động đơn giản, chọn câu theo từ khóa, chưa dùng AI. Hãy đọc lại trước khi gửi._";
    return md;
  }

  window.simpleSummary = summarize;
})();
