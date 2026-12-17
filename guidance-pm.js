// 지도 일지 — 제시문·MMI·논술 (2026-12-17). 생기부 기반 면접 일지와 따로: 기간·배정·양식·AI 글 모두 다름
// 순수 JS (화면·Firebase 없음 → Node 시험에서도 그대로). 학생 명단은 코드에 넣지 않는다 — 관리자가 화면에서 붙여 넣음
//  제시문: 60분, 교사 2~3명이 같은 시각 · MMI: 하루에 방(교사)마다 30분씩 이어서 한 바퀴 · 논술: 60분, 교사 1명 + 팀
//  생기부 일지의 시간(other)과 선생님 불가시간을 모두 피한다. 마지막 시험 전날까지
import { toDayNum, dayToStr, isWeekend, mondayOf, toMin, minToStr, WEEKDAY_30, WEEKEND_30, rng } from "./guidance-engine.js";

export const KINDS = ["제시문", "MMI", "논술"];
export const PM_DEFAULT = { pmStart: "2026-10-26", pmEnd: "2026-12-06" };
export const ROSTER_HELP = `제시문 | 학번 이름 | 교사 횟수, 교사 횟수 | 마지막 면접일 | 대학
MMI | 학번 이름 | 교사 횟수, 교사 횟수, … | 마지막 면접일 | 대학
논술 | 팀 이름(인문… / 자연…) | 학번 이름, 학번 이름, … | 교사 횟수, … | 마지막 시험일 | 논술 유형`;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const seriesOf = (team) => (/^자연/.test(team) ? "자연계열 논술" : /^인문/.test(team) ? "인문계열 논술" : "논술");

/** 명단 글 → { groups, errors:[문장] }. 한 줄에 한 학생(제시문·MMI) 또는 한 팀(논술) */
export function parseRoster(text) {
  const groups = [], errors = [], seen = new Set();
  String(text || "").split("\n").forEach((raw, i) => {
    const line = raw.trim(); if (!line || line.startsWith("#")) return;
    const bad = (m) => errors.push(`${i + 1}번째 줄: ${m}`);
    const c = line.split("|").map((x) => x.trim()), kind = KINDS.find((k) => k.toUpperCase() === c[0].toUpperCase());
    if (!kind) return bad("맨 앞은 제시문 · MMI · 논술 가운데 하나여야 해요.");
    const essay = kind === "논술", [team, stu, tch, exam, extra] = essay ? c.slice(1) : ["", ...c.slice(1)];
    if (essay && !/^(인문|자연)/.test(team || "")) return bad("논술 팀 이름은 '인문' 또는 '자연'으로 시작해야 해요.");
    const students = String(stu || "").split(",").map((x) => x.trim()).filter(Boolean).map((x) => x.match(/^(\d{4,6})\s+(\S.*)$/));
    if (!students.length || students.some((m) => !m)) return bad("학생은 '학번 이름' 꼴로 적어 주세요.");
    if (!essay && students.length !== 1) return bad(`${kind}은 한 줄에 학생 한 명이에요.`);
    const teachers = String(tch || "").split(",").map((x) => x.trim()).filter(Boolean).map((x) => x.match(/^(\S+)\s+(\d+)회?$/));
    if (!teachers.length || teachers.some((m) => !m || !(+m[2] > 0))) return bad("교사는 '이름 횟수' 꼴로 적어 주세요.");
    if (new Set(teachers.map((m) => m[1])).size !== teachers.length) return bad("같은 선생님이 두 번 적혀 있어요.");
    if (!DATE.test(exam || "")) return bad("날짜는 2026-11-27 꼴로 적어 주세요.");
    const g = { key: essay ? team : `${kind}_${students[0][1]}`, kind, team: team || "", students: students.map((m) => ({ no: m[1], name: m[2] })),
      teachers: teachers.map((m) => ({ name: m[1], n: +m[2] })), exam, extra: extra || "" };
    if (seen.has(g.key)) return bad(`'${g.key}' 이(가) 두 번 적혀 있어요.`);
    const s = sessionsOf(g); if (s.error) return bad(s.error);
    seen.add(g.key); groups.push(g);
  });
  return { groups, errors };
}

