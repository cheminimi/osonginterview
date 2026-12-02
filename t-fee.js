// 관리 ⑪ 원고료 동의서 — 관리자만 (2026-12-02, spec-fee-consent 6장)
// 처음 설정(받는 기간·대상·내려받기 비밀번호) · 현황 · 기간 바꾸기·멈춤·다시 열기 · 안 낸 학생 알림 · 내려받기 · 삭제
// - 이 화면의 표에는 연락처·계좌·서명이 나오지 않는다 (잠긴 채로 둠). 풀기는 [동의서 모두 내려받기]에서만, 메모리에서만
// - 내려받기 비밀번호·풀린 개인키·풀린 내용은 어디에도 저장하지 않는다 (localStorage·Firestore·콘솔 금지)
// - 다른 선생님에게는 메뉴 자체가 없고, 규칙도 관리자만 읽게 한다
import {
  db, doc, getDoc, getDocs, setDoc, updateDoc, addDoc, deleteDoc, collection, writeBatch, serverTimestamp, $, $$, esc, toast, showError, confirmBox, reauth, deleteField
} from "./common.js";
import { S, openModal, closeModal } from "./t-core.js";
import { load as loadReviews } from "./t-reviews.js";
import { queueNotify } from "./notify.js";
import { FEE_TITLE, feeOpenNow } from "./fee.js";

const WD = "일월화수목금토";
const md = (ms) => { const d = new Date(ms); return `${d.getMonth() + 1}/${d.getDate()}(${WD[d.getDay()]})`; };
const dayOf = (ms) => { const d = new Date(ms + 9 * 3600000); return d.toISOString().slice(0, 10); };   // 한국 날짜
const fromMsOf = (day) => new Date(`${day}T00:00:00+09:00`).getTime();
const toMsOf = (day) => new Date(`${day}T23:59:59+09:00`).getTime();
const today = () => dayOf(Date.now());
const log = (type, extra = {}) => addDoc(collection(db, "feeLogs"), { type, byUid: S.ctx.user.uid, at: serverTimestamp(), ...extra }).catch((e) => console.warn("원고료 동의서 기록", e?.code));
const pwErr = (e) => (/wrong-password|invalid-credential|invalid-login/.test(e?.code || "") ? "로그인 비밀번호가 맞지 않아요." : /too-many/.test(e?.code || "") ? "잠시 뒤에 다시 해 주세요. (여러 번 틀렸어요)" : "본인 확인을 하지 못했어요. 인터넷 연결을 확인해 주세요.");

let panel = null, cfg = null, forms = [], revN = new Map(), busy = false;
const reviewCount = (no) => revN.get(String(no)) || 0;
const targets = () => (cfg?.target === "picked" ? S.students.filter((s) => (cfg.picked || []).map(String).includes(String(s.studentNo))) : S.students.filter((s) => reviewCount(s.studentNo) > 0));

export async function renderFeeAdmin(el) {
  panel = el;
  if (!S.ctx?.isAdmin) { el.innerHTML = ""; return; }
  if (busy) return; busy = true;
  el.innerHTML = '<div class="muted">불러오는 중…</div>';
  try {
    const [c, f] = await Promise.all([getDoc(doc(db, "config", "fee")), getDocs(collection(db, "feeForms")), loadReviews()]);
    cfg = c.exists() ? c.data() : null;
    forms = f.docs.map((d) => ({ id: d.id, ...d.data() }));
    revN = new Map(); (S.reviews || []).forEach((r) => { const k = String(r.studentNo || ""); if (k) revN.set(k, (revN.get(k) || 0) + 1); });
  } catch (e) { busy = false; el.innerHTML = '<div class="notice">원고료 동의서 자료를 불러오지 못했어요. 관리자 계정인지 확인해 주세요.</div>'; return showError(e, "원고료 동의서"); }
  busy = false;
  if (!cfg || !cfg.keyId) drawSetup(); else drawStatus();
}

