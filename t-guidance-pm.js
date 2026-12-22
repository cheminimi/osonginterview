// 지도 일지 ② 제시문·MMI·논술 (2026-12-17) — 관리 ⑩ 의 둘째 화면 + 선생님 화면의 둘째 일지
// 생기부 기반 면접 일지(t-guidance.js)와 기간·배정·양식·AI 글을 따로 두고, 시간만 서로 피한다
// 데이터 (규칙 그대로): guidanceRuns/pmRoster(명단 글, 관리자만 — 학생 이름은 공개 저장소에 없음) · guidanceRuns/{자동}(kind:'pm') · guidanceNotes/pm_{묶음} · guidancePlan/{staffId}.pm · config/guidance 의 pm… 칸
import { db, collection, doc, getDoc, getDocs, setDoc, writeBatch, $, $$, esc, toast, showError, confirmBox, aiCall, univName, sameUniv } from "./common.js";
import { S, openModal } from "./t-core.js";
import { toUnavailRows } from "./guidance-cal.js";
import { dayLabel } from "./guidance-check.js";
import { loadPmTemplate, buildPmHwpx, zipStore } from "./guidance-hwpx.js";
import { parseRoster, teachersOf, runPm, checkPm, PM_CHECK, PM_DEFAULT, ROSTER_HELP, pmTotals, pmActuals, slotOf, pmHead, pmNoteId, pmOrder, seriesOf } from "./guidance-pm.js";
import { A, drawAdmin, loadPubs, mainRef, saveBlob, signOfName, fmtMs, csvCell, staffOf } from "./t-guidance.js";

export const PM_FILE = "제시문·MMI·논술 지도 일지";
const P = { text: "", groups: [], errors: [], run: null, pub: null };
export const pmGroups = () => P.groups;
const pmCfg = () => ({ ...PM_DEFAULT, ...(A.cfg || {}) });
/** 공개한 결과(없으면 마지막 배정) — 생기부 일지가 피할 시간 */
export const pmRef = () => (A.cfg?.pmPublishedRunId ? (P.run?.id === A.cfg.pmPublishedRunId ? P.run : P.pub) : P.run);
export const pmBusy = () => (pmRef()?.rows || []).map((r) => ({ key: r.key, teacher: r.teacher, date: r.date, start: r.start, end: r.end, students: r.students }));

export async function loadPmAdmin() {
  const get = async (id) => { if (!id) return null; const s = await getDoc(doc(db, "guidanceRuns", id)); return s.exists() ? { id: s.id, ...s.data() } : null; };
  const c = A.cfg;
  const [ro, run, pub] = await Promise.all([get("pmRoster"), get(c.pmLastRunId), c.pmPublishedRunId && c.pmPublishedRunId !== c.pmLastRunId ? get(c.pmPublishedRunId) : null]);
  P.text = ro?.text || ""; Object.assign(P, parseRoster(P.text)); P.run = run; P.pub = pub;
}

// 지원정보: 논술 = 계열, 제시문·MMI = 명단의 대학 (앱에 같은 대학이 있으면 학과까지)
export function pmUniv(g, students = S.students) {
  if (g.kind === "논술") return seriesOf(g.team);
  const st = students.find((s) => String(s.studentNo) === g.students[0].no);
  return String(g.extra || "").split(",").map((x) => x.trim()).filter(Boolean).map((u) => {
    const depts = [...new Set((st?.universities || []).filter((x) => sameUniv(x.univ, u) && x.dept).map((x) => x.dept))];
    return [univName(u) || u, depts.join("·")].filter(Boolean).join(" ");
  }).join(", ");
}
/** 한 선생님의 줄 → 양식 쪽 */
export const pmPages = (rows, univ, note) => rows.slice().sort(pmOrder).map((r) => ({ date: r.date, start: r.start, end: r.end, nos: r.students, names: r.names, univ: univ(r.key) || "", kind: r.kind, head: pmHead(r), text: note(r.key, slotOf(r)) || "" }));
export async function pmBytes(teacher, rows, univ, note, sign = "") { return buildPmHwpx(await loadPmTemplate(), teacher, pmPages(rows, univ, note), sign); }

