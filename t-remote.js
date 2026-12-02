// 원격 면접 (2026-12-01 1단계 · 12-02 2단계) — 영상 통화 + 학생부 같이 보기 · 가리기 · 포인터 · 형광펜 · 글로 질문 보내기
// 2단계: 각자 자기 기기에서 말 → 글(브라우저 음성 인식, 부스와 같은 방식). 확정된 글만 선생님 기록(meetingNotes.transcript)에 남김
// - 연결: WebRTC 를 브라우저끼리 직접(최대 3명). 연결 신호만 Firestore calls/{id}/signals 로 주고받음
// - 스크롤 위치·가리기·포인터·형광펜·질문 글·학생부 본문은 통화의 데이터 채널로만 감 (Firestore·브라우저 저장소에 쓰지 않음)
// - 영상·음성은 어디에도 저장하지 않음. 형광펜·포인터도 저장하지 않음 (통화가 끝나면 사라짐)
// - 선생님 화면은 학생부 보기 화면(t-record.js)을 그대로 쓰고 새 부분(rm-)만 얹음. 학생 화면은 여기서 그림
import {
  db, collection, doc, getDocs, addDoc, updateDoc, deleteDoc, query, where, onSnapshot, writeBatch, $, $$, esc, toast, showError, confirmBox, AI_ENDPOINT
} from "./common.js";
import { queueNotify } from "./notify.js";

const STUN = [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] }];
const STALE_MS = 12 * 60 * 60 * 1000;      // 12시간 넘게 남은 통화는 끝난 것으로
const MEDIA = { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: { width: { ideal: 640 }, height: { ideal: 360 }, facingMode: "user" } };
const isActive = (c) => c && (c.status === "ringing" || c.status === "live") && Date.now() - (c.createdAtMs || 0) < STALE_MS;
const mmss = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const now = () => Date.now();
const tick = () => performance.now();   // 간격 재기용 (시계와 상관없이)

// ================= 중계(TURN) 서버 자격 증명 — booth-ai 가 발급 (키는 스크립트 속성에만) =================
async function aiPost(user, data, ms = 8000) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), ms);
  try {
    const idToken = await user.getIdToken();
    const res = await fetch(AI_ENDPOINT, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, signal: ctl.signal, body: JSON.stringify({ action: "turn", idToken, ...data }) });
    return await res.json();
  } catch (_) { return null; } finally { clearTimeout(timer); }
}
async function iceFor(user, callId) {
  const j = await aiPost(user, { callId });
  return j?.ok && Array.isArray(j.iceServers) && j.iceServers.length ? { ice: j.iceServers, relay: !!j.relay } : { ice: STUN, relay: false };
}

// ================= 카메라·마이크 =================
async function getMedia() {
  try { return await navigator.mediaDevices.getUserMedia(MEDIA); }
  catch (e) {
    if (e?.name === "NotAllowedError" || e?.name === "SecurityError") throw e;
    return await navigator.mediaDevices.getUserMedia({ audio: MEDIA.audio });   // 카메라가 없거나 다른 앱이 쓰는 중 → 소리만
  }
}
const stopStream = (s) => { try { s?.getTracks().forEach((t) => t.stop()); } catch (_) {} };
const mediaHelp = (e) => e?.name === "NotAllowedError" || e?.name === "SecurityError"
  ? "카메라·마이크가 막혀 있어요. 주소창 왼쪽의 자물쇠(아이패드는 'ㄱㅏ' 또는 aA) → 카메라·마이크를 '허용'으로 바꾼 뒤 새로고침해 주세요."
  : e?.name === "NotFoundError" ? "이 기기에서 마이크를 찾지 못했어요. 마이크(이어폰)를 연결해 주세요."
  : "카메라·마이크를 켜지 못했어요. 다른 앱(화상회의 등)이 쓰고 있으면 끄고 다시 해 주세요.";
// 미리 보기 + 소리 막대 (창을 닫으면 멈춤)
function preview(box, stream) {
  const v = $("video", box); if (v) { v.srcObject = stream; v.play?.().catch(() => {}); }
  let ac = null, raf = 0, heard = false;
  try {
    ac = new (window.AudioContext || window.webkitAudioContext)();
    const an = ac.createAnalyser(); an.fftSize = 256; ac.createMediaStreamSource(stream).connect(an);
    const buf = new Uint8Array(an.fftSize);
    const loop = () => {
      an.getByteTimeDomainData(buf);
      let m = 0; for (const b of buf) m = Math.max(m, Math.abs(b - 128));
      const lv = Math.min(100, Math.round(m / 128 * 260));
      const bar = $(".rm-lv i", box); if (bar) bar.style.width = lv + "%";
      if (lv > 12 && !heard) { heard = true; const t = $("[data-mic]", box); if (t) { t.textContent = "마이크 소리 들림"; t.classList.add("ok"); } }
      raf = requestAnimationFrame(loop);
    };
    loop();
  } catch (_) {}
  return () => { cancelAnimationFrame(raf); try { ac?.close(); } catch (_) {} };
}

// ================= 받아쓰기 (2단계) — 각자 자기 기기에서 =================
// 브라우저 음성 인식(SpeechRecognition, ko-KR, 이어 듣기). 끝나면 다시 시작하고, 글이 한 번도 안 나온 채 8번 잇달아 끊기면 조용히 그만둠
// (아이패드 크롬 앱처럼 통화 중에는 안 되는 기기 — 2026-12-01 실기기 확인). 통화에는 영향 없음
const SR = () => window.SpeechRecognition || window.webkitSpeechRecognition;
class Stt {
  constructor({ onText, onState }) { this.onText = onText; this.onState = onState; this.on = false; this.rec = null; this.bad = 0; this.dead = false; this.timer = 0; this.ok = !!SR(); }
  start() {
    if (!this.ok || this.dead || this.on) return;
    this.on = true; this.bad = 0; this._go(); this.onState?.("on");
  }
  _go() {
    if (!this.on) return;
    let rec;
    try { rec = new (SR())(); } catch (_) { this._fail(); return; }
    this.rec = rec; rec.lang = "ko-KR"; rec.continuous = true; rec.interimResults = true;
    rec.onresult = (e) => {
      this.bad = 0;
      let fin = "", mid = "";
      for (let i = e.resultIndex; i < e.results.length; i++) { const r = e.results[i]; if (r.isFinal) fin += r[0].transcript; else mid += r[0].transcript; }
      fin = fin.trim(); mid = mid.trim();
      if (fin) this.onText?.(fin, true);
      if (mid) this.onText?.(mid, false);
    };
    rec.onerror = (e) => {
      if (e.error === "no-speech") return;
      if (e.error === "not-allowed" || e.error === "service-not-allowed") { this.needTap = true; this.on = false; this.onState?.("tap"); return; }
      this.bad++;
    };
    rec.onend = () => {
      if (this.rec !== rec || !this.on) return;
      if (this.bad >= 8) { this._fail(); return; }
      this.timer = setTimeout(() => this._go(), 400);
    };
    try { rec.start(); } catch (_) { this.bad++; this.timer = setTimeout(() => this._go(), 800); }
  }
  _fail() { this.on = false; this.dead = true; this.onState?.("dead"); }
  stop() { this.on = false; clearTimeout(this.timer); const r = this.rec; this.rec = null; try { r?.stop(); } catch (_) {} this.onState?.("off"); }
  destroy() { this.on = false; clearTimeout(this.timer); const r = this.rec; this.rec = null; try { r?.abort(); } catch (_) {} }
}
const STT_NONE = "이 기기는 말을 글로 바꾸지 못해요 — 통화는 그대로 돼요";
const newId = () => Math.random().toString(36).slice(2, 9);