// ---- 처음 설정
function drawSetup() {
  const n = S.students.filter((s) => reviewCount(s.studentNo) > 0).length;
  const d0 = today(), d1 = dayOf(Date.now() + 10 * 86400000);
  panel.innerHTML = `<h2 style="margin:0 0 4px">원고료 동의서 받기 — 처음 설정</h2><div class="muted">면접 후기를 쓴 학생에게 동의서를 받아 한꺼번에 내려받아요.</div>
    ${cfg && !cfg.keyId && cfg.deletedAtMs ? `<div class="notice" style="margin-top:10px">지난번에 받은 동의서는 ${esc(new Date(cfg.deletedAtMs).toLocaleDateString("ko-KR"))}에 모두 지웠어요. 내려받은 파일도 컴퓨터에서 지워 주세요. 새로 받으려면 아래에서 다시 시작해요 (새 열쇠가 만들어져요).</div>` : ""}
    <form class="card" style="margin-top:12px" id="feeSet">
      <div class="grid grid-2" style="gap:0 12px"><div class="field"><label>받는 기간</label><div class="row"><input type="date" name="from" value="${d0}" required style="flex:1"><span>~</span><input type="date" name="to" value="${d1}" required style="flex:1"></div></div>
        <div class="field"><label>대상</label><select name="target"><option value="reviewers">면접 후기를 쓴 학생 전원 (지금 ${n}명)</option><option value="picked">내가 고른 학생만</option></select></div></div>
      <div class="field" id="feePickF" hidden><label>고른 학생 — 학번을 쉼표나 줄바꿈으로</label><textarea name="picked" style="min-height:60px" placeholder="예: 3101, 3107, 3212"></textarea></div>
      <div class="field"><label>내려받기 비밀번호 만들기</label><div class="grid grid-2" style="gap:0 12px"><input type="password" name="dl1" placeholder="12자 이상" autocomplete="new-password" minlength="12" required><input type="password" name="dl2" placeholder="한 번 더" autocomplete="new-password" minlength="12" required></div></div>
      <div class="pf-warn"><b>이 비밀번호는 어디에도 저장되지 않아요.</b> 잊으면 받은 동의서를 풀 수 없어 학생들이 다시 써야 해요. 종이에 적어 잠가 두세요. 로그인 비밀번호와 다르게 정해 주세요.</div>
      <div class="row" style="margin-top:12px"><span class="muted sm" id="feeSetMsg"></span><div class="spacer"></div><button class="btn-primary" id="feeOpenBtn">받기 시작</button></div></form>`;
  const f = $("#feeSet", panel);
  f.target.onchange = () => { $("#feePickF", panel).hidden = f.target.value !== "picked"; };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const from = f.from.value, to = f.to.value, dl = f.dl1.value;
    if (!from || !to || to < from) return toast("받는 기간을 확인해 주세요. (마감일이 시작일보다 빨라요)", "error");
    if (to < today()) return toast("마감일이 이미 지났어요.", "error");
    if (dl.length < 12) return toast("내려받기 비밀번호는 12자 이상으로 정해 주세요.", "error");
    if (dl !== f.dl2.value) return toast("내려받기 비밀번호 두 칸이 달라요.", "error");
    let picked = [];
    if (f.target.value === "picked") {
      picked = [...new Set(f.picked.value.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean))];
      const unknown = picked.filter((no) => !S.students.some((s) => String(s.studentNo) === no));
      if (!picked.length) return toast("고른 학생의 학번을 적어 주세요.", "error");
      if (unknown.length) return toast(`명단에 없는 학번이 있어요: ${unknown.slice(0, 5).join(", ")}`, "error", 7000);
    }
    const btn = $("#feeOpenBtn", panel), msg = $("#feeSetMsg", panel); btn.disabled = true;
    try {
      // 로그인 비밀번호와 같은지: 그 글자로 본인 확인이 되면 같은 것 → 거절
      msg.textContent = "비밀번호를 확인하는 중…";
      let same = false; try { await reauth(S.ctx.user, dl); same = true; } catch (_) {}
      if (same) { btn.disabled = false; msg.textContent = ""; return toast("로그인 비밀번호와 다르게 정해 주세요.", "error", 7000); }
      msg.textContent = "열쇠를 만드는 중… (몇 초 걸려요)";
      const C = await import("./fee-crypto.js");
      const kp = await C.makeKeyPair();
      const wrapped = await C.wrapPrivateKey(kp.pkcs8, dl);
      kp.pkcs8.fill(0);
      const b = writeBatch(db);
      b.set(doc(db, "config", "fee"), { open: true, fromMs: fromMsOf(from), toMs: toMsOf(to), target: f.target.value, picked, keyId: kp.keyId, pubKey: kp.pubKey, title: FEE_TITLE });
      b.set(doc(db, "feeAdmin", "key"), { keyId: kp.keyId, ...wrapped });
      await b.commit();
      f.dl1.value = ""; f.dl2.value = "";
      await log("open");
      cfg = { open: true, fromMs: fromMsOf(from), toMs: toMsOf(to), target: f.target.value, picked, keyId: kp.keyId, pubKey: kp.pubKey, title: FEE_TITLE };
      const T = targets();
      T.forEach((s) => queueNotify({ key: String(s.studentNo), title: "면접 후기 원고료 동의서를 내 주세요", body: `${md(cfg.toMs)}까지 · 눌러서 바로 쓰기`, url: "student.html#fee", tag: "fee" }));
      toast(`받기 시작했어요. 대상 ${T.length}명에게 알림을 보냈어요.`);
      forms = []; drawStatus();
    } catch (err) { btn.disabled = false; msg.textContent = ""; showError(err, "받기 시작"); }
  };
}

