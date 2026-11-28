(() => {
  const $ = (id) => document.getElementById(id);
  const E = {};
  ["status", "title", "wave", "recBtn", "timer", "recState", "lang", "spk", "src", "srcHint", "mic", "micHint",
    "engine", "engineHint", "queue", "progress", "progressText", "speakers", "live", "dialog", "notes", "sumBtn",
    "copyPrompt", "copyNotes", "sumHint", "player", "finalBtn", "copyText", "dlBtn", "dlMenu", "saveBtn", "saveMsg",
  ].forEach((id) => (E[id] = $(id)));

  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const MOBILE = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  // Bản web trên điện thoại: nhận dạng của trình duyệt chiếm micro, nếu ghi âm song song thì file âm thanh
  // gần như câm và chữ nhận dạng kém đi. Nên chỉ chép chữ, không ghi âm.
  const textOnly = () => document.body.classList.contains("web-only") && MOBILE;
  const MIME = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find(
    (m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || "";
  const SR_LANG = { vi: "vi-VN", en: "en-US", zh: "zh-CN", auto: "vi-VN" };
  const COLORS = ["--s0", "--s1", "--s2", "--s3", "--s4", "--s5"];

  let server = { whisper: false, claude: false, diarize: false };
  let st = null;          // buổi đang ghi / vừa ghi
  let doc = null;         // { turns:[{speaker,start,end,text}], names:[] }

  // ---------- tiện ích ----------
  function toast(msg, ms = 2800) {
    const t = $("toast");
    t.textContent = msg; t.classList.add("show");
    clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove("show"), ms);
  }
  const pad = (n) => String(n).padStart(2, "0");
  const fmt = (ms) => {
    const s = Math.floor(ms / 1000), h = Math.floor(s / 3600);
    return (h ? h + ":" : "") + pad(Math.floor((s % 3600) / 60)) + ":" + pad(s % 60);
  };
  const color = (i) => `var(${COLORS[i % COLORS.length]})`;
  const initials = (name) => name.trim().split(/\s+/).slice(-1)[0]?.slice(0, 2).toUpperCase() || "?";
  function download(name, blob) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); } catch {
      const ta = document.createElement("textarea"); ta.value = text; document.body.appendChild(ta);
      ta.select(); document.execCommand("copy"); ta.remove();
    }
    toast("Đã sao chép");
  }
  function baseName() {
    const d = new Date(st?.t0 || Date.now());
    const t = (E.title.value.trim() || "ghi-am").replace(/[^\p{L}\p{N} _-]/gu, "").replace(/\s+/g, "-");
    return `${t}_${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
  }
  function seg(el, key, onChange) {
    const saved = localStorage.getItem(key);
    if (saved) el.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === saved));
    el.addEventListener("click", (e) => {
      const b = e.target.closest("button"); if (!b) return;
      el.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
      localStorage.setItem(key, b.dataset.v);
      onChange && onChange(b.dataset.v);
    });
    return () => el.querySelector("button.on").dataset.v;
  }
  const getLang = seg(E.lang, "lang", (v) => {
    if (st?.recording) {
      toast("Từ câu tiếp theo sẽ nghe theo: " + E.lang.querySelector(".on").textContent);
      if (st.sr) { st.sr.lang = SR_LANG[v]; try { st.sr.stop(); } catch {} }
    }
  });
  const getSpk = seg(E.spk, "spk");

  // ---------- tab ----------
  document.querySelector(".tabs").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-tab]"); if (!b) return;
    document.querySelectorAll(".tabs button[data-tab]").forEach((x) => x.classList.toggle("on", x === b));
    $("tab-talk").hidden = b.dataset.tab !== "talk";
    $("tab-notes").hidden = b.dataset.tab !== "notes";
  });
  const showTab = (name) => document.querySelector(`.tabs button[data-tab="${name}"]`).click();

  // ---------- máy chủ ----------
  async function checkServer() {
    try {
      server = await (await fetch("/api/status")).json();
      E.status.textContent = "Máy tính sẵn sàng"; E.status.className = "pill ok";
    } catch {
      server = { whisper: false, claude: false, diarize: false };
      webOnly();
    }
    if (!SR) E.engine.querySelector('[value="browser"]').disabled = true;
    if (!server.whisper && SR) E.engine.value = "browser";
    hints();
  }
  // Bản chạy thẳng trên web (GitHub Pages): không có máy chủ, chép lời bằng nhận dạng giọng nói của trình duyệt.
  function webOnly() {
    document.body.classList.add("web-only");
    $("webNote").hidden = false;
    E.engine.value = "browser";
    E.src.value = "mic";
    E.live.dataset.empty = "Bấm nút đỏ, cho phép dùng micro rồi nói. Chữ sẽ hiện ngay ở đây. Bấm Dừng để có ghi chú tóm tắt.";
    if (SR) { E.status.textContent = "Bản dùng thử trên web"; E.status.className = "pill ok"; }
    else {
      E.status.textContent = "Trình duyệt chưa hỗ trợ"; E.status.className = "pill bad";
      $("webNote").innerHTML += "<br><b>Trình duyệt này không có nhận dạng giọng nói.</b> Hãy mở bằng Chrome (máy tính, Android) hoặc Safari (iPhone).";
      E.recBtn.disabled = true;
    }
  }
  function hints() {
    E.engineHint.textContent = E.engine.value === "whisper"
      ? "Giọng nói được chép ngay trên máy tính, không gửi ra ngoài. Chữ hiện sau mỗi câu."
      : "Chữ hiện ngay khi nói, nhưng giọng nói được gửi lên Google. Chạy ổn nhất trên Chrome.";
    const v = E.src.value;
    E.srcHint.textContent = v === "mic"
      ? "Tiếng phát ra tai nghe (video, họp online) không vào micro được. Muốn ghi tiếng đó, chọn mục có “tiếng phát trên máy”."
      : "Khi bấm ghi, Chrome hỏi chia sẻ gì: chọn tab đang phát (hoặc cả màn hình) và bật “Chia sẻ âm thanh”. Chỉ dùng được trên Chrome máy tính.";
    E.sumHint.textContent = server.ai
      ? `Ghi chú cuộc họp do ${server.ai_by} tự viết sau khi dừng ghi.`
      : "Tóm tắt đơn giản ngay trên máy (chưa dùng AI). Muốn hay hơn: bấm “Sao chép để hỏi Claude” rồi dán vào Claude.";
  }
  E.engine.addEventListener("change", hints);
  E.src.value = localStorage.getItem("src") || "mic";
  E.src.addEventListener("change", () => {
    localStorage.setItem("src", E.src.value);
    if (E.src.value !== "mic") E.engine.value = "whisper";
    hints();
  });

  // ---------- micro ----------
  async function listMics(track) {
    try {
      const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput");
      const cur = E.mic.value || localStorage.getItem("mic") || "";
      E.mic.innerHTML = '<option value="">Micro mặc định của máy</option>' + devs
        .filter((d) => d.deviceId && d.deviceId !== "default")
        .map((d) => `<option value="${d.deviceId}">${d.label || "Micro"}</option>`).join("");
      if ([...E.mic.options].some((o) => o.value === cur)) E.mic.value = cur;
      if (track) E.micHint.textContent = "Đang nghe từ: " + track.label;
    } catch {}
  }
  E.mic.addEventListener("change", () => localStorage.setItem("mic", E.mic.value));
  navigator.mediaDevices?.addEventListener?.("devicechange", () => listMics());
  listMics();

  // ---------- sóng âm ----------
  const ctx = E.wave.getContext("2d");
  const bars = new Array(64).fill(0);
  function drawWave(level) {
    const dpr = window.devicePixelRatio || 1, w = E.wave.clientWidth, h = E.wave.clientHeight;
    if (E.wave.width !== w * dpr) { E.wave.width = w * dpr; E.wave.height = h * dpr; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    bars.shift(); bars.push(level);
    const bw = w / bars.length, accent = getComputedStyle(document.documentElement).getPropertyValue("--accent");
    bars.forEach((v, i) => {
      const bh = Math.max(3, v * h * 0.95);
      ctx.fillStyle = accent; ctx.globalAlpha = 0.25 + 0.75 * (i / bars.length);
      ctx.beginPath(); ctx.roundRect(i * bw + bw * 0.25, (h - bh) / 2, bw * 0.5, bh, 3); ctx.fill();
    });
    ctx.globalAlpha = 1;
  }
  drawWave(0);

  // ---------- chữ trực tiếp ----------
  // ---------- chữ trực tiếp: chia theo người nói, xuống đoạn ----------
  function liveInit() {
    E.live.innerHTML = "";
    const tail = document.createElement("div");
    tail.className = "live-tail";
    E.live.append(tail);
    st.live = { turns: [], last: null, tail };
  }
  // trả về đoạn văn (<p>) đang viết của người nói này, tạo lượt / đoạn mới khi cần
  function livePara(speaker, newPara, at) {
    const L = st.live;
    const spk = speaker ?? (L.last ? L.last.speaker : 0);
    const now = at || Date.now();  // at = lúc đoạn âm thanh bắt đầu
    if (!L.last || L.last.speaker !== spk) {
      const el = document.createElement("div");
      el.className = "turn";
      el.innerHTML = `<span class="av" style="background:${color(spk)}">${spk + 1}</span>
        <div class="body"><div class="head"><b class="who-l" style="color:${color(spk)}">Người ${spk + 1}</b>
        <span class="time">${fmt(now - st.t0)}</span></div><div class="text"></div></div>`;
      E.live.insertBefore(el, L.tail);
      const turn = { speaker: spk, start: Math.max(0, (now - st.t0) / 1000), end: 0, text: "" };
      L.turns.push(turn);
      L.last = { speaker: spk, box: el.querySelector(".text"), p: null, turn };
    }
    const cur = L.last;
    if (!cur.p || newPara || cur.p.textContent.length > 300) {
      cur.p = document.createElement("p");
      cur.box.append(cur.p);
      if (cur.turn.text) cur.turn.text += "\n\n";
    }
    return cur;
  }
  function liveAdd(text, speaker, newPara, at) {
    const cur = livePara(speaker, newPara, at);
    const sep = cur.p.textContent ? " " : "";
    cur.p.append(sep + text);
    cur.turn.text += sep + text;
    cur.turn.end = (Date.now() - st.t0) / 1000;
    E.live.scrollTop = E.live.scrollHeight;
  }
  const liveText = () => (st?.live ? st.live.turns.map((t) => t.text).join("\n\n") : "");
  function unclearCount() {
    st.unclear = (st.unclear || 0) + 1;
    if (st.unclear === 3) toast("Máy nghe được tiếng nhưng không rõ lời. Hãy nói gần hơn, hoặc kiểm tra micro trong Cài đặt thêm.", 6000);
  }
  function showQueue() {
    E.queue.textContent = st && st.pending > 0 ? `Đang chép ${st.pending} đoạn…` : "";
    if (st?.live) st.live.tail.classList.toggle("busy", st.pending > 0);
  }

  function startChunkLoop() {
    // máy nhanh (MLX/NVIDIA) chép mỗi đoạn dưới 1 giây: cắt đoạn ngắn cho chữ hiện nhanh.
    // máy chỉ có CPU mất ~4 giây mỗi đoạn: cắt đoạn dài hơn để không bị dồn.
    const [MIN, MAX] = server.fast ? [3000, 10000] : [6000, 15000], SILENCE = 450;
    let rec, parts, startedAt, quietSince = 0;
    const begin = () => {
      parts = [];
      rec = new MediaRecorder(st.stream, MIME ? { mimeType: MIME } : undefined);
      rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
      rec.onstop = () => {
        const blob = new Blob(parts, { type: rec.mimeType || MIME });
        if (blob.size > 2000) sendChunk(blob, startedAt);
        if (st && st.recording) begin();
      };
      rec.start(); startedAt = Date.now();
    };
    begin();
    st.chunkTick = () => {
      if (!rec || rec.state !== "recording") return;
      const age = Date.now() - startedAt;
      if (st.levelNow < st.peak * 0.25) { if (!quietSince) quietSince = Date.now(); } else quietSince = 0;
      const quiet = quietSince && Date.now() - quietSince > SILENCE;
      if ((age > MIN && quiet) || age > MAX) { quietSince = 0; rec.stop(); }
    };
    st.stopChunks = () => rec && rec.state === "recording" && rec.stop();
  }

  function sendChunk(blob, at) {
    const lang = getLang();
    st.pending++; showQueue();
    st.chain = st.chain.then(async () => {
      try {
        const r = await fetch("/api/chunk", {
          method: "POST", body: blob, signal: AbortSignal.timeout(120000),
          headers: { "X-Lang": lang, "X-Session": String(st.t0), "X-Speakers": getSpk() },
        });
        const j = await r.json();
        if (j.text) { liveAdd(j.text, j.speaker, j.lead > 1.0, at + (j.lead || 0) * 1000); st.lastText += " " + j.text; autosave(); }
        else if (j.heard > 0.8) {
          const cur = livePara(null, false);
          const u = document.createElement("span"); u.className = "unclear"; u.textContent = " (có tiếng nhưng nghe không rõ)";
          cur.p.append(u); unclearCount();
        }
      } catch { liveAdd("[mất một đoạn do lỗi kết nối]", null, false); }
      st.pending--; showQueue();
    });
  }

  function startBrowserSR() {
    // Điện thoại (Chrome Android, Safari iPhone) chạy chế độ liên tục rất chập chờn: lặp chữ hoặc xóa chữ cũ.
    // Nên trên điện thoại nghe từng câu một rồi tự bật lại; câu nào xong là lưu ngay, không bao giờ xóa.
    const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    let lastFinal = Date.now(), done = 0, interimEl = null, interimText = "", lastCommitted = "";
    const showInterim = (text) => {
      interimText = text;
      if (!text) { if (interimEl) { interimEl.remove(); interimEl = null; } return; }
      if (!interimEl) {
        const pause = Date.now() - lastFinal > 1500;  // ngừng nói lâu: sang đoạn mới
        const cur = livePara(0, pause && st.live.turns.length > 0);
        interimEl = document.createElement("span"); interimEl.className = "interim";
        cur.p.append(interimEl);
      }
      interimEl.textContent = (interimEl.previousSibling ? " " : "") + text;
    };
    const commit = (text) => {
      text = text.trim();
      if (!text || text === lastCommitted) return;  // bỏ câu bị trình duyệt gửi lặp
      showInterim("");
      lastCommitted = text;
      liveAdd(text.charAt(0).toUpperCase() + text.slice(1) + (/[.?!…]$/.test(text) ? "" : "."), 0, Date.now() - lastFinal > 1500 && st.live.turns.length > 0);
      lastFinal = Date.now();
      autosave();
    };
    let sessionStart = 0;
    const begin = () => {
      sessionStart = Date.now();
      const r = new SR();
      r.lang = SR_LANG[getLang()]; r.continuous = !mobile; r.interimResults = true;
      done = 0;
      r.onresult = (e) => {
        let pending = "";
        for (let k = done; k < e.results.length; k++) {
          const res = e.results[k];
          if (res.isFinal && k === done) {
            commit(res[0].transcript); done++;
            // Phiên nhận dạng của Chrome càng dài càng chậm và kém chính xác: cứ khoảng 40 giây,
            // tới chỗ hết câu thì khởi động lại phiên mới (chữ đã lưu không mất).
            if (Date.now() - sessionStart > 40000) { try { r.stop(); } catch {} }
          }
          else pending += " " + res[0].transcript;
        }
        showInterim(pending.trim());
        E.live.scrollTop = E.live.scrollHeight;
      };
      r.onerror = (e) => {
        if (e.error === "not-allowed" || e.error === "service-not-allowed") toast("Trình duyệt chặn nhận dạng giọng nói. Hãy cho phép micro rồi thử lại.", 5000);
        else if (e.error === "network") toast("Nhận dạng của trình duyệt cần Internet");
      };
      r.onend = () => {
        if (interimText) commit(interimText);  // phiên nhận dạng kết thúc giữa chừng: giữ lại chữ đang hiện
        if (st && st.recording) setTimeout(() => { if (st && st.recording) try { begin(); } catch {} }, 150);
      };
      try { r.start(); } catch {}
      st.sr = r;
    };
    begin();
  }

  // ---------- lưu tự động trong trình duyệt (không mất khi tải lại trang) ----------
  function autosave() {
    if (!st?.live) return;
    try {
      localStorage.setItem("ghiam_last", JSON.stringify({
        title: E.title.value.trim(), t0: st.t0, turns: st.live.turns, saved: Date.now(),
      }));
    } catch {}
  }
  function markDone() {  // đã tải về hoặc lưu: lần sau không hỏi khôi phục nữa
    try { const l = JSON.parse(localStorage.getItem("ghiam_last") || "null"); if (l) { l.done = true; localStorage.setItem("ghiam_last", JSON.stringify(l)); } } catch {}
  }
  function offerRestore() {
    let last;
    try { last = JSON.parse(localStorage.getItem("ghiam_last") || "null"); } catch {}
    if (!last || last.done || !last.turns?.some((t) => t.text.trim())) return;
    const bar = document.createElement("div");
    bar.className = "web-note restore";
    bar.innerHTML = `Có bản ghi lúc <b>${new Date(last.t0).toLocaleString("vi-VN")}</b>${last.title ? " (" + esc(last.title) + ")" : ""} chưa tải về.
      <button class="ghost" id="rsOpen">Mở lại</button> <button class="ghost" id="rsDl">Tải chữ (.txt)</button> <button class="ghost" id="rsDel">Bỏ</button>`;
    $("tab-talk").prepend(bar);
    const txt = () => last.turns.filter((t) => t.text.trim()).map((t) => `[${fmt(t.start * 1000)}] Người ${t.speaker + 1}: ${t.text.trim()}`).join("\n\n");
    bar.querySelector("#rsDl").onclick = () => download(`ghi-am_${new Date(last.t0).toISOString().slice(0, 16).replace(/[:T]/g, "-")}.txt`, new Blob([txt()], { type: "text/plain;charset=utf-8" }));
    bar.querySelector("#rsDel").onclick = () => { localStorage.removeItem("ghiam_last"); bar.remove(); };
    bar.querySelector("#rsOpen").onclick = async () => {
      bar.remove();
      E.title.value = last.title || "";
      st = { t0: last.t0, duration: Math.max(...last.turns.map((t) => t.end || t.start)) * 1000, live: { turns: last.turns } };
      doc = liveDoc(); render(); setDone(true);
      E.dlMenu.querySelector('[data-dl="audio"]').hidden = true; E.saveBtn.disabled = true; E.finalBtn.disabled = true; E.player.hidden = true;
      await summarize();
    };
  }

  // ---------- ghi âm ----------
  async function start() {
    if (!navigator.mediaDevices?.getUserMedia) {
      toast("Trình duyệt không cho dùng micro ở địa chỉ này. Trên điện thoại hãy mở bằng https://", 5000); return;
    }
    const src = E.src.value, tracks = [];
    let disp = null, mic = null;
    if (src !== "mic") {
      if (!navigator.mediaDevices.getDisplayMedia) { toast("Trình duyệt này không ghi được tiếng phát trên máy. Hãy dùng Chrome trên máy tính."); return; }
      try {
        disp = await navigator.mediaDevices.getDisplayMedia({
          video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
          systemAudio: "include", selfBrowserSurface: "exclude",
        });
      } catch { toast("Chưa chọn nội dung để chia sẻ"); return; }
      tracks.push(...disp.getTracks());
      if (!disp.getAudioTracks().length) {
        tracks.forEach((t) => t.stop());
        toast("Không có âm thanh: lúc chọn tab hoặc màn hình nhớ bật “Chia sẻ âm thanh”.", 5000); return;
      }
    }
    if (src !== "screen" && !textOnly()) {
      try {
        mic = await navigator.mediaDevices.getUserMedia({ audio: {
          deviceId: E.mic.value ? { exact: E.mic.value } : undefined,
          echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
        tracks.push(...mic.getTracks());
      } catch {
        tracks.forEach((t) => t.stop());
        toast("Chưa được phép dùng micro. Hãy cho phép rồi thử lại."); return;
      }
    }
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    let stream = mic;
    if (disp) {
      const dest = ac.createMediaStreamDestination();
      ac.createMediaStreamSource(new MediaStream(disp.getAudioTracks())).connect(dest);
      if (mic) ac.createMediaStreamSource(mic).connect(dest);
      stream = dest.stream;
      disp.getVideoTracks().forEach((t) => (t.onended = () => st?.recording && stop()));
    }
    if (mic) {
      listMics(mic.getAudioTracks()[0]);
      mic.getAudioTracks()[0].onended = () => {
        if (st?.recording) { toast("Micro bị ngắt (có thể do tháo hoặc đổi tai nghe). Đã dừng ghi.", 5000); stop(); }
      };
    }

    // dọn kết quả cũ
    doc = null;
    document.querySelector(".restore")?.remove();
    E.live.hidden = false;
    E.dialog.hidden = true; E.dialog.innerHTML = ""; E.speakers.hidden = true;
    setNotes(""); E.saveMsg.textContent = ""; E.player.hidden = true;
    showTab("talk");

    st = { stream, tracks, ac, recording: true, t0: Date.now(), engine: E.engine.value,
      pending: 0, chain: Promise.resolve(), lastText: "", levelNow: 0, peak: 0.02, quietMs: 0, full: [], fullBlob: null };

    liveInit();
    if (stream) {
      const full = new MediaRecorder(stream, MIME ? { mimeType: MIME } : undefined);
      full.ondataavailable = (e) => e.data.size && st.full.push(e.data);
      full.start(1000);
      st.fullRec = full;
    } else toast("Trên điện thoại, bản web chỉ lưu chữ (không lưu âm thanh) để trình duyệt nghe rõ nhất.", 5000);

    const an = stream ? ac.createAnalyser() : null;
    if (an) { an.fftSize = 1024; ac.createMediaStreamSource(stream).connect(an); }
    const buf = new Float32Array(1024);
    st.tick = setInterval(() => {
      let s = 0;
      if (an) { an.getFloatTimeDomainData(buf); for (const v of buf) s += v * v; s /= buf.length; }
      else s = st.live?.tail.previousElementSibling?.querySelector(".interim") ? 0.0004 + Math.random() * 0.002 : 0;
      st.levelNow = Math.sqrt(s);
      st.peak = Math.max(st.levelNow, st.peak * 0.997, 0.004);
      const db = 20 * Math.log10(st.levelNow + 1e-6);
      drawWave(Math.max(0, Math.min(1, (db + 60) / 50)));
      st.quietMs = st.levelNow < 0.0015 ? st.quietMs + 60 : 0;
      if (st.quietMs === 6000) toast("Micro gần như không có tiếng. Hãy kiểm tra mục Micro trong Cài đặt thêm, hoặc nói gần hơn.", 5000);
      E.timer.textContent = fmt(Date.now() - st.t0);
      st.chunkTick && st.chunkTick();
    }, 60);

    if (st.engine === "whisper") startChunkLoop(); else startBrowserSR();
    try { st.wake = await navigator.wakeLock?.request("screen"); } catch {}
    E.recBtn.classList.add("on"); E.recBtn.setAttribute("aria-label", "Dừng ghi");
    E.recState.textContent = "Đang ghi âm"; E.recState.className = "rec-state recording";
    [E.src, E.mic, E.engine].forEach((x) => (x.disabled = true));
    setDone(false);
  }

  async function stop() {
    if (!st || !st.recording) return;
    st.recording = false;
    clearInterval(st.tick); drawWave(0);
    st.stopChunks && st.stopChunks();
    st.sr && st.sr.stop();
    await new Promise((res) => {
      if (!st.fullRec || st.fullRec.state === "inactive") return res();
      st.fullRec.onstop = res; st.fullRec.stop(); setTimeout(res, 3000);
    });
    st.tracks.forEach((t) => t.stop());
    st.ac.close(); st.wake && st.wake.release();
    st.fullBlob = st.fullRec ? new Blob(st.full, { type: st.fullRec.mimeType || MIME }) : null;
    st.duration = Date.now() - st.t0;
    if (st.fullBlob) E.player.src = URL.createObjectURL(st.fullBlob);

    E.recBtn.classList.remove("on"); E.recBtn.setAttribute("aria-label", "Bắt đầu ghi");
    E.recState.textContent = "Đã dừng · dài " + fmt(st.duration); E.recState.className = "rec-state";
    [E.src, E.mic, E.engine].forEach((x) => (x.disabled = false));

    await new Promise((r) => setTimeout(r, 300));
    await st.chain;
    E.live.querySelectorAll(".interim").forEach((n) => (n.className = ""));
    setDone(true);
    if (server.whisper) await finalize();
    else { doc = liveDoc(); render(); await summarize(); }
  }

  function setDone(on) {
    [E.saveBtn, E.sumBtn, E.copyPrompt, E.copyNotes].forEach((b) => (b.disabled = !on));
    // chữ thì tải / sao chép được cả khi đang ghi
    [E.dlBtn, E.copyText].forEach((b) => (b.disabled = false));
    E.dlMenu.querySelector('[data-dl="audio"]').hidden = !(on && st?.fullBlob);
    E.finalBtn.disabled = !(on && server.whisper);
  }
  E.recBtn.addEventListener("click", () => (st && st.recording ? stop() : start()));
  document.addEventListener("keydown", (e) => {
    if (e.code === "Space" && e.target === document.body) { e.preventDefault(); E.recBtn.click(); }
  });

  // ---------- hoàn thiện: chép lại kỹ + tách người nói ----------
  async function finalize() {
    if (!st?.fullBlob) return;
    const mins = st.duration / 60000;
    const est = Math.max(10, Math.round(mins * 25));
    E.progress.hidden = false;
    E.progressText.textContent = `Đang chép lại kỹ và tách người nói… (khoảng ${est < 60 ? est + " giây" : Math.round(est / 60) + " phút"})`;
    E.finalBtn.disabled = true;
    try {
      const r = await fetch("/api/final", {
        method: "POST", body: st.fullBlob,
        headers: { "X-Lang": getLang(), "X-Speakers": getSpk() },
      });
      const j = await r.json();
      if (j.error) throw new Error(j.error);
      const n = Math.max(1, ...j.turns.map((t) => t.speaker + 1));
      doc = { turns: j.turns, names: Array.from({ length: n }, (_, i) => `Người ${i + 1}`) };
      render();
      toast(n > 1 ? `Đã tách thành hội thoại của ${n} người. Bấm vào tên để đổi.` : "Đã chép lại xong");
    } catch (e) {
      toast("Hoàn thiện chưa được: " + e.message + ". Đang giữ bản chép trực tiếp.", 5000);
      doc = liveDoc();
      render();
    }
    E.progress.hidden = true;
    E.finalBtn.disabled = false;
    await summarize();
  }
  E.finalBtn.addEventListener("click", finalize);

  function liveDoc() {
    const turns = (st.live?.turns || []).filter((t) => t.text.trim()).map((t) => ({ ...t, end: t.end || t.start + 1 }));
    const n = Math.max(1, ...turns.map((t) => t.speaker + 1));
    return { turns: turns.length ? turns : [{ speaker: 0, start: 0, end: 1, text: "" }], names: Array.from({ length: n }, (_, i) => `Người ${i + 1}`) };
  }

  // ---------- hiển thị hội thoại ----------
  const fmtS = (s) => fmt(s * 1000);
  function render() {
    if (!doc) return;
    E.live.hidden = true;
    E.dialog.hidden = false;
    E.player.hidden = !st?.fullBlob;
    // người nói
    const talk = doc.names.map(() => 0);
    doc.turns.forEach((t) => (talk[t.speaker] += t.end - t.start));
    const total = talk.reduce((a, b) => a + b, 0) || 1;
    E.speakers.hidden = false;
    E.speakers.innerHTML = "";
    doc.names.forEach((name, i) => {
      const c = document.createElement("label");
      c.className = "chip";
      c.innerHTML = `<span class="av" style="background:${color(i)}">${initials(name)}</span><input value="${name.replace(/"/g, "&quot;")}" aria-label="Tên người nói ${i + 1}"><small>${Math.round((talk[i] / total) * 100)}%</small>`;
      const inp = c.querySelector("input");
      inp.style.width = Math.max(6, name.length + 1) + "ch";
      inp.addEventListener("input", () => {
        inp.style.width = Math.max(6, inp.value.length + 1) + "ch";
        doc.names[i] = inp.value || `Người ${i + 1}`;
        c.querySelector(".av").textContent = initials(doc.names[i]);
        renderTurns();
      });
      E.speakers.append(c);
    });
    renderTurns();
  }
  function renderTurns() {
    E.dialog.innerHTML = "";
    doc.turns.forEach((t, k) => {
      const el = document.createElement("div");
      el.className = "turn";
      const opts = doc.names.map((n, i) => `<option value="${i}" ${i === t.speaker ? "selected" : ""}>${n}</option>`).join("") +
        `<option value="new">+ Người mới</option>`;
      el.innerHTML = `<span class="av" style="background:${color(t.speaker)}">${initials(doc.names[t.speaker])}</span>
        <div class="body"><div class="head"><select class="who" style="color:${color(t.speaker)}">${opts}</select>
        <span class="time" title="Nghe lại đoạn này">${fmtS(t.start)}</span></div>
        <div class="text" contenteditable="true" spellcheck="false"></div></div>`;
      el.querySelector(".text").textContent = t.text;
      el.querySelector(".text").addEventListener("input", (e) => (t.text = e.target.innerText));
      el.querySelector(".who").addEventListener("change", (e) => {
        if (e.target.value === "new") { doc.names.push(`Người ${doc.names.length + 1}`); t.speaker = doc.names.length - 1; }
        else t.speaker = +e.target.value;
        render();
      });
      el.querySelector(".time").addEventListener("click", () => {
        E.player.currentTime = t.start; E.player.play();
      });
      el.dataset.k = k;
      E.dialog.append(el);
    });
  }
  // tô sáng lượt đang phát
  E.player.addEventListener("timeupdate", () => {
    if (!doc) return;
    const now = E.player.currentTime;
    E.dialog.querySelectorAll(".turn").forEach((el) => {
      const t = doc.turns[+el.dataset.k];
      el.classList.toggle("playing", !E.player.paused && now >= t.start && now < t.end + 0.3);
    });
  });

  const dialogText = (withTime = true) => doc
    ? doc.turns.map((t) => `${withTime ? "[" + fmtS(t.start) + "] " : ""}${doc.names[t.speaker]}: ${t.text.trim()}`).join("\n\n")
    : liveText();

  // ---------- tóm tắt ----------
  function header() {
    const t = E.title.value.trim() || "Buổi ghi âm";
    const d = new Date(st?.t0 || Date.now());
    let h = `# ${t}\n_${d.toLocaleString("vi-VN")} · dài ${fmt(st?.duration || 0)}_\n`;
    if (doc && doc.names.length > 1) {
      const talk = doc.names.map(() => 0);
      doc.turns.forEach((x) => (talk[x.speaker] += x.end - x.start));
      const tot = talk.reduce((a, b) => a + b, 0) || 1;
      h += "\n**Người tham gia:** " + doc.names.map((n, i) => `${n} (${Math.round((talk[i] / tot) * 100)}% thời gian nói)`).join(", ") + "\n";
    }
    return h + "\n";
  }
  // ---------- hiển thị ghi chú (Markdown đơn giản) ----------
  const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const inline = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/(^|[^*])\*(?!\s)(.+?)\*/g, "$1<i>$2</i>")
    .replace(/_(.+?)_/g, "<i>$1</i>").replace(/`(.+?)`/g, "<code>$1</code>");
  function md(text) {
    const L = text.split("\n"); let h = "", list = null;
    const close = () => { if (list) { h += `</${list}>`; list = null; } };
    for (let i = 0; i < L.length; i++) {
      const l = L[i];
      if (/^\s*\|.*\|\s*$/.test(l)) {           // bảng
        close(); const rows = [];
        while (i < L.length && /^\s*\|.*\|\s*$/.test(L[i])) rows.push(L[i++]);
        i--;
        const cells = (r) => r.trim().replace(/^\||\|$/g, "").split("|").map((c) => inline(c.trim()));
        const body = rows.filter((r) => !/^\s*\|[\s:|-]+\|\s*$/.test(r));
        h += "<table><thead><tr>" + cells(body[0]).map((c) => `<th>${c}</th>`).join("") + "</tr></thead><tbody>" +
          body.slice(1).map((r) => "<tr>" + cells(r).map((c) => `<td>${c}</td>`).join("") + "</tr>").join("") + "</tbody></table>";
      } else if (/^#{1,4}\s/.test(l)) { close(); const n = l.match(/^#+/)[0].length; h += `<h${n}>${inline(l.replace(/^#+\s*/, ""))}</h${n}>`; }
      else if (/^\s*[-*]\s+\[( |x)\]\s+/.test(l)) { if (list !== "ul") { close(); h += '<ul class="todo">'; list = "ul"; }
        h += `<li>${l.includes("[x]") ? "☑" : "☐"} ${inline(l.replace(/^\s*[-*]\s+\[( |x)\]\s+/, ""))}</li>`; }
      else if (/^\s*[-*]\s+/.test(l)) { if (list !== "ul") { close(); h += "<ul>"; list = "ul"; } h += `<li>${inline(l.replace(/^\s*[-*]\s+/, ""))}</li>`; }
      else if (/^\s*\d+[.)]\s+/.test(l)) { if (list !== "ol") { close(); h += "<ol>"; list = "ol"; } h += `<li>${inline(l.replace(/^\s*\d+[.)]\s+/, ""))}</li>`; }
      else if (!l.trim()) close();
      else { close(); h += `<p>${inline(l)}</p>`; }
    }
    close();
    return h;
  }
  function setNotes(text) {
    E.notes.value = text;
    $("notesView").innerHTML = md(text);
  }
  E.notes.addEventListener("input", () => ($("notesView").innerHTML = md(E.notes.value)));
  $("editNotes").addEventListener("click", () => {
    const editing = E.notes.hidden;
    E.notes.hidden = !editing; $("notesView").hidden = editing;
    $("editNotes").textContent = editing ? "Xem" : "Sửa";
  });

  async function summarize() {
    const text = dialogText(false);
    if (!text) { setNotes("_Chưa có lời nói nào được chép._"); return; }
    if (server.ai) {
      const secs = Math.max(20, Math.round(text.length / 120));
      $("notesView").innerHTML = `<div class="progress"><div class="bar"><i></i></div><span>${server.ai_by} đang phân tích cuộc họp và viết ghi chú… (khoảng ${secs < 90 ? secs + " giây" : Math.round(secs / 60) + " phút"})</span></div>`;
      E.sumBtn.disabled = true;
      try {
        const j = await (await fetch("/api/summarize", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) })).json();
        if (j.markdown) {
          setNotes(header() + j.markdown + `\n\n_Ghi chú do ${j.by} viết từ bản chép tự động. Hãy đọc lại trước khi gửi._`);
          E.sumBtn.disabled = false;
          if (!$("tab-notes").hidden) return;
          toast("Ghi chú cuộc họp đã xong, xem ở thẻ “Ghi chú & tóm tắt”");
          return;
        }
      } catch {}
      E.sumBtn.disabled = false;
      toast("AI chưa viết được ghi chú, dùng tóm tắt đơn giản");
    }
    setNotes(header() + window.simpleSummary(doc ? doc.turns.map((t) => t.text).join("\n") : text));
  }
  E.sumBtn.addEventListener("click", summarize);
  E.copyPrompt.addEventListener("click", () => copy(
    "Đây là bản chép lời tự động (có thể sai chính tả, tên người nói do máy đoán) của một buổi ghi âm. " +
    "Hãy viết ghi chú bằng tiếng Việt gồm: tóm tắt 3-6 câu, ý chính, quyết định đã chốt, việc cần làm (ai, việc gì, hạn), câu hỏi còn mở. " +
    "Chỉ dựa vào nội dung bên dưới.\n\n\"\"\"\n" + dialogText() + "\n\"\"\""));
  E.copyNotes.addEventListener("click", () => copy(E.notes.value));
  E.copyText.addEventListener("click", () => copy(dialogText()));

  // ---------- tải & lưu ----------
  E.dlBtn.addEventListener("click", (e) => { e.stopPropagation(); E.dlMenu.hidden = !E.dlMenu.hidden; });
  document.addEventListener("click", () => (E.dlMenu.hidden = true));
  E.dlMenu.addEventListener("click", (e) => {
    const k = e.target.dataset.dl; if (!k) return;
    if (!st?.recording) markDone();
    if (k === "txt") download(baseName() + ".txt", new Blob([dialogText()], { type: "text/plain;charset=utf-8" }));
    if (k === "md") download(baseName() + ".md", new Blob([E.notes.value], { type: "text/markdown;charset=utf-8" }));
    if (k === "audio") download(baseName() + "." + ((st?.fullBlob?.type || "").includes("mp4") ? "m4a" : "webm"), st.fullBlob);
  });
  E.saveBtn.addEventListener("click", async () => {
    const meta = new TextEncoder().encode(JSON.stringify({
      title: E.title.value.trim(), mime: st.fullBlob.type, transcript: dialogText(), notes: E.notes.value, turns: doc?.turns, names: doc?.names,
    }));
    try {
      const j = await (await fetch("/api/save", { method: "POST", body: new Blob([meta, st.fullBlob]), headers: { "X-Meta-Length": String(meta.length) } })).json();
      if (j.error) throw new Error(j.error);
      E.saveMsg.textContent = "Đã lưu vào: " + j.folder; toast("Đã lưu vào máy tính"); markDone();
    } catch (e) { toast("Lưu không được: " + e.message); }
  });

  window.addEventListener("beforeunload", (e) => { if (st?.recording) { e.preventDefault(); e.returnValue = ""; } });
  checkServer();
  offerRestore();
})();
