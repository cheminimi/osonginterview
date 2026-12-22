// 지도 일지 — 지도 날짜·시간 자동 배정 (순수 JS, 화면·Firebase 없음 → Node 시험에서도 그대로)
// 시트판 Scheduler.js(2026-11-12 인계)를 옮김. 바꾼 것 (사용자 결정 2026-11-12):
//  - 실제 면접 기록(예약·대면 기록)은 쓰지 않는다 → 고정 행 없음
//  - 같은 조건이면 '이른 날짜' 대신 무작위 (seed 로 다시 돌려도 같은 결과)
//  - 한 선생님의 30분 지도(2·3차)는 되도록 앞뒤로 붙인다 → 지도 일지 한 장 = 1시간에 두 명
// (2026-12-17 사용자) 1·2·3차는 순서 없이 아무 차수나 먼저 해도 되고, 3차 1위원·2위원은 따로따로 진행한 것으로 배정한다 → 지도 하나하나가 독립
// 담당교사는 절대 바꾸지 않고 '언제'만 정한다. 시간이 없으면 그 차수는 미배정으로 남기고 이유를 적는다.

const DAY_MS = 86400000;
export function toDayNum(s) {            // 'YYYY-MM-DD' → 일련 일수 (UTC 기준이라 하루 밀림 없음)
  if (s == null || s === "") return null;
  const m = String(s).match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
  return m ? Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / DAY_MS) : null;
}
export function dayToStr(d) {
  const dt = new Date(d * DAY_MS);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}