// ---- 현황
function stateOf() {
  const now = Date.now();
  if (cfg.open !== true) return { t: "멈춤", cls: "badge-gray" };
  if (now < cfg.fromMs) return { t: `시작 전 · ${md(cfg.fromMs)}부터`, cls: "badge-blue" };
  if (now > cfg.toMs) return { t: `마감 · ${md(cfg.toMs)}까지였어요`, cls: "badge-gray" };
  return { t: `받는 중 · ${md(cfg.toMs)}까지`, cls: "badge-green" };
}
function drawStatus() {
  const T = targets(), tset = new Set(T.map((s) => String(s.studentNo))), byNo = new Map(forms.map((f) => [String(f.studentNo || f.id), f]));
  const yes = T.filter((s) => byNo.get(String(s.studentNo))?.agree === true), no = T.filter((s) => byNo.get(String(s.studentNo))?.agree === false), yet = T.filter((s) => !byNo.has(String(s.studentNo)));
  const extra = forms.filter((f) => !tset.has(String(f.studentNo || f.id)));
  const st = stateOf();
  const when = (f) => { const d = f?.submittedAt?.toDate ? f.submittedAt.toDate() : null; return d ? `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}${f.n > 1 ? ` <span class="muted sm">(다시 냄 · ${f.n}번째)</span>` : ""}` : "-"; };
  const row = (s, f, out = false) => `<tr><td>${esc(s.studentNo)}</td><td>${esc(s.name || "")}${out ? ' <span class="badge badge-orange">대상 밖</span>' : ""}</td><td>${reviewCount(s.studentNo)}건</td>
    <td>${!f ? '<span class="muted">아직 안 냄</span>' : f.agree ? '<span class="badge badge-green">동의함 · 제출</span>' : '<span class="badge badge-gray">동의하지 않음</span>'}</td><td>${f ? when(f) : "-"}</td><td>${f?.agree ? "🔒 잠김" : "-"}</td></tr>`;
  const nudged = cfg.nudgeDay === today();
  panel.innerHTML = `<div class="row"><h2 style="margin:0">원고료 동의서</h2><span class="badge ${st.cls}" id="feeState">${esc(st.t)}</span><span class="muted sm">${esc(md(cfg.fromMs))} ~ ${esc(md(cfg.toMs))}</span><div class="spacer"></div>
      <button type="button" class="btn-sm" id="feePeriod">기간 바꾸기</button><button type="button" class="btn-sm" id="feePause">${cfg.open === true ? "받기 멈춤" : "다시 열기"}</button></div>
    <div class="pf-kpis" style="margin-top:12px"><div class="pf-kpi"><small>대상 (${cfg.target === "picked" ? "고른 학생" : "후기 쓴 학생"})</small><b id="feeK0">${T.length}</b></div><div class="pf-kpi"><small>동의함 · 제출</small><b id="feeK1">${yes.length}</b></div>
      <div class="pf-kpi"><small>동의하지 않음</small><b id="feeK2">${no.length}</b></div><div class="pf-kpi"><small>아직 안 냄</small><b id="feeK3">${yet.length}</b></div></div>
    <div class="row" style="margin-top:12px"><button type="button" class="btn-primary" id="feeDown" ${forms.some((f) => f.agree) ? "" : "disabled"}>동의서 모두 내려받기</button>
      <button type="button" id="feeNudge" ${yet.length && feeOpenNow(cfg) && !nudged ? "" : "disabled"} title="하루에 한 번만 보낼 수 있어요">안 낸 학생에게 알림 보내기${nudged ? " (오늘 보냄)" : ""}</button><button type="button" class="btn-sm" id="feeReload">새로 고침</button>
      <div class="spacer"></div><button type="button" class="btn-danger" id="feeDel">제출 끝 — 모두 삭제</button></div>
    <div class="card table-wrap" style="margin-top:12px;padding:6px 10px"><table><thead><tr><th>학번</th><th>이름</th><th>후기</th><th>상태</th><th>낸 때</th><th>연락처 · 계좌</th></tr></thead><tbody id="feeRows">
      ${[...yes, ...no, ...yet].sort((a, b) => String(a.studentNo).localeCompare(String(b.studentNo))).map((s) => row(s, byNo.get(String(s.studentNo)))).join("") || '<tr><td colspan="6" class="empty">대상 학생이 없어요. (면접 후기를 쓴 학생이 아직 없음)</td></tr>'}
      ${extra.map((f) => row(S.students.find((s) => String(s.studentNo) === String(f.studentNo || f.id)) || { studentNo: f.studentNo || f.id, name: "" }, f, true)).join("")}
      </tbody></table>
      <div class="muted sm" style="padding:8px 4px">연락처·계좌·서명은 잠겨 있어 이 표에는 나오지 않아요. 내려받을 때만 풀려요. 다른 선생님 화면에는 이 메뉴가 없어요.</div></div>`;
  $("#feeReload", panel).onclick = () => renderFeeAdmin(panel);
  $("#feePeriod", panel).onclick = periodModal;
  $("#feePause", panel).onclick = async () => {
    const open = cfg.open !== true;
    if (!(await confirmBox(open ? { title: "다시 받을까요?", what: `학생 화면에 동의서 쓰기가 다시 나타나요 (${md(cfg.toMs)}까지).`, yes: "다시 열기" } : { title: "받기를 멈출까요?", what: "학생 화면에서 동의서 쓰기가 사라지고, 제출도 받지 않아요.", note: "이미 받은 동의서는 그대로예요. [다시 열기]로 이어서 받을 수 있어요.", yes: "멈춤" }))) return;
    try { await updateDoc(doc(db, "config", "fee"), { open }); cfg.open = open; await log(open ? "open" : "pause"); toast(open ? "다시 열었어요." : "받기를 멈췄어요."); drawStatus(); }
    catch (e) { showError(e, "원고료 동의서"); }
  };
  $("#feeNudge", panel).onclick = async (e) => {
    e.currentTarget.disabled = true;
    try {
      await updateDoc(doc(db, "config", "fee"), { nudgeDay: today() }); cfg.nudgeDay = today();
      yet.forEach((s) => queueNotify({ key: String(s.studentNo), title: "면접 후기 원고료 동의서를 내 주세요", body: `${md(cfg.toMs)}까지 · 눌러서 바로 쓰기`, url: "student.html#fee", tag: "fee" }));
      toast(`안 낸 학생 ${yet.length}명에게 알림을 보냈어요.`); drawStatus();
    } catch (err) { showError(err, "알림 보내기"); }
  };
  $("#feeDown", panel).onclick = () => downloadModal();
  $("#feeDel", panel).onclick = () => deleteModal();
}

