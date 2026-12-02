// 모의면접(연습) 일정: 주간 달력 · 신청/수락/시간 변경 제안/거절/취소 · 교사·장소·학생 겹침 검사
// 학생 화면과 교사 화면이 같이 쓴다.
import {
  db, collection, doc, getDoc, getDocs, setDoc, query, where, runTransaction, onSnapshot,
  $, $$, esc, toast, showError, isoDay, toDate, fmtDay, fmtDate, nextInterview, defaultMeetingType, cachedCollection, icon, confirmBox
} from "./common.js";
import { pingScheduleSync } from "./sync.js";
import { queueNotify } from "./notify.js";

// ================= 기본값 =================
export const DEFAULT_BLOCKS = [
  { key: "p1", label: "1교시", start: "08:30", end: "09:20" },
  { key: "p2", label: "2교시", start: "09:30", end: "10:20" },
  { key: "p3", label: "3교시", start: "10:30", end: "11:20" },
  { key: "p4", label: "4교시", start: "11:30", end: "12:20" },
  { key: "lunch", label: "점심시간", start: "12:20", end: "13:20" },
  { key: "p5", label: "5교시", start: "13:20", end: "14:10" },
  { key: "p6", label: "6교시", start: "14:20", end: "15:10" },
  { key: "p7", label: "7교시", start: "15:20", end: "16:10" },
  { key: "after", label: "방과후", start: "16:30", end: "18:00" },
  { key: "n1", label: "야자 1차시", start: "19:00", end: "20:10" },
  { key: "n2", label: "야자 2차시", start: "20:20", end: "21:30" }
];
// 장소: 문자열 또는 { name, off:{요일:[칸코드]}, offAll:[칸코드], note }
export const DEFAULT_ROOMS = ["SW실", "진로진학실", "수학실(4층)", "지리실(5층)", "수학놀이방(5층)"];
// 이름만 적힌 교실에 자동으로 붙는 기본 제한 (관리자가 한 번 저장하면 저장값이 우선)
const ROOM_PRESETS = [
  { match: /수학실/, offAll: ["after", "n1", "n2"], note: "일과 중(1~7교시·점심시간)만 사용 가능" },
  { match: /지리실|수학놀이방/, off: { 1: ["p4"], 3: ["p7", "after"] }, note: "월 4교시, 수 7교시·방과후 사용 불가" }
];
export function normalizeRoom(r) {
  const o = typeof r === "string" ? { name: r } : { ...(r || {}) };
  o.name = String(o.name || "").trim();
  if (!("off" in o) && !("offAll" in o)) {
    const p = ROOM_PRESETS.find((x) => x.match.test(o.name));
    if (p) { o.off = p.off ? JSON.parse(JSON.stringify(p.off)) : {}; o.offAll = [...(p.offAll || [])]; if (!o.note) o.note = p.note; }
  }
  o.off = o.off && typeof o.off === "object" ? o.off : {};
  o.offAll = Array.isArray(o.offAll) ? o.offAll : [];
  o.note = String(o.note || "");
  return o;
}
export const normalizeRooms = (list) => (Array.isArray(list) ? list : []).map(normalizeRoom).filter((r) => r.name);
export const roomNames = (rooms) => (rooms || []).map((r) => r.name);
export const BOOK_STAGES = [
  { key: 1, label: "1차 담임", short: "1차", min: 0 },   // 1차: 칸(교시) 전체
  { key: 2, label: "2차 교과", short: "2차", min: 30 },
  { key: 3, label: "3차 모의면접", short: "3차", min: 30 }
];
// (2026-11-27) 담당이 아닌 선생님이 학생에게 제안하는 '추가 지도' — 차수 4 (대면 기록 STAGES 의 '추가 지도'와 같은 번호)
// 1·2·3차 진행 셈에는 들어가지 않음 · 학생은 신청할 수 없고 선생님 제안을 수락만 (규칙 teachersMatchAssign 이 학생의 4 를 막음)
export const EXTRA_STAGE = { key: 4, label: "추가 지도", short: "추가 지도", min: 30 };
export const stageInfo = (k) => BOOK_STAGES.find((s) => s.key === Number(k)) || (Number(k) === 4 ? EXTRA_STAGE : null);
/** '1차' · '2차' · '3차' · '추가 지도' (대면 기록 차수 4 도 같음) */
export const stageShort = (k) => Number(k) === 4 ? "추가 지도" : `${k}차`;
export const STATUS = {
  requested: ["요청 중", "orange"], confirmed: ["확정", "green"], cancelled: ["취소", "gray"], rejected: ["거절", "red"]
};
export const ACTIVE = (s) => s === "requested" || s === "confirmed";
// 면접을 마친 일정. 상태(status)는 그대로 '확정'으로 두고 done 만 세운다.
// → 시간 겹침 검사와 '일정 없는 차수' 계산은 그대로 두고, 앞으로 올 일정 목록에서만 빠진다.
export const DONE = (b) => b?.done === true;
const WEEK = "일월화수목금토";

export function scheduleConfigOf(c = {}) {
  return {
    blocks: Array.isArray(c.blocks) && c.blocks.length ? c.blocks : DEFAULT_BLOCKS,
    rooms: normalizeRooms(Array.isArray(c.rooms) ? c.rooms : DEFAULT_ROOMS),
    syncUrl: c.syncUrl || "",
    // 연습 탭에서 새 창으로 여는 바깥 링크. 비어 있으면 앱에 적힌 기본 주소를 쓴다.
    aiUrl: typeof c.aiUrl === "string" ? c.aiUrl.trim() : ""
  };
}
export async function loadScheduleConfig() {
  let c = {};
  try { const s = await getDoc(doc(db, "config", "schedule")); if (s.exists()) c = s.data(); } catch (e) { console.warn("schedule config", e); }
  return scheduleConfigOf(c);
}