/** 한 묶음의 지도 목록: [{ teachers:[…], dur }] (순서는 아직 정하지 않음) */
export function sessionsOf(g) {
  const max = Math.max(...g.teachers.map((t) => t.n));
  if (g.kind === "논술") return { list: g.teachers.flatMap((t) => Array.from({ length: t.n }, () => ({ teachers: [t.name], dur: 60 }))) };
  if (g.kind === "MMI") {
    if (g.teachers.some((t) => t.n !== max)) return { error: "MMI 는 모든 교사의 횟수가 같아야 해요 (방을 한 바퀴 돌아요)." };
    return { list: Array.from({ length: max }, () => ({ teachers: g.teachers.map((t) => t.name), dur: 30 * g.teachers.length })) };
  }
  // 제시문: 횟수가 꽉 찬 선생님은 매번, 나머지는 돌아가며 (예: 최성훈 2 · 이유진 1 · 송지애 1 → 최성훈+이유진, 최성훈+송지애)
  const list = Array.from({ length: max }, () => ({ teachers: g.teachers.filter((t) => t.n === max).map((t) => t.name), dur: 60 }));
  let k = 0;
  g.teachers.filter((t) => t.n < max).forEach((t) => { for (let i = 0; i < t.n; i++) list[k++ % max].teachers.push(t.name); });
  if (list.some((s) => s.teachers.length !== list[0].teachers.length || new Set(s.teachers).size !== s.teachers.length)) return { error: "제시문은 매번 같은 수의 교사가 들어가야 해요 (횟수를 확인해 주세요)." };
  if (list[0].teachers.length < 2) return { error: "제시문은 교사가 2명 이상이어야 해요." };
  return { list };
}
export const teachersOf = (groups) => [...new Set(groups.flatMap((g) => g.teachers.map((t) => t.name)))].sort((a, b) => a.localeCompare(b, "ko"));

const busyOf = (rows) => {   // 생기부 일지 줄 → 교사·학생별 [날,시작,끝]
  const T = {}, S = {};
  (rows || []).forEach((r) => { const x = [toDayNum(r.date), toMin(r.start), toMin(r.end)]; (T[r.teacher] ||= []).push(x); (S[String(r.studentNo)] ||= []).push(x); });
  return { T, S };
};

/**
 * input = { groups, unavail:[{teacher,from,to,start,end}], other:[생기부 일지 줄], config:{ pmStart, pmEnd, excluded, weeklyMax, dailyMax, seed, tries? } }
 * → { rows:[한 줄 = 지도 일지 한 장], unassigned:[{key,kind,teachers,reason}] }
 */