// ================= 연결 (메시) =================
// 신호: hello(들어옴·다시 들어옴) → uid 가 큰 쪽이 offer · ready(작은 쪽이 준비됨을 알림) · offer/answer/ice(협상 번호 n) · bye
class Mesh {
  constructor({ callId, me, peers, stream, ice, onState, onStream, onMsg, onOpen }) {
    Object.assign(this, { callId, me, peers: peers.filter((u) => u && u !== me), stream, ice, onState, onStream, onMsg, onOpen });
    this.pcs = new Map(); this.unsub = null; this.closed = false; this.col = collection(db, "calls", callId, "signals");
    this.chain = {}; this.early = new Map();   // early: 제안보다 먼저 도착한 주소 정보(ice) — 그 협상이 시작되면 넣는다
  }
  async start() {
    let first = true;
    await new Promise((res) => {
      this.unsub = onSnapshot(query(this.col, where("to", "==", this.me)), (snap) => {
        const was = first; first = false;
        if (was) { res(); return; }                      // 들어오기 전에 쌓인 신호는 읽지 않는다 (hello 를 새로 주고받음)
        // 한꺼번에 온 신호는 보낸 순서대로(제안·응답을 주소 정보보다 먼저), 상대마다 차례로 처리한다 (2026-12-02 고침 — 순서가 뒤바뀌면 연결이 늦거나 안 됐음)
        const rank = { hello: 0, ready: 0, bye: 0, offer: 1, answer: 1, ice: 2 };
        snap.docChanges().filter((ch) => ch.type === "added").map((ch) => ch.doc.data())
          .sort((a, b) => (rank[a.kind] ?? 3) - (rank[b.kind] ?? 3) || (a.atMs || 0) - (b.atMs || 0))
          .forEach((m) => { const q = (this.chain[m.from] || Promise.resolve()).then(() => this._on(m)).catch((e) => console.warn("원격 신호", e)); this.chain[m.from] = q; });
      }, (e) => { console.warn("원격 신호 듣기", e); res(); });
    });
    this.helloAt = {}; this.helloN = {};
    this.peers.forEach((u) => this._hello(u));   // 인사만 보냄 (상대가 아직 없을 때 제안·주소 정보를 계속 쓰지 않게)
    this.watch = setInterval(() => this._watch(), 5000);
  }
  _hello(u) { this.helloAt[u] = tick(); this.helloN[u] = (this.helloN[u] || 0) + 1; this._sig(u, "hello"); }
  // 연결이 멈춰 있으면 다시 시도: 협상이 15초 넘게 안 끝나면 다시 걸고, 상대와 아직 아무것도 없으면 30초마다 인사(최대 20번)
  _watch() {
    if (this.closed) return;
    this.peers.forEach((u) => {
      const p = this.pcs.get(u);
      if (!p) { if ((this.helloN[u] || 0) < 20 && tick() - (this.helloAt[u] || 0) > 30000) this._hello(u); }
      else if (p.pc.connectionState !== "connected" && tick() - p.t0 > 15000) this._again(u);
    });
  }
  _sig(to, kind, data = null, n = "") { if (this.closed) return; addDoc(this.col, { from: this.me, to, kind, n, data: data == null ? "" : JSON.stringify(data), atMs: now() }).catch((e) => console.warn("원격 신호 보내기", e)); }
  _drop(uid) { const p = this.pcs.get(uid); if (!p) return; this.pcs.delete(uid); clearTimeout(p.retry); try { p.dc?.close(); } catch (_) {} try { p.pc.close(); } catch (_) {} }
  _make(uid, n) {
    this._drop(uid);
    const pc = new RTCPeerConnection({ iceServers: this.ice });
    const ek = uid + ":" + n, p = { pc, dc: null, n, ice: this.early.get(ek) || [], ready: false, retry: 0, t0: tick() };
    this.early.delete(ek);
    this.pcs.set(uid, p);
    this.stream?.getTracks().forEach((t) => pc.addTrack(t, this.stream));
    pc.ontrack = (e) => this.onStream?.(uid, e.streams[0] || new MediaStream([e.track]));
    pc.onicecandidate = (e) => { if (e.candidate) this._sig(uid, "ice", e.candidate.toJSON ? e.candidate.toJSON() : e.candidate, n); };
    pc.ondatachannel = (e) => this._dc(uid, p, e.channel);
    pc.onconnectionstatechange = () => {
      if (this.pcs.get(uid) !== p) return;
      const s = pc.connectionState;
      this.onState?.(uid, s);
      clearTimeout(p.retry);
      if (s === "failed") this._again(uid);
      else if (s === "disconnected") p.retry = setTimeout(() => { if (this.pcs.get(uid) === p && pc.connectionState === "disconnected") this._again(uid); }, 5000);
    };
    return p;
  }
  _again(uid) { if (this.closed) return; if (this.me > uid) this._offer(uid); else { this._drop(uid); this._sig(uid, "ready"); } }
  _dc(uid, p, ch) {
    p.dc = ch;
    ch.onopen = () => { if (this.pcs.get(uid) === p) this.onOpen?.(uid); };
    ch.onmessage = (e) => { let m = null; try { m = JSON.parse(e.data); } catch (_) { return; } if (m && this.pcs.get(uid) === p) this.onMsg?.(uid, m); };
  }
  async _offer(uid) {
    const n = Math.random().toString(36).slice(2, 10), p = this._make(uid, n);
    this._dc(uid, p, p.pc.createDataChannel("rm", { ordered: true }));
    await p.pc.setLocalDescription(await p.pc.createOffer());
    this._sig(uid, "offer", { sdp: p.pc.localDescription.sdp }, n);
  }
  async _on(m) {
    if (this.closed || !this.peers.includes(m.from)) return;
    const uid = m.from, data = m.data ? JSON.parse(m.data) : null;
    let p = this.pcs.get(uid);
    if (m.kind === "hello") { if (this.me > uid) await this._offer(uid); else { this._drop(uid); this.onState?.(uid, "new"); this._sig(uid, "ready"); } }
    else if (m.kind === "ready") { if (this.me > uid && (!p || ["failed", "closed", "disconnected"].includes(p.pc.connectionState) || (p.pc.connectionState !== "connected" && tick() - p.t0 > 10000))) await this._offer(uid); }
    else if (m.kind === "offer") {
      p = this._make(uid, m.n);
      await p.pc.setRemoteDescription({ type: "offer", sdp: data.sdp }); p.ready = true;
      await p.pc.setLocalDescription(await p.pc.createAnswer());
      this._sig(uid, "answer", { sdp: p.pc.localDescription.sdp }, m.n);
      for (const c of p.ice.splice(0)) await p.pc.addIceCandidate(c).catch(() => {});
    } else if (m.kind === "answer") {
      if (!p || p.n !== m.n || p.pc.signalingState !== "have-local-offer") return;
      await p.pc.setRemoteDescription({ type: "answer", sdp: data.sdp }); p.ready = true;
      for (const c of p.ice.splice(0)) await p.pc.addIceCandidate(c).catch(() => {});
    } else if (m.kind === "ice") {
      if (!p || p.n !== m.n) { const k = uid + ":" + m.n, L = this.early.get(k) || []; if (L.length < 60) { L.push(data); this.early.set(k, L); } if (this.early.size > 40) this.early.delete(this.early.keys().next().value); return; }
      if (p.ready) await p.pc.addIceCandidate(data).catch(() => {}); else p.ice.push(data);
    } else if (m.kind === "bye") { this._drop(uid); this.onState?.(uid, "left"); }
  }
  isOpen(uid) { return this.pcs.get(uid)?.dc?.readyState === "open"; }
  send(uid, msg) { const d = this.pcs.get(uid)?.dc; if (d?.readyState === "open") { try { d.send(JSON.stringify(msg)); return true; } catch (_) {} } return false; }
  all(msg) { this.peers.forEach((u) => this.send(u, msg)); }
  close(bye = true) {
    if (this.closed) return;
    if (bye) this.peers.forEach((u) => this._sig(u, "bye"));
    this.closed = true; clearInterval(this.watch); try { this.unsub?.(); } catch (_) {}
    [...this.pcs.keys()].forEach((u) => this._drop(u));
  }
}