function periodModal() {
  const body = openModal("받는 기간 바꾸기", `<form id="feePer"><div class="notice">지금: <b>${esc(md(cfg.fromMs))} ~ ${esc(md(cfg.toMs))}</b><br><span class="muted">바꾸면 학생 화면에 바로 반영돼요. 마감을 늘리면 이미 낸 학생도 그때까지 다시 쓸 수 있어요.</span></div>
    <div class="field"><label>받는 기간</label><div class="row"><input type="date" name="from" value="${dayOf(cfg.fromMs)}" required style="flex:1"><span>~</span><input type="date" name="to" value="${dayOf(cfg.toMs)}" required style="flex:1"></div></div>
    <div class="row"><div class="spacer"></div><button class="btn-primary">바꾸기</button></div></form>`);
  $("#feePer", body).onsubmit = async (e) => {
    e.preventDefault();
    const f = e.currentTarget, from = f.from.value, to = f.to.value;
    if (!from || !to || to < from) return toast("마감일이 시작일보다 빨라요.", "error");
    try { await updateDoc(doc(db, "config", "fee"), { fromMs: fromMsOf(from), toMs: toMsOf(to) }); cfg.fromMs = fromMsOf(from); cfg.toMs = toMsOf(to); await log("period"); closeModal(); toast("받는 기간을 바꿨어요."); drawStatus(); }
    catch (err) { showError(err, "기간 바꾸기"); }
  };
}

