// 면접 후기 원고료 · 개인정보 동의서 — 학생 화면 (2026-12-02, spec-fee-consent)
// - 후기를 쓴 학생이 받는 기간 안에 동의·연락처·계좌·서명을 냄. 후기가 여러 건이어도 동의서는 학생당 하나
// - 연락처·계좌·서명은 이 기기에서 잠근 뒤에만 보냄(fee-crypto.js). 원문은 Firestore·localStorage·sessionStorage·콘솔 어디에도 남기지 않음
// - 쓰던 내용은 이 기기에 저장하지 않음 (창을 닫으면 사라짐)
// - 제출 직전에 로그인 비밀번호로 본인 확인(재인증) → 규칙이 '방금 본인 확인'(10분)을 봄
import {
  db, doc, getDoc, onSnapshot, writeBatch, collection, serverTimestamp, $, $$, esc, toast, showError, reauth, openPasswordModal
} from "./common.js";

// 금융기관: 교육청 '경비 지급 기초 조사서' 엑셀 양식의 목록(N3:N123, 121개) 글자 그대로 — 양식 파일에서 읽어 만든 것 (직접 고치지 말 것)
export const FEE_BANKS = ["한국은행", "산업은행", "기업은행", "국민은행", "외환은행", "수협은행", "수출입은행", "농협은행", "지역농/축협", "우리은행", "SC제일은행", "한국씨티은행", "아이엠뱅크(구 대구은행)", "부산은행", "광주은행", "제주은행", "전북은행", "경남은행", "우리카드", "외환카드", "새마을금고중앙회", "신협", "저축은행", "모건스탠리은행", "HSBC은행", "도이치은행", "제이피모간체이스은행", "미즈호은행", "엠유에프지은행", "BOA은행", "비엔피파리바은행", "중국공상은행", "중국은행", "산림조합중앙회", "대화은행", "교통은행", "중국건설은행", "우체국", "신용보증기금", "기술보증기금", "KEB하나은행", "신한은행", "케이뱅크", "카카오뱅크", "카카오뱅크(미니)", "토스뱅크", "한국신용정보원", "유안타증권", "KB증권", "상상인증권", "한양증권", "리딩투자증권", "BNK투자증권", "IBK투자증권", "KTB투자증권", "미래에셋대우", "삼성증권", "한국투자증권", "NH투자증권", "교보증권", "하이투자증권", "현대차증권", "키움증권", "이베스트투자증권", "SK증권", "대신증권", "한화투자증권", "하나금융투자", "신한금융투자", "DB금융투자", "유진투자증권", "메리츠종합금융증권", "바로투자증권", "부국증권", "신영증권", "케이프투자증권", "한국증권금융", "한국포스증권", "우리종합금융", "아주캐피탈", "BC카드", "광주카드", "삼성카드", "신한카드", "현대카드", "롯데카드", "수협카드", "씨티카드", "NH카드", "전북카드", "제주카드", "하나SK카드", "KB국민카드", "미래에셋생명", "한화생명", "교보라이프플래닛생명", "푸본현대생명", "라이나생명", "교보생명", "에이비엘생명", "신한생명", "KB생명보험", "농협생명", "삼성화재", "현대해상", "DB손해보험", "KB손해보험", "롯데손해보험", "오렌지라이프생명보험", "악사손해보험", "메리츠화재", "농협손해보험", "푸르덴셜생명보험", "삼성생명", "흥국생명", "한화손해보험", "AIA생명보험", "DGB생명보험", "DB생명보험", "KDB생명보험", "기타(해외은행 등)"];
const BANK_TOP = ["농협은행", "지역농/축협", "국민은행", "신한은행", "우리은행", "KEB하나은행", "카카오뱅크", "카카오뱅크(미니)", "토스뱅크", "새마을금고중앙회", "신협", "우체국", "기업은행", "케이뱅크"];
export const FEE_TITLE = "면접 후기 원고료 동의서";
const WD = "일월화수목금토";
const md = (ms) => { const d = new Date(ms); return `${d.getMonth() + 1}/${d.getDate()}(${WD[d.getDay()]})`; };
export const feeOpenNow = (c, t = Date.now()) => !!c && c.open === true && t >= (c.fromMs || 0) && t <= (c.toMs || 0);
/** 연락처: 휴대폰 번호 꼴이면 010-0000-0000 으로, 아니면 "" */
export const telFmt = (v) => { const d = String(v || "").replace(/\D/g, ""); return /^01[016789]\d{7,8}$/.test(d) ? `${d.slice(0, 3)}-${d.slice(3, d.length - 4)}-${d.slice(-4)}` : ""; };
/** 계좌번호: 숫자만 (하이픈·빈칸 빼기) */
export const accDigits = (v) => String(v || "").replace(/\D/g, "");