export function runPm(input) {
  const cfg = { ...PM_DEFAULT, weeklyMax: 3, dailyMax: 2, tries: 40, ...input.config };
  const rand = rng(cfg.seed || 1), P0 = toDayNum(cfg.pmStart), P1 = toDayNum(cfg.pmEnd);
  const ex = new Set((cfg.excluded || []).map(toDayNum));
  const un = {};
  (input.unavail || []).forEach((u) => {
    const a = toDayNum(u.from); if (a == null) return;
    const b = Math.max(a, toDayNum(u.to) ?? a); let s = toMin(u.start), e = toMin(u.end);
    if (s == null || e == null || e <= s) { s = 0; e = 1440; }
    for (let d = a; d <= b; d++) ((un[u.teacher] ||= {})[d] ||= []).push([s, e]);
  });
  const other = busyOf(input.other);
  const jobs = input.groups.flatMap((g) => sessionsOf(g).list.map((s) => ({ g, ...s })));
  const span = (n) => n * 30;
  // 그 지도가 들어갈 수 있는 (불가시간·생기부 일지만 본) 모든 자리 — 한 번만 구함
  const base = jobs.map((j) => {
    const hi = Math.min(P1, toDayNum(j.g.exam) - 1), out = [];
    for (let d = P0; d <= hi; d++) {
      if (ex.has(d)) continue;
      const slots = isWeekend(d) ? WEEKEND_30 : WEEKDAY_30, n = j.dur / 30;
      for (const s of slots) {
        if (!Array.from({ length: n }, (_, i) => s + span(i)).every((x) => slots.includes(x))) continue;
        if (j.g.students.some((x) => hit(other.S[x.no], d, s, s + j.dur))) continue;
        out.push({ d, s });
      }
    }
    return out;
  });
  const free = (t, d, s, e) => !(un[t]?.[d] || []).some((x) => s < x[1] && e > x[0]) && !hit(other.T[t], d, s, e);
  function hit(list, d, s, e) { return (list || []).some((x) => x[0] === d && s < x[2] && e > x[1]); }
  // MMI 방 순서: 되는 순서 하나 (무작위로 시작)
  function roomOrder(names, d, s, ok) {
    const left = shuffle(names.slice()), out = [];
    const go = (i) => {
      if (i === names.length) return true;
      for (let k = 0; k < left.length; k++) {
        const t = left[k]; if (!t || !ok(t, d, s + 30 * i, s + 30 * (i + 1))) continue;
        left[k] = null; out.push(t); if (go(i + 1)) return true; out.pop(); left[k] = t;
      }
      return false;
    };
    return go(0) ? out : null;
  }
  function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
  const load0 = {};   // 생기부 일지에서 이미 남는 날 (주·일 부담)
  Object.entries(other.T).forEach(([t, l]) => l.forEach(([d]) => ((load0[t] ||= {})[d] = (load0[t][d] || 0) + 1)));

  function once() {
    const T = {}, S = {}, mine = {}, days = {}, put = [], miss = [];
    const ok = (t, d, s, e) => free(t, d, s, e) && !hit(T[t], d, s, e);
    const loadW = (t, d) => { const w = mondayOf(d); let n = 0; for (let x = w; x < w + 7; x++) n += (load0[t]?.[x] ? 1 : 0) + (mine[t]?.[x] || 0); return n; };
    // 자리가 적은 것부터 (같은 만큼이면 무작위)
    const order = jobs.map((j, i) => ({ i, k: base[i].length + rand() * 12 - j.dur / 10 - j.teachers.length * 8 })).sort((a, b) => a.k - b.k).map((x) => x.i);
    let total = 0;
    for (const i of order) {
      const j = jobs[i]; let best = null;
      for (const { d, s } of base[i]) {
        if (j.g.students.some((x) => hit(S[x.no], d, s, s + j.dur))) continue;
        let names = j.teachers;
        if (j.g.kind === "MMI") { names = roomOrder(j.teachers, d, s, ok); if (!names) continue; }
        else if (!names.every((t) => ok(t, d, s, s + j.dur))) continue;
        let c = rand() * 8 + (isWeekend(d) ? 6 : 0);
        const gaps = (days[j.g.key] || []).map((x) => Math.abs(x - d));
        if (gaps.some((x) => x === 0)) c += 200; else if (gaps.length) c += Math.max(0, 4 - Math.min(...gaps)) * 6;   // 같은 날 두 번은 되도록 안 함 · 며칠 띄움
        names.forEach((t) => { const w = loadW(t, d) - cfg.weeklyMax + 1, o = (load0[t]?.[d] ? 1 : 0) + (mine[t]?.[d] || 0); if (w > 0) c += 8 * w * w; if (o) c += 10 * o; });
        if (!best || c < best.c) best = { d, s, c, names };
      }
      if (!best) { miss.push(i); total += 1e6; continue; }
      total += best.c;
      const step = j.g.kind === "MMI" ? 30 : 0;
      best.names.forEach((t, k) => { (T[t] ||= []).push([best.d, best.s + step * k, best.s + (step ? step * (k + 1) : j.dur)]); (mine[t] ||= {})[best.d] = (mine[t][best.d] || 0) + 1; });
      j.g.students.forEach((x) => (S[x.no] ||= []).push([best.d, best.s, best.s + j.dur]));
      (days[j.g.key] ||= []).push(best.d);
      put.push({ i, ...best });
    }
    return { put, miss, total };
  }
  let best = null;
  for (let k = 0; k < cfg.tries; k++) { const r = once(); if (!best || r.total < best.total) best = r; }

  const rows = [], seq = {};
  best.put.sort((a, b) => a.d - b.d || a.s - b.s).forEach((p) => {
    const j = jobs[p.i], n = seq[j.g.key] = (seq[j.g.key] || 0) + 1, mmi = j.g.kind === "MMI";   // 회차 = 날짜 순
    p.names.forEach((t, k) => rows.push({
      key: j.g.key, kind: j.g.kind, team: j.g.team, seq: n, room: mmi ? k + 1 : 0, teacher: t,
      date: dayToStr(p.d), dayType: isWeekend(p.d) ? "주말" : "평일", start: minToStr(p.s + (mmi ? 30 * k : 0)), end: minToStr(p.s + (mmi ? 30 * (k + 1) : j.dur)), minutes: mmi ? 30 : 60,
      students: j.g.students.map((x) => x.no), names: j.g.students.map((x) => x.name), partners: mmi ? [] : p.names.filter((x) => x !== t)
    }));
  });
  const unassigned = best.miss.map((i) => {
    const j = jobs[i], alone = base[i].filter(({ d, s }) => j.g.kind === "MMI" ? roomOrder(j.teachers, d, s, free) : j.teachers.every((t) => free(t, d, s, s + j.dur)));
    return { key: j.g.key, kind: j.g.kind, teachers: j.teachers.join(" + "), reason: !base[i].length ? "마지막 시험 전날까지 지도할 수 있는 날이 없음" : !alone.length ? "불가시간·생기부 일지를 빼면 선생님이 함께 되는 시간이 없음" : "남은 시간이 모두 다른 지도로 사용됨" };
  });
  return { rows: rows.sort(pmOrder), unassigned };
}
export const pmOrder = (a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start) || a.key.localeCompare(b.key, "ko") || a.teacher.localeCompare(b.teacher, "ko");

