import {
  db, doc, updateDoc, deleteDoc, writeBatch, confirmBox, serverTimestamp, $, $$, esc, toast, showError, copyText, fmtDate, typeBadge, CRITERIA
} from "./common.js";
import { S, register, rerender, openModal, closeModal, opt, myRoles, loadAllSessions, RECENT_DAYS, setDot, reviewWaiting } from "./t-core.js";
import { feedbackPrompt } from "./prompts.js";
import { queueNotify } from "./notify.js";
import { isBoothSession, boothViewHtml, refreshAiReport, aiReportMaybeComing, replaceAiReport } from "./booth-view.js";
import { mathHtml, richHtml } from "./math.js";

let root;
export function init(el) {
  root = el;
  root.innerHTML = `
    <div class="toolbar">
      <select id="rStatus"><option value="pending">검토 안 함</option><option value="done">검토 완료</option><option value="skip">확인</option><option value="progress">미완료</option><option value="">전체</option></select>
      <select id="rStudent"></select>
      <label class="inline-check"><input type="checkbox" id="rMine"> 내 담당 학생만</label>
      <div class="spacer"></div>
      <button type="button" class="btn-sm" id="rSkipAll" hidden></button>
    </div>
    <p class="muted" style="margin-top:0">학생이 스스로 한 말하기 연습(타이머 모의면접) 기록입니다. 선생님 누구나 피드백할 수 있고, <b>꼭 검토하지 않아도 돼요.</b></p>
    <div id="rScope"></div>
    <div class="card table-wrap"><table>
      <thead><tr><th>제출</th><th>학생</th><th>유형</th><th>문항</th><th>시간 초과</th><th>상태</th><th>검토</th></tr></thead>
      <tbody id="rBody"></tbody></table></div>`;
  ["#rStatus", "#rStudent", "#rMine"].forEach((s) => $(s, root).onchange = render);
  register("review", render);
}

function render() {
  const cur = $("#rStudent", root).value;
  $("#rStudent", root).innerHTML = opt(S.students.map((s) => [s.studentNo, `${s.studentNo} ${s.name}`]), cur, "전체 학생");
  const pending = S.sessions.filter(reviewWaiting).length;
  const pd = $("#pendingDot"); if (pd) pd.textContent = String(pending);   // 오늘 화면의 숫자 칸 (0 도 그대로 보인다)
  const st = $("#rStatus", root).value, no = $("#rStudent", root).value, mine = $("#rMine", root).checked;
  $("#rScope", root).innerHTML = S.sessionsScope === "all" ? "" : `<div class="notice row" style="padding:8px 12px"><span>최근 ${RECENT_DAYS}일 안에 제출된 연습만 표시 중이에요.${st === "progress" || st === "" ? " <b>미완료</b> 연습은 불러와야 보여요." : ""}</span><div class="spacer"></div><button class="btn-sm" id="rLoadAll">이전 기록·미완료까지 불러오기</button></div>`;
  $("#rLoadAll", root)?.addEventListener("click", async (e) => { e.target.disabled = true; try { await loadAllSessions(); } catch (err) { showError(err, "연습 기록 불러오기"); e.target.disabled = false; } });
  const mineSet = new Set(S.students.filter((s) => myRoles(s).length).map((s) => s.studentNo));
  const list = S.sessions.filter((s) => (!no || s.studentNo === no) && (!mine || mineSet.has(s.studentNo)) && (
    !st || (st === "pending" && reviewWaiting(s)) || (st === "done" && s.reviewedAt) || (st === "skip" && skipped(s)) || (st === "progress" && s.status !== "submitted")));
  // 쌓인 것 한 번에 정리: 지금 보이는(학생·내 담당 거르기 그대로) '검토 안 함' 연습을 '확인'으로(reviewSkip) — 학생 화면은 그대로 '제출함', 나중에 열어 피드백을 쓰면 '검토 완료'
  const waitList = S.sessions.filter((s) => (!no || s.studentNo === no) && (!mine || mineSet.has(s.studentNo)) && reviewWaiting(s));
  const sk = $("#rSkipAll", root);
  sk.hidden = !waitList.length; sk.textContent = `검토 안 한 연습 ${waitList.length}개 한 번에 확인`;
  sk.onclick = () => skipAll(waitList, sk);
  if (!list.length) { $("#rBody", root).innerHTML = `<tr><td colspan="7" class="empty">해당하는 기록이 없습니다.</td></tr>`; return; }
  $("#rBody", root).innerHTML = list.map((s) => {
    const over = (s.items || []).filter((i) => i?.usedSec > i?.answerSec).length;
    return `<tr class="clickable" data-id="${s.id}"><td class="nowrap">${fmtDate(s.submittedAt || s.startedAt)}</td>
      <td class="nowrap">${esc(s.studentNo)} <b>${esc(s.studentName)}</b></td><td>${isBoothSession(s) ? '<span class="badge badge-blue">부스</span> ' : ""}${esc(s.modeLabel)}</td>
      <td>${(s.items || []).filter((i) => i?.answer).length}/${(s.items || []).length}</td><td>${over || "-"}</td>
      <td>${s.status !== "submitted" ? '<span class="badge badge-gray">미완료</span>' : s.reviewedAt ? '<span class="badge badge-green">검토 완료</span>' : skipped(s) ? '<span class="badge badge-gray" title="피드백 없이 확인만 한 연습">확인</span>' : '<span class="badge badge-gray">검토 안 함</span>'}</td>
      <td class="muted">${esc(s.reviewedBy || "")}</td></tr>`;
  }).join("");
  $$("tr[data-id]", root).forEach((tr) => tr.onclick = () => openReview(tr.dataset.id));
}