// ---- 서명 칸: 캔버스 · 포인터 이벤트(손가락·펜·마우스) · 고해상도 화면 대응
export function signPad(wrap) {
  const cv = $("canvas", wrap), ph = $(".ph", wrap), ctx = cv.getContext("2d");
  let len = 0, drawing = false, last = null, box = null;
  const fit = () => {
    const r = cv.getBoundingClientRect(), dpr = Math.min(3, window.devicePixelRatio || 1);
    if (!r.width) return;
    const keep = len ? cv.toDataURL() : null, w0 = cv.width, h0 = cv.height;
    cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
    ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.strokeStyle = "#111"; ctx.lineWidth = 2.6 * dpr;
    if (keep) { const im = new Image(); im.onload = () => ctx.drawImage(im, 0, 0, w0, h0, 0, 0, cv.width, cv.height); im.src = keep; if (box) { const kx = cv.width / w0, ky = cv.height / h0; box = [box[0] * kx, box[1] * ky, box[2] * kx, box[3] * ky]; } }
  };
  const pt = (e) => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height]; };
  const grow = (p) => { box = box ? [Math.min(box[0], p[0]), Math.min(box[1], p[1]), Math.max(box[2], p[0]), Math.max(box[3], p[1])] : [p[0], p[1], p[0], p[1]]; };
  cv.addEventListener("pointerdown", (e) => { e.preventDefault(); try { cv.setPointerCapture(e.pointerId); } catch (_) {} drawing = true; last = pt(e); grow(last); ctx.beginPath(); ctx.arc(last[0], last[1], ctx.lineWidth / 2, 0, 7); ctx.fillStyle = "#111"; ctx.fill(); ph.hidden = true; });
  cv.addEventListener("pointermove", (e) => {
    if (!drawing) return; e.preventDefault();
    const p = pt(e); ctx.beginPath(); ctx.moveTo(last[0], last[1]); ctx.lineTo(p[0], p[1]); ctx.stroke();
    len += Math.hypot(p[0] - last[0], p[1] - last[1]) / (cv.width / cv.getBoundingClientRect().width); last = p; grow(p); wrap.dispatchEvent(new Event("sign"));
  });
  const up = () => { if (drawing) { drawing = false; wrap.dispatchEvent(new Event("sign")); } };
  cv.addEventListener("pointerup", up); cv.addEventListener("pointercancel", up);
  const ro = new ResizeObserver(fit); ro.observe(cv); fit();
  return {
    /** 그은 길이 (화면 px) — 너무 짧으면 서명으로 보지 않음 */
    length: () => len,
    clear() { ctx.clearRect(0, 0, cv.width, cv.height); len = 0; box = null; ph.hidden = false; wrap.dispatchEvent(new Event("sign")); },
    /** 여백을 잘라 낸 투명 PNG (가로 600px 이하) */
    png() {
      if (!box) return "";
      const pad = ctx.lineWidth * 2, x = Math.max(0, box[0] - pad), y = Math.max(0, box[1] - pad), w = Math.min(cv.width, box[2] + pad) - x, h = Math.min(cv.height, box[3] + pad) - y;
      const k = Math.min(1, 600 / w), o = document.createElement("canvas");
      o.width = Math.max(1, Math.round(w * k)); o.height = Math.max(1, Math.round(h * k));
      o.getContext("2d").drawImage(cv, x, y, w, h, 0, 0, o.width, o.height);
      return o.toDataURL("image/png");
    },
    destroy() { ro.disconnect(); }
  };
}