// ---------- 검사 (엔진과 따로 다시 셈) ----------
export const PM_CHECK = {
  teacherOverlap: "교사 시간 중복", studentOverlap: "학생 시간 중복", crossOverlap: "생기부 일지와 시간 겹침", unavailable: "교사 불가시간 위반",
  badDuration: "잘못된 지도시간", excludedDay: "운영 제외일 배정", outOfRange: "기간·시험일 밖", togetherMismatch: "함께하는 교사·방 순서 어긋남", countMismatch: "명단의 횟수와 다름"
};
export function checkPm(rows, { groups, unavail = [], other = [], config = {}, missing = [] }) {
  const counts = Object.fromEntries(Object.keys(PM_CHECK).map((k) => [k, 0])), details = Object.fromEntries(Object.keys(PM_CHECK).map((k) => [k, []]));
  const bad = (k, m) => { counts[k]++; if (details[k].length < 30) details[k].push(m); };
  const cfg = { ...PM_DEFAULT, ...config }, ex = new Set(cfg.excluded || []), G = Object.fromEntries(groups.map((g) => [g.key, g]));
  const who = (r) => `${r.date} ${r.start}-${r.end} ${r.teacher} · ${r.key} ${r.seq}회차`;
  const ov = (a, b) => a.date === b.date && a.start < b.end && a.end > b.start;   // 'HH:MM' 은 글자로 비교해도 순서가 같다
  const okStart = { 평일: ["16:30", "17:00", "17:30", "19:00", "19:30", "20:00", "20:30", "21:00"], 주말: Array.from({ length: 15 }, (_, i) => minToStr(540 + 30 * i)) };
  rows.forEach((r, i) => {
    const dow = new Date(r.date + "T00:00:00Z").getUTCDay(), day = dow === 0 || dow === 6 ? "주말" : "평일", s = toMin(r.start), e = toMin(r.end), g = G[r.key];
    const need = r.kind === "MMI" ? 30 : 60;
    let fit = r.dayType === day && e - s === need && r.minutes === need;
    for (let x = s; x < e; x += 30) if (!okStart[day].includes(minToStr(x))) fit = false;
    if (!fit) bad("badDuration", who(r));
    if (ex.has(r.date)) bad("excludedDay", who(r));
    if (r.date < cfg.pmStart || r.date > cfg.pmEnd || (g && r.date >= g.exam)) bad("outOfRange", `${who(r)} (시험일 ${g?.exam || "?"})`);
    if (unavail.some((u) => u.teacher === r.teacher && r.date >= u.from && r.date <= (u.to || u.from) && (!u.start || !u.end || (r.start < u.end && r.end > u.start)))) bad("unavailable", who(r));
    other.forEach((o) => { if (ov(r, o) && (o.teacher === r.teacher || r.students.includes(String(o.studentNo)))) bad("crossOverlap", `${who(r)} ↔ 생기부 일지 ${o.start}-${o.end} ${o.teacher} · ${o.studentNo} ${o.round}`); });
    rows.slice(i + 1).forEach((b) => {
      if (!ov(r, b)) return;
      if (r.teacher === b.teacher) bad("teacherOverlap", `${who(r)} ↔ ${who(b)}`);
      const same = r.key === b.key && r.seq === b.seq && r.kind === "제시문" && r.start === b.start && r.end === b.end && r.teacher !== b.teacher;
      if (!same && r.students.some((x) => b.students.includes(x))) bad("studentOverlap", `${who(r)} ↔ ${who(b)}`);
    });
  });
  const by = {};
  rows.forEach((r) => ((by[r.key] ||= {})[r.seq] ||= []).push(r));
  Object.entries(by).forEach(([key, ss]) => Object.entries(ss).forEach(([n, l]) => {
    const g = G[key]; if (!g) return bad("countMismatch", `${key}: 명단에 없음`);
    const x = l.slice().sort((a, b) => a.start.localeCompare(b.start));
    const good = g.kind === "논술" ? l.length === 1
      : g.kind === "MMI" ? x.length === g.teachers.length && x.every((r, i) => r.date === x[0].date && (!i || r.start === x[i - 1].end))
      : l.length >= 2 && l.every((r) => r.date === l[0].date && r.start === l[0].start);
    if (!good) bad("togetherMismatch", `${key} ${n}회차: ${x.map(who).join(" / ")}`);
  }));
  // 교사별 횟수 (미배정으로 따로 알린 것은 빼고 셈)
  groups.forEach((g) => g.teachers.forEach((t) => {
    const n = rows.filter((r) => r.key === g.key && r.teacher === t.name).length, m = missing.filter((u) => u.key === g.key && u.teachers.split(" + ").includes(t.name)).length;
    if (n + m !== t.n) bad("countMismatch", `${g.key} ${t.name}: 명단 ${t.n}회 · 배정 ${n}회`);
  }));
  rows.forEach((r) => { if (G[r.key] && (!G[r.key].teachers.some((t) => t.name === r.teacher) || G[r.key].students.map((x) => x.no).join() !== r.students.join())) bad("countMismatch", `${who(r)}: 명단과 다름`); });
  return { counts, details, total: Object.values(counts).reduce((a, b) => a + b, 0) };
}