// ================= 선생님 화면 =================
export function pmPlanHtml(pm, signed, today) {
  const rows = (pm.rows || []).slice().sort(pmOrder), min = rows.reduce((n, r) => n + r.minutes, 0), n = (k) => rows.filter((r) => r.kind === k).length;
  return `<div class="card" id="gdPmCard"><h3>제시문·MMI·논술 지도 일정 <span class="muted" style="font-weight:400;font-size:14px">공개 ${esc(fmtMs(pm.publishedAtMs))}</span></h3>
    <div class="gd-sum">${["제시문", "MMI", "논술"].filter(n).map((k) => `<span>${k} ${n(k)}회</span>`).join("")}<span>총 ${min}분 (${(min / 60).toFixed(1)}시간)</span><span>지도 일지 ${rows.length}장</span></div>
    <div class="gd-row"><button type="button" class="btn-primary" id="gdPmDown" ${signed ? "" : "disabled"}>지도 일지 내려받기 (한글 hwpx)</button>${signed ? "" : '<span class="gd-warn">위 \'내 서명\'을 먼저 넣어 주세요.</span>'}</div>
    <ul class="gd-list">${rows.map((r) => `<li class="${r.date < today ? "gd-past" : ""}"><span class="w">${esc(dayLabel(r.date))} ${esc(r.start)}~${esc(r.end)}</span><span>${esc(r.kind)}${r.team ? " " + esc(r.team) : ""} ${r.seq}회차${r.room ? ` ${r.room}번 방` : ""}</span>
      <span class="m">${r.students.map((x, i) => `${esc(x)} ${esc(r.names[i] || "")}`).join(", ")}${r.partners?.length ? ` · 함께: ${r.partners.map(esc).join(", ")}` : ""}</span></li>`).join("")}</ul></div>`;
}
export async function downloadPm(name, pm, sign) {
  saveBlob(`${PM_FILE}_${name}.hwpx`, await pmBytes(name, pm.rows || [], (k) => pm.univ?.[k], (k, s) => pm.notes?.[k]?.[s], sign), "application/hwp+zip");
}

// ================= 관리 ⑩ · 제시문·MMI·논술 =================
const noteOf = (key, slot) => A.notes[pmNoteId(key)]?.[slot] || "";
const univOf = (key) => { const g = P.groups.find((x) => x.key === key); return g ? pmUniv(g) : ""; };
const ctx = () => ({ groups: P.groups, unavail: A.un.flatMap((u) => toUnavailRows(staffOf(u.id) || u.staffName, u.days)), other: mainRef()?.rows || [], config: { ...pmCfg(), excluded: A.cfg.excluded, weeklyMax: A.cfg.weeklyMax, dailyMax: A.cfg.dailyMax } });
// 글이 필요한 자리: 배정된 줄에서 (제시문은 함께한 선생님이 같은 글 → 한 번)
function slots(rows) {
  const by = {}; rows.forEach((r) => ((by[r.key] ||= {})[slotOf(r)] = { seq: r.seq, room: r.room }));
  return P.groups.filter((g) => by[g.key]).map((g) => ({ g, list: Object.entries(by[g.key]).map(([id, x]) => ({ id, ...x })).sort((a, b) => a.seq - b.seq || a.room - b.room) }));
}