// ================= 시간 도우미 =================
const toMin = (t) => { const [h, m] = String(t).split(":").map(Number); return h * 60 + (m || 0); };
const fromMin = (n) => `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
const overlap = (a, b) => toMin(a.start) < toMin(b.end) && toMin(b.start) < toMin(a.end);
const normRoom = (r) => String(r || "").replace(/\s+/g, "").toLowerCase();
// (2026-12-02) 원격 면접 일정: 장소 칸에서 고름 (따로 표시 칸 없음 — 장소 글로 판단). 교실이 아니므로 장소 겹침·교실 불가 시간은 보지 않음
export const REMOTE_ROOM = "원격 (영상 통화)";
export const isRemoteRoom = (r) => normRoom(r).startsWith("원격");
function mondayOf(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; }
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const maskName = (n) => { n = String(n || ""); return n ? n[0] + "○".repeat(Math.max(1, n.length - 1)) : ""; };

/** 칸 하나에서 고를 수 있는 시간: 1차는 칸 전체, 2·3차는 30분 단위 */
export function slotOptions(block, stage) {
  if (!block) return [];
  const st = stageInfo(stage);
  if (!st || !st.min) return [{ start: block.start, end: block.end }];
  const out = [];
  for (let t = toMin(block.start); t + st.min <= toMin(block.end); t += st.min) out.push({ start: fromMin(t), end: fromMin(t + st.min) });
  return out;
}
export function stageTeachers(st, stage) {
  const a = st?.assign || {};
  return ({ 1: [a.s1], 2: [a.s2], 3: [a.s3a, a.s3b] }[stage] || []).filter(Boolean);
}
/** 이 차수에서 아직 일정(또는 기록)이 없는 선생님 이름들.
 *  3차는 두 선생님이 따로 할 수 있어서 선생님마다 센다 — 한 분하고만 한 면접은 그 선생님 몫.
 *  recs: 이 학생의 일정(진행 중인 것만)·기록 — stage·teachers 를 본다. 1·2차는 하나라도 있으면 끝 (예전과 같음) */
export function stageLeft(st, stage, recs) {
  const k = Number(stage), ts = stageTeachers(st, k);
  const list = (recs || []).filter((r) => Number(r.stage) === k);
  if (!list.length) return ts;
  if (k !== 3 || ts.length < 2) return [];
  // 배정이 바뀌어 지금 선생님이 아무도 없는 예전 일정·기록은 3차 전체를 한 것으로 본다
  if (list.some((r) => !(r.teachers || []).some((t) => ts.includes(t)))) return [];
  return ts.filter((t) => !list.some((r) => (r.teachers || []).includes(t)));
}
const who = (k) => k === "student" ? "학생" : k === "관리자" ? "관리자" : `${k} 선생님`;

/** 교실이 그 날·그 칸에 쓸 수 없으면 안내 문구, 쓸 수 있으면 "" */
export function roomOff(cfg, room, date, blockKey) {
  if (!room || !blockKey) return "";
  const r = (cfg?.rooms || []).find((x) => normRoom(x.name) === normRoom(room));
  if (!r) return "";
  const tail = r.note ? ` · ${r.note}` : "";
  if ((r.offAll || []).includes(blockKey)) return `${r.name}은 이 시간에 쓸 수 없는 교실이에요${tail}`;
  const d = toDate(date);
  const dow = d ? String(d.getDay()) : "";
  if (dow && (r.off?.[dow] || []).includes(blockKey)) return `${r.name}은 ${WEEK[Number(dow)]}요일 이 시간에 쓸 수 없어요${tail}`;
  return "";
}
/** 교실 제한을 사람이 읽는 문구로 (관리 화면·안내용) */
export function roomLimitText(r, blocks = DEFAULT_BLOCKS) {
  const lab = (k) => blocks.find((b) => b.key === k)?.label || k;
  const parts = [];
  if (r.offAll?.length) parts.push(`매일 ${r.offAll.map(lab).join("·")}`);
  Object.entries(r.off || {}).forEach(([d, ks]) => { if (ks?.length) parts.push(`${WEEK[Number(d)]} ${ks.map(lab).join("·")}`); });
  return parts.length ? `${parts.join(", ")} 사용 불가` : "";
}

/**
 * 겹침 검사. 반환 [{hard, msg}]
 *  - 같은 교사 · 같은 장소 · 같은 학생이 시간이 겹치면 불가 (요청 중인 일정도 자리를 차지)
 *  - 교사 불가 시간(수업 등)은 다른 사람이 신청하면 불가, 본인·관리자는 경고만
 */
export function findConflicts(b, items, { avail = {}, actor = "", isAdmin = false, student = null, bookingId = "", cfg = null } = {}) {
  const out = [];
  const today = isoDay();
  if (b.date < today) out.push({ hard: !isAdmin, msg: "지난 날짜입니다." });
  const offMsg = cfg ? roomOff(cfg, b.room, b.date, b.block) : "";
  if (offMsg) out.push({ hard: !isAdmin, msg: offMsg });
  for (const [id, x] of Object.entries(items || {})) {
    if (id === bookingId || !ACTIVE(x.status) || !overlap(x, b)) continue;
    const label = `${x.start}–${x.end} ${stageShort(x.stage)}${x.status === "requested" ? "(요청 중)" : ""}`;
    const common = (x.teachers || []).filter((t) => b.teachers.includes(t));
    common.forEach((t) => out.push({ hard: true, msg: `${t} 선생님이 같은 시간에 다른 일정이 있어요 (${label})` }));
    if (b.room && !isRemoteRoom(b.room) && normRoom(x.room) === normRoom(b.room)) out.push({ hard: true, msg: `${b.room}에 같은 시간 다른 일정이 있어요 (${label})` });
    if (x.no === b.studentNo) out.push({ hard: true, msg: `학생에게 같은 시간 다른 일정이 있어요 (${label})` });
  }
  const dow = String(toDate(b.date)?.getDay());
  for (const t of b.teachers) {
    const av = avail[t];
    if (!av) continue;
    const busyWeekly = (av.weekly?.[dow] || []).includes(b.block);
    const busyDate = (av.dates?.[b.date] || []).includes(b.block);
    if (busyWeekly || busyDate) out.push({ hard: !(isAdmin || actor === t), msg: `${t} 선생님이 이 시간을 '불가'로 표시했어요${busyDate ? " (날짜별 일정)" : " (수업 시간)"}` });
  }
  if (student) {
    const nx = nextInterview(student);
    if (nx && toDate(b.date) > nx) out.push({ hard: false, msg: `대학 면접일(${fmtDay(nx)})보다 늦은 날짜예요.` });
  }
  return out;
}

/** 장소만 바꿀 때의 검사 — 같은 시간·같은 장소의 다른 일정, 그 장소를 못 쓰는 시간만 본다
 *  (선생님·학생 시간은 이미 정해진 일정이라 다시 보지 않는다) */
function roomConflicts(b, items, { isAdmin = false, bookingId = "", cfg = null } = {}) {
  const out = [];
  const offMsg = cfg ? roomOff(cfg, b.room, b.date, b.block) : "";
  if (offMsg) out.push({ hard: !isAdmin, msg: offMsg });
  if (!b.room || isRemoteRoom(b.room)) return out;
  for (const [id, x] of Object.entries(items || {})) {
    if (id === bookingId || !ACTIVE(x.status) || !overlap(x, b)) continue;
    if (normRoom(x.room) === normRoom(b.room)) out.push({ hard: true, msg: `${b.room}에 같은 시간 다른 일정이 있어요 (${x.start}–${x.end} ${stageShort(x.stage)}${x.status === "requested" ? "(요청 중)" : ""})` });
  }
  return out;
}

// ================= 본체 =================
/**
 * opts:
 *  role: 'student' | 'teacher' | 'admin'
 *  student: 학생 화면의 내 학생 문서 (assign·universities 포함)
 *  myName, staffId: 교사
 *  getStudents(), getStaff(): 교사 화면의 명단
 *  openMeeting(booking): 교사 화면 '대면 기록 쓰기'
 *  onBadge(n): 처리할 요청 수 알림
 */
export function mountSchedule(root, opts) {
  const role = opts.role;
  const isStudent = role === "student", isAdmin = role === "admin";
  const me = isStudent ? "student" : (opts.myName || "관리자");
  const st = {
    cfg: { blocks: DEFAULT_BLOCKS, rooms: normalizeRooms(DEFAULT_ROOMS), syncUrl: "" },
    week: mondayOf(new Date()), dayIdx: Math.min((new Date().getDay() + 6) % 7, 4),
    view: window.innerWidth < 720 ? "day" : "week", weekend: false,
    days: {}, avail: {}, bookings: [],
    fTeacher: "", fRoom: "", fMine: false, shadeStage: 1, shadeWith: ""
  };
  const students = () => isStudent ? [opts.student] : (opts.getStudents?.() || []);
  const studentByNo = (no) => students().find((s) => s.studentNo === no);
  const staffNames = () => [...new Set((opts.getStaff?.() || []).map((t) => t.name).filter(Boolean))];
  // 학생 빗금 기준: 차수별 + (3차 선생님이 두 분이면) 한 분씩
  function shadeOptions() {
    return BOOK_STAGES.map((sg) => {
      const ts = isStudent ? stageTeachers(opts.student, sg.key) : [];
      const on = st.shadeStage === sg.key;
      return `<option value="${sg.key}" ${on && !st.shadeWith ? "selected" : ""}>${sg.short} 선생님 기준</option>` +
        (sg.key === 3 && ts.length > 1 ? ts.map((t) => `<option value="3:${esc(t)}" ${on && st.shadeWith === t ? "selected" : ""}>3차 ${esc(t)} 선생님만</option>`).join("") : "");
    }).join("");
  }
  function setShade(v) {
    const [k, ...rest] = String(v).split(":");
    st.shadeStage = Number(k) || 1;
    const t = rest.join(":");
    st.shadeWith = st.shadeStage === 3 && stageTeachers(opts.student, 3).includes(t) ? t : "";
    const sel = $("#scShade", root); if (sel) sel.value = st.shadeWith ? `3:${st.shadeWith}` : String(st.shadeStage);
  }

  root.innerHTML = `
    <div id="scMine"></div>
    <div class="card sc-card">
      <div class="sc-bar">
        <div class="row">
          <button class="btn-sm" id="scPrev">◀</button>
          <b id="scRange"></b>
          <button class="btn-sm" id="scNext">▶</button>
          <button class="btn-sm" id="scToday">오늘</button>
        </div>
        <div class="row sc-view">
          <label class="inline-check"><input type="checkbox" id="scWeekend"> 주말</label>
          <div class="seg-mini"><button data-view="week">주</button><button data-view="day">일</button></div>
        </div>
        <div class="row sc-filt">
          ${isStudent ? `<select id="scShade" title="빗금 칸 = 이 차수 선생님이 안 되는 시간">${shadeOptions()}</select>` : `
          <select id="scTeacher"><option value="">모든 선생님</option></select>
          <select id="scRoom"><option value="">모든 장소</option></select>
          <label class="inline-check"><input type="checkbox" id="scMineOnly"> <span class="lg-only">내 일정만</span><span class="sm-only">나의 일정</span></label>`}
          ${isStudent ? "" : `<button class="btn-sm" id="scAvail">${icon("clock", 15)} 불가 시간 설정</button>`}
        </div>
      </div>
      <div class="sc-legend">
        <div class="l1"><span class="sc-chip s1">1차</span><span class="sc-chip s2">2차</span><span class="sc-chip s3">3차</span>
          <span class="sc-chip s1 req">점선 = 요청 중</span><span class="sc-legend-busy">빗금 칸 = ${isStudent ? "선생님 불가" : "불가 시간"}</span></div>
        <div class="l2">같은 교실·같은 시간은 겹칠 수 없어요 · <b>＋</b> 를 누르면 ${isStudent ? "신청" : "일정 잡기"}</div>
        <details id="scRoomBox" hidden><summary>🏫 교실 사용 제한</summary><div id="scRoomNote"></div></details>
      </div>
      <div id="scGrid" class="sc-grid-wrap"></div>
    </div>`;

  $("#scPrev", root).onclick = () => move(-1);
  $("#scNext", root).onclick = () => move(1);
  $("#scToday", root).onclick = () => { st.week = mondayOf(new Date()); st.dayIdx = Math.min((new Date().getDay() + 6) % 7, 6); refreshDays(); };
  $$("[data-view]", root).forEach((b) => b.onclick = () => { st.view = b.dataset.view; render(); });
  $("#scWeekend", root).onchange = (e) => { st.weekend = e.target.checked; refreshDays(); };
  if (isStudent) $("#scShade", root).onchange = (e) => { setShade(e.target.value); render(); };
  else {
    $("#scTeacher", root).onchange = (e) => { st.fTeacher = e.target.value; render(); };
    $("#scRoom", root).onchange = (e) => { st.fRoom = e.target.value; render(); };
    $("#scMineOnly", root).onchange = (e) => { st.fMine = e.target.checked; render(); };
    $("#scAvail", root).onclick = () => openAvailability();
  }

  function move(dir) {
    if (st.view === "day") {
      const n = st.weekend ? 7 : 5;
      st.dayIdx += dir;
      if (st.dayIdx < 0) { st.week = addDays(st.week, -7); st.dayIdx = n - 1; return refreshDays(); }
      if (st.dayIdx >= n) { st.week = addDays(st.week, 7); st.dayIdx = 0; return refreshDays(); }
      return render();
    }
    st.week = addDays(st.week, 7 * dir); refreshDays();
  }
  const visibleDates = () => Array.from({ length: st.weekend ? 7 : 5 }, (_, i) => isoDay(addDays(st.week, i)));

  // ---------- 데이터 ----------
  async function refresh() {
    try {
      const [cfg, av, bk] = await Promise.all([
        loadScheduleConfig(),
        cachedCollection("availability"),
        isStudent ? getDocs(query(collection(db, "bookings"), where("studentNo", "==", opts.student.studentNo)))
          : isAdmin ? getDocs(collection(db, "bookings"))
          : getDocs(query(collection(db, "bookings"), where("teachers", "array-contains", me)))
      ]);
      st.cfg = cfg;
      st.avail = {};
      av.forEach((x) => { if (x.name) st.avail[x.name] = x; });
      st.bookings = bk.docs.map((d) => ({ id: d.id, ...d.data() }));
    } catch (e) { showError(e, "일정 불러오기"); }
    await refreshDays();
    watchConfig();
  }
  // 관리자가 장소·시간표를 고치면 다른 화면에도 바로 반영 (문서 1개 구독)
  let cfgStop = null;
  function watchConfig() {
    if (cfgStop) return;
    try {
      cfgStop = onSnapshot(doc(db, "config", "schedule"), (snap) => {
        const next = scheduleConfigOf(snap.exists() ? snap.data() : {});
        if (JSON.stringify(next) === JSON.stringify(st.cfg)) return;
        st.cfg = next;
        render();
        if ($("#bkF") && !$("#modal").hidden) toast("일정 설정이 바뀌었습니다. 장소·시간을 다시 확인해 주세요.");
      }, (e) => console.warn("schedule config watch", e));
    } catch (e) { console.warn("schedule config watch", e); }
  }
  async function refreshDays() {
    const dates = visibleDates();
    try {
      const snaps = await Promise.all(dates.map((d) => getDoc(doc(db, "days", d))));
      snaps.forEach((s, i) => { st.days[dates[i]] = s.exists() ? (s.data().items || {}) : {}; });
    } catch (e) { showError(e, "달력 불러오기"); }
    render();
  }

  // ---------- 그리기 ----------
  function render() {
    renderRoomNote();
    fillFilters();
    renderMine();
    renderGrid();
    opts.onBadge?.(needMine().length);
    // 다른 화면(학생 홈 등)에서 쓸 수 있게 현재 일정 상태를 넘겨준다
    opts.onData?.({ bookings: st.bookings, cfg: st.cfg, blockLabel, timeText, needMine: needMine() });
  }
  // 쓸 수 있는 시간이 정해진 교실 안내
  function renderRoomNote() {
    const el = $("#scRoomNote", root);
    if (!el) return;
    const lim = st.cfg.rooms.map((r) => ({ r, t: roomLimitText(r, st.cfg.blocks) })).filter((x) => x.t);
    el.innerHTML = lim.map(({ r, t }) => `<b>${esc(r.name)}</b> ${esc(r.note || t)}`).join(" / ");
    const box = $("#scRoomBox", root);
    if (box) box.hidden = !lim.length;
  }
  function fillFilters() {
    if (isStudent) return;
    const tSel = $("#scTeacher", root), rSel = $("#scRoom", root);
    const tNames = staffNames();
    const narrow = window.matchMedia("(max-width: 720px)").matches;
    tSel.innerHTML = `<option value="">${narrow ? "선생님" : "모든 선생님"}</option>` + tNames.map((n) => `<option ${n === st.fTeacher ? "selected" : ""}>${esc(n)}</option>`).join("");
    const rooms = [...new Set([...roomNames(st.cfg.rooms), ...Object.values(st.days).flatMap((it) => Object.values(it).map((x) => x.room)).filter(Boolean)])];
    rSel.innerHTML = `<option value="">${narrow ? "장소" : "모든 장소"}</option>` + rooms.map((n) => `<option ${n === st.fRoom ? "selected" : ""}>${esc(n)}</option>`).join("");
  }
  const needMine = () => st.bookings.filter((b) => b.status === "requested" && (b.need || []).includes(me) && !(b.approvedBy || []).includes(me));
  const statusBadge = (s) => `<span class="badge badge-${STATUS[s]?.[1] || "gray"}">${STATUS[s]?.[0] || s}</span>`;
  const badgeOf = (b) => DONE(b) ? '<span class="badge badge-gray">완료</span>' : statusBadge(b.status);
  const timeText = (b) => `${fmtDay(b.date)} ${blockLabel(b.block)} ${b.start}–${b.end}`;
  const blockLabel = (k) => st.cfg.blocks.find((x) => x.key === k)?.label || "";
  const waiting = (b) => (b.need || []).filter((n) => !(b.approvedBy || []).includes(n)).map(who).join(", ");

  function bookingLine(b, { withStudent = !isStudent } = {}) {
    const s = studentByNo(b.studentNo);
    return `<div class="q-item sc-item" data-bid="${b.id}" role="button" tabindex="0">
      <div class="b1"><span class="sc-chip s${b.stage}">${stageShort(b.stage)}</span>
        ${withStudent ? `<b>${esc(s?.name || b.studentName)}</b> <span class="muted">${esc(b.studentNo)}</span>` : `<b>${esc((b.teachers || []).join("·"))} 선생님</b>`}
        <span class="spacer"></span>${badgeOf(b)}</div>
      <div class="b2">${timeText(b)} · ${esc(b.room || "장소 미정")}</div>
      ${b.status === "requested" ? `<div class="q-meta">수락 대기: ${esc(waiting(b))}${b.memo ? ` · “${esc(b.memo)}”` : ""}</div>` : b.memo ? `<div class="q-meta">“${esc(b.memo)}”</div>` : ""}
    </div>`;
  }

  function renderMine() {
    const box = $("#scMine", root);
    const today = isoDay();
    if (isStudent) {
      const me0 = opts.student;
      box.innerHTML = `<div class="grid sc-stage-grid">${BOOK_STAGES.map((sg) => {
        const ts = stageTeachers(me0, sg.key);
        const list = st.bookings.filter((b) => b.stage === sg.key && ACTIVE(b.status)).sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
        const cur = list[0];
        // 3차 선생님 두 분이 따로 하는 경우: 일정마다 한 줄 + 아직 일정이 없는 선생님 줄
        const left = stageLeft(me0, sg.key, list);
        const split = cur && sg.key === 3 && ts.length > 1 && (left.length || list.some((b) => (b.teachers || []).length < ts.length));
        let body, tone = "", tag = "";
        if (!ts.length) { body = `<div class="st-when muted">배정된 선생님이 없어요</div>`; tag = "배정 없음"; }
        else if (!cur) { body = `<div class="st-when muted">아직 신청하지 않았어요</div><div class="st-foot"><button class="btn-sm btn-primary" data-new="${sg.key}">달력에서 신청 ${icon("arrow", 14)}</button></div>`; tag = "신청 전"; }
        else if (split) {
          const allDone = !left.length && list.every(DONE);
          tone = allDone ? "done" : "now";
          tag = left.length ? "한 분 남음" : allDone ? "완료" : list.some((b) => b.status === "requested") ? "요청 중" : "확정";
          body = list.map((b) => `<div class="st-part"><div class="st-pt"><div class="st-pw">${esc((b.teachers || []).join(" · "))} 선생님 · ${DONE(b) ? "완료" : b.status === "confirmed" ? "확정" : "요청 중"}</div>
              <div class="st-when"><b>${timeText(b)}</b></div><div class="st-room">${esc(b.room || "장소 미정")}${b.status === "requested" ? ` · 대기: ${esc(waiting(b))}` : ""}</div>
              ${needMine().some((x) => x.id === b.id) ? '<div><span class="badge badge-red">내 응답 필요</span></div>' : ""}</div>
              <button class="btn-sm" data-bid="${b.id}">자세히</button></div>`).join("")
            + left.map((t) => `<div class="st-part"><div class="st-pt"><div class="st-pw">${esc(t)} 선생님</div><div class="st-when">아직 신청하지 않았어요</div></div>
              <button class="btn-sm btn-primary" data-new="3" data-with="${esc(t)}">신청 ${icon("arrow", 14)}</button></div>`).join("");
        }
        else {
          tone = DONE(cur) ? "done" : "now";
          tag = DONE(cur) ? "완료" : cur.status === "confirmed" ? "확정" : "요청 중";
          body = `<div class="st-when"><b>${timeText(cur)}</b></div><div class="st-room">${esc(cur.room || "장소 미정")}${cur.status === "requested" ? ` · 대기: ${esc(waiting(cur))}` : ""}</div>
          ${needMine().some((x) => x.id === cur.id) ? '<div><span class="badge badge-red">내 응답 필요</span></div>' : ""}
          <div class="st-foot"><button class="btn-sm" data-bid="${cur.id}">자세히</button></div>`;
        }
        return `<div class="card sc-stage ${tone}"><div class="st-h"><span class="st-num">${tone === "done" ? icon("check", 15) : sg.key}</span><b>${sg.label}</b><span class="spacer"></span><span class="st-tag">${tag}</span></div>
          <div class="st-who">${ts.length ? esc(ts.join(" · ")) + " 선생님" : ""}</div>${body}</div>`;
      }).join("")}${extraCard()}</div>`;
    } else {
      const pend = needMine().sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
      const mineUp = st.bookings.filter((b) => (b.teachers || []).includes(me) && b.status === "confirmed" && !DONE(b) && b.date >= today)
        .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start)).slice(0, 8);
      // 완료 처리한 면접은 위 목록에서 빠지므로, 되돌릴 수 있게 최근 2주치를 접어서 따로 둔다
      const since = isoDay(new Date(Date.now() - 14 * 86400000));
      const mineDone = st.bookings.filter((b) => (b.teachers || []).includes(me) && DONE(b) && b.date >= since)
        .sort((a, b) => (b.date + b.start).localeCompare(a.date + a.start)).slice(0, 10);
      const myStudents = isAdmin ? students() : students().filter((s) => BOOK_STAGES.some((sg) => stageTeachers(s, sg.key).includes(me)));
      const missing = [];
      for (const s of myStudents) for (const sg of BOOK_STAGES) {
        const ts = stageTeachers(s, sg.key);
        if (!ts.length || (!isAdmin && !ts.includes(me))) continue;
        const left = stageLeft(s, sg.key, st.bookings.filter((b) => b.studentNo === s.studentNo && ACTIVE(b.status)));
        // 3차는 선생님마다 따로 센다 (관리자는 남은 선생님 모두, 선생님은 자기 몫만)
        const who = isAdmin ? left : left.filter((t) => t === me);
        if (who.length) missing.push({ s, sg, who: sg.key === 3 && ts.length > 1 && left.length < ts.length ? who : null });
      }
      box.innerHTML = `<div class="grid grid-2" style="align-items:start;margin-bottom:14px">
        <div class="card sc-pend"><div class="row"><span class="h-ic">${icon("clock", 17)}</span><h3 style="margin:0">처리할 요청</h3>${pend.length ? `<span class="dot-new">${pend.length}</span>` : ""}</div>
          <div style="margin-top:8px">${pend.length ? pend.map((b) => bookingLine(b)).join("") : '<div class="muted">새 요청이 없습니다.</div>'}</div></div>
        <div class="card"><h3 style="margin:0 0 8px">다가오는 확정 일정</h3>
          ${mineUp.length ? mineUp.map((b) => bookingLine(b)).join("") : '<div class="muted">확정된 일정이 없습니다.</div>'}
          ${mineDone.length ? `<details style="margin-top:10px"><summary class="muted">최근 완료한 면접 ${mineDone.length}건</summary>
            <div style="margin-top:6px">${mineDone.map((b) => bookingLine(b)).join("")}</div>
            <div class="muted" style="font-size:.82rem">되돌리려면 눌러서 '완료 취소'</div></details>` : ""}
          <details style="margin-top:10px"><summary class="muted">일정이 없는 ${isAdmin ? "" : "담당 "}학생·차수 ${missing.length}건</summary>
            <div style="max-height:260px;overflow-y:auto;margin-top:6px">${missing.map(({ s, sg, who }) => `<div class="row sc-miss"><span class="sc-chip s${sg.key}">${sg.short}</span>${esc(s.name)} <span class="muted">${esc(s.studentNo)}${who ? ` · ${esc(who.join("·"))} 선생님 남음` : ""}</span><div class="spacer"></div>
              <button class="btn-sm" data-newfor="${esc(s.studentNo)}" data-stage="${sg.key}"${who && who.length === 1 ? ` data-with="${esc(who[0])}"` : ""}>일정 잡기</button></div>`).join("") || '<div class="muted">모두 신청됨</div>'}</div>
          </details></div></div>`;
    }
    $$("[data-bid]", box).forEach((el) => {
      el.onclick = () => openDetail(el.dataset.bid);
      // 줄(div)은 키보드로도 열 수 있게
      if (el.tagName !== "BUTTON") el.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openDetail(el.dataset.bid); } };
    });
    $$("[data-new]", box).forEach((el) => el.onclick = () => {
      setShade(el.dataset.with ? `3:${el.dataset.with}` : el.dataset.new);
      render(); $("#scGrid", root).scrollIntoView({ behavior: "smooth", block: "start" });
      toast(el.dataset.with ? `달력에서 흰 칸을 눌러 ${el.dataset.with} 선생님과 신청하세요.` : "달력에서 흰 칸을 눌러 신청하세요.");
    });
    $$("[data-newfor]", box).forEach((el) => el.onclick = () => openForm({ studentNo: el.dataset.newfor, stage: Number(el.dataset.stage), date: isoDay(), block: "", withT: el.dataset.with || "" }));
  }

  /** 학생: 담당이 아닌 선생님이 제안한 '추가 지도' 일정 (있을 때만 카드 하나) — 수락·거절은 [자세히]에서 */
  function extraCard() {
    const list = st.bookings.filter((b) => Number(b.stage) === 4 && ACTIVE(b.status)).sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
    if (!list.length) return "";
    const need = needMine().filter((x) => Number(x.stage) === 4);
    const allDone = list.every(DONE);
    const tone = allDone ? "done" : "now";
    const tag = need.length ? "응답 필요" : allDone ? "완료" : list.some((b) => b.status === "requested") ? "요청 중" : "확정";
    return `<div class="card sc-stage sc-extra ${tone}"><div class="st-h"><span class="st-num">+</span><b>추가 지도</b><span class="spacer"></span><span class="st-tag">${tag}</span></div>
      <div class="st-who">담당 밖 선생님이 잡아 준 모의면접</div>
      ${list.map((b) => `<div class="st-part"><div class="st-pt"><div class="st-pw">${esc((b.teachers || []).join(" · "))} 선생님 · ${DONE(b) ? "완료" : b.status === "confirmed" ? "확정" : "요청 중"}</div>
        <div class="st-when"><b>${timeText(b)}</b></div><div class="st-room">${esc(b.room || "장소 미정")}${b.status === "requested" ? ` · 대기: ${esc(waiting(b))}` : ""}</div>
        ${need.some((x) => x.id === b.id) ? '<div><span class="badge badge-red">내 응답 필요</span></div>' : ""}</div>
        <button class="btn-sm" data-bid="${b.id}">자세히</button></div>`).join("")}</div>`;
  }
  function busyFor(names, date, blockKey) {
    const dow = String(toDate(date).getDay());
    return names.filter((t) => { const av = st.avail[t]; return av && ((av.weekly?.[dow] || []).includes(blockKey) || (av.dates?.[date] || []).includes(blockKey)); });
  }
  function shadeNames() {
    if (isStudent) return st.shadeStage === 3 && st.shadeWith ? [st.shadeWith] : stageTeachers(opts.student, st.shadeStage);
    if (st.fTeacher) return [st.fTeacher];
    return isAdmin && me === "관리자" ? [] : [me];
  }

  function chipHtml(id, x) {
    const own = isStudent ? x.no === opts.student.studentNo : (x.teachers || []).includes(me);
    const s = studentByNo(x.no);
    const name = isStudent ? (own ? opts.student.name : `${x.cls ? x.cls + " " : ""}${x.nm}`) : `${s?.name || x.nm}`;
    return `<div class="sc-chip s${x.stage} ${x.status === "requested" ? "req" : ""} ${own ? "own" : ""}" data-chip="${id}" title="${esc(`${x.start}–${x.end} ${stageShort(x.stage)} · ${name} · ${(x.teachers || []).join(", ")} · ${x.room || "장소 미정"}${x.status === "requested" ? " · 요청 중" : ""}`)}">
      <span class="t">${x.start}</span> ${stageShort(x.stage)} ${esc(name)}<span class="sub">${esc((x.teachers || []).join("·"))}${x.room ? " · " + esc(x.room) : ""}</span></div>`;
  }
  function cellItems(date, blk) {
    const items = st.days[date] || {};
    return Object.entries(items).filter(([, x]) => ACTIVE(x.status) && x.block === blk.key
      && (isStudent || ((!st.fTeacher || (x.teachers || []).includes(st.fTeacher)) && (!st.fRoom || normRoom(x.room) === normRoom(st.fRoom))
        && (!st.fMine || (x.teachers || []).includes(me)))))
      .sort((a, b) => a[1].start.localeCompare(b[1].start));
  }

  function renderGrid() {
    const dates = visibleDates();
    const today = isoDay();
    const shown = st.view === "day" ? [dates[Math.min(st.dayIdx, dates.length - 1)]] : dates;
    const first = toDate(dates[0]), last = toDate(dates[dates.length - 1]);
    $("#scRange", root).textContent = st.view === "day" ? fmtDay(shown[0]) : `${first.getMonth() + 1}/${first.getDate()} – ${last.getMonth() + 1}/${last.getDate()}`;
    $$("[data-view]", root).forEach((b) => b.classList.toggle("active", b.dataset.view === st.view));
    const names = shadeNames();
    $("#scGrid", root).innerHTML = `<table class="sc-grid ${st.view}"><thead><tr><th class="sc-blk"></th>${shown.map((d) => {
      const x = toDate(d);
      return `<th class="${d === today ? "today" : ""}">${x.getMonth() + 1}/${x.getDate()} (${WEEK[x.getDay()]})</th>`;
    }).join("")}</tr></thead><tbody>${st.cfg.blocks.map((blk) => `<tr><th class="sc-blk">${esc(blk.label)}<small>${blk.start}–${blk.end}</small></th>${shown.map((d) => {
      const past = d < today;
      const busy = names.length ? busyFor(names, d, blk.key) : [];
      // 3차처럼 선생님이 두 분이면 두 분 모두 안 될 때만 빗금 (한 분만 되면 그분과 신청할 수 있음)
      const allBusy = busy.length && busy.length === names.length;
      const tip = !busy.length ? "" : allBusy ? `${busy.join(", ")} 선생님 불가` : `${busy.join(", ")} 선생님 불가 · ${names.filter((t) => !busy.includes(t)).join(", ")} 선생님만 가능`;
      const items = cellItems(d, blk);
      return `<td class="sc-cell ${past ? "past" : ""} ${allBusy ? "busy" : ""}" data-date="${d}" data-block="${blk.key}" ${tip ? `title="${esc(tip)}"` : ""}>
        ${items.map(([id, x]) => chipHtml(id, x)).join("")}${!past ? '<span class="sc-plus">+</span>' : ""}</td>`;
    }).join("")}</tr>`).join("")}</tbody></table>`;
    $$(".sc-cell", root).forEach((td) => td.onclick = (e) => {
      if (e.target.closest("[data-chip]")) return;
      if (td.classList.contains("past") && !isAdmin) return toast("지난 날짜에는 일정을 잡을 수 없어요.", "error");
      openForm({ date: td.dataset.date, block: td.dataset.block, stage: isStudent ? st.shadeStage : undefined, withT: isStudent && st.shadeStage === 3 ? st.shadeWith : "" });
    });
    $$("[data-chip]", root).forEach((el) => el.onclick = () => {
      const id = el.dataset.chip;
      const x = Object.values(st.days).map((it) => it[id]).find(Boolean);
      if (isStudent && x && x.no !== opts.student.studentNo) {
        return toast(`${x.start}–${x.end} · ${stageShort(x.stage)} · ${(x.teachers || []).join(", ")} 선생님 · ${x.room || "장소 미정"}${x.status === "requested" ? " (요청 중)" : ""}`, "ok", 5000);
      }
      openDetail(id);
    });
  }

  // ---------- 모달 ----------
  function modal(title, html) {
    $("#mTitle").textContent = title;
    $("#mBody").innerHTML = html;
    const m = $("#modal .modal"); if (m) m.style.maxWidth = "680px";
    $("#modal").hidden = false; $("#modal").scrollTop = 0;
    return $("#mBody");
  }
  const close = () => { $("#modal").hidden = true; };

  // 신청·제안 폼 (새 일정 또는 시간 변경)
  function openForm({ booking = null, date, block, stage, studentNo, withT = "" }) {
    const b0 = booking;
    const canPickStudent = !isStudent && !b0;
    // 선생님은 모든 학생에게 제안할 수 있음 — 담당 차수가 아니면 '추가 지도'(상대 = 나)만 (2026-11-27)
    // (2026-11-30) 관리자는 추가 지도를 맡을 선생님을 골라서 잡을 수 있음 (선생님 계정은 그대로 '나'만)
    const extraNames = !isAdmin ? [] : [...new Set([...(opts.getStaff?.() || []).map((t) => t.name), me].filter((n) => n && n !== "관리자"))].sort((a, b) => a.localeCompare(b, "ko"));
    const canExtra = !isStudent && (isAdmin ? extraNames.length > 0 : !!me && me !== "관리자");
    const stuList = isStudent ? [opts.student] : students().filter((s) => isAdmin || canExtra || BOOK_STAGES.some((sg) => stageTeachers(s, sg.key).includes(me)));
    if (!isStudent && !stuList.length) return toast("배정된 담당 학생이 없습니다. (관리자는 모든 학생 가능)", "error");
    let sNo = b0?.studentNo || studentNo || (isStudent ? opts.student.studentNo : "");
    const body = modal(b0 ? "시간 변경 제안" : isStudent ? "모의면접 신청" : "일정 잡기", `<form id="bkF">
      ${b0 ? `<div class="notice">지금 일정: <b>${timeText(b0)}</b> · ${esc(b0.room || "장소 미정")} ${statusBadge(b0.status)}<br><span class="muted">바꾸면 상대방이 다시 수락해야 확정됩니다.${isStudent ? "" : " 장소만 바꾸면 수락은 그대로이고 학생에게 알림만 가요."}</span></div>` : ""}
      <div class="grid grid-2" style="gap:0 14px">
        ${isStudent ? "" : `<div class="field"><label>학생 *</label><select name="studentNo" ${canPickStudent ? "" : "disabled"}>
          <option value="">— 학생 선택 —</option>${stuList.map((s) => `<option value="${esc(s.studentNo)}" ${s.studentNo === sNo ? "selected" : ""}>${esc(s.studentNo)} ${esc(s.name)}</option>`).join("")}</select></div>`}
        <div class="field"><label>차수 *</label><select name="stage" ${b0 ? "disabled" : ""}></select><div id="bkStageHint" class="sc-stage-hint" hidden></div></div>
        <div class="field"><label>날짜 *</label><input type="date" name="date" value="${esc(b0?.date || date || isoDay())}" required></div>
        <div class="field"><label>칸 (교시) *</label><select name="block">${st.cfg.blocks.map((x) => `<option value="${x.key}" ${x.key === (b0?.block || block) ? "selected" : ""}>${esc(x.label)} (${x.start}–${x.end})</option>`).join("")}</select></div>
      </div>
      ${isAdmin && !b0 ? `<div class="field" id="bkExtraF" hidden><label>추가 지도 선생님 *</label><select name="extraT">
        <option value="">— 선생님 선택 —</option>${extraNames.map((n) => `<option value="${esc(n)}" ${n === me ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></div>` : ""}
      <div class="field" id="bkWithF" hidden><label>함께할 선생님</label><select name="with"></select><div id="bkWithHint" class="sc-stage-hint" hidden></div></div>
      <div class="field"><label>시간 *</label><div id="bkSlots" class="sc-slots"></div></div>
      <div class="field"><label>장소</label><select name="room"></select>
        <input name="roomOther" placeholder="장소 직접 입력 (예: 3-2 교실)" style="margin-top:6px" hidden>
        <div class="muted" id="bkRoomHint" style="margin-top:4px"></div></div>
      <div class="field"><label>메시지 (선택)</label><input name="memo" maxlength="200" placeholder="${isStudent ? "예: 이 시간이 어려우면 다른 시간 제안 부탁드려요" : "예: 생기부 출력해서 오세요"}"></div>
      <div id="bkTeachers" class="muted" style="margin-bottom:8px"></div>
      <div id="bkWarn"></div>
      ${isAdmin ? `<label class="inline-check" style="margin-bottom:12px"><input type="checkbox" name="force"> 상대 수락 없이 바로 확정 (관리자)</label>` : ""}
      <div class="row"><button class="btn-primary" id="bkSave">${isStudent ? "신청하기" : b0 ? "변경 제안 보내기" : "제안 보내기"}</button><span class="muted" id="bkInfo"></span></div>
    </form>`);
    const f = (n) => $(`[name=${n}]`, body);
    let chosen = null;

    const curStudent = () => isStudent ? opts.student : studentByNo(isStudent ? "" : (f("studentNo")?.value || sNo));
    // 학생 신청: 고른 날짜·칸에 선생님이 '불가'로 표시한 차수는 '이 시간 불가'로 흐리게 하고 고를 수 없게 한다.
    // (저장 규칙은 그대로 — 표시만 미리 보여 준다) 원래 고른 차수가 안 되면 되는 차수를 자동으로 골라 둔다.
    let stageWant = b0?.stage || stage || 1;
    function fillStages() {
      const s = curStudent();
      const sel = f("stage");
      const want = b0?.stage || stageWant;
      const d = f("date")?.value, bk = f("block")?.value;
      const busyStage = (k) => {
        if (!(isStudent && !b0 && s && d && bk)) return false;
        const ts = stageTeachers(s, k);
        return ts.length > 0 && busyFor(ts, d, bk).length === ts.length;
      };
      sel.innerHTML = BOOK_STAGES.map((sg) => {
        const ts = s ? stageTeachers(s, sg.key) : [];
        const off = ts.length && busyStage(sg.key);
        const allowed = ts.length && !off && (isStudent || isAdmin || ts.includes(me));
        return `<option value="${sg.key}" ${allowed ? "" : "disabled"} ${sg.key === want ? "selected" : ""}>${sg.label}${ts.length ? ` · ${ts.join(", ")}` : " (배정 없음)"}${off ? " (이 시간 불가)" : ""}</option>`;
      }).join("") + (isStudent ? "" : `<option value="4" ${canExtra || (b0 && Number(b0.stage) === 4) ? "" : "disabled"} ${want === 4 ? "selected" : ""}>추가 지도${isAdmin && canExtra ? " · 선생님 고르기" : canExtra ? ` · ${esc(me)}` : " (교사 계정만)"}</option>`);
      let moved = null;
      if (sel.selectedOptions[0]?.disabled) {
        const ok = [...sel.options].find((o) => !o.disabled);
        if (ok) { sel.value = ok.value; if (ts0(want) && busyStage(want)) moved = Number(ok.value); }
      }
      const hint = $("#bkStageHint", body);
      if (hint) {
        const hasAny = BOOK_STAGES.some((sg) => (s ? stageTeachers(s, sg.key) : []).length);
        const allOff = isStudent && !b0 && hasAny && BOOK_STAGES.every((sg) => !(s ? stageTeachers(s, sg.key) : []).length || busyStage(sg.key));
        hint.hidden = !(moved || allOff);
        hint.className = "sc-stage-hint" + (allOff ? " off" : "");
        hint.innerHTML = allOff ? "이 시간은 모든 차수 선생님이 안 돼요. 달력에서 다른 칸을 골라 주세요."
          : moved ? `${want}차 선생님이 이 시간에 안 돼서, 되는 <b>${moved}차</b>를 골라 두었어요.` : "";
      }
    }
    const ts0 = (k) => { const s = curStudent(); return s ? stageTeachers(s, k).length : 0; };
    // 3차 선생님이 두 분이면 '두 분 함께 / 한 분만' 고르기. 처음엔 아직 일정이 없는 선생님 쪽,
    // 고른 시간에 한 분이 안 되면 되는 분만 자동으로 (직접 고른 뒤에는 그대로 둠)
    let withPick = withT || "", withPicked = !!withT;
    function fillWith() {
      const box = $("#bkWithF", body), sel = f("with"), hint = $("#bkWithHint", body);
      const s = curStudent(), stageN = Number(f("stage").value);
      const ts = s ? stageTeachers(s, stageN) : [];
      if (b0 || stageN !== 3 || ts.length < 2) { box.hidden = true; sel.innerHTML = ""; hint.hidden = true; return; }
      box.hidden = false;
      const d = f("date").value, bk = f("block").value;
      const busy = d && bk ? busyFor(ts, d, bk) : [];
      const left = stageLeft(s, 3, st.bookings.filter((b) => b.studentNo === s.studentNo && ACTIVE(b.status)));
      const staffOnly = !isStudent && !isAdmin;   // 선생님은 자기가 들어가는 것만
      const list = [{ v: "*", names: ts, t: `두 분 함께 (${ts.join(" · ")})` }, ...ts.map((t) => ({ v: t, names: [t], t: `${t} 선생님만` }))];
      list.forEach((o) => {
        o.busy = o.names.filter((t) => busy.includes(t));
        o.ok = (!staffOnly || o.names.includes(me)) && !(isStudent && o.busy.length);
        const done = o.v !== "*" && !left.includes(o.v) && left.length < ts.length;
        o.label = o.t + (o.busy.length ? ` · ${o.v === "*" ? o.busy.join("·") + " 선생님 " : ""}이 시간 불가` : "") + (done ? " · 이미 일정 있음" : "");
      });
      let want = withPick || (left.length === 1 ? left[0] : "*");
      let moved = "";
      if (!withPicked && want === "*" && busy.length === 1) {
        const other = ts.find((t) => !busy.includes(t));
        if (list.find((o) => o.v === other)?.ok) { moved = other; want = other; }
      }
      if (!list.find((o) => o.v === want)?.ok) want = list.find((o) => o.ok)?.v || want;
      sel.innerHTML = list.map((o) => `<option value="${esc(o.v)}" ${o.ok ? "" : "disabled"} ${o.v === want ? "selected" : ""}>${esc(o.label)}</option>`).join("");
      sel.value = want;
      hint.hidden = !moved;
      hint.innerHTML = moved ? `${esc(busy[0])} 선생님이 이 시간에 안 돼서 <b>${esc(moved)} 선생님만</b> 골라 두었어요. 두 분이 따로 면접해도 돼요.` : "";
    }
    const fillExtra = () => { const box = $("#bkExtraF", body); if (box) box.hidden = Number(f("stage").value) !== 4; };
    // 이 일정에 들어갈 선생님 (시간 변경 제안은 원래 일정 그대로)
    function pickTeachers(s, stageN) {
      if (b0) return [...(b0.teachers || [])];
      if (stageN === 4) { if (!canExtra) return []; if (!isAdmin) return [me]; const v = f("extraT")?.value; return v ? [v] : []; }
      const ts = s ? stageTeachers(s, stageN) : [];
      const v = f("with")?.value;
      return stageN === 3 && ts.length > 1 && v && v !== "*" && ts.includes(v) ? [v] : ts;
    }
    function fillRooms() {
      const sel = f("room");
      const cur = b0?.room || "";
      const names = roomNames(st.cfg.rooms);
      const inList = !cur || names.includes(cur) || isRemoteRoom(cur);
      sel.innerHTML = `<option value="">미정 (${isStudent ? "선생님과 협의" : "나중에 정함"})</option>` +
        `<option value="${REMOTE_ROOM}" ${isRemoteRoom(cur) ? "selected" : ""}>${REMOTE_ROOM}</option>` +
        st.cfg.rooms.map((r) => {
          const lim = roomLimitText(r, st.cfg.blocks);
          return `<option value="${esc(r.name)}" ${r.name === cur ? "selected" : ""} title="${esc(r.note || lim)}">${esc(r.name)}</option>`;
        }).join("") +
        (isStudent ? (inList ? "" : `<option value="${esc(cur)}" selected>${esc(cur)}</option>`) : `<option value="__other" ${inList ? "" : "selected"}>기타 (직접 입력)</option>`);
      if (!isStudent && !inList) { f("roomOther").hidden = false; f("roomOther").value = cur; }
      sel.onchange = () => { f("roomOther").hidden = sel.value !== "__other"; check(); };
      markRooms();
    }
    // 고른 날짜·칸에 못 쓰는 교실은 '이 시간 불가'로 표시하고 고를 수 없게
    function markRooms() {
      const sel = f("room"), d = f("date").value, bk = f("block").value;
      [...sel.options].forEach((o) => {
        if (!o.value || o.value === "__other") return;
        const base = o.dataset.base || (o.dataset.base = o.textContent);
        const off = roomOff(st.cfg, o.value, d, bk);
        o.textContent = off ? `${base} · 이 시간 불가` : base;
        o.disabled = !!off && o.value !== sel.value && !isAdmin;   // 관리자는 경고만 보고 고를 수 있음
      });
      const r = st.cfg.rooms.find((x) => x.name === sel.value);
      const lim = r ? roomLimitText(r, st.cfg.blocks) : "";
      const hint = $("#bkRoomHint", body);
      if (hint) hint.innerHTML = isRemoteRoom(sel.value) ? `ℹ️ 앱 안에서 영상 통화로 해요. 시간이 되면 ${isStudent ? "앱 홈 맨 위의 [참여]를 눌러요 (카메라·마이크 필요)" : "일정의 [원격 면접 시작]을 누르면 학생 화면에 [참여]가 떠요"}`
        : lim ? `ℹ️ ${esc(r.name)}: ${esc(r.note || lim)}` : "";
    }
    const roomVal = () => f("room").value === "__other" ? f("roomOther").value.trim() : f("room").value;

    async function check() {
      const s = curStudent();
      const stageN = Number(f("stage").value);
      const blk = st.cfg.blocks.find((x) => x.key === f("block").value);
      const d = f("date").value;
      const teachers = pickTeachers(s, stageN);
      fillExtra();
      $("#bkTeachers", body).textContent = teachers.length ? `상대: ${teachers.join(", ")} 선생님${isStudent ? "" : " · " + (s?.name || "") + " 학생"}` : "";
      markRooms();
      if (!d || !blk) return;
      if (!(d in st.days)) {
        try { const snap = await getDoc(doc(db, "days", d)); st.days[d] = snap.exists() ? (snap.data().items || {}) : {}; } catch (e) { showError(e, "날짜 일정 확인"); }
      }
      const slots = slotOptions(blk, stageN);
      const base = { studentNo: s?.studentNo || "", teachers, date: d, block: blk.key, room: roomVal() };
      const ctx = { avail: st.avail, actor: me, isAdmin, student: s, bookingId: b0?.id || "", cfg: st.cfg };
      const res = slots.map((sl) => ({ sl, c: findConflicts({ ...base, ...sl }, st.days[d], ctx) }));
      if (!chosen || !res.some((r) => r.sl.start === chosen.start && r.sl.end === chosen.end)) {
        const same = b0 && b0.date === d && b0.block === blk.key ? res.find((r) => r.sl.start === b0.start) : null;
        chosen = (same || res.find((r) => !r.c.some((x) => x.hard)) || res[0])?.sl || null;
      }
      $("#bkSlots", body).innerHTML = res.map(({ sl, c }) => {
        const hard = c.some((x) => x.hard);
        return `<label class="sc-slot ${hard ? "bad" : ""} ${chosen && chosen.start === sl.start ? "on" : ""}"><input type="radio" name="slot" value="${sl.start}" ${chosen && chosen.start === sl.start ? "checked" : ""}> ${sl.start}–${sl.end}${hard ? " · 불가" : ""}</label>`;
      }).join("") || '<span class="muted">이 칸에 들어갈 시간이 없습니다.</span>';
      $$("[name=slot]", body).forEach((r) => r.onchange = () => { chosen = slots.find((x) => x.start === r.value); check(); });
      const cur = res.find((r) => chosen && r.sl.start === chosen.start);
      const cs = cur ? cur.c : [];
      $("#bkWarn", body).innerHTML = cs.map((x) => `<div class="sc-warn ${x.hard ? "hard" : ""}">${x.hard ? "⛔" : "⚠️"} ${esc(x.msg)}</div>`).join("");
      $("#bkSave", body).disabled = !teachers.length || !chosen || (cs.some((x) => x.hard) && !(isAdmin && f("force")?.checked));
    }

    if (f("studentNo")) f("studentNo").onchange = () => { sNo = f("studentNo").value; withPick = ""; withPicked = false; fillStages(); fillWith(); check(); };
    fillStages(); fillWith(); fillRooms();
    f("stage").onchange = () => { stageWant = Number(f("stage").value) || stageWant; chosen = null; fillStages(); fillWith(); check(); };
    ["date", "block"].forEach((n) => f(n).onchange = () => { chosen = null; fillStages(); fillWith(); check(); });
    f("with").onchange = () => { withPick = f("with").value; withPicked = true; chosen = null; check(); };
    if (f("extraT")) f("extraT").onchange = () => { chosen = null; check(); };
    f("roomOther").oninput = () => check();
    if (f("force")) f("force").onchange = check;
    check();

    $("#bkF", body).onsubmit = async (e) => {
      e.preventDefault();
      const s = curStudent();
      if (!s) return toast("학생을 선택하세요.", "error");
      if (f("room").value === "__other" && !f("roomOther").value.trim()) return toast("장소를 입력하세요.", "error");
      const stageN = Number(f("stage").value);
      const teachers = pickTeachers(s, stageN);
      const blk = st.cfg.blocks.find((x) => x.key === f("block").value);
      const force = isAdmin && f("force")?.checked;
      const need = [...teachers, "student"];
      const actorKey = isStudent ? "student" : teachers.includes(me) ? me : "관리자";
      const next = {
        studentNo: s.studentNo, studentName: s.name, cls: s.cls || "", studentUid: s.uid || "",
        stage: stageN, teachers, need,
        date: f("date").value, block: blk.key, start: chosen.start, end: chosen.end, room: roomVal(),
        memo: f("memo").value.trim(),
        approvedBy: force ? need : actorKey === "관리자" ? [] : [actorKey],
        status: force ? "confirmed" : "requested",
        proposedBy: actorKey, updatedAtMs: Date.now(), updatedBy: isStudent ? s.name : me
      };
      if (!b0) Object.assign(next, { requestedBy: actorKey, createdAtMs: Date.now() });
      // 경고(비차단)는 한 번 더 묻기
      const warns = findConflicts(next, st.days[next.date], { avail: st.avail, actor: me, isAdmin, student: s, bookingId: b0?.id || "", cfg: st.cfg });
      const hard = warns.filter((x) => x.hard);
      if (hard.length && !force) return toast(hard[0].msg, "error");
      if (warns.length && !confirm(warns.map((x) => "• " + x.msg).join("\n") + "\n\n그래도 진행할까요?")) return;
      $("#bkSave", body).disabled = true;
      // 교사가 기존 일정의 장소만 바꿨으면 제안이 아니라 '장소 변경' (수락 유지 · 학생 안내)
      if (b0 && !isStudent && !force && ACTIVE(b0.status) && ["date", "block", "start", "end"].every((k) => b0[k] === next[k]) && normRoom(b0.room || "") !== normRoom(next.room || "")) {
        try { await changeRoom(b0, next.room || "", next.memo); close(); toast("장소를 바꿨어요. 학생에게 알림이 가요."); await refresh(); }
        catch (err) { if (err.conflict) toast(err.message, "error", 7000); else showError(err, "장소 바꾸기"); $("#bkSave", body).disabled = false; }
        return;
      }
      try {
        await commit(b0?.id || null, next, force ? "관리자 확정" : b0 ? "시간 변경 제안" : isStudent ? "신청" : "일정 제안", { force, expectMs: b0?.updatedAtMs });
        close();
        toast(force ? "확정했습니다." : isStudent ? "신청했습니다. 선생님이 수락하면 확정돼요." : "제안을 보냈습니다. 상대가 수락하면 확정돼요.");
        await refresh();
        // 방금 신청·제안한 직후가 '알림을 받고 싶은' 순간이라, 이때 한 번만 물어본다
        try { opts.onBooked?.(); } catch (_) {}
      } catch (err) { if (err.conflict) { toast(err.message, "error", 7000); delete st.days[next.date]; check(); } else showError(err, "일정 저장"); $("#bkSave", body).disabled = false; }
    };
  }

  // 트랜잭션: 일정 문서 + 날짜별 요약 + 로그를 한 번에. 저장 직전에 다시 겹침 검사
  async function commit(id, data, action, { force = false, expectMs = null, roomOnly = false } = {}) {
    const ref = id ? doc(db, "bookings", id) : doc(collection(db, "bookings"));
    const bid = ref.id;
    const now = Date.now();
    let saved;
    await runTransaction(db, async (tx) => {
      const curSnap = id ? await tx.get(ref) : null;
      const cur = curSnap && curSnap.exists() ? curSnap.data() : null;
      if (id && !cur) throw Object.assign(new Error("일정이 삭제되었습니다. 새로고침하세요."), { conflict: true });
      if (id && expectMs && cur.updatedAtMs !== expectMs) throw Object.assign(new Error("그 사이 다른 사람이 이 일정을 바꿨습니다. 새로고침한 뒤 다시 하세요."), { conflict: true });
      const next = { ...(cur || {}), ...data, updatedAtMs: now };
      const dates = [...new Set([cur && ACTIVE(cur.status) ? cur.date : null, ACTIVE(next.status) ? next.date : null].filter(Boolean))];
      const dayItems = {};
      for (const d of dates) { const s = await tx.get(doc(db, "days", d)); dayItems[d] = s.exists() ? (s.data().items || {}) : {}; }
      // 시간·장소가 그대로이고 이미 자리를 잡고 있던 일정(수락·확정)은 다시 검사하지 않음
      const sameSlot = cur && ACTIVE(cur.status) && ["date", "start", "end", "room"].every((k) => cur[k] === next[k]);
      // 완료 표시된 일정을 다른 날짜·시간으로 옮기면 '다시 잡은 면접'이므로 완료를 푼다.
      // (그대로 두면 미래 일정인데도 '다가오는 일정'에서 빠져 버린다)
      // (장소만 바뀐 것은 같은 면접이므로 완료를 그대로 둔다)
      const slotMoved = cur && ["date", "start", "end"].some((k) => cur[k] !== next[k]);
      if (cur && cur.done === true && slotMoved && data.done === undefined) { next.done = false; next.doneAtMs = 0; }
      if (ACTIVE(next.status) && !force && !sameSlot) {
        const list = roomOnly ? roomConflicts(next, dayItems[next.date], { isAdmin, bookingId: bid, cfg: st.cfg })
          : findConflicts(next, dayItems[next.date], { avail: st.avail, actor: me, isAdmin, bookingId: bid, cfg: st.cfg });
        const hard = list.filter((x) => x.hard);
        if (hard.length) throw Object.assign(new Error("방금 다른 일정이 먼저 잡혔어요: " + hard[0].msg), { conflict: true });
      }
      tx.set(ref, next);
      for (const d of dates) {
        const items = { ...dayItems[d] };
        delete items[bid];
        if (ACTIVE(next.status) && next.date === d) {
          items[bid] = { no: next.studentNo, nm: maskName(next.studentName), cls: next.cls || "", stage: next.stage, teachers: next.teachers,
            block: next.block, start: next.start, end: next.end, room: next.room || "", status: next.status };
        }
        tx.set(doc(db, "days", d), { items, lastId: bid, updatedAtMs: now });
      }
      const s = studentByNo(next.studentNo);
      tx.set(doc(collection(db, "bookingLogs")), {
        atMs: now, bookingId: bid, action, by: isStudent ? `${next.studentName}(학생)` : me === "관리자" ? "관리자" : `${me} 선생님`,
        byRole: role, studentNo: next.studentNo, studentName: next.studentName, cls: next.cls || "", studentUid: next.studentUid || "",
        stage: next.stage, teachers: next.teachers, date: next.date, block: next.block, blockLabel: blockLabel(next.block),
        start: next.start, end: next.end, room: next.room || "", status: next.status, memo: data.memo ?? next.memo ?? "",
        meetingType: defaultMeetingType(s),
        waiting: next.status === "requested" ? (next.need || []).filter((n) => !(next.approvedBy || []).includes(n)).map(who).join(", ") : ""
      });
      saved = { id: bid, ...next };
    });
    pingScheduleSync(st.cfg.syncUrl);
    return saved;
  }

  // ---- 장소 바꾸기 (교사·관리자) — 수락은 그대로, 학생과 함께하는 선생님에게 알림만
  async function changeRoom(b, room, memo = "") {
    const old = b.room || "";
    if (normRoom(old) === normRoom(room)) { toast("장소가 그대로예요."); return false; }
    await commit(b.id, { room, memo: memo || `장소 ${old || "미정"} → ${room || "미정"}`, updatedBy: me }, "장소 변경", { expectMs: b.updatedAtMs, roomOnly: true });
    const stg = stageShort(b.stage), tag = `room_${b.id}`;
    const text = `${timeText(b)} · ${old || "미정"} → ${room || "미정"}`;
    const staff = opts.getStaff?.() || [];
    await Promise.all([
      queueNotify({ key: b.studentNo, title: `${stg} 모의면접 장소가 바뀌었어요`, body: text, url: "student.html#schedule", tag }),
      ...(b.teachers || []).filter((t) => t !== me).map((t) => {
        const sid = staff.find((x) => x.name === t)?.id;
        return sid ? queueNotify({ role: "staff", key: sid, title: `${maskName(b.studentName)} 학생 ${stg} 장소가 바뀌었어요`, body: text, url: "teacher.html", tag }) : null;
      })
    ]);
    return true;
  }
  function openRoom(b) {
    const cur = b.room || "", names = roomNames(st.cfg.rooms), inList = !cur || names.includes(cur) || isRemoteRoom(cur);
    const others = (b.teachers || []).filter((t) => t !== me);
    const body = modal("장소 바꾸기", `<form id="rmF">
      <div class="notice"><b>${timeText(b)}</b> · 지금 장소 <b>${esc(cur || "미정")}</b> ${statusBadge(b.status)}<br>
        <span class="muted">장소만 바꾸면 수락은 그대로예요. 학생${others.length ? `과 ${esc(others.join("·"))} 선생님` : ""}에게 알림이 가요.</span></div>
      <div class="field"><label>새 장소</label><select name="room">
        <option value="">미정</option><option value="${REMOTE_ROOM}" ${isRemoteRoom(cur) ? "selected" : ""}>${REMOTE_ROOM}</option>${st.cfg.rooms.map((r) => {
          const off = roomOff(st.cfg, r.name, b.date, b.block);
          return `<option value="${esc(r.name)}" ${r.name === cur ? "selected" : ""} ${off && !isAdmin && r.name !== cur ? "disabled" : ""}>${esc(r.name)}${off ? " · 이 시간 불가" : ""}</option>`;
        }).join("")}<option value="__other" ${inList ? "" : "selected"}>기타 (직접 입력)</option></select>
        <input name="roomOther" placeholder="장소 직접 입력 (예: 3-2 교실)" style="margin-top:6px" value="${inList ? "" : esc(cur)}" ${inList ? "hidden" : ""}></div>
      <div class="field"><label>학생에게 남길 말 (선택)</label><input name="memo" maxlength="200" placeholder="예: 교실 공사로 장소를 옮겼어요"></div>
      <div class="row"><button class="btn-primary" id="rmSave">장소 바꾸기</button><button type="button" id="rmCancel">취소</button></div></form>`);
    const sel = $("[name=room]", body), other = $("[name=roomOther]", body);
    sel.onchange = () => { other.hidden = sel.value !== "__other"; };
    $("#rmCancel", body).onclick = () => openDetail(b.id);
    $("#rmF", body).onsubmit = async (e) => {
      e.preventDefault();
      const room = sel.value === "__other" ? other.value.trim() : sel.value;
      if (sel.value === "__other" && !room) return toast("장소를 입력하세요.", "error");
      $("#rmSave", body).disabled = true;
      try {
        if (await changeRoom(b, room, $("[name=memo]", body).value.trim())) { close(); toast("장소를 바꿨어요. 학생에게 알림이 가요."); await refresh(); }
        else $("#rmSave", body).disabled = false;
      } catch (err) { $("#rmSave", body).disabled = false; if (err.conflict) toast(err.message, "error", 7000); else showError(err, "장소 바꾸기"); }
    };
  }

  // 일정 상세 + 수락/거절/취소
  async function openDetail(id) {
    let b = st.bookings.find((x) => x.id === id);
    try { const s = await getDoc(doc(db, "bookings", id)); if (s.exists()) b = { id, ...s.data() }; } catch (e) { if (!b) return showError(e, "일정 열기"); }
    if (!b) return toast("일정을 찾을 수 없습니다.", "error");
    const s = studentByNo(b.studentNo);
    // 이 일정에 이름이 올라간 선생님이면 수락 명단에 없어도 다룰 수 있게 한다
    const part = isStudent || (b.need || []).includes(me) || (b.teachers || []).includes(me) || isAdmin;
    const iApproved = (b.approvedBy || []).includes(me);
    const act = ACTIVE(b.status);
    const canAccept = b.status === "requested" && (b.need || []).includes(me) && !iApproved;
    const body = modal(`${Number(b.stage) === 4 ? "추가 지도" : `${stageShort(b.stage)} 모의면접`} · ${s?.name || b.studentName}`, `
      <dl class="kv">
        <dt>학생</dt><dd>${esc(b.studentNo)} ${esc(s?.name || b.studentName)}</dd>
        <dt>선생님</dt><dd>${esc((b.teachers || []).join(", "))}</dd>
        <dt>일시</dt><dd><b>${timeText(b)}</b></dd>
        <dt>장소</dt><dd>${esc(b.room || "미정")}${isRemoteRoom(b.room) ? `<div class="muted sm">${isStudent ? "시간이 되면 앱 홈 맨 위의 [참여]를 눌러요 (카메라·마이크 필요)" : "시간이 되면 아래 [원격 면접 시작] — 학생 화면에 [참여]가 떠요"}</div>` : ""}</dd>
        <dt>상태</dt><dd>${badgeOf(b)}${DONE(b) ? ' <span class="muted">면접을 마친 일정입니다</span>' : ""}</dd>
        <dt>수락</dt><dd>${(b.need || []).map((n) => `<span class="chip ${(b.approvedBy || []).includes(n) ? "chip-on" : ""}">${esc(who(n))} ${(b.approvedBy || []).includes(n) ? "✓" : "대기"}</span>`).join(" ")}</dd>
        ${b.memo ? `<dt>메시지</dt><dd>“${esc(b.memo)}” <span class="muted">— ${esc(b.updatedBy || "")}</span></dd>` : ""}
      </dl>
      ${part && act ? `<div class="field" style="margin-top:14px"><label>메시지 (선택 · 거절·취소 사유 등)</label><input id="bdMemo" maxlength="200"></div>
      <div class="row">
        ${canAccept ? '<button class="btn-primary" id="bdAccept">수락</button>' : ""}
        <button id="bdChange">시간 변경 제안</button>
        ${!isStudent && !DONE(b) ? '<button id="bdRoom">장소 바꾸기</button>' : ""}
        ${canAccept ? '<button class="btn-danger" id="bdReject">거절</button>' : ""}
        <button class="btn-danger" id="bdCancel">일정 취소</button>
        ${isAdmin && b.status !== "confirmed" ? '<button id="bdForce">바로 확정</button>' : ""}
        <div class="spacer"></div>
        ${!isStudent && b.status === "confirmed" ? (DONE(b)
          ? '<button id="bdUndone">완료 취소</button>'
          : '<button class="btn-primary" id="bdDone">면접 완료</button>') : ""}
        ${!isStudent && b.status === "confirmed" && opts.openMeeting ? '<button id="bdMeet">대면 기록 쓰기</button>' : ""}
      </div>` : ""}
      ${!isStudent && opts.onDetail ? '<div class="row" id="bdRec" style="margin-top:10px"></div>' : ""}
      ${!isStudent ? '<h3 style="margin-top:18px">변경 기록</h3><div id="bdLog" class="muted">불러오는 중…</div>' : ""}`);

    const memo = () => $("#bdMemo", body)?.value.trim() || "";
    const run = async (patch, action, msg, extra = {}) => {
      $$("button", body).forEach((x) => x.disabled = true);
      try {
        await commit(b.id, { ...patch, memo: memo() || (patch.memo ?? ""), updatedBy: isStudent ? (s?.name || b.studentName) : me }, action, { expectMs: b.updatedAtMs, ...extra });
        close(); toast(msg); await refresh();
      } catch (err) { if (err.conflict) toast(err.message, "error", 7000); else showError(err, action); $$("button", body).forEach((x) => x.disabled = false); }
    };
    $("#bdAccept", body)?.addEventListener("click", () => {
      const approvedBy = [...new Set([...(b.approvedBy || []), me])];
      const done = (b.need || []).every((n) => approvedBy.includes(n));
      run({ approvedBy, status: done ? "confirmed" : "requested" }, done ? "확정" : "수락", done ? "확정되었습니다." : "수락했습니다. 다른 분의 수락을 기다립니다.");
    });
    const what = `<b>${esc(s?.name || b.studentName || "")} ${esc(b.studentNo)} · ${stageShort(b.stage)}</b><br>${esc(timeText(b))} · ${esc(b.room || "장소 미정")}`;
    $("#bdReject", body)?.addEventListener("click", async () => {
      if (await confirmBox({ title: "이 요청을 거절할까요?", what, note: "거절하면 그 시간이 다시 비워집니다. 되돌리려면 학생이 다시 신청해야 해요.", yes: "거절하기" }))
        run({ status: "rejected" }, "거절", "거절했습니다.");
    });
    $("#bdCancel", body)?.addEventListener("click", async () => {
      if (await confirmBox({ title: "이 일정을 취소할까요?", what, note: "시간이 비워지고 상대에게도 취소로 보입니다.", yes: "일정 취소" }))
        run({ status: "cancelled" }, "취소", "취소했습니다.");
    });
    $("#bdForce", body)?.addEventListener("click", () => run({ approvedBy: b.need || [], status: "confirmed" }, "관리자 확정", "확정했습니다.", { force: true }));
    $("#bdDone", body)?.addEventListener("click", () => run({ done: true }, "완료", "완료 처리했습니다. 다가오는 일정에서 빠집니다."));
    $("#bdUndone", body)?.addEventListener("click", () => run({ done: false }, "완료 취소", "완료를 취소했습니다."));
    $("#bdChange", body)?.addEventListener("click", () => openForm({ booking: b }));
    $("#bdRoom", body)?.addEventListener("click", () => openRoom(b));
    $("#bdMeet", body)?.addEventListener("click", () => { close(); opts.openMeeting(b); });
    if ($("#bdRec", body)) opts.onDetail(b, $("#bdRec", body), close);   // 선생님 화면: [학생부 보기] 등

    if (!isStudent) {
      try {
        const logs = (await getDocs(query(collection(db, "bookingLogs"), where("bookingId", "==", b.id)))).docs.map((d) => d.data()).sort((x, y) => y.atMs - x.atMs);
        $("#bdLog", body).innerHTML = logs.length ? `<div class="table-wrap"><table><thead><tr><th>시각</th><th>행동</th><th>한 사람</th><th>일시·장소</th><th>메시지</th></tr></thead><tbody>
          ${logs.map((l) => `<tr><td class="nowrap">${fmtDate(l.atMs)}</td><td class="nowrap">${esc(l.action)}</td><td class="nowrap">${esc(l.by)}</td>
            <td>${fmtDay(l.date)} ${l.start}–${l.end} ${esc(l.room || "")}</td><td>${esc(l.memo || "")}</td></tr>`).join("")}</tbody></table></div>` : "기록 없음";
      } catch (e) { $("#bdLog", body).textContent = "기록을 불러오지 못했습니다."; }
    }
  }

  // 오늘 화면의 승인 카드에서 바로: 수락 · 거절(확인 창) · 시간 변경
  async function quick(id, action) {
    let b = st.bookings.find((x) => x.id === id);
    try { const s = await getDoc(doc(db, "bookings", id)); if (s.exists()) b = { id, ...s.data() }; } catch (e) { if (!b) return showError(e, "일정 열기"); }
    if (!b || b.status !== "requested") { toast("이미 처리된 요청이에요.", "error"); return refresh(); }
    if (action === "change") return openForm({ booking: b });
    const s = studentByNo(b.studentNo);
    try {
      if (action === "accept") {
        if (!(b.need || []).includes(me)) return toast("이 요청은 내가 수락할 차례가 아니에요.", "error");
        const approvedBy = [...new Set([...(b.approvedBy || []), me])];
        const done = (b.need || []).every((n) => approvedBy.includes(n));
        await commit(b.id, { approvedBy, status: done ? "confirmed" : "requested", memo: "", updatedBy: me }, done ? "확정" : "수락", { expectMs: b.updatedAtMs });
        toast(done ? "확정되었습니다." : "수락했습니다. 다른 분의 수락을 기다립니다.");
      } else if (action === "reject") {
        const what = `<b>${esc(s?.name || b.studentName || "")} ${esc(b.studentNo)} · ${stageShort(b.stage)}</b><br>${esc(timeText(b))} · ${esc(b.room || "장소 미정")}`;
        if (!await confirmBox({ title: "이 요청을 거절할까요?", what, note: "거절하면 그 시간이 다시 비워집니다. 되돌리려면 학생이 다시 신청해야 해요.", yes: "거절하기" })) return;
        await commit(b.id, { status: "rejected", memo: "", updatedBy: me }, "거절", { expectMs: b.updatedAtMs });
        toast("거절했습니다.");
      }
      await refresh();
    } catch (err) { if (err.conflict) toast(err.message, "error", 7000); else showError(err, "요청 처리"); }
  }

  // 교사 불가 시간 (요일별 수업 교시 + 날짜별 예외)
  async function openAvailability() {
    const staff = opts.getStaff?.() || [];
    let target = isAdmin ? (staff.find((t) => t.name === me) || staff[0]) : staff.find((t) => t.id === opts.staffId) || { id: opts.staffId, name: me };
    if (!target?.id) return toast("교사 명단이 없습니다.", "error");
    const body = modal(isAdmin ? "선생님 불가 시간 설정" : "불가 시간 설정", `<div id="avBox"></div>`);
    const draw = async () => {
      let av = { weekly: {}, dates: {} };
      try { const s = await getDoc(doc(db, "availability", target.id)); if (s.exists()) av = { weekly: {}, dates: {}, ...s.data() }; } catch (e) { showError(e, "불가 시간 불러오기"); }
      const days = [1, 2, 3, 4, 5];
      $("#avBox", body).innerHTML = `
        ${isAdmin ? `<div class="field"><label>선생님</label><select id="avWho">${staff.map((t) => `<option value="${esc(t.id)}" ${t.id === target.id ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select></div>` : ""}
        <p class="muted" style="margin-top:0">수업·회의처럼 모의면접을 할 수 없는 시간을 체크하세요. 체크한 칸은 학생 달력에 빗금으로 보이고, 학생이 그 시간에 신청할 수 없습니다. (선생님 본인이 제안하는 건 가능)</p>
        <h3>매주 반복 (수업 시간 등)</h3>
        <div class="table-wrap"><table class="av-grid"><thead><tr><th></th>${days.map((d) => `<th>${WEEK[d]}</th>`).join("")}</tr></thead><tbody>
          ${st.cfg.blocks.map((blk) => `<tr><th class="nowrap">${esc(blk.label)}</th>${days.map((d) => `<td><input type="checkbox" data-w="${d}" value="${blk.key}" ${(av.weekly[d] || []).includes(blk.key) ? "checked" : ""}></td>`).join("")}</tr>`).join("")}
        </tbody></table></div>
        <h3 style="margin-top:16px">날짜별 (출장·회의 등)</h3>
        <div class="row"><input type="date" id="avDate" style="width:auto"><select id="avBlocks" multiple size="4" style="width:auto;min-width:150px">${st.cfg.blocks.map((blk) => `<option value="${blk.key}">${esc(blk.label)}</option>`).join("")}</select>
          <button type="button" class="btn-sm" id="avAll">하루 종일</button><button type="button" class="btn-sm" id="avAdd">추가</button></div>
        <div id="avDates" style="margin-top:8px"></div>
        <div class="row" style="margin-top:14px"><button class="btn-primary" id="avSave">저장</button></div>`;
      const dates = { ...av.dates };
      const drawDates = () => {
        const keys = Object.keys(dates).filter((k) => k >= isoDay()).sort();
        $("#avDates", body).innerHTML = keys.length ? keys.map((k) => `<div class="row sc-miss"><b>${fmtDay(k)}</b> <span class="muted">${dates[k].length >= st.cfg.blocks.length ? "하루 종일" : dates[k].map(blockLabel).join(", ")}</span><div class="spacer"></div><button type="button" class="btn-sm btn-danger" data-rm="${k}">삭제</button></div>`).join("") : '<span class="muted">없음</span>';
        $$("[data-rm]", body).forEach((x) => x.onclick = () => { delete dates[x.dataset.rm]; drawDates(); });
      };
      drawDates();
      $("#avAll", body).onclick = () => [...$("#avBlocks", body).options].forEach((o) => o.selected = true);
      $("#avAdd", body).onclick = () => {
        const d = $("#avDate", body).value, sel = [...$("#avBlocks", body).selectedOptions].map((o) => o.value);
        if (!d || !sel.length) return toast("날짜와 칸을 고르세요.", "error");
        dates[d] = [...new Set([...(dates[d] || []), ...sel])]; drawDates();
      };
      $("#avWho", body)?.addEventListener("change", (e) => { target = staff.find((t) => t.id === e.target.value); draw(); });
      $("#avSave", body).onclick = async () => {
        const weekly = {};
        $$("[data-w]:checked", body).forEach((c) => (weekly[c.dataset.w] ||= []).push(c.value));
        const clean = Object.fromEntries(Object.entries(dates).filter(([k]) => k >= isoDay()));
        try {
          await setDoc(doc(db, "availability", target.id), { name: target.name, weekly, dates: clean, updatedAtMs: Date.now() });
          st.avail[target.name] = { id: target.id, name: target.name, weekly, dates: clean };
          toast("저장했습니다."); close(); render();
        } catch (e) { showError(e, "불가 시간 저장"); }
      };
    };
    draw();
  }

  refresh();
  // 학생 홈에서 '시간 신청하기'를 누르면 해당 차수 기준으로 달력을 맞춰 준다
  function focusStage(key, withT = "") {
    setShade(withT ? `3:${withT}` : String(Number(key) || 1));
    render();
    root.scrollIntoView({ behavior: "smooth", block: "start" });
    toast("달력에서 흰 칸의 ＋ 를 눌러 신청하세요.");
  }
  return { refresh, render, openForm, openDetail, quick, focusStage, stop: () => { cfgStop?.(); cfgStop = null; } };
}