/** 교사별 { 제시문, MMI, 논술, min } */
export function pmTotals(groups) { return tot(groups.flatMap((g) => g.teachers.flatMap((t) => Array.from({ length: t.n }, () => ({ teacher: t.name, kind: g.kind, minutes: g.kind === "MMI" ? 30 : 60 }))))); }
export const pmActuals = (rows) => tot(rows);
function tot(l) { const o = {}; l.forEach((r) => { const x = (o[r.teacher] ||= { 제시문: 0, MMI: 0, 논술: 0, min: 0 }); x[r.kind]++; x.min += r.minutes; }); return o; }

/** 지도 내용 글 자리: 제시문·논술 = 회차, MMI = 회차-방 (제시문은 함께한 선생님이 같은 글) */
export const slotOf = (r) => (r.kind === "MMI" ? `${r.seq}-${r.room}` : String(r.seq));
export const pmHead = (r) => (r.kind === "MMI" ? `MMI 면접 지도 ${r.seq}회차 · ${r.room}번 방 (30분)` : r.kind === "논술" ? `${seriesOf(r.team)} 지도 ${r.seq}회차 · ${r.team} 팀 (60분)` : `제시문 면접 지도 ${r.seq}회차 (60분)`);
export const pmNoteId = (key) => `pm_${key}`;