// ================= 같이 보기 · 포인터 · 형광펜 (화면 크기·글자 크기가 달라도 같은 글이 보이게 '칸 기준'으로) =================
// 위치 = 화면 맨 위에 걸린 칸(rv-ent·구역/학년 제목)의 id + 그 칸 안에서의 비율
function topY(docEl, barEl) { return docEl.getBoundingClientRect().top + (barEl ? barEl.getBoundingClientRect().height : 0) + 8; }
function readPos(docEl, inEl, barEl) {
  if (docEl.scrollTop < 2) return { top: 1 };
  const y = topY(docEl, barEl);
  for (const el of $$(".rv-ent, summary", inEl)) {
    const r = el.getBoundingClientRect();
    if (!r.height || r.bottom <= y) continue;
    const id = el.id || (el.parentElement?.id ? el.parentElement.id + "~s" : "");
    if (!id) continue;
    return { id, r: Math.max(-4, Math.min(1, (y - r.top) / r.height)) };
  }
  return null;
}
function elOf(inEl, id) {
  if (!id) return null;
  const sum = id.endsWith("~s"), el = inEl.querySelector("#" + CSS.escape(sum ? id.slice(0, -2) : id));
  if (!el) return null;
  for (let d = el.closest("details"); d; d = d.parentElement?.closest("details")) if (!d.open && !(sum && d === el)) d.open = true;
  return sum ? el.querySelector("summary") : el;
}
// 화면 확대(zoom)가 걸려 있어도 맞게: 한 번 움직여 보고 실제로 움직인 만큼으로 다시 맞춘다
function applyPos(docEl, inEl, barEl, pos) {
  if (!pos) return;
  if (pos.top) { docEl.scrollTop = 0; return; }
  const el = elOf(inEl, pos.id); if (!el) return;
  const err = () => { const r = el.getBoundingClientRect(); return r.top + pos.r * r.height - topY(docEl, barEl); };
  let k = 1;
  for (let i = 0; i < 4; i++) {
    const e = err(); if (Math.abs(e) < 1) break;
    const s0 = docEl.scrollTop; docEl.scrollTop = s0 + e / k;
    const ds = docEl.scrollTop - s0, moved = e - err();
    if (Math.abs(ds) < 0.5) break;
    if (Math.abs(moved) > 0.5) k = Math.max(0.5, Math.min(2, moved / ds));
  }
}
// 점 하나 = 어느 칸(k) + 칸 안 가로·세로 비율
function ptOf(inEl, x, y) {
  const hit = document.elementFromPoint(x, y);
  const cell = hit?.closest?.(".rv-cell"), ent = cell ? null : hit?.closest?.(".rv-ent"), sum = cell || ent ? null : hit?.closest?.("summary");
  const el = (cell && inEl.contains(cell) && cell) || (ent && inEl.contains(ent) && ent) || (sum && inEl.contains(sum) && sum) || inEl;
  const r = el.getBoundingClientRect(); if (!r.width || !r.height) return null;
  const k = el === inEl ? "in" : cell ? `c:${cell.dataset.sec}:${cell.dataset.row}` : ent ? `e:${ent.id}` : `s:${sum.parentElement.id}`;
  return { k, x: +((x - r.left) / r.width).toFixed(4), y: +((y - r.top) / r.height).toFixed(4) };
}
function xyOf(inEl, p) {
  if (!p) return null;
  let el = inEl;
  if (p.k.startsWith("c:")) { const [, sec, row] = p.k.split(":"); el = inEl.querySelector(`.rv-cell[data-sec="${CSS.escape(sec)}"][data-row="${CSS.escape(row)}"]`); }
  else if (p.k.startsWith("e:")) el = inEl.querySelector("#" + CSS.escape(p.k.slice(2)));
  else if (p.k.startsWith("s:")) el = inEl.querySelector("#" + CSS.escape(p.k.slice(2)))?.querySelector("summary");
  if (!el) return null;
  const r = el.getBoundingClientRect(), b = inEl.getBoundingClientRect();
  if (!r.width || !r.height) return null;                       // 접혀서 안 보이는 칸
  return [r.left + p.x * r.width - b.left, r.top + p.y * r.height - b.top];
}
// 덧그림(형광펜·포인터): 학생부 칸 위에 얹는 SVG. 좌표는 '보이는 크기' 그대로라 화면 확대와 상관없음
class Ink {
  constructor(inEl) {
    this.inEl = inEl; this.strokes = []; this.laser = null; this.raf = 0;
    inEl.classList.add("rm-in");
    this.mo = new MutationObserver(() => this.draw()); this.mo.observe(inEl, { childList: true });   // 학생부를 다시 그리면 덧그림도 다시 얹음
    this.ro = new ResizeObserver(() => this.draw()); this.ro.observe(inEl);
    this.onToggle = () => this.draw(); inEl.addEventListener("toggle", this.onToggle, true);
    this.draw();
  }
  svg() {
    let s = this.inEl.querySelector(":scope > svg.rm-ink");
    if (!s) { s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("class", "rm-ink"); s.setAttribute("preserveAspectRatio", "none"); this.inEl.append(s); }
    return s;
  }
  draw() { if (this.raf) return; this.raf = requestAnimationFrame(() => { this.raf = 0; this._draw(); }); }
  _draw() {
    if (!this.inEl.isConnected) return;
    const s = this.svg(), b = this.inEl.getBoundingClientRect();
    s.setAttribute("viewBox", `0 0 ${Math.max(1, b.width)} ${Math.max(1, b.height)}`);
    const paths = this.strokes.map((st) => {
      const pts = st.pts.map((p) => xyOf(this.inEl, p)).filter(Boolean);
      return pts.length ? `<path d="M${pts.map((q) => q[0].toFixed(1) + " " + q[1].toFixed(1)).join(" L")}${pts.length === 1 ? " l0.1 0" : ""}"/>` : "";
    }).join("");
    const l = this.laser && xyOf(this.inEl, this.laser);
    s.innerHTML = paths + (l ? `<circle class="halo" cx="${l[0].toFixed(1)}" cy="${l[1].toFixed(1)}" r="13"/><circle class="dot" cx="${l[0].toFixed(1)}" cy="${l[1].toFixed(1)}" r="8"/>` : "");
  }
  add(id, pts) { let st = this.strokes.find((x) => x.id === id); if (!st) this.strokes.push(st = { id, pts: [] }); st.pts.push(...pts); this.draw(); }
  set(strokes) { this.strokes = (strokes || []).map((s) => ({ id: s.id, pts: [...s.pts] })); this.draw(); }
  clear() { this.strokes = []; this.draw(); }
  setLaser(p) { this.laser = p; this.draw(); }
  destroy() { this.mo.disconnect(); this.ro.disconnect(); this.inEl.removeEventListener("toggle", this.onToggle, true); this.inEl.querySelector(":scope > svg.rm-ink")?.remove(); this.inEl.classList.remove("rm-in", "cur-laser", "cur-pen"); }
}

// 영상 타일
const tile = (id, name, cls = "") => `<div class="rm-vid ${cls}" id="${id}"><div class="av">${esc((name || "?").trim().slice(0, 1))}</div><span class="nm">${esc(name || "")}</span></div>`;
function putVideo(el, stream, muted = false) {
  if (!el) return;
  let v = el.querySelector("video");
  if (!v) { v = document.createElement("video"); v.autoplay = true; v.playsInline = true; v.setAttribute("playsinline", ""); el.prepend(v); }
  v.muted = muted; v.srcObject = stream; v.play?.().catch(() => {});
  el.classList.toggle("novid", !stream?.getVideoTracks().length);
}
// (2026-12-02) [카메라 가리기]: 내 영상을 보내지 않음 + 모든 사람 화면의 내 영상 칸에 '카메라 가림' 표시 (onCam 으로 알림). 소리는 그대로
function micCam(root, stream, micSel, camSel, onCam = null) {
  const mic = $(micSel, root), cam = $(camSel, root);
  const a = stream.getAudioTracks()[0], v = stream.getVideoTracks()[0];
  if (mic) mic.onclick = () => { if (!a) return; a.enabled = !a.enabled; mic.classList.toggle("off", !a.enabled); mic.textContent = a.enabled ? "마이크" : "마이크 꺼짐"; };
  if (cam) {
    cam.textContent = "카메라 가리기"; cam.title = "내 모습을 보내지 않아요. 상대 화면에 '카메라 가림'이 떠요. 소리는 그대로예요";
    if (!v) { cam.disabled = true; cam.textContent = "카메라 없음"; }
    cam.onclick = () => { if (!v) return; v.enabled = !v.enabled; cam.classList.toggle("off", !v.enabled); cam.textContent = v.enabled ? "카메라 가리기" : "카메라 보이기"; onCam?.(!v.enabled); };
  }
  return () => !!v && !v.enabled;
}
const camMark = (el, off) => { if (el) el.classList.toggle("camoff", !!off); };
// 영상 칸 접기: 화면에서만 숨김 (통화·소리는 그대로) — 높이만 0 으로 두어 소리가 끊기지 않게
function foldBtn(btn, box) {
  if (!btn || !box) return;
  btn.onclick = () => { const f = !box.classList.contains("fold"); box.classList.toggle("fold", f); btn.textContent = f ? "영상 펼치기" : "영상 접기"; btn.setAttribute("aria-expanded", String(!f)); };
}

// ================= 선생님 =================
async function callsOf(no) {
  const snap = await getDocs(query(collection(db, "calls"), where("studentNo", "==", String(no))));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}