export function pmHtml() {
  const c = pmCfg(), tt = pmTotals(P.groups), names = teachersOf(P.groups), n = (k) => P.groups.filter((g) => g.kind === k);
  const noAcct = names.filter((x) => !S.staff.some((t) => t.name === x)), main = mainRef();
  return `<div class="card"><h3>2. 기간 · 명단</h3>
      <div class="gd-f"><label>지도기간 시작<input type="date" id="gpP0" value="${esc(c.pmStart)}"></label><label>지도기간 끝<input type="date" id="gpP1" value="${esc(c.pmEnd)}"></label></div>
      <label style="display:grid;gap:4px;margin-top:10px"><b>학생·팀·교사 명단 <span class="muted" style="font-weight:400">(관리자만 봐요)</span></b>
        <textarea id="gpRoster" rows="9" spellcheck="false" placeholder="${esc(ROSTER_HELP)}" style="font-family:ui-monospace,monospace;font-size:13px;white-space:pre;overflow-x:auto">${esc(P.text)}</textarea></label>
      <details style="margin:6px 0"><summary class="muted">적는 법</summary><pre style="white-space:pre-wrap;font-size:13px;margin:6px 0">${esc(ROSTER_HELP)}</pre><p class="muted" style="margin:0">한 줄에 하나. '마지막 면접일(시험일)' 전날까지 배정돼요. 운영 제외일·주 권장 횟수는 '생기부 기반 면접' 쪽 설정을 같이 써요.</p></details>
      ${P.errors.length ? `<ul class="gd-bad" id="gpErr">${P.errors.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>` : ""}
      <button type="button" class="btn-primary" id="gpSave">기간·명단 저장</button></div>
    <div class="card"><h3>3. 원본 배정량</h3>${P.groups.length ? `<p class="muted" style="margin:0 0 6px">제시문 ${n("제시문").length}명 · MMI ${n("MMI").length}명 · 논술 ${n("논술").length}팀 ${n("논술").reduce((m, g) => m + g.students.length, 0)}명 · 교사 ${names.length}명</p>
      ${noAcct.length ? `<p class="gd-bad">교사 계정이 없는 이름: ${noAcct.map(esc).join(", ")} — ② 교사 계정의 이름과 같은지 확인해 주세요.</p>` : ""}
      <div class="table-wrap"><table id="gpTg"><thead><tr><th>선생님</th><th class="n">제시문(60분)</th><th class="n">MMI(30분)</th><th class="n">논술(60분)</th><th class="n">총 분</th></tr></thead><tbody>${names.map((x) => `<tr><td>${esc(x)}</td><td class="n">${tt[x].제시문}</td><td class="n">${tt[x].MMI}</td><td class="n">${tt[x].논술}</td><td class="n">${tt[x].min}</td></tr>`).join("")}</tbody></table></div>` : '<p class="muted">명단을 저장하면 여기에 나와요.</p>'}</div>
    <div class="card"><h3>4. 시간 배정</h3><p class="gd-lead muted">선생님 불가시간과 <b>생기부 기반 면접 일지의 시간</b>(교사·학생 모두)을 피해서 무작위로 배정해요. 제시문은 함께하는 선생님이 같은 시각, MMI 는 하루에 방을 한 바퀴(방마다 30분), 논술은 팀이 함께 60분이에요.</p>
      ${main ? "" : '<p class="gd-warn">생기부 기반 면접 일지를 아직 배정하지 않았어요. 그쪽을 먼저 배정하는 편이 좋아요.</p>'}
      <button type="button" class="btn-primary" id="gpRun" ${P.groups.length && !P.errors.length ? "" : "disabled"}>${P.run ? "다시 배정 (새 무작위)" : "시간 배정"}</button>
      <div id="gpOut">${P.run ? runHtml() : ""}</div></div>`;
}
function runHtml() {
  const r = P.run, x = ctx(), ck = checkPm(r.rows, { ...x, missing: r.unassigned || [] }), tt = pmTotals(P.groups), ac = pmActuals(r.rows), miss = r.unassigned || [];
  const names = [...new Set([...Object.keys(tt), ...Object.keys(ac)])].sort((a, b) => a.localeCompare(b, "ko")), z = { 제시문: 0, MMI: 0, 논술: 0, min: 0 };
  const cell = (a, b) => `<td class="n">${a}${a - b ? ` <span class="gd-bad">(${a > b ? "+" : ""}${a - b})</span>` : ""}</td>`;
  const sl = slots(r.rows), need = sl.reduce((n, s) => n + s.list.length, 0), have = sl.reduce((n, s) => n + s.list.filter((y) => noteOf(s.g.key, y.id)).length, 0), pub = A.cfg.pmPublishedRunId === r.id;
  return `<p class="muted">${esc(fmtMs(r.createdAtMs))} 배정 · 지도 일지 ${r.rows.length}장${pub ? ' · <span class="gd-ok">공개됨</span>' : ' · <span class="gd-warn">아직 공개 안 함</span>'}</p>
    <h4>검사 (모두 0이어야 공개)</h4>
    <ul class="gd-list" id="gpCk">${Object.entries(PM_CHECK).map(([k, l]) => `<li><span class="w">${esc(l)}</span><span class="${ck.counts[k] ? "gd-bad" : "gd-ok"}">${ck.counts[k]}건</span>${ck.details[k].length ? `<span class="m">${ck.details[k].slice(0, 3).map(esc).join("<br>")}</span>` : ""}</li>`).join("")}
      <li><span class="w">미배정</span><span class="${miss.length ? "gd-bad" : "gd-ok"}">${miss.length}건</span>${miss.length ? `<span class="m">${miss.map((u) => `${esc(u.key)} · ${esc(u.teachers)} — ${esc(u.reason)}`).join("<br>")}</span>` : ""}</li></ul>
    <h4>선생님별 실제 (괄호 = 명단과 차이)</h4>
    <div class="table-wrap"><table><thead><tr><th>선생님</th><th class="n">제시문</th><th class="n">MMI</th><th class="n">논술</th><th class="n">총 분</th><th></th></tr></thead><tbody>${names.map((t) => { const a = ac[t] || z, b = tt[t] || z; return `<tr><td>${esc(t)}</td>${cell(a.제시문, b.제시문)}${cell(a.MMI, b.MMI)}${cell(a.논술, b.논술)}${cell(a.min, b.min)}<td><button type="button" class="btn-sm" data-gphw="${esc(t)}">hwpx</button></td></tr>`; }).join("")}</tbody></table></div>
    <details style="margin-top:8px"><summary>전체 일정 보기 (${r.rows.length}줄)</summary><div class="table-wrap"><table><thead><tr><th>날짜</th><th>시간</th><th>구분</th><th>학생</th><th>선생님</th></tr></thead><tbody>${r.rows.map((y) => `<tr><td>${esc(dayLabel(y.date))}</td><td>${esc(y.start)}~${esc(y.end)}</td><td>${esc(y.kind)}${y.team ? " " + esc(y.team) : ""} ${y.seq}회차${y.room ? ` ${y.room}번 방` : ""}</td><td>${y.students.map((n, i) => `${esc(n)} ${esc(y.names[i])}`).join(", ")}</td><td>${esc(y.teacher)}</td></tr>`).join("")}</tbody></table></div></details>
    <div class="gd-row" style="margin-top:8px"><button type="button" id="gpCsv">전체 일정 CSV</button><button type="button" id="gpAll">선생님 전원 지도 일지 (zip)</button></div>
    <h4>5. 지도 내용 및 피드백 (AI 작성)</h4>
    <p class="muted">구분(제시문·MMI·인문/자연계열 논술)과 대학·논술 유형을 보고 회차마다 다르게 써요. 학생 이름·학번·학생부는 보내지 않아요. Claude Sonnet 5.5 · 전체 약 1천 원 안팎 (추정).</p>
    <div class="gd-row"><b id="gpHave">${have} / ${need}칸 작성됨</b><button type="button" class="btn-primary" id="gpAi" ${have === need ? "disabled" : ""}>${have ? "남은 칸 AI 작성" : "AI 내용 작성"}</button><button type="button" id="gpNotes">글 보기·고치기</button></div>
    <div class="gd-prog" id="gpProg" hidden><b></b></div><div id="gpMsg" class="muted"></div>
    <h4>6. 공개</h4><p class="muted">공개하면 선생님 '지도 일지' 화면에 생기부 기반 면접 일지와 따로 나와요.</p>
    <button type="button" class="btn-primary" id="gpPub" ${ck.total ? "disabled" : ""}>${pub ? "다시 공개 (글 고친 것 반영)" : "공개"}</button>${ck.total ? ' <span class="gd-bad">검사에서 걸린 것이 있어 공개할 수 없어요. 생기부 일지나 불가시간이 바뀌었으면 다시 배정해 주세요.</span>' : ""}`;
}

export function bindPm(el) {
  $("#gpSave", el).onclick = saveRoster;
  $("#gpRun", el).onclick = doRun;
  if (!P.run) return;
  $$("[data-gphw]", el).forEach((b) => b.onclick = async () => {
    const n = b.dataset.gphw, rows = P.run.rows.filter((r) => r.teacher === n);
    if (!rows.length) return toast("지도 일정이 없어요.", "error");
    try { saveBlob(`${PM_FILE}_${n}.hwpx`, await pmBytes(n, rows, univOf, noteOf, signOfName(n)), "application/hwp+zip"); if (!signOfName(n)) toast(`${n} 선생님은 아직 서명을 넣지 않아 서명 없이 받았어요.`, "error", 6000); } catch (e) { showError(e, "지도 일지 만들기"); }
  });
  $("#gpCsv", el).onclick = () => {
    const L = [["교사", "날짜", "요일", "시작", "종료", "분", "구분", "팀", "회차", "방", "학번", "이름"].join(",")];
    P.run.rows.slice().sort((a, b) => a.teacher.localeCompare(b.teacher, "ko") || pmOrder(a, b)).forEach((r) => L.push([r.teacher, r.date, "일월화수목금토"[new Date(r.date + "T00:00:00").getDay()], r.start, r.end, r.minutes, r.kind === "논술" ? seriesOf(r.team) : r.kind, r.team, r.seq, r.room || "", r.students.join(" "), r.names.join(" ")].map(csvCell).join(",")));
    saveBlob("제시문·MMI·논술 지도 일정.csv", "﻿" + L.join("\r\n"), "text/csv;charset=utf-8");
  };
  $("#gpAll", el).onclick = async (ev) => {
    const b = ev.currentTarget; b.disabled = true;
    try {
      const names = [...new Set(P.run.rows.map((r) => r.teacher))].sort((a, c) => a.localeCompare(c, "ko")), files = [];
      for (const n of names) files.push({ name: `${PM_FILE}_${n}.hwpx`, data: await pmBytes(n, P.run.rows.filter((r) => r.teacher === n), univOf, noteOf, signOfName(n)) });
      saveBlob(`${PM_FILE}_전체.zip`, zipStore(files), "application/zip");
      const no = names.filter((n) => !signOfName(n)); if (no.length) toast(`서명을 아직 넣지 않은 선생님 ${no.length}명은 서명 없이 들어갔어요.`, "error", 8000);
    } catch (e) { showError(e, "지도 일지 묶기"); } finally { b.disabled = false; }
  };
  $("#gpAi", el).onclick = () => runAi(el);
  $("#gpNotes", el).onclick = notesModal;
  $("#gpPub", el).onclick = publish;
}

async function saveRoster() {
  const text = $("#gpRoster", A.el).value, s = $("#gpP0", A.el).value, e = $("#gpP1", A.el).value;
  if (!s || !e || e < s) return toast("지도기간을 확인해 주세요.", "error");
  const r = parseRoster(text);
  if (r.errors.length) { P.text = text; P.errors = r.errors; drawAdmin(); return toast(`명단에 고칠 곳이 ${r.errors.length}군데 있어요. 저장하지 않았어요.`, "error", 6000); }
  const names = teachersOf(r.groups), main = new Set(); S.students.forEach((x) => { const a = x.assign || {}; [a.s1, a.s2, a.s3a, a.s3b].forEach((n) => n && main.add(n)); });
  // pmOnly: 생기부 배정에는 없고 이 명단에만 있는 선생님 → 입력을 막은 뒤에도 불가시간을 넣을 수 있고 이름 메뉴에 안내가 뜬다
  const cfg = { pmStart: s, pmEnd: e, pmTeachers: names, pmOnly: names.filter((n) => !main.has(n)) };
  try {
    await setDoc(doc(db, "guidanceRuns", "pmRoster"), { kind: "pmRoster", text, updatedAtMs: Date.now() });
    await setDoc(doc(db, "config", "guidance"), cfg, { merge: true });
    Object.assign(A.cfg, cfg); Object.assign(P, r, { text }); toast("저장했어요."); drawAdmin();
  } catch (err) { showError(err, "명단 저장"); }
}
async function doRun() {
  if (A.cfg.pmPublishedRunId && !(await confirmBox({ title: "다시 배정할까요?", what: "이미 공개한 제시문·MMI·논술 지도 일정이 있어요.", note: "[공개]를 누르기 전까지 선생님 화면은 그대로예요.", yes: "다시 배정" }))) return;
  const b = $("#gpRun", A.el); b.disabled = true; b.textContent = "배정하는 중…"; await new Promise((r) => setTimeout(r, 30));
  try {
    const x = ctx(), seed = crypto.getRandomValues(new Uint32Array(1))[0] || 7, res = runPm({ ...x, config: { ...x.config, seed } });
    const id = doc(collection(db, "guidanceRuns")).id, run = { kind: "pm", createdAtMs: Date.now(), seed, status: "draft", cfg: { pmStart: x.config.pmStart, pmEnd: x.config.pmEnd }, rows: res.rows, unassigned: res.unassigned };
    await setDoc(doc(db, "guidanceRuns", id), run);
    await setDoc(doc(db, "config", "guidance"), { pmLastRunId: id }, { merge: true });
    if (P.run && P.run.id === A.cfg.pmPublishedRunId) P.pub = P.run;
    A.cfg.pmLastRunId = id; P.run = { id, ...run };
    toast(`배정했어요: ${res.rows.length}장, 미배정 ${res.unassigned.length}건`);
  } catch (e) { showError(e, "시간 배정"); }
  drawAdmin();
}

// ---------- AI ----------
async function runAi(el) {
  const items = [];
  slots(P.run.rows).forEach(({ g, list }) => {
    const todo = list.filter((x) => !noteOf(g.key, x.id)), all = { rounds: Math.max(...list.map((x) => x.seq)), rooms: g.kind === "MMI" ? g.teachers.length : 0 };
    for (let i = 0; i < todo.length; i += 4) items.push({ g, send: { id: String(items.length), kind: g.kind, series: g.kind === "논술" ? seriesOf(g.team) : "", type: g.kind === "논술" ? g.extra : "", univ: g.kind === "논술" ? "" : pmUniv(g), ...all, slots: todo.slice(i, i + 4) } });
  });
  if (!items.length) return;
  if (!(await confirmBox({ title: "AI 내용 작성", what: `${items.reduce((n, x) => n + x.send.slots.length, 0)}칸`, note: "몇 분 걸려요. 이 화면을 닫지 마세요. 중간에 멈추면 다시 누르면 남은 칸만 이어서 해요.", yes: "작성 시작" }))) return;
  $("#gpAi", el).disabled = true; const prog = $("#gpProg", el); prog.hidden = false;
  const queue = []; for (let i = 0; i < items.length; i += 4) queue.push(items.slice(i, i + 4));
  let done = 0; const fail = new Set();
  const worker = async () => {
    while (queue.length) {
      const b = queue.shift(), r = await aiCall(S.ctx.user, "gjpm", { items: b.map((x) => x.send) }, 360000);
      for (const x of b) {
        const got = r?.results?.[x.send.id], why = !r?.ok ? (r?.error === "bad_request" ? "booth-ai 새 버전 배포 필요" : r?.error === "no_credit" ? "AI 크레딧 부족" : r?.error || "실패") : got?.error || "";
        if (!r?.ok || !got || got.error) { fail.add(`${x.g.key}(${why || "없음"})`); continue; }
        const id = pmNoteId(x.g.key), merged = { ...(A.notes[id] || {}), ...Object.fromEntries(x.send.slots.filter((s) => got[s.id]).map((s) => [s.id, got[s.id]])) };
        A.notes[id] = merged;   // 같은 묶음(MMI)을 두 요청이 나눠 쓰므로 먼저 합쳐 둔다
        try { await setDoc(doc(db, "guidanceNotes", id), { r: merged, atMs: Date.now() }); } catch (_) { fail.add(`${x.g.key}(저장)`); }
      }
      done += b.length; $("b", prog).style.width = `${Math.round(done / items.length * 100)}%`;
    }
  };
  await Promise.all([worker(), worker()]);
  toast(fail.size ? "못 만든 칸이 있어요. 다시 누르면 이어서 해요." : "AI 내용을 모두 만들었어요.", fail.size ? "error" : "ok", 6000);
  drawAdmin();
  if (fail.size) $("#gpMsg", A.el).textContent = "못 만든 묶음: " + [...fail].join(", ");
}
function notesModal() {
  const sl = slots(P.run.rows);
  const body = openModal("지도 내용 및 피드백 (제시문·MMI·논술)", `<div class="gd"><label class="gd-row">묶음 <select id="gqPick" style="width:auto">${sl.map(({ g }, i) => `<option value="${i}">${esc(g.kind)} · ${esc(g.team || g.students.map((x) => `${x.no} ${x.name}`).join(", "))}</option>`).join("")}</select></label><div id="gqBody"></div></div>`, true);
  const draw = () => {
    const { g, list } = sl[$("#gqPick", body).value], id = pmNoteId(g.key);
    $("#gqBody", body).innerHTML = `<p class="muted">${esc(pmUniv(g) || "대학 정보 없음")}</p>${list.map((x) => `<label style="display:grid;gap:4px;margin-bottom:10px"><b>${esc(pmHead({ ...x, kind: g.kind, team: g.team }))}</b><textarea data-sl="${esc(x.id)}" rows="7">${esc(noteOf(g.key, x.id))}</textarea></label>`).join("")}
      <button type="button" class="btn-primary" id="gqSave">저장</button> <span class="muted">저장한 뒤 [다시 공개]를 눌러야 선생님 지도 일지에 반영돼요.</span>`;
    $("#gqSave", body).onclick = async () => {
      const r = { ...(A.notes[id] || {}) }; $$("[data-sl]", body).forEach((t) => { r[t.dataset.sl] = t.value.trim().slice(0, 1500); });
      try { await setDoc(doc(db, "guidanceNotes", id), { r, atMs: Date.now(), edited: true }); A.notes[id] = r; toast("저장했어요."); } catch (e) { showError(e, "글 저장"); }
    };
  };
  $("#gqPick", body).onchange = draw; draw();
}

// ---------- 공개: guidancePlan/{staffId} 의 pm 칸만 바꾼다 (생기부 일지 rows 는 그대로) ----------
async function publish() {
  const r = P.run, ck = checkPm(r.rows, { ...ctx(), missing: r.unassigned || [] });
  if (ck.total) return toast("검사에서 걸린 것이 있어요.", "error");
  const by = {}; r.rows.forEach((x) => (by[x.teacher] ||= []).push(x));
  const miss = Object.keys(by).filter((n) => !S.staff.some((t) => t.name === n)), empty = slots(r.rows).reduce((n, s) => n + s.list.filter((x) => !noteOf(s.g.key, x.id)).length, 0);
  const what = `선생님 ${Object.keys(by).length - miss.length}명 · 지도 일지 ${r.rows.length}장${r.unassigned?.length ? ` · <b>미배정 ${r.unassigned.length}건</b>` : ""}${empty ? ` · <b>내용 빈 칸 ${empty}개</b>` : ""}${miss.length ? `<br><b>계정 없어 못 받는 선생님: ${miss.map(esc).join(", ")}</b>` : ""}`;
  if (!(await confirmBox({ title: A.cfg.pmPublishedRunId ? "새 결과로 다시 공개할까요?" : "공개할까요?", what, note: "생기부 기반 면접 일지는 그대로 있어요.", yes: "공개" }))) return;
  try {
    const old = Object.fromEntries((await getDocs(collection(db, "guidancePlan"))).docs.map((d) => [d.id, d.data()])), now = Date.now(), b = writeBatch(db), keep = new Set();
    Object.entries(by).forEach(([name, rows]) => {
      const st = S.staff.find((t) => t.name === name); if (!st) return; keep.add(st.id);
      const keys = [...new Set(rows.map((x) => x.key))];
      b.set(doc(db, "guidancePlan", st.id), { ...(old[st.id] || {}), staffId: st.id, staffName: name, pm: { runId: r.id, publishedAtMs: now, rows, univ: Object.fromEntries(keys.map((k) => [k, univOf(k)])), notes: Object.fromEntries(keys.map((k) => [k, A.notes[pmNoteId(k)] || {}])) } });
    });
    Object.entries(old).filter(([id, d]) => d.pm && !keep.has(id)).forEach(([id, d]) => { const { pm, ...rest } = d; rest.rows ? b.set(doc(db, "guidancePlan", id), rest) : b.delete(doc(db, "guidancePlan", id)); });
    await b.commit();
    await setDoc(doc(db, "guidanceRuns", r.id), { status: "published", publishedAtMs: now }, { merge: true });
    await setDoc(doc(db, "config", "guidance"), { pmPublishedRunId: r.id, pmPublishedAtMs: now }, { merge: true });
    A.cfg.pmPublishedRunId = r.id; A.cfg.pmPublishedAtMs = now; P.pub = r;
    await loadPubs();
    toast("공개했어요. 선생님들이 제시문·MMI·논술 지도 일지를 내려받을 수 있어요.", "ok", 6000); drawAdmin();
  } catch (e) { showError(e, "공개"); }
}