export const weekday = (d) => new Date(d * DAY_MS).getUTCDay();   // 0=일 … 6=토
export const isWeekend = (d) => { const w = weekday(d); return w === 0 || w === 6; };
export const mondayOf = (d) => d - ((weekday(d) + 6) % 7);
export function toMin(t) {
  if (t == null || t === "") return null;
  const m = String(t).match(/(\d{1,2}):(\d{2})/);
  return m ? +m[1] * 60 + +m[2] : null;
}
export const minToStr = (x) => `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;

// ---------- 허용 시간대 (운영 계획: 평일 방과후·야자, 주말 09:00~16:30) ----------
export const WEEKDAY_30 = [990, 1020, 1050, 1140, 1170, 1200, 1230, 1260];   // 16:30 17:00 17:30 | 19:00 … 21:00 시작 (18:00~19:00 없음)
export const WEEKEND_30 = []; for (let s = 540; s <= 960; s += 30) WEEKEND_30.push(s);   // 09:00 ~ 16:00 시작
export function starts(dur, weekend) {
  const base = weekend ? WEEKEND_30 : WEEKDAY_30;
  return dur === 30 ? base : base.filter((x) => base.includes(x + 30));   // 60분 = 이어진 두 칸 (17:30-18:30 같은 공백 걸침 안 됨)
}
export const ROUND_MIN = { "1차": 60, "2차": 30, "3차": 30 };

// 같은 seed → 같은 결과 (mulberry32)
export function rng(seed) {
  let a = (Number(seed) >>> 0) || 1;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const validT = (x) => !!x && x !== "미정" && x !== "-";

/**
 * input = {
 *   students: [{ id, name, interview:'YYYY-MM-DD'|'', priority, special, early:'YYYY-MM-DD'|'', t1, t2, t3a, t3b, order }],
 *   unavail:  [{ teacher, from, to, start, end }]      // start·end 가 없으면 종일
 *   config:   { periodStart, periodEnd, earlyStart, excluded:[], weeklyMax, dailyMax, prepDays, prepDaysSpecial, seed, improvePasses? }
 * }
 * busy: [{ teacher, date, start, end, students:[학번] }] — 제시문·MMI·논술 일지에서 이미 쓴 시간 (교사·학생 모두 피함, 2026-12-17)
 * until: 마지막 면접일 — 그 전날까지 배정 (2026-12-22 사용자: 첫 면접이 아니라 면접이 모두 끝나기 전까지). 없으면 interview. 되도록 첫 면접(interview) 전에 넣는다
 * 같은 학생이 같은 시각에 두 지도를 받지 않는 것은 그대로
 * early: 그 날짜 '전'에 담임 1차 1회 (원본 비고 '9/16 전 담임 1회'). 2·3차는 그 날짜 '뒤'
 */
export function run(input) {
  const cfg = { weeklyMax: 3, dailyMax: 2, prepDays: 14, prepDaysSpecial: 21, ...input.config };
  const W = { weekOver: 25, dayOver: 20, prep: 1, weekend: 8, late: 0.5, pair: 30, rand: 6, afterFirst: 80, ...(cfg.weights || {}) };
  const rand = rng(cfg.seed || 1);
  const P0 = toDayNum(cfg.periodStart), P1 = toDayNum(cfg.periodEnd);
  const E0 = toDayNum(cfg.earlyStart) ?? P0;
  const excluded = {};
  (cfg.excluded || []).forEach((x) => { const d = toDayNum(x); if (d != null) excluded[d] = true; });

  // 불가시간 색인: teacher → day → [[s,e]]
  const un = {};
  (input.unavail || []).forEach((u) => {
    const a = toDayNum(u.from); if (a == null || !u.teacher) return;
    let b = toDayNum(u.to); if (b == null || b < a) b = a;
    let s = toMin(u.start), e = toMin(u.end);
    if (s == null || e == null || e <= s) { s = 0; e = 1440; }      // 시간 없음 = 종일 불가
    for (let d = a; d <= b; d++) ((un[u.teacher] ||= {})[d] ||= []).push([s, e]);
  });
  const other = {};   // 학생별 [날,시작,끝] — 다른 지도 일지
  (input.busy || []).forEach((b) => {
    const d = toDayNum(b.date), x = [toMin(b.start), toMin(b.end)]; if (d == null) return;
    ((un[b.teacher] ||= {})[d] ||= []).push(x);
    (b.students || []).forEach((no) => ((other[no] ||= {})[d] ||= []).push(x));
  });
  const teacherFree = (t, d, s, e) => !(un[t]?.[d] || []).some((x) => s < x[1] && e > x[0]);

  const busyT = {}, busyS = {}, weekCnt = {}, dayCnt = {}, halves = {};   // halves: 선생님·날짜별 30분 지도 [[s,e]]
  const overlaps = (list, s, e) => (list || []).some((x) => s < x[1] && e > x[0]);
  // 주·일 횟수 = '학교에 남는 번'. 이어지는 30분 두 개(지도 일지 한 장)는 한 번으로 센다
  function visits(l) {
    const a = (l || []).slice().sort((x, y) => x[0] - y[0]);
    let n = 0;
    for (let i = 0; i < a.length; i++) {
      n++;
      if (a[i][1] - a[i][0] === 30 && a[i + 1] && a[i + 1][0] === a[i][1] && a[i + 1][1] - a[i + 1][0] === 30) i++;
    }
    return n;
  }
  function recount(t, d) {
    const n = visits(busyT[t][d]), old = dayCnt[t]?.[d] || 0, w = mondayOf(d);
    (dayCnt[t] ||= {})[d] = n;
    (weekCnt[t] ||= {})[w] = (weekCnt[t][w] || 0) + n - old;
  }
  function occupy(tk, d, s, e) {
    tk.teachers.forEach((t) => {
      ((busyT[t] ||= {})[d] ||= []).push([s, e]);
      if (tk.dur === 30) ((halves[t] ||= {})[d] ||= []).push([s, e]);
      recount(t, d);
    });
    ((busyS[tk.sid] ||= {})[d] ||= []).push([s, e]);
  }
  const drop = (l, s, e) => { const i = (l || []).findIndex((x) => x[0] === s && x[1] === e); if (i >= 0) l.splice(i, 1); };
  function unoccupy(tk) {
    tk.teachers.forEach((t) => {
      drop(busyT[t][tk.day], tk.s, tk.e);
      if (tk.dur === 30) drop(halves[t][tk.day], tk.s, tk.e);
      recount(t, tk.day);
    });
    drop(busyS[tk.sid][tk.day], tk.s, tk.e);
  }

  const students = input.students.map((st) => ({ ...st }));
  // ---------- 학생별 지도 과제 ----------
  const tasks = [], badSource = [];
  students.forEach((st) => {
    const iv = toDayNum(st.interview);
    const end = toDayNum(st.until) ?? iv;                 // 마지막 면접일
    const early = toDayNum(st.early);
    const prep = /제시문|MMI/.test(st.special || "") ? cfg.prepDaysSpecial : cfg.prepDays;
    const list = [];
    if (validT(st.t1)) list.push({ round: "1차", teachers: [st.t1], dur: 60 });
    if (validT(st.t2)) list.push({ round: "2차", teachers: [st.t2], dur: 30 });
    if (validT(st.t3a) && validT(st.t3b)) {
      if (st.t3a === st.t3b) badSource.push({ studentNo: st.id, studentName: st.name, round: "3차", teachers: st.t3a, reason: "3차 1위원·2위원이 같은 선생님(원본 배정 확인)" });
      else list.push({ round: "3차", role: "1위원", teachers: [st.t3a], dur: 30 }, { round: "3차", role: "2위원", teachers: [st.t3b], dur: 30 });
    }
    list.forEach((tk, i) => {
      Object.assign(tk, { sid: st.id, student: st, seq: i });
      if (early != null && tk.round === "1차") {            // 면접 전 담임 1회
        Object.assign(tk, { lo: E0, hi: early - 1, prepStart: E0, rule: "면접 전 담임 1회" });
      } else if (early != null) {                           // 첫 면접 이후 후속 지도
        const lo = Math.max(P0, early + 1);   // 마지막 면접 전날까지 (그 면접이 lo 보다 앞이면 = 이미 본 첫 면접 → 기간 끝까지)
        Object.assign(tk, { lo, hi: end != null && end - 1 >= lo ? Math.min(P1, end - 1) : P1, prepStart: lo, lateFrom: lo, rule: "첫 면접 이후" });
      } else {
        Object.assign(tk, { lo: P0, hi: end != null ? Math.min(P1, end - 1) : P1, first: iv, prepStart: iv != null ? Math.max(P0, iv - prep) : P0, rule: "" }, st.past ? { lateFrom: P0 } : {});   // past: 면접이 지도기간 전에 끝난 학생 → 되도록 이른 날
      }
      tasks.push(tk);
    });
    st.tasks = list;
  });

  // ---------- 처리 순서: 긴급 → 면접일 빠른 순 → 1순위 → 2순위 ----------
  const prRank = { "긴급": 0, "1순위": 1, "2순위": 2 };
  students.sort((a, b) => {
    const ua = a.priority === "긴급" ? 0 : 1, ub = b.priority === "긴급" ? 0 : 1;
    if (ua !== ub) return ua - ub;
    const ia = toDayNum(a.interview) ?? 1e9, ib = toDayNum(b.interview) ?? 1e9;
    if (ia !== ib) return ia - ib;
    const ra = prRank[a.priority] ?? 9, rb = prRank[b.priority] ?? 9;
    return ra - rb || (a.order || 0) - (b.order || 0);
  });

  // ---------- 후보와 비용 ----------
  function hardOk(tk, d, s, e) {
    if (excluded[d]) return false;
    for (const t of tk.teachers) if (!teacherFree(t, d, s, e) || overlaps(busyT[t]?.[d], s, e)) return false;
    return !overlaps(busyS[tk.sid]?.[d], s, e) && !overlaps(other[tk.sid]?.[d], s, e);
  }
  // 30분 지도가 같은 선생님의 짝 없는 30분 지도와 바로 이어지면 → 지도 일지 한 장(1시간), 학교에 한 번 더 남는 것도 아님
  function pairsWith(t, d, s, e) {
    const l = halves[t]?.[d] || [];
    return l.some((x) => (x[1] === s || x[0] === e) && !l.some((y) => y !== x && (y[1] === x[0] || y[0] === x[1])));
  }
  function cost(tk, d, s, e) {
    let c = 0;
    tk.teachers.forEach((t) => {
      if (tk.dur === 30 && pairsWith(t, d, s, e)) { c -= W.pair; return; }   // 주·일 횟수에 더하지 않음 (같은 자리 이어서)
      const wk = weekCnt[t]?.[mondayOf(d)] || 0, dc = dayCnt[t]?.[d] || 0;
      if (wk >= cfg.weeklyMax) { const o = wk - cfg.weeklyMax + 1; c += W.weekOver * o * o; }   // 주 권장 횟수 초과
      if (dc >= cfg.dailyMax) c += W.dayOver * (dc - cfg.dailyMax + 1);
      c += wk;                                                         // 주 안에서도 고르게
    });
    if (d < tk.prepStart) c += W.prep * (tk.prepStart - d);             // 준비기간(D-14/21)보다 이르면
    if (tk.lateFrom !== undefined) c += W.late * (d - tk.lateFrom);
    if (tk.first != null && d >= tk.first) c += W.afterFirst;           // 첫 면접 뒤는 다른 자리가 없을 때만
    if (isWeekend(d)) c += W.weekend;                                   // 평일 방과후 우선
    if (busyS[tk.sid]?.[d]?.length) c += 40;                            // 같은 날 두 번 지도 지양
    return c + rand() * W.rand;                                         // 같은 조건이면 무작위
  }
  function candidates(tk) {
    const out = [];
    for (let d = tk.lo; d <= tk.hi; d++) {
      for (const s of starts(tk.dur, isWeekend(d))) {
        const e = s + tk.dur;
        if (!hardOk(tk, d, s, e)) continue;
        out.push({ day: d, s, e, c: cost(tk, d, s, e) });
      }
    }
    return out.sort((a, b) => a.c - b.c);
  }

  // ---------- 미배정 이유 ----------
  function diagnose(tk) {
    if (tk.hi < tk.lo) return "학생 면접일 이전 가능시간 부족(지도 기간 안에 면접 전 날짜 없음 — 면접 전 담임 1회 학생이면 설정에 기준일을 넣어 주세요)";
    const t = tk.teachers[0];
    for (let d = tk.lo; d <= tk.hi; d++) {
      if (excluded[d]) continue;
      if (starts(tk.dur, isWeekend(d)).some((s) => teacherFree(t, d, s, s + tk.dur))) return "기존 일정과 충돌(가능시간이 모두 다른 지도로 사용됨)";
    }
    return `담당교사의 모든 시간 불가(${t})`;
  }

  // ---------- 학생 한 명의 지도를 고를 곳이 적은 것부터 하나씩 (차수 순서 없음) ----------
  const put = (tk, c) => { Object.assign(tk, { day: c.day, s: c.s, e: c.e }); occupy(tk, c.day, c.s, c.e); };
  const lift = (tk) => { unoccupy(tk); tk.day = undefined; };
  function placeStudent(st) {
    st.tasks.filter((t) => t.day === undefined).map((tk) => ({ tk, n: candidates(tk).length })).sort((a, b) => a.n - b.n)
      .forEach(({ tk }) => { const c = candidates(tk)[0]; if (c) put(tk, c); });
  }
  students.forEach(placeStudent);

  // 고르게 하기: 모두 넣은 뒤 한 명씩 빼고 다시 넣는다 (넣은 개수가 줄면 되돌림)
  const passes = cfg.improvePasses ?? 2;
  for (let p = 0; p < passes; p++) {
    students.forEach((st) => {
      const old = st.tasks.filter((t) => t.day !== undefined).map((t) => ({ t, c: { day: t.day, s: t.s, e: t.e } }));
      old.forEach((o) => lift(o.t));
      placeStudent(st);
      const now = st.tasks.filter((t) => t.day !== undefined);
      if (now.length < old.length) { now.forEach(lift); old.forEach((o) => put(o.t, o.c)); }
    });
  }
  // 자리가 없던 지도: 같은 선생님의 다른 지도 하나를 다른 시간으로 옮겨 자리를 만든다
  const unassigned = [...badSource];
  tasks.filter((t) => t.day === undefined).forEach((tk) => {
    let c = candidates(tk)[0];
    if (!c && tk.hi >= tk.lo) for (const o of tasks) {
      if (o === tk || o.day === undefined || o.teachers[0] !== tk.teachers[0] || o.day < tk.lo || o.day > tk.hi) continue;
      const was = { day: o.day, s: o.s, e: o.e };
      lift(o);
      const x = candidates(tk)[0];
      if (x) { put(tk, x); const y = candidates(o)[0]; if (y) { put(o, y); c = null; break; } lift(tk); }
      put(o, was);
    }
    if (c) put(tk, c);
    if (tk.day === undefined) unassigned.push({ studentNo: tk.sid, studentName: tk.student.name, round: tk.round + (tk.role ? " " + tk.role : ""), teachers: tk.teachers[0], reason: diagnose(tk) });
  });

  // ---------- 결과 행 (지도 하나에 한 줄, 3차는 위원마다 따로) ----------
  const rows = [];
  tasks.forEach((tk) => {
    if (tk.day === undefined) return;
    tk.teachers.forEach((t) => rows.push({
      studentNo: tk.student.id, studentName: tk.student.name, teacher: t,
      date: dayToStr(tk.day), round: tk.round,
      dayType: isWeekend(tk.day) ? "주말" : "평일",
      start: minToStr(tk.s), end: minToStr(tk.e), minutes: tk.e - tk.s,
      role: tk.role || ""
    }));
  });
  rows.sort(rowOrder);
  return { rows, unassigned };
}

const ROUND_ORD = { "1차": 1, "2차": 2, "3차": 3 };
export function rowOrder(a, b) {
  return a.date.localeCompare(b.date) || a.start.localeCompare(b.start) || String(a.studentNo).localeCompare(String(b.studentNo))
    || ROUND_ORD[a.round] - ROUND_ORD[b.round] || (a.role < b.role ? -1 : a.role > b.role ? 1 : 0);
}