/**
 * 학생 화면에 붙이기. ctx = { user, me(학생 문서), reviews(): 내 후기 목록, box(동의서 화면을 그릴 칸), show(on): 홈↔동의서 화면 바꾸기, onChange(): 홈 다시 그리기 }
 * 돌려주는 것: 홈·후기 화면이 쓰는 조각들
 */
export function initFee(ctx) {
  const { user, me } = ctx, no = String(me.studentNo);
  let cfg = null, form = null, formLoaded = false, pad = null, draft = null;
  const myReviews = () => ctx.reviews().length;
  const inTarget = () => (cfg?.target === "picked" ? (cfg.picked || []).map(String).includes(no) : myReviews() > 0);
  const openNow = () => feeOpenNow(cfg);
  const visible = () => openNow() && (inTarget() || !!form);
  const submitted = () => !!form;
  const until = () => (cfg ? md(cfg.toMs) : "");
  const loadForm = async () => { try { const s = await getDoc(doc(db, "feeForms", no)); form = s.exists() ? s.data() : null; } catch (_) { form = null; } formLoaded = true; };
  // 받는 기간·멈춤·다시 열기는 바로 반영 (설정 문서 하나만 들음)
  onSnapshot(doc(db, "config", "fee"), async (s) => {
    const was = openNow();
    cfg = s.exists() ? s.data() : null;
    if (openNow() && !formLoaded) await loadForm();
    if (!openNow() && !$("#feeBox")?.hidden && was) { close(); toast("지금은 받는 기간이 아니에요."); }
    ctx.onChange();
    if (wantHash) { wantHash = false; open(); }
  }, () => { cfg = null; ctx.onChange(); });
  let wantHash = location.hash === "#fee";

  const close = () => { pad?.destroy(); pad = null; draft = null; ctx.box.innerHTML = ""; ctx.show(false); };
  async function open() {
    if (!cfg) { wantHash = true; return; }
    if (!openNow()) return toast("지금은 받는 기간이 아니에요.");
    if (!formLoaded) await loadForm();
    if (me.mustChangePw) { toast("먼저 비밀번호를 바꿔 주세요."); return openPasswordModal({ ...ctx.authCtx }, false); }
    ctx.show(true);
    if (form) drawDone(); else drawStep1();
    window.scrollTo({ top: 0, behavior: "instant" });
  }
  const head = (step) => `<div class="sub-head"><button type="button" class="btn-sm btn-back" id="feeBack"></button><h2 style="margin:0">개인정보 제공 및 이용 동의서</h2>${step ? `<div class="spacer"></div><span class="badge">${step} / 2</span>` : ""}</div>`;
  const bindBack = (fn) => { const b = $("#feeBack", ctx.box); ctx.backLabel?.(b); b.onclick = fn; };

  // ① 동의 · 입력
  function drawStep1() {
    const d = draft || (draft = { agree: true, tel: "", own: "me", bank: "", holder: me.name || "", acc: "", acc2: "" });
    ctx.box.innerHTML = `${head(1)}
      <div class="muted" style="margin:2px 0 10px">충청북도교육청 · 『2028 대입 대비 선배들이 만든 대입 도움 자료집』 제작</div>
      <div class="pf-doc"><h4>읽어 주세요</h4>
        <ul><li><b>개인정보의 수집·이용 목적</b>: 원고료 지급 시 이용</li><li><b>수집하려는 개인정보의 항목</b>: 성명, 소속 학교, 계좌번호, 연락처</li><li><b>개인정보의 보유 및 이용 기간</b>: 개인정보의 수집 및 이용 목적이 달성되면 지체 없이 파기</li></ul>
        「개인정보보호법」에 의해 개인정보 수집 동의를 거부할 권리를 안내받았으며, 만약 수집 및 이용 등에 대하여 거부할 경우 원고료 지급에 제한됩니다.<br>
        「개인정보보호법」 제15조 1항(개인정보의 수집·이용)에 의거하여 본인의 개인 정보를 충청북도교육청에 제공하는 것에 동의합니다.</div>
      <div class="field" style="margin-top:12px"><label>동의</label><div class="pf-pick" id="feeAgree"><button type="button" data-a="1">동의함</button><button type="button" data-a="0">동의하지 않음</button></div></div>
      <div id="feeNo" class="pf-warn" hidden>동의하지 않으면 원고료를 받을 수 없어요. 연락처·계좌·서명은 받지 않아요. ${esc(until())}까지는 바꿀 수 있어요.</div>
      <div id="feeForm">
        <div class="grid grid-2" style="gap:0 12px"><div class="field"><label>소속 · 성명</label><input value="오송고등학교 · ${esc(me.name || "")}" disabled></div>
          <div class="field"><label for="feeTel">연락처 (휴대폰)</label><input id="feeTel" inputmode="numeric" autocomplete="off" placeholder="010-0000-0000" maxlength="13"></div></div>
        <div class="field"><label>제출 자료</label><input value="수시 면접 후기집" disabled></div>
        <div class="field"><label>계좌</label><div class="pf-pick" id="feeOwn"><button type="button" data-o="me">학생 본인 계좌</button><button type="button" data-o="school">스쿨뱅킹 등록 계좌</button></div>
          <div class="muted sm" style="margin-top:4px">본인 통장이 없거나 개명한 경우에만 스쿨뱅킹에 등록된 계좌를 써요.</div></div>
        <div class="grid grid-2" style="gap:0 12px"><div class="field"><label for="feeBank">금융기관</label>
            <input type="search" id="feeBankQ" placeholder="찾기 (예: 농협, 카카오)" autocomplete="off" style="margin-bottom:6px">
            <select id="feeBank"></select></div>
          <div class="field"><label for="feeHolder">예금주</label><input id="feeHolder" autocomplete="off" maxlength="30"></div></div>
        <div class="grid grid-2" style="gap:0 12px"><div class="field"><label for="feeAcc">계좌번호</label><input id="feeAcc" inputmode="numeric" autocomplete="off" placeholder="숫자만" maxlength="24"></div>
          <div class="field"><label for="feeAcc2">계좌번호 한 번 더</label><input id="feeAcc2" inputmode="numeric" autocomplete="off" placeholder="숫자만" maxlength="24"></div></div>
        <div class="muted sm" style="margin:-4px 0 10px">농협은 둘로 나뉘어요 — 통장에 <b>NH농협은행</b>이면 '농협은행', <b>○○농협·축협</b>이면 '지역농/축협'. 계좌번호는 숫자만(- 없이).</div>
        <div class="pf-lock">🔒 <span>연락처·계좌번호·서명은 <b>이 기기에서 바로 잠가서</b> 보내요. 관리 선생님만 풀 수 있고, 다른 선생님과 나도 다시 볼 수 없어요.</span></div>
      </div>
      <div class="row" style="margin-top:12px"><button type="button" id="feeCancel">취소</button><div class="spacer"></div><button type="button" class="btn-primary" id="feeNext">다음 — 서명</button></div>`;
    const b = ctx.box;
    bindBack(close); $("#feeCancel", b).onclick = close;
    const fillBanks = (q = "") => {
      const ok = (n) => !q || n.replace(/\s/g, "").toLowerCase().includes(q.replace(/\s/g, "").toLowerCase());
      const top = BANK_TOP.filter((n) => FEE_BANKS.includes(n) && ok(n)), rest = FEE_BANKS.filter((n) => !BANK_TOP.includes(n) && ok(n));
      const o = (n) => `<option ${n === d.bank ? "selected" : ""}>${esc(n)}</option>`;
      $("#feeBank", b).innerHTML = `<option value="">— 고르기 —</option>` + (top.length ? `<optgroup label="자주 쓰는 곳">${top.map(o).join("")}</optgroup>` : "") + (rest.length ? `<optgroup label="그 밖 (교육청 양식의 목록)">${rest.map(o).join("")}</optgroup>` : "");
      if (q && top.length + rest.length === 1) { $("#feeBank", b).value = top[0] || rest[0]; d.bank = $("#feeBank", b).value; }
    };
    fillBanks();
    $("#feeBankQ", b).oninput = (e) => fillBanks(e.target.value.trim());
    $("#feeBank", b).onchange = (e) => { d.bank = e.target.value; };
    $("#feeTel", b).value = d.tel; $("#feeHolder", b).value = d.holder; $("#feeAcc", b).value = d.acc; $("#feeAcc2", b).value = d.acc2;
    $("#feeTel", b).oninput = (e) => { d.tel = e.target.value; };
    $("#feeHolder", b).oninput = (e) => { const v = e.target.value.replace(/[<>&"'`\\|{}\[\]]/g, ""); if (v !== e.target.value) e.target.value = v; d.holder = v; };
    ["feeAcc", "feeAcc2"].forEach((id) => $("#" + id, b).oninput = (e) => { const v = accDigits(e.target.value); if (v !== e.target.value) e.target.value = v; d[id === "feeAcc" ? "acc" : "acc2"] = v; });
    ["feeAcc", "feeAcc2"].forEach((id) => $("#" + id, b).addEventListener("paste", (e) => { if (id === "feeAcc2") e.preventDefault(); }));   // 두 번째 칸은 붙여넣기 대신 직접
    const paint = () => {
      $$("#feeAgree button", b).forEach((x) => x.classList.toggle("btn-primary", (x.dataset.a === "1") === d.agree));
      $$("#feeOwn button", b).forEach((x) => x.classList.toggle("btn-primary", x.dataset.o === d.own));
      $("#feeForm", b).hidden = !d.agree; $("#feeNo", b).hidden = d.agree;
      $("#feeNext", b).textContent = d.agree ? "다음 — 서명" : "다음 — 동의하지 않음으로 내기";
    };
    $("#feeAgree", b).onclick = (e) => { const x = e.target.closest("[data-a]"); if (x) { d.agree = x.dataset.a === "1"; paint(); } };
    $("#feeOwn", b).onclick = (e) => { const x = e.target.closest("[data-o]"); if (!x) return; d.own = x.dataset.o; if (d.own === "me" && !d.holder.trim()) { d.holder = me.name || ""; $("#feeHolder", b).value = d.holder; } paint(); };
    paint();
    $("#feeNext", b).onclick = () => {
      if (d.agree) {
        const tel = telFmt(d.tel);
        if (!tel) { $("#feeTel", b).focus(); return toast("연락처를 휴대폰 번호로 적어 주세요. (예: 010-1234-5678)", "error"); }
        if (!FEE_BANKS.includes(d.bank)) { $("#feeBank", b).focus(); return toast("금융기관을 목록에서 골라 주세요.", "error"); }
        if (!d.holder.trim()) { $("#feeHolder", b).focus(); return toast("예금주를 적어 주세요.", "error"); }
        if (d.acc.length < 8 || d.acc.length > 16) { $("#feeAcc", b).focus(); return toast("계좌번호는 숫자 8~16자리예요.", "error"); }
        if (d.acc !== d.acc2) { $("#feeAcc2", b).focus(); return toast("계좌번호 두 칸이 달라요. 다시 확인해 주세요.", "error"); }
        d.tel = tel;
      }
      drawStep2();
    };
  }

  // ② 서명 · 제출
  function drawStep2() {
    const d = draft, today = new Date();
    ctx.box.innerHTML = `${head(2)}
      ${d.agree ? `<div class="muted" style="margin:2px 0 10px">이름을 써 주세요 — 태블릿·휴대폰은 <b>손가락이나 펜</b>으로, 컴퓨터는 <b>마우스를 누른 채</b> 움직여서.</div>
      <div class="pf-sign" id="feeSign"><canvas></canvas><div class="ph">여기에 서명 (손가락 · 펜 · 마우스)</div></div>
      <div class="row" style="margin-top:6px"><span class="muted sm">${today.getFullYear()}. ${today.getMonth() + 1}. ${today.getDate()}. · 오송고등학교 ${esc(me.name || "")}</span><div class="spacer"></div><span class="muted sm" id="feeSignMsg"></span><button type="button" class="btn-sm" id="feeClr">다시 쓰기</button></div>` : ""}
      <dl class="pf-sum card" style="margin-top:12px"><dt>동의</dt><dd>${d.agree ? "동의함" : "동의하지 않음"}</dd>
        ${d.agree ? `<dt>연락처</dt><dd>${esc(d.tel)}</dd><dt>계좌</dt><dd>${esc(d.bank)} · ${esc(d.holder.trim())} · ${esc(d.acc)} <span class="muted sm">(${d.own === "me" ? "학생 본인 계좌" : "스쿨뱅킹 등록 계좌"})</span></dd>` : `<dt>받지 않는 것</dt><dd>연락처 · 계좌 · 서명</dd>`}</dl>
      <div class="field" style="margin-top:12px"><label for="feePw">본인 확인 — 로그인 비밀번호</label><input type="password" id="feePw" autocomplete="current-password" placeholder="비밀번호를 한 번 더 입력"></div>
      <div class="row"><button type="button" id="feePrev">← 고치기</button><div class="spacer"></div><button type="button" class="btn-primary btn-lg" id="feeSubmit" disabled>${d.agree ? "잠가서 제출하기" : "동의하지 않음으로 내기"}</button></div>`;
    const b = ctx.box;
    pad?.destroy(); pad = d.agree ? signPad($("#feeSign", b)) : null;
    const MIN = 120;   // 서명으로 볼 최소 획 길이 (화면 px)
    const ready = () => { $("#feeSubmit", b).disabled = !$("#feePw", b).value || (d.agree && pad.length() < MIN); if (d.agree) $("#feeSignMsg", b).textContent = pad.length() > 0 && pad.length() < MIN ? "조금 더 크게 써 주세요" : ""; };
    if (pad) { $("#feeSign", b).addEventListener("sign", ready); $("#feeClr", b).onclick = () => pad.clear(); }
    $("#feePw", b).oninput = ready;
    bindBack(() => drawStep1()); $("#feePrev", b).onclick = () => drawStep1();
    $("#feeSubmit", b).onclick = async () => {
      const btn = $("#feeSubmit", b), pw = $("#feePw", b).value;
      btn.disabled = true; const t0 = btn.textContent; btn.textContent = "보내는 중…";
      const fail = (msg) => { btn.textContent = t0; ready(); toast(msg, "error", 7000); };
      if (!openNow()) return fail("받는 기간이 끝났어요.");
      try { await reauth(user, pw); }
      catch (e) { return fail(/wrong-password|invalid-credential|invalid-login/.test(e?.code || "") ? "비밀번호가 맞지 않아요." : /too-many/.test(e?.code || "") ? "잠시 뒤에 다시 해 주세요. (여러 번 틀렸어요)" : "본인 확인을 하지 못했어요. 인터넷 연결을 확인해 주세요."); }
      try {
        const n = (form?.n || 0) + 1;
        const data = { studentNo: no, uid: user.uid, agree: d.agree, submittedAt: serverTimestamp(), n };
        if (d.agree) {
          const { encryptForm } = await import("./fee-crypto.js");
          const plain = { v: 1, studentNo: no, name: me.name || "", tel: d.tel, own: d.own, bank: d.bank, holder: d.holder.trim(), acc: d.acc, sign: pad.png(), signedAtMs: Date.now() };
          data.enc = await encryptForm(cfg.pubKey, cfg.keyId, plain);
          data.hint = { tel4: d.tel.replace(/\D/g, "").slice(-4), acc4: d.acc.slice(-4) };
          plain.sign = ""; plain.acc = ""; plain.tel = "";
        }
        const batch = writeBatch(db);
        batch.set(doc(db, "feeForms", no), data);
        batch.set(doc(collection(db, "feeLogs")), { type: n > 1 ? "resubmit" : "submit", studentNo: no, byUid: user.uid, at: serverTimestamp(), n });
        await batch.commit();
        form = { ...data, submittedAt: { toDate: () => new Date() } };
        draft = null; pad?.destroy(); pad = null;
        toast(d.agree ? "동의서를 냈어요." : "동의하지 않음으로 냈어요.");
        drawDone(); ctx.onChange(true);
      } catch (e) {
        fail(e?.code === "permission-denied" ? (openNow() ? "제출하지 못했어요. 비밀번호를 다시 넣고 한 번 더 눌러 주세요." : "받는 기간이 끝났어요.") : "제출하지 못했어요. 인터넷 연결을 확인하고 다시 눌러 주세요.");
      }
    };
    ready();
  }

  // ③ 낸 뒤
  function drawDone() {
    const f = form, at = f.submittedAt?.toDate ? f.submittedAt.toDate() : new Date();
    const when = `${at.getFullYear()}. ${at.getMonth() + 1}. ${at.getDate()}. ${at.toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" })}`;
    ctx.box.innerHTML = `${head(0)}<div class="card">${f.agree ? `<h2 style="margin:0 0 4px">동의서를 냈어요 ✓</h2><div class="muted">${esc(when)} 제출${f.n > 1 ? ` · ${f.n}번째` : ""}</div>
        <dl class="pf-sum" style="margin-top:12px"><dt>동의</dt><dd>동의함</dd><dt>연락처</dt><dd>···-····-${esc(f.hint?.tel4 || "")}</dd><dt>계좌</dt><dd>끝 4자리 ${esc(f.hint?.acc4 || "")}</dd><dt>서명</dt><dd>제출됨</dd></dl>
        <div class="pf-lock" style="margin-top:12px">🔒 <span>잠겨 있어서 여기서는 끝 4자리만 보여요.</span></div>`
      : `<h2 style="margin:0 0 4px">동의하지 않음으로 냈어요</h2><div class="muted">원고료 신청에서 빠져요. 연락처·계좌는 받지 않았어요. ${esc(when)}</div>`}
      <div class="row" style="margin-top:12px"><span class="muted sm">${esc(until())}까지는 다시 써서 낼 수 있어요 (앞의 것은 지워져요)</span><div class="spacer"></div><button type="button" class="btn-sm" id="feeRedo">다시 쓰기</button></div></div>`;
    bindBack(close);
    $("#feeRedo", ctx.box).onclick = () => { draft = null; drawStep1(); };
  }

  return {
    visible, submitted, open, close, state: () => ({ cfg, form }),
    /** 홈 '오늘 할 일' 맨 위 한 줄 (아직 안 낸 학생만) */
    todo: () => (visible() && !form ? { ic: "pen", t: `${FEE_TITLE} 쓰기`, d: `${until()}까지 · 후기 ${myReviews()}건 · 3분이면 돼요`, cta: "쓰기", attr: "data-fee" } : null),
    /** 컴퓨터 화면 홈 맨 위 안내 (할 일 목록이 없는 화면) */
    bannerHtml: () => (visible() && !form ? `<div class="pf-hero" style="margin-bottom:14px"><div style="flex:1"><b>${FEE_TITLE} 쓰기</b><span>${esc(until())}까지 · 후기 ${myReviews()}건 · 3분이면 돼요</span></div><button type="button" class="btn-primary" data-fee>쓰기</button></div>` : ""),
    /** 지원 대학 칸 위 한 줄 (낸 뒤, 받는 기간 동안) */
    okRowHtml: () => (visible() && form ? `<div class="pf-okrow"><span>${form.agree ? `✓ <b>원고료 동의서 냈어요</b> <span class="muted sm">${esc(until())}까지 다시 쓸 수 있어요</span>` : `<b>동의하지 않음으로 냈어요</b> <span class="muted sm">${esc(until())}까지 바꿀 수 있어요</span>`}</span><button type="button" class="btn-sm" data-fee>${form.agree ? "확인" : "바꾸기"}</button></div>` : ""),
    /** 후기 화면 위쪽 안내 줄 (saved: 방금 저장한 뒤) */
    heroHtml: (saved = false) => (!visible() ? "" : form
      ? `<div class="pf-okrow"><span>${form.agree ? "✓ <b>원고료 동의서 냈어요</b>" : "<b>동의하지 않음으로 냈어요</b>"}</span><button type="button" class="btn-sm" data-fee>${form.agree ? "확인" : "바꾸기"}</button></div>`
      : `<div class="pf-hero" style="margin:10px 0"><div style="flex:1"><b>${saved ? "후기를 저장했어요. 고마워요!" : "면접 후기로 교육청 원고료를 받을 수 있어요"}</b><span>${saved ? "면접 후기로 교육청 원고료를 받을 수 있어요 · " : ""}대학이 여러 곳이어도 동의서는 한 번만 · ${esc(until())}까지</span></div><button type="button" class="btn-primary" data-fee>동의서 쓰기</button></div>`),
    /** 그린 뒤 [data-fee] 단추 연결 */
    bind: (root) => $$("[data-fee]", root).forEach((x) => x.onclick = () => open())
  };
}