const skipped = (s) => s.status === "submitted" && !s.reviewedAt && !!s.reviewSkip;
async function skipAll(list, btn) {
  if (!list.length) return;
  if (!await confirmBox({ title: `검토 안 한 연습 ${list.length}개를 피드백 없이 확인할까요?`, what: "목록과 할 일에서 빠져요.",
    note: "학생에게는 알림이 가지 않고 '제출함'으로 그대로 보여요. '확인'에서 다시 열어 피드백을 쓸 수 있어요.", yes: "확인하기" })) return;
  btn.disabled = true;
  const by = S.ctx.profile?.name || S.ctx.user.email;
  try {
    for (let i = 0; i < list.length; i += 400) {
      const part = list.slice(i, i + 400), b = writeBatch(db);
      part.forEach((s) => b.update(doc(db, "sessions", s.id), { reviewSkip: true, reviewSkipBy: by, reviewSkipAt: serverTimestamp() }));
      await b.commit();
      part.forEach((s) => Object.assign(s, { reviewSkip: true, reviewSkipBy: by }));
    }
    toast(`${list.length}개를 확인했어요.`);
  } catch (e) { showError(e, "한 번에 정리"); }
  btn.disabled = false;
  rerender();
}

export function openReview(id) {
  const s = S.sessions.find((x) => x.id === id);
  if (!s) return;
  const fb = s.teacherFeedback || {};
  const booth = isBoothSession(s);
  const commentBox = (i) => `<textarea data-ic="${i}" placeholder="이 문항 코멘트 (선택)" style="min-height:56px">${esc(fb.itemComments?.[i] || "")}</textarea>`;
  // 면접 부스 기록: 부스 결과 화면과 같은 내용(영상 제외) + 문항마다 코멘트 칸. 그 아래 평가 양식은 다른 기록과 같음
  const itemsHtml = booth
    ? `<div style="margin-top:12px">${boothViewHtml(s, { teacher: true, itemExtra: (i) => `<div class="bv-tc">${commentBox(i)}</div>` })}</div>`
    : (s.items || []).map((it, i) => `
      <div class="q-item" style="margin-top:12px">
        <div class="row">${typeBadge(it.type)} <span class="muted">Q${i + 1} · ${it.usedSec}초 / ${it.answerSec}초</span>${it.usedSec > it.answerSec ? ' <span class="badge badge-red">초과</span>' : ""}</div>
        <div class="q-text pre" style="margin-top:6px">${it.type === "passage" ? mathHtml(it.text) : esc(it.text)}</div>
        ${it.passage ? `<details><summary class="muted">제시문</summary><div class="ans">${richHtml(it.passage, it.type === "passage")}</div></details>` : ""}
        ${it.pre ? `<details><summary class="muted">추가 제시문 (이 문항 앞에 보여 줌)</summary><div class="ans">${richHtml(it.pre, false)}</div></details>` : ""}
        ${it.prepMemo ? `<details><summary class="muted">학생 메모</summary><div class="ans">${esc(it.prepMemo)}</div></details>` : ""}
        <div class="ans">${esc(it.answer) || '<span class="muted">(답변 없음)</span>'}</div>
        ${it.followUp ? `<div><b>꼬리질문</b> ${esc(it.followUp)} <span class="muted">(${it.followUsedSec}초)</span></div><div class="ans">${esc(it.followAnswer) || '<span class="muted">(답변 없음)</span>'}</div>` : ""}
        ${commentBox(i)}
      </div>`).join("");
  const body = openModal(`${s.studentName} · ${s.modeLabel}`, `
    <div class="muted">${fmtDate(s.startedAt)} 시작${s.submittedAt ? ` · ${fmtDate(s.submittedAt)} 제출` : " · 미완료"}${s.reviewedBy ? ` · 검토: ${esc(s.reviewedBy)}` : ""}</div>
    ${itemsHtml}
    ${s.reflection ? `<div class="q-item" style="margin-top:12px"><b>학생 돌아보기</b><div class="pre muted">잘한 점: ${esc(s.reflection.good)}\n아쉬운 점: ${esc(s.reflection.improve)}</div></div>` : ""}
    <h3 style="margin-top:20px">평가</h3>
    ${CRITERIA.map((c) => `<div class="score-row"><div><b>${c.label}</b><div class="muted" style="font-size:.75rem">${c.hint}</div></div>
      <input type="range" min="1" max="5" step="1" data-score="${c.key}" value="${fb.scores?.[c.key] ?? 3}"><b data-sv="${c.key}">${fb.scores?.[c.key] ?? 3}</b></div>`).join("")}
    <div class="field"><label>총평</label><textarea id="rComment">${esc(fb.comment || "")}</textarea></div>
    <div class="field">
      <div class="row" style="margin-bottom:4px"><label style="margin:0">${booth ? "선생님 AI 피드백" : "AI 피드백"}</label><div class="spacer"></div><button class="btn-sm" id="rPrompt">AI 피드백 프롬프트 복사</button></div>
      ${booth ? '<div class="muted" style="font-size:.8rem;margin-bottom:4px">선생님이 붙여 넣어 학생에게 공개하는 칸이에요. 위의 ‘부스에서 자동으로 만든 AI 피드백’과는 따로 저장돼요.</div>' : ""}
      <textarea id="rAi" placeholder="Claude 결과를 붙여넣고 필요하면 다듬으세요." style="min-height:140px">${esc(s.aiFeedback || "")}</textarea>
    </div>
    <div class="row"><button id="rDraft">임시 저장</button><button class="btn-primary" id="rPublish">${s.reviewedAt ? "수정 내용 공개" : "저장하고 학생에게 공개"}</button>
      <div class="spacer"></div><button class="btn-sm btn-danger" id="rDelete">기록 삭제</button></div>`, booth);
  // 부스 AI 피드백이 준비 중이거나 막 끝난 기록이면 열 때마다 그 기록 하나만 다시 읽어 그 자리만 바꿈
  if (booth && aiReportMaybeComing(s)) refreshAiReport(s).then((changed) => { if (changed && !$("#modal").hidden) replaceAiReport(body, s); }).catch((e) => console.warn("AI 피드백 다시 읽기", e));
  $$("[data-score]", body).forEach((r) => r.oninput = () => { $(`[data-sv="${r.dataset.score}"]`, body).textContent = r.value; });
  $("#rPrompt", body).onclick = () => copyText(feedbackPrompt(s));
  const persist = async (publish) => {
    const d = {
      teacherFeedback: {
        scores: Object.fromEntries($$("[data-score]", body).map((r) => [r.dataset.score, Number(r.value)])),
        comment: $("#rComment", body).value.trim(),
        itemComments: $$("[data-ic]", body).map((t) => t.value.trim())
      },
      aiFeedback: $("#rAi", body).value.trim(),
      reviewedBy: S.ctx.profile?.name || S.ctx.user.email
    };
    if (publish) d.reviewedAt = serverTimestamp();
    try {
      await updateDoc(doc(db, "sessions", id), d);
      Object.assign(s, d, publish ? { reviewedAt: { seconds: Date.now() / 1000 } } : {});
      toast(publish ? "학생에게 공개했습니다." : "임시 저장했습니다.");
      // 학생 휴대폰으로 알림 (알림을 켜 둔 학생만 받습니다)
      if (publish) queueNotify({ key: s.studentNo, title: "선생님 피드백이 도착했어요",
        body: `${s.modeLabel || s.mode || "말하기 연습"} · ${S.ctx.profile?.name || ""} 선생님`,
        url: "student.html#feedback", tag: `fb_s_${id}` });
      if (publish) closeModal();
      rerender("review", "home", "students");
    } catch (e) { showError(e, "피드백 저장"); }
  };
  $("#rDraft", body).onclick = () => persist(false);
  $("#rPublish", body).onclick = () => persist(true);
  $("#rDelete", body).onclick = async () => {
    if (!confirm("이 연습 기록을 삭제할까요? 되돌릴 수 없습니다.")) return;
    try { await deleteDoc(doc(db, "sessions", id)); S.sessions = S.sessions.filter((x) => x.id !== id); closeModal(); rerender("review", "home", "students"); }
    catch (e) { showError(e, "기록 삭제"); }
  };
}