// ---- 내려받기 (2단계에서 채움) · 삭제
let downloadImpl = null;
/** fee-download 쪽이 스스로를 걸어 둔다 (한글 파일·엑셀 만들기는 그 파일에서) */
export function setFeeDownload(fn) { downloadImpl = fn; }
async function downloadModal() {
  if (!downloadImpl) { try { await import("./t-fee-download.js"); } catch (_) {} }
  if (!downloadImpl) return toast("내려받기는 아직 준비 중이에요.", "error");
  downloadImpl({ cfg, forms, reviewCount, students: S.students, user: S.ctx.user, log, pwErr, done: () => renderFeeAdmin(panel) });
}
function deleteModal() {
  const n = forms.length;
  const body = openModal("받은 동의서를 모두 지울까요?", `<div class="muted">교육청에 낸 뒤에 눌러 주세요. 되돌릴 수 없어요.</div>
    <ul style="margin:10px 0;padding-left:18px;line-height:1.6"><li>잠긴 연락처·계좌·서명 ${n}건</li><li>내려받기 비밀번호 정보</li><li>남는 것: 누가 언제 냈는지 기록(학번·시각만)과 삭제 기록</li></ul>
    <form id="feeDelF"><div class="field"><label>확인 — '삭제'라고 입력</label><input name="ok" placeholder="삭제" autocomplete="off"></div>
    <div class="row"><button type="button" id="feeDelX">취소</button><div class="spacer"></div><button class="btn-danger" id="feeDelGo" disabled>모두 삭제</button></div></form>`);
  const f = $("#feeDelF", body);
  f.ok.oninput = () => { $("#feeDelGo", body).disabled = f.ok.value.trim() !== "삭제"; };
  $("#feeDelX", body).onclick = closeModal;
  f.onsubmit = async (e) => {
    e.preventDefault();
    if (f.ok.value.trim() !== "삭제") return;
    $("#feeDelGo", body).disabled = true;
    try {
      const snap = await getDocs(collection(db, "feeForms"));
      for (let i = 0; i < snap.docs.length; i += 400) { const b = writeBatch(db); snap.docs.slice(i, i + 400).forEach((d) => b.delete(d.ref)); await b.commit(); }
      await deleteDoc(doc(db, "feeAdmin", "key"));
      await updateDoc(doc(db, "config", "fee"), { open: false, keyId: "", pubKey: deleteField(), deletedAtMs: Date.now() });
      await log("delete", { n: snap.docs.length });
      closeModal();
      toast(`잠긴 동의서 ${snap.docs.length}건과 내려받기 비밀번호 정보를 지웠어요. 내려받은 파일도 컴퓨터에서 지워 주세요.`, "ok", 10000);
      renderFeeAdmin(panel);
    } catch (err) { $("#feeDelGo", body).disabled = false; showError(err, "삭제"); }
  };
}