async function endCallDoc(id) {
  try { await updateDoc(doc(db, "calls", id), { status: "ended", endedAtMs: now() }); } catch (e) { console.warn("통화 끝 표시", e); }
  try {
    const s = await getDocs(collection(db, "calls", id, "signals"));
    for (let i = 0; i < s.docs.length; i += 400) { const b = writeBatch(db); s.docs.slice(i, i + 400).forEach((d) => b.delete(d.ref)); await b.commit(); }
  } catch (e) { console.warn("신호 지우기", e); }
}
/** 학생부 모의면접 창의 [원격 면접] — 시작 전 창(또는 진행 중인 통화에 들어가기) */
export async function startTeacherRemote(api) {
  const V = api.V, ov = api.ov; if (!V || V.remote) return;
  const no = V.no, st = V.st, me = api.me;
  if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) return toast("이 브라우저는 영상 통화를 못 해요. 크롬·엣지·사파리 최신판으로 열어 주세요.", "error", 8000);
  let calls = [];
  try { calls = await callsOf(no); } catch (e) { return showError(e, "원격 면접 확인"); }
  // 12시간 넘게 남아 있는 통화는 끝난 것으로 정리
  for (const c of calls.filter((x) => (x.status === "ringing" || x.status === "live") && !isActive(x))) await endCallDoc(c.id);
  const cur = calls.find(isActive);
  if (cur && !(cur.teacherUids || []).includes(me.uid)) return toast(`${cur.hostName || "다른"} 선생님이 이 학생과 원격 면접을 하고 있어요.`, "error", 7000);
  const stage = V.stage;
  const others = api.staff().filter((t) => t.name && t.name !== me.name);
  const a = st.assign || {}, mineFirst = [a[`s${stage}`], a[`s${stage}a`], a[`s${stage}b`]].filter(Boolean);
  others.sort((x, y) => (mineFirst.includes(y.name) ? 1 : 0) - (mineFirst.includes(x.name) ? 1 : 0));
  const box = document.createElement("div"); box.className = "rm-modal on"; box.id = "rmPre";
  box.innerHTML = `<div class="card" role="dialog" aria-modal="true" aria-labelledby="rmPreT">
    <h2 id="rmPreT">${cur ? "진행 중인 원격 면접이 있어요" : "원격 면접 시작"}</h2><div class="muted">${esc(no)} ${esc(st.name)} · ${cur ? cur.stage : stage}차${cur ? ` · ${esc(cur.hostName || "")} 선생님이 시작` : ""}</div>
    ${cur ? "" : `<div class="field" style="margin-top:14px"><label>면접관 수</label><div class="rm-pick" id="rmN"><button type="button" data-n="1" class="btn-primary">1명 (나)</button><button type="button" data-n="2">2명</button></div>
      <select id="rmCo" hidden style="margin-top:6px"><option value="">— 같이 할 선생님 —</option>${others.map((t) => `<option value="${esc(t.id)}" ${t.uid ? "" : "disabled"}>${esc(t.name)}${mineFirst.includes(t.name) ? ` · ${stage}차 담당` : ""}${t.uid ? "" : " (아직 로그인한 적 없음)"}</option>`).join("")}</select></div>`}
    <div class="field"${cur ? ' style="margin-top:14px"' : ""}><label>카메라 · 마이크</label>
      <div class="rm-prev"><video autoplay playsinline muted></video><div class="rm-lv"><i></i></div></div>
      <div class="rm-okl" id="rmOk"><span data-cam>카메라 확인 중…</span><span data-mic>마이크에 말해 보세요</span></div>
      <div class="rm-warn" id="rmMediaErr" hidden></div></div>
    ${cur ? "" : `<div class="field"><label>학생에게 학생부</label><div class="rm-pick" id="rmH"><button type="button" data-h="0" class="btn-primary">같이 보며 시작</button><button type="button" data-h="1">가린 채 시작</button></div></div>`}
    <div class="rm-warn" id="rmRelay" hidden>학교 밖 일부 환경에서 연결이 안 될 수 있어요 (관리자: 중계 서버 설정)</div>
    <div class="row" style="margin-top:6px"><button type="button" class="btn-primary btn-lg" style="flex:1" id="rmGo" disabled>${cur ? "들어가기" : "학생 부르고 시작"}</button><button type="button" id="rmCancel">취소</button></div>
    <div class="muted sm" style="margin-top:8px">${cur ? "" : "학생 화면에 '원격 면접 참여' 단추가 떠요. "}영상·음성은 녹화하지 않아요.</div></div>`;
  ov.append(box);
  let stream = null, stopPrev = null, n = 1, hidden0 = false, gone = false;
  const shut = () => { gone = true; stopPrev?.(); box.remove(); };
  $("#rmCancel", box).onclick = () => { shut(); stopStream(stream); };
  if (!cur) {
    $("#rmN", box).onclick = (e) => { const b = e.target.closest("[data-n]"); if (!b) return; n = Number(b.dataset.n); $$("#rmN button", box).forEach((x) => x.classList.toggle("btn-primary", x === b)); $("#rmCo", box).hidden = n !== 2; };
    $("#rmH", box).onclick = (e) => { const b = e.target.closest("[data-h]"); if (!b) return; hidden0 = b.dataset.h === "1"; $$("#rmH button", box).forEach((x) => x.classList.toggle("btn-primary", x === b)); };
  }
  aiPost(me.user, { check: true }).then((j) => { if (!gone && !(j?.ok && j.relay)) $("#rmRelay", box).hidden = false; });
  try {
    stream = await getMedia();
    if (gone) return stopStream(stream);
    stopPrev = preview(box, stream);
    const c = $("[data-cam]", box); c.textContent = stream.getVideoTracks().length ? "카메라 켜짐" : "카메라 없음 (소리만)"; c.classList.toggle("ok", !!stream.getVideoTracks().length);
    $("#rmGo", box).disabled = false;
  } catch (e) { const el = $("#rmMediaErr", box); el.hidden = false; el.textContent = mediaHelp(e); $("#rmOk", box).hidden = true; return; }
  $("#rmGo", box).onclick = async () => {
    const go = $("#rmGo", box); go.disabled = true;
    let call = cur;
    try {
      if (!call) {
        const co = n === 2 ? others.find((t) => t.id === $("#rmCo", box).value) : null;
        if (n === 2 && !co) { go.disabled = false; return toast("같이 할 선생님을 골라 주세요.", "error"); }
        if (!st.uid) { go.disabled = false; return toast("이 학생은 아직 앱에 로그인한 적이 없어 부를 수 없어요.", "error", 7000); }
        if ((await callsOf(no)).some(isActive)) { go.disabled = false; return toast("방금 다른 선생님이 원격 면접을 시작했어요. 창을 닫고 다시 눌러 주세요.", "error", 7000); }
        const data = { studentNo: String(no), studentName: st.name || "", studentUid: st.uid, stage, hostUid: me.uid, hostName: me.name,
          teacherUids: [me.uid, ...(co ? [co.uid] : [])], teacherNames: [me.name, ...(co ? [co.name] : [])], status: "ringing", hidden0, createdAtMs: now(), endedAtMs: 0 };
        const ref = await addDoc(collection(db, "calls"), data);
        call = { id: ref.id, ...data };
        queueNotify({ key: String(no), title: "원격 면접이 시작돼요", body: `${stage}차 · ${me.name} 선생님 — 눌러서 참여해 주세요`, url: "student.html#remote", tag: `rm_${ref.id}`.slice(0, 60) });
        if (co) queueNotify({ role: "staff", key: co.id, title: "원격 면접에 함께해 주세요", body: `${no} ${stage}차 · ${me.name} 선생님 — 그 학생의 [학생부 보기] → [원격 면접]`, url: "teacher.html", tag: `rmt_${ref.id}`.slice(0, 60) });
      }
      shut();
      await enterTeacher(api, call, stream);
    } catch (e) { go.disabled = false; showError(e, "원격 면접 시작"); }
  };
}

async function enterTeacher(api, call, stream) {
  const V = api.V, ov = api.ov, me = api.me; if (!V) return stopStream(stream);
  const body = $(".rv-body", ov), docEl = $("#rvDoc", ov), inEl = $("#rvIn", ov), bar = $("#rvBar", ov), side = $(".rv-side", ov);
  const stu = call.studentUid, coUids = (call.teacherUids || []).filter((u) => u !== me.uid);
  const nameOf = (u) => u === stu ? call.studentName : (call.teacherNames || [])[(call.teacherUids || []).indexOf(u)] || "선생님";
  const S = { host: call.hostUid, hidden: !!call.hidden0, pos: null, q: null, t0: now(), recSent: false, following: true, tool: "", ended: false };
  const isHost = () => S.host === me.uid;
  const { ice, relay } = await iceFor(me.user, call.id);
  if (!api.V || api.V !== V) return stopStream(stream);

  // ---- 화면: 지금 학생부 보기 화면 + 새 부분 ----
  const hadNotoc = body.classList.contains("notoc"), hadWide = body.classList.contains("wide");
  ov.classList.add("rv-remote"); body.classList.add("notoc"); body.classList.remove("wide"); ov.classList.add("rv-notoc");
  const added = [], moved = [];
  const add = (html, ref, where) => { const t = document.createElement("template"); t.innerHTML = html.trim(); const el = t.content.firstElementChild; ref.insertAdjacentElement(where, el); added.push(el); return el; };
  add(`<span class="rm-live" id="rmLive">원격 면접 00:00</span>`, $(".rv-stage", ov), "afterend");
  add(`<span class="rm-n" id="rmNp">면접관 ${(call.teacherUids || []).length}명</span>`, $("#rmLive", ov), "afterend");
  add(`<button type="button" class="btn-sm" id="rmTake" hidden>내가 진행</button>`, $("#rvClose", ov), "beforebegin");
  add(`<button type="button" class="btn-sm" id="rmFollow" hidden>따라 보기</button>`, $("#rvClose", ov), "beforebegin");
  // 도구 줄: [목차 ▾] · 글자 크기 · [가리기] · [포인터][형광펜][지우기] · [⋯] · 상태
  const fsGrp = $("[data-fs]", bar).closest(".rv-grp");
  add(`<span class="rv-grp"><button type="button" id="rmHide">가리기</button></span>`, fsGrp, "afterend");
  add(`<span class="rv-grp"><button type="button" id="rmLaser" title="학생 화면에 빨간 점이 따라가요">포인터</button><button type="button" id="rmPen" title="그은 줄이 학생 화면에도 보여요 (저장 안 됨)">형광펜</button><button type="button" id="rmClr" disabled>지우기</button></span>`, $("#rmHide", ov).parentElement, "afterend");
  const more = add(`<span class="rm-tocw rm-morew" id="rmMoreW"><button type="button" class="rv-tog" id="rmMore" aria-haspopup="true" aria-expanded="false" title="펼치기·접기 · 문장마다 줄 · 찾기 · 질문 칸 접기">⋯</button><div class="rm-tocd rm-mored" id="rmMoreD"></div></span>`, $("#rmLaser", ov).parentElement, "afterend");
  const moreD = $("#rmMoreD", ov);
  [$("[data-all]", bar)?.closest(".rv-grp"), $("[data-sent]", bar)?.closest(".rv-grp"), $("#rvFind", bar), $("#rvFindN", bar), $("#rvWide", bar)].filter(Boolean).forEach((el) => {
    const mark = document.createComment("rm"); el.before(mark); moved.push([el, mark]); moreD.append(el);
  });
  $("#rmMore", ov).onclick = (e) => { e.stopPropagation(); const o = !more.classList.contains("open"); more.classList.toggle("open", o); e.currentTarget.setAttribute("aria-expanded", String(o)); };
  const awayMore = (e) => { if (!more.contains(e.target)) more.classList.remove("open"); };
  document.addEventListener("pointerdown", awayMore, true);
  add(`<span class="rm-st" id="rmSt"></span>`, bar, "beforeend");
  // 오른쪽 칸: 영상 · 보낸 질문 · (탭·카드는 그대로) · 글로 보내기
  const two = (call.teacherUids || []).length > 1;
  add(`<div class="rm-vbox" id="rmVbox"><div class="rm-vids">${tile("rmVS", `${call.studentName} (학생)`)}<div class="rm-mini${two ? "" : " one"}">${tile("rmVMe", "나", "sm me")}${two ? tile("rmVT", nameOf(coUids[0]), "sm") : ""}</div></div>
    <div class="rm-vctl"><button type="button" id="rmMic">마이크</button><button type="button" id="rmCam">카메라 가리기</button><button type="button" id="rmFold" aria-expanded="true" title="영상 칸을 접어 질문 카드 자리를 넓혀요. 통화와 소리는 그대로예요">영상 접기</button><button type="button" class="end" id="rmEnd">끊기</button></div></div>`, side, "afterbegin");
  add(`<div class="rm-cap" id="rmCap"><div class="h">말한 내용 (저절로 글로) <span class="badge">선생님만 봄</span><span class="sp"></span><button type="button" class="rm-sttb" id="rmStt" title="잡담·면접관끼리 말할 때는 꺼 두세요. 내 말만 꺼져요">말→글 끄기</button></div>
    <div class="muted sm" id="rmCapNone">말을 하면 여기에 글로 쌓여요. 내 말은 학생 화면 '지금 질문'에도 떠요</div><div id="rmCapL" aria-live="polite"></div></div>`, $("#rmVbox", ov), "afterend");
  add(`<div class="rm-qin" id="rmQin"><input id="rmQ" maxlength="300" placeholder="질문을 글로 써서 학생에게 보내기" autocomplete="off"><button type="button" class="btn-primary btn-sm" id="rmQSend">보내기</button></div>`, $(".rv-foot", side), "beforebegin");
  putVideo($("#rmVMe", ov), stream, true);
  const camOff = micCam(ov, stream, "#rmMic", "#rmCam", (off) => { camMark($("#rmVMe", ov), off); mesh.all({ t: "cam", off }); });
  foldBtn($("#rmFold", ov), $("#rmVbox", ov));
  if (!relay) toast("중계 서버가 설정되지 않았어요 — 학교 밖 일부 환경에서 연결이 안 될 수 있어요.", "error", 7000);

  const ink = new Ink(inEl);
  const R = { sentKey: "", confirmEnd: null };
  V.remote = R;
  api.drawSide();

  // ---- 연결 ----
  const mesh = new Mesh({ callId: call.id, me: me.uid, peers: [stu, ...coUids], stream, ice,
    onStream: (u, s) => putVideo($(u === stu ? "#rmVS" : "#rmVT", ov), s),
    onState: (u, s) => { if (u === stu) { S.stuState = s; if (s === "connected" && call.status !== "live") { call.status = "live"; updateDoc(doc(db, "calls", call.id), { status: "live" }).catch(() => {}); } status(); } },
    onOpen: (u) => { mesh.send(u, { t: "cam", off: camOff() }); if (isHost()) { sync(u); if (u === stu && !S.hidden) sendRec(); } else if (u !== stu) mesh.send(u, { t: "need" }); status(); },
    onMsg: (u, m) => onMsg(u, m) });
  const status = () => {
    const el = $("#rmSt", ov); if (!el) return;
    const gone = S.stuState === "left" || S.stuState === "failed" || S.stuState === "disconnected" || S.stuState === "closed";
    el.textContent = !mesh.isOpen(stu) ? (gone ? "학생이 나갔어요 — 다시 들어오기를 기다리는 중" : "학생을 기다리는 중…") : S.hidden ? "학생에게 가려짐" : "학생과 같이 보는 중";
    el.classList.toggle("hid", S.hidden || !mesh.isOpen(stu));
    const h = $("#rmHide", ov); h.textContent = S.hidden ? "다시 보이기" : "가리기"; h.classList.toggle("rm-on", S.hidden);
    const host = isHost();
    ["#rmHide", "#rmLaser", "#rmPen", "#rmQSend", "#rmQ"].forEach((s) => { const b = $(s, ov); if (b) b.disabled = !host; });
    $("#rmClr", ov).disabled = !host || !ink.strokes.length;
    $("#rmTake", ov).hidden = host; $("#rmFollow", ov).hidden = host || S.following;
    $$("[data-rmsend]", ov).forEach((b) => b.disabled = !host);
    if (!host && S.tool) setTool("");
  };
  const state = () => ({ host: S.host, hidden: S.hidden, pos: S.pos, q: S.q, ink: ink.strokes, sec: Math.round((now() - S.t0) / 1000), n: (call.teacherUids || []).length });
  const sync = (u) => { S.pos = readPos(docEl, inEl, bar) || S.pos; const m = { t: "sync", ...state() }; if (u) mesh.send(u, m); else mesh.all(m); };
  function sendRec() {
    if (!mesh.isOpen(stu)) return;
    const txt = JSON.stringify(api.shared() || {}), id = Math.random().toString(36).slice(2, 8), N = Math.max(1, Math.ceil(txt.length / 4000));
    for (let i = 0; i < N; i++) mesh.send(stu, { t: "rec", id, i, n: N, d: txt.slice(i * 4000, (i + 1) * 4000) });
    S.recSent = true;
  }
  function onMsg(u, m) {
    if (m.t === "cam") { camMark($(u === stu ? "#rmVS" : "#rmVT", ov), m.off); return; }
    if (m.t === "stt") {   // 학생·다른 면접관이 말한 글
      const role = u === stu ? "s" : "t", who = nameOf(u), text = String(m.text || "").slice(0, 2000);
      if (m.final) { nowBy.delete(u); logAdd(who, role, text, Number(m.tMs) || now() - S.t0, String(m.i || newId())); } else { nowBy.set(u, { who, role, text }); capDraw(); }
      return;
    }
    if (u === stu) { if (m.t === "needrec" && isHost() && !S.hidden) sendRec(); return; }
    // 두 번째 면접관 ↔ 진행자
    if (m.t === "need") { if (isHost()) sync(u); return; }
    if (m.t === "host") { S.host = m.uid; S.following = true; setTool(""); status(); return; }
    if (m.t === "end") { finish(false, "면접이 끝났어요."); return; }
    if (u !== S.host) return;
    if (m.t === "sync") { S.hidden = !!m.hidden; S.q = m.q || null; S.t0 = now() - (m.sec || 0) * 1000; ink.set(m.ink); if (m.pos) { S.pos = m.pos; if (S.following) follow(); } status(); }
    else if (m.t === "pos") { S.pos = m.p; if (S.following) follow(); }
    else if (m.t === "hid") { S.hidden = !!m.v; status(); }
    else if (m.t === "las") ink.setLaser(m.p || null);
    else if (m.t === "ink") ink.add(m.id, m.pts || []), status();
    else if (m.t === "inkc") { ink.clear(); status(); }
    else if (m.t === "q") { S.q = m.q; logAdd(nameOf(u), "t", m.q.text + "  (글로 보냄)"); }
  }
  // ---- 같이 보기 ----
  let progAt = 0, posTimer = 0, lastSent = "";
  const follow = () => { progAt = tick(); applyPos(docEl, inEl, bar, S.pos); };
  const onScroll = () => {
    if (isHost()) {
      if (posTimer) return;
      posTimer = setTimeout(() => { posTimer = 0; const p = readPos(docEl, inEl, bar); const k = JSON.stringify(p); if (p && k !== lastSent) { lastSent = k; S.pos = p; mesh.all({ t: "pos", p }); } }, 100);
    }
  };
  const onUserMove = () => { if (!isHost() && S.following && tick() - progAt > 300) { S.following = false; status(); } };
  docEl.addEventListener("scroll", onScroll, { passive: true });
  ["wheel", "touchmove", "keydown"].forEach((t) => docEl.addEventListener(t, onUserMove, { passive: true }));
  const reflow = new MutationObserver(() => { if (isHost()) onScroll(); else if (S.following) setTimeout(follow, 30); }); reflow.observe(inEl, { childList: true });
  $("#rmFollow", ov).onclick = () => { S.following = true; follow(); status(); };
  $("#rmTake", ov).onclick = async () => {
    if (!(await confirmBox({ title: "진행을 넘겨받을까요?", what: "지금부터 학생 화면이 내 화면을 따라와요.", note: "가리기·포인터·형광펜·글 보내기도 내가 하게 돼요.", yes: "내가 진행" }))) return;
    S.host = me.uid; mesh.all({ t: "host", uid: me.uid }); updateDoc(doc(db, "calls", call.id), { hostUid: me.uid, hostName: me.name }).catch(() => {});
    sync(); if (!S.hidden) sendRec(); status();
  };
  // ---- 가리기 · 포인터 · 형광펜 ----
  $("#rmHide", ov).onclick = () => { if (!isHost()) return; S.hidden = !S.hidden; mesh.all({ t: "hid", v: S.hidden }); if (!S.hidden && !S.recSent) sendRec(); status(); };
  function setTool(t) {
    S.tool = S.tool === t ? "" : t;
    $("#rmLaser", ov)?.classList.toggle("on", S.tool === "laser"); $("#rmPen", ov)?.classList.toggle("on", S.tool === "pen");
    inEl.classList.toggle("cur-laser", S.tool === "laser"); inEl.classList.toggle("cur-pen", S.tool === "pen");
    if (S.tool !== "laser" && ink.laser) { ink.setLaser(null); mesh.all({ t: "las" }); }
    if (S.tool) { getSelection()?.removeAllRanges(); const pop = $("#rvPop", ov); if (pop) pop.hidden = true; }
  }
  $("#rmLaser", ov).onclick = () => setTool("laser");
  $("#rmPen", ov).onclick = () => setTool("pen");
  $("#rmClr", ov).onclick = () => { if (!isHost()) return; ink.clear(); mesh.all({ t: "inkc" }); status(); };
  let lasAt = 0, drawing = null, flushT = 0;
  const flush = () => { flushT = 0; if (drawing?.out.length) { mesh.all({ t: "ink", id: drawing.id, pts: drawing.out }); drawing.out = []; } };
  const onMove = (e) => {
    if (!isHost() || !S.tool) return;
    if (S.tool === "laser") { if (tick() - lasAt < 40) return; lasAt = tick(); const p = ptOf(inEl, e.clientX, e.clientY); ink.setLaser(p); mesh.all({ t: "las", p }); }
    else if (drawing) { const p = ptOf(inEl, e.clientX, e.clientY); if (!p) return; ink.add(drawing.id, [p]); drawing.out.push(p); if (!flushT) flushT = setTimeout(flush, 60); e.preventDefault(); }
  };
  const onDown = (e) => {
    if (!isHost() || S.tool !== "pen" || (e.button != null && e.button > 0)) return;
    const p = ptOf(inEl, e.clientX, e.clientY); if (!p) return;
    e.preventDefault(); e.stopPropagation();
    try { inEl.setPointerCapture(e.pointerId); } catch (_) {}
    drawing = { id: Math.random().toString(36).slice(2, 9), out: [p] }; ink.add(drawing.id, [p]); flushT = setTimeout(flush, 60);
  };
  const onUp = () => { if (!drawing) return; clearTimeout(flushT); flush(); drawing = null; status(); };
  const onLeave = () => { if (S.tool === "laser" && isHost() && ink.laser) { ink.setLaser(null); mesh.all({ t: "las" }); } };
  // 형광펜을 켠 동안에는 '하이라이트·질문 만들기' 풍선이 뜨지 않게 (글 선택 자체를 막음)
  const noSelUp = (e) => { if (S.tool) { e.stopPropagation(); getSelection()?.removeAllRanges(); } };
  inEl.addEventListener("pointermove", onMove); inEl.addEventListener("pointerdown", onDown); inEl.addEventListener("pointerleave", onLeave);
  window.addEventListener("pointerup", onUp); window.addEventListener("pointercancel", onUp);
  inEl.addEventListener("mouseup", noSelUp, true); inEl.addEventListener("touchend", noSelUp, true);
  // ---- 글로 질문 보내기 ----
  // 말한 내용: 확정된 글은 줄로 쌓고(기록에 남김), 말하는 중인 글은 사람마다 흐린 한 줄
  const logOf = () => (api.V === V ? V.rmLog : []);
  const capLine = (k, who, text, cls = "") => `<div class="l ${k} ${cls}"><b>${esc(who)}</b>${esc(text)}</div>`;
  const nowBy = new Map();
  const capDraw = () => {
    const c = $("#rmCap", ov), l = $("#rmCapL", ov); if (!c || !l) return;
    const L = logOf().slice(-60);
    if (L.length || nowBy.size) $("#rmCapNone", ov)?.remove();
    l.innerHTML = L.map((x) => capLine(x.role, `${x.who} ${mmss(x.tMs / 1000)}`, x.text)).join("") + [...nowBy.values()].map((x) => capLine(x.role, x.who, x.text, "now")).join("");
    c.scrollTop = c.scrollHeight;
  };
  const logAdd = (who, role, text, tMs = now() - S.t0, id = newId()) => {
    text = String(text || "").trim(); if (!text || api.V !== V) return;
    if (V.rmLog.some((x) => x.i === id)) return;
    V.rmLog.push({ i: id, who, role, tMs: Math.max(0, Math.round(tMs)), text: text.slice(0, 2000) });
    V.rmInfo.on = true; capDraw(); api.logChanged?.();
  };
  const capAdd = (who, text) => logAdd(who, "t", text + "  (글로 보냄)");
  const stt = new Stt({
    onText: (text, final) => {
      const id = newId(), tMs = now() - S.t0;
      mesh.all({ t: "stt", role: "t", who: me.name, text: text.slice(0, 2000), final, tMs, i: id });
      if (final) { nowBy.delete(me.uid); logAdd(me.name, "t", text, tMs, id); } else { nowBy.set(me.uid, { who: me.name, role: "t", text }); capDraw(); }
    },
    onState: (s) => {
      const b = $("#rmStt", ov); if (!b) return;
      b.textContent = s === "on" ? "말→글 끄기" : "말→글 켜기"; b.classList.toggle("off", s !== "on");
      if (s === "dead") { b.disabled = true; b.textContent = "말→글 안 됨"; b.title = STT_NONE; toast(STT_NONE); }
      if (s !== "on") { nowBy.delete(me.uid); capDraw(); }
    } });
  if (!stt.ok) { const b = $("#rmStt", ov); b.disabled = true; b.textContent = "말→글 안 됨"; b.title = STT_NONE; }
  $("#rmStt", ov).onclick = () => { if (stt.on) stt.stop(); else stt.start(); };
  V.rmInfo.t0 = V.rmInfo.t0 || now();
  const sendQ = (text, key = "") => {
    text = String(text || "").trim().slice(0, 300); if (!text || !isHost()) return;
    S.q = { text, how: "글로 보냄", at: now() }; mesh.all({ t: "q", q: S.q });
    capAdd(me.name, text); R.sentKey = key;
    $$(".rv-card", ov).forEach((x) => x.classList.toggle("sent", !!key && x.dataset.card === key));
    if (!mesh.isOpen(stu)) toast("학생이 아직 연결되지 않았어요 — 들어오면 이 질문이 보여요.");
  };
  const onSb = (e) => { const b = e.target.closest("[data-rmsend]"); if (!b) return; e.stopPropagation(); const c = b.closest(".rv-card"); sendQ(c?.querySelector(".rv-qt")?.textContent, c?.dataset.card || ""); };
  side.addEventListener("click", onSb, true);
  $("#rmQSend", ov).onclick = () => { sendQ($("#rmQ", ov).value); $("#rmQ", ov).value = ""; };
  $("#rmQ", ov).addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); $("#rmQSend", ov).click(); } });
  const sbMo = new MutationObserver(() => status()); sbMo.observe($("#rvSb", ov), { childList: true });
  // ---- 시간 · 끝내기 ----
  const liveT = setInterval(() => { const el = $("#rmLive", ov); if (el) el.textContent = `원격 면접 ${mmss((now() - S.t0) / 1000)}`; }, 1000);
  const unCall = onSnapshot(doc(db, "calls", call.id), (d) => { if (d.exists() && d.data().status === "ended") finish(false, "면접이 끝났어요."); }, () => {});
  const onHide = () => { mesh.all({ t: "bye" }); };
  window.addEventListener("pagehide", onHide);
  function finish(byMe, msg) {
    if (S.ended) return; S.ended = true;
    if (byMe && isHost()) mesh.all({ t: "end" });
    clearInterval(liveT); clearTimeout(posTimer); clearTimeout(flushT);
    try { unCall(); } catch (_) {}
    stt.destroy(); if (api.V === V) { V.rmInfo.sec = (V.rmInfo.sec || 0) + Math.round((now() - S.t0) / 1000); api.logChanged?.(); }
    mesh.close(true); stopStream(stream); ink.destroy(); reflow.disconnect(); sbMo.disconnect();
    docEl.removeEventListener("scroll", onScroll); ["wheel", "touchmove", "keydown"].forEach((t) => docEl.removeEventListener(t, onUserMove));
    inEl.removeEventListener("pointermove", onMove); inEl.removeEventListener("pointerdown", onDown); inEl.removeEventListener("pointerleave", onLeave);
    window.removeEventListener("pointerup", onUp); window.removeEventListener("pointercancel", onUp); window.removeEventListener("pagehide", onHide);
    inEl.removeEventListener("mouseup", noSelUp, true); inEl.removeEventListener("touchend", noSelUp, true);
    side.removeEventListener("click", onSb, true); document.removeEventListener("pointerdown", awayMore, true);
    moved.forEach(([el, mark]) => { mark.replaceWith(el); });
    added.forEach((el) => el.remove());
    ov.classList.remove("rv-remote"); body.classList.toggle("notoc", hadNotoc); ov.classList.toggle("rv-notoc", hadNotoc); body.classList.toggle("wide", hadWide);
    if (api.V === V) { V.remote = null; api.drawSide(); }
    if (byMe && isHost()) endCallDoc(call.id);
    if (msg) toast(msg);
    if (window.__rmTest) window.__rmDbg = null;
  }
  R.confirmEnd = async () => {
    if (S.ended) return true;
    const host = isHost();
    if (!(await confirmBox({ title: host ? "원격 면접을 끝낼까요?" : "원격 면접에서 나갈까요?", what: host ? "학생과 다른 면접관의 통화도 함께 끝나요." : "면접은 진행 선생님이 끝낼 때까지 이어져요.",
      note: "쓰던 ② 피드백은 그대로 남아요. 형광펜·포인터는 저장되지 않아요.", yes: host ? "끝내기" : "나가기", no: "계속하기" }))) return false;
    finish(true, host ? "원격 면접을 끝냈어요." : "원격 면접에서 나왔어요.");
    return true;
  };
  $("#rmEnd", ov).onclick = () => R.confirmEnd();
  V.off.push(() => finish(true, ""));          // 학생부 창이 닫히면 통화도 끝
  if (window.__rmTest) window.__rmDbg = { S, mesh, ink, stt, role: "teacher" };
  status(); capDraw();
  await mesh.start();
  stt.start();
}

// ================= 학생 =================
/** 내 학번의 진행 중인 통화를 듣는다 → cb(통화 또는 null). 돌려주는 함수를 부르면 그만 들음 */
export function watchStudentCalls(studentNo, cb) {
  return onSnapshot(query(collection(db, "calls"), where("studentNo", "==", String(studentNo))), (snap) => {
    const list = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter(isActive).sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
    cb(list[0] || null);
  }, (e) => { console.warn("원격 면접 듣기", e); cb(null); });
}
let SC = null;   // 학생 쪽 통화 (열려 있는 동안만 — 학생부 글은 여기 메모리에만)
export const studentCallOpen = () => !!SC;
/** [참여] → 카메라·마이크 확인 → 통화 화면 */
export async function joinStudentCall(call, me) {
  if (SC) return;
  if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) return toast("이 브라우저는 영상 통화를 못 해요. 사파리(아이폰·아이패드)나 크롬 최신판으로 열어 주세요.", "error", 8000);
  const box = document.createElement("div"); box.className = "rm-modal on rm-fixed"; box.id = "rmPre";
  box.innerHTML = `<div class="card" role="dialog" aria-modal="true" aria-labelledby="rmPreT"><h2 id="rmPreT">원격 면접 참여</h2><div class="muted">${call.stage}차 · ${esc((call.teacherNames || []).join(", "))} 선생님</div>
    <div class="field" style="margin-top:14px"><label>카메라 · 마이크</label><div class="rm-prev"><video autoplay playsinline muted></video><div class="rm-lv"><i></i></div></div>
      <div class="rm-okl" id="rmOk"><span data-cam>카메라 확인 중…</span><span data-mic>마이크에 말해 보세요</span></div><div class="rm-warn" id="rmMediaErr" hidden></div></div>
    <div class="row" style="margin-top:6px"><button type="button" class="btn-primary btn-lg" style="flex:1" id="rmGo" disabled>참여하기</button><button type="button" id="rmCancel">취소</button></div>
    <div class="muted sm" style="margin-top:8px">조용한 곳에서 이어폰을 끼면 좋아요. 영상·음성은 녹화하지 않아요.<br><b>말한 내용이 글로 바뀌어 선생님 기록에 남아요.</b></div></div>`;
  document.body.append(box);
  let stream = null, stopPrev = null, gone = false;
  const shut = () => { gone = true; stopPrev?.(); box.remove(); };
  $("#rmCancel", box).onclick = () => { shut(); stopStream(stream); };
  try {
    stream = await getMedia();
    if (gone) return stopStream(stream);
    stopPrev = preview(box, stream);
    const c = $("[data-cam]", box); c.textContent = stream.getVideoTracks().length ? "카메라 켜짐" : "카메라 없음 (소리만)"; c.classList.toggle("ok", !!stream.getVideoTracks().length);
    $("#rmGo", box).disabled = false;
  } catch (e) { const el = $("#rmMediaErr", box); el.hidden = false; el.textContent = mediaHelp(e); $("#rmOk", box).hidden = true; return; }
  $("#rmGo", box).onclick = async () => {
    $("#rmGo", box).disabled = true;
    try { shut(); await enterStudent(call, me, stream); } catch (e) { stopStream(stream); showError(e, "원격 면접 참여"); }
  };
}
async function enterStudent(call, me, stream) {
  const { renderSharedDoc } = await import("./t-record.js");
  const { ice } = await iceFor(me.user, call.id);
  const ts = call.teacherUids || [];
  const ov = document.createElement("div"); ov.className = "rec-ov rv rv-stu rv-remote rm-sv"; ov.id = "rmView";
  const wm = `<svg xmlns='http://www.w3.org/2000/svg' width='320' height='180'><text x='10' y='100' transform='rotate(-24 160 90)' font-size='15' fill='rgba(30,40,60,0.09)' font-family='sans-serif'>${esc(me.name || "")} · ${new Date().toLocaleString("ko-KR")}</text></svg>`;
  // (2026-12-02) 선생님 화면과 같은 구조: 왼쪽에 학생부를 넓게, 오른쪽 칸에 영상(면접관 크게 + 나·두 번째 면접관 작게) · 지금 질문 · 내 답변
  ov.innerHTML = `<div class="rv-hd"><b>${call.stage}차 원격 면접</b><span class="rm-live" id="rmConn">연결 중…</span><span class="sp"></span><button type="button" class="btn-sm" id="rmLeave">나가기</button></div>
    <div class="rm-stu2">
      <div class="rm-sdoc"><span class="rm-tag">내 학생부 · 선생님이 보는 곳</span>
        <article class="rv-doc" id="rmDoc"><div class="rv-in rm-in" id="rmIn"></div></article><div class="rv-wm" style="background-image:url(&quot;data:image/svg+xml;utf8,${encodeURIComponent(wm)}&quot;)"></div>
        <div class="rm-cover on" id="rmCover"><div><h3 id="rmCovT">면접관을 기다리고 있어요</h3><p id="rmCovP">연결되면 선생님이 보는 학생부가 여기에 나와요</p></div></div></div>
      <aside class="rm-sside">
        <div class="rm-vbox" id="rmVbox"><div class="rm-vids" id="rmVids">${tile("rmT0", `${(call.teacherNames || [])[0] || ""} 선생님`)}<div class="rm-mini${ts.length > 1 ? "" : " one"}">${tile("rmMe", "나", "sm me")}${ts.length > 1 ? tile("rmT1", `${(call.teacherNames || [])[1] || ""} 선생님`, "sm") : ""}</div></div>
          <div class="rm-vctl"><button type="button" id="rmMic">마이크</button><button type="button" id="rmCam">카메라 가리기</button><button type="button" id="rmFold" aria-expanded="true" title="영상 칸을 접어요. 통화와 소리는 그대로예요">영상 접기</button></div></div>
        <div class="rm-qban none" id="rmQ"><small>지금 질문</small><b>면접관이 질문하면 여기에 글로 나와요</b></div>
        <div class="rm-mine" id="rmMine"><small>내 답변 (저절로 글로)</small><span id="rmMineT" class="muted">말을 시작하면 여기에 글로 나와요</span></div>
      </aside></div>`;
  document.body.append(ov); document.body.classList.add("rv-open");
  ["copy", "cut", "contextmenu", "dragstart"].forEach((t) => ov.addEventListener(t, (e) => e.preventDefault()));
  const docEl = $("#rmDoc", ov), inEl = $("#rmIn", ov);
  putVideo($("#rmMe", ov), stream, true);
  const camOff = micCam(ov, stream, "#rmMic", "#rmCam", (off) => { camMark($("#rmMe", ov), off); mesh.all({ t: "cam", off }); });
  foldBtn($("#rmFold", ov), $("#rmVbox", ov));
  const ink = new Ink(inEl);
  const S = { host: call.hostUid, hidden: true, pos: null, has: false, parts: null, ended: false };
  const cover = () => {
    const on = S.hidden || !S.has; $("#rmCover", ov).classList.toggle("on", on);
    const anyOpen = ts.some((u) => mesh.isOpen(u));
    $("#rmCovT", ov).textContent = !anyOpen ? "면접관을 기다리고 있어요" : S.hidden ? "면접관이 화면을 가렸어요" : "학생부를 받는 중이에요";
    $("#rmCovP", ov).textContent = !anyOpen ? "연결되면 선생님이 보는 학생부가 여기에 나와요" : S.hidden ? "질문에 집중해서 답해 주세요" : "잠시만 기다려 주세요";
  };
  // 지금 질문: 글로 보낸 질문이 우선(20초 동안은 말한 글이 아래 작은 줄로만), 그 뒤에는 선생님이 가장 최근에 말한 한 덩이
  let pinUntil = 0;
  const showQ = (q) => { const el = $("#rmQ", ov); if (!q?.text) return; pinUntil = tick() + 20000; el.classList.remove("none"); el.innerHTML = `<small>지금 질문 · ${esc(q.how || "글로 보냄")}</small><b>${esc(q.text)}</b>`; };
  const showSaid = (who, text, final) => {
    const el = $("#rmQ", ov); if (!text) return;
    if (tick() < pinUntil) { let s = el.querySelector(".said"); if (!s) { s = document.createElement("div"); s.className = "said"; el.append(s); } s.textContent = `${who} ${final ? "말함" : "말하는 중"} · ${text}`; return; }
    el.classList.remove("none"); el.innerHTML = `<small>지금 질문 · ${esc(who)} ${final ? "말함" : "말하는 중"}</small><b>${esc(text)}</b>`;
  };
  // 내 답변: 내 말을 내 기기에서 글로 → 내 화면 + 선생님들에게
  let mineFin = "";
  const mineDraw = (mid = "") => { const el = $("#rmMineT", ov); if (!el) return; const t = (mineFin.slice(-400) + (mid ? " " + mid : "")).trim(); if (t) { el.classList.remove("muted"); el.textContent = t; } };
  const mineNote = (html) => { const el = $("#rmMineT", ov); if (el) { el.classList.add("muted"); el.innerHTML = html; } };
  const stt = new Stt({
    onText: (text, final) => {
      mesh.all({ t: "stt", role: "s", text: text.slice(0, 2000), final, tMs: S.sec0 != null ? (tick() - S.tick0) + S.sec0 * 1000 : 0, i: newId() });
      if (final) { mineFin = (mineFin + " " + text).trim(); mineDraw(); } else mineDraw(text);
    },
    onState: (s) => {
      if (s === "dead") mineNote(STT_NONE);
      else if (s === "tap") { mineNote('말을 글로 바꾸려면 눌러 주세요 <button type="button" class="btn-sm" id="rmSttTap">말 → 글 켜기</button>'); const b = $("#rmSttTap", ov); if (b) b.onclick = () => { mineNote("말을 시작하면 여기에 글로 나와요"); stt.needTap = false; stt.start(); }; }
    } });
  if (!stt.ok) mineNote(STT_NONE);
  const follow = () => { if (S.has && S.pos) applyPos(docEl, inEl, null, S.pos); };
  const conn = () => { const n = ts.filter((u) => mesh.isOpen(u)).length; const el = $("#rmConn", ov); el.textContent = n ? "연결됨" : "연결 중…"; el.classList.toggle("wait", !n); cover(); };
  const mesh = new Mesh({ callId: call.id, me: me.uid, peers: ts, stream, ice,
    onStream: (u, s) => putVideo($("#rmT" + ts.indexOf(u), ov), s),
    onState: () => conn(), onOpen: (u) => { mesh.send(u, { t: "cam", off: camOff() }); conn(); },
    onMsg: (u, m) => {
      if (!ts.includes(u)) return;
      if (m.t === "cam") { camMark($("#rmT" + ts.indexOf(u), ov), m.off); return; }
      if (m.t === "stt") { showSaid(String(m.who || "면접관"), String(m.text || "").slice(0, 600), !!m.final); return; }   // 면접관이 말한 글 (가장 최근 한 덩이)
      if (m.t === "host") { S.host = m.uid; return; }
      if (m.t === "end") { finish("면접이 끝났어요. 수고했어요!"); return; }
      if (m.t === "sync" && u !== S.host) S.host = m.host === u ? u : S.host;   // 진행자가 바뀐 뒤 처음 받는 상태
      if (u !== S.host) return;
      if (m.t === "sync") { S.sec0 = Number(m.sec) || 0; S.tick0 = tick(); S.hidden = !!m.hidden; S.pos = m.pos || S.pos; ink.set(m.ink); if (m.q) showQ(m.q); if (!S.hidden && !S.has) mesh.send(u, { t: "needrec" }); cover(); follow(); }
      else if (m.t === "rec") {
        if (!S.parts || S.parts.id !== m.id) S.parts = { id: m.id, a: new Array(m.n).fill(null) };
        S.parts.a[m.i] = m.d;
        if (S.parts.a.every((x) => x != null)) {
          let data = null; try { data = JSON.parse(S.parts.a.join("")); } catch (_) {}
          S.parts = null;
          if (data?.sections) { renderSharedDoc(inEl, data, 16); S.has = true; cover(); requestAnimationFrame(() => { follow(); ink.draw(); }); }
        }
      }
      else if (m.t === "pos") { S.pos = m.p; follow(); }
      else if (m.t === "hid") { S.hidden = !!m.v; if (!S.hidden && !S.has) mesh.send(u, { t: "needrec" }); cover(); if (!S.hidden) requestAnimationFrame(follow); }
      else if (m.t === "las") ink.setLaser(m.p || null);
      else if (m.t === "ink") ink.add(m.id, m.pts || []);
      else if (m.t === "inkc") ink.clear();
      else if (m.t === "q") showQ(m.q);
    } });
  // 화면이 꺼지지 않게 (되는 기기만)
  let wake = null;
  const keepOn = async () => { try { wake = await navigator.wakeLock?.request("screen"); } catch (_) {} };
  const onVis = () => { if (!document.hidden) keepOn(); };
  keepOn(); document.addEventListener("visibilitychange", onVis);
  const onResize = () => setTimeout(follow, 60);
  window.addEventListener("resize", onResize); window.addEventListener("orientationchange", onResize);
  const unCall = onSnapshot(doc(db, "calls", call.id), (d) => { if (!d.exists() || d.data().status === "ended") finish("면접이 끝났어요. 수고했어요!"); }, () => {});
  const onHide = () => { mesh.close(true); };
  window.addEventListener("pagehide", onHide);
  function finish(msg) {
    if (S.ended) return; S.ended = true;
    try { unCall(); } catch (_) {}
    stt.destroy(); mesh.close(true); stopStream(stream); ink.destroy();
    inEl.innerHTML = ""; S.parts = null; S.has = false; mineFin = "";          // 받은 학생부 글·받아쓴 글을 버림
    try { wake?.release(); } catch (_) {}
    document.removeEventListener("visibilitychange", onVis); window.removeEventListener("resize", onResize); window.removeEventListener("orientationchange", onResize); window.removeEventListener("pagehide", onHide);
    ov.remove(); if (!document.getElementById("recView")) document.body.classList.remove("rv-open");
    SC = null; if (window.__rmTest) window.__rmDbg = null;
    if (msg) toast(msg);
  }
  $("#rmLeave", ov).onclick = async () => {
    if (await confirmBox({ title: "원격 면접에서 나갈까요?", what: "면접은 선생님이 끝낼 때까지 이어져요.", note: "다시 들어오려면 홈의 [참여]를 누르면 돼요.", yes: "나가기", no: "계속하기" })) finish("원격 면접에서 나왔어요.");
  };
  SC = { finish };
  if (window.__rmTest) window.__rmDbg = { S, mesh, ink, stt, role: "student", inEl };
  cover();
  await mesh.start();
  stt.start();
}
