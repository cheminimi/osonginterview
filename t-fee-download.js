// 관리 ⑪ 원고료 동의서 — [동의서 모두 내려받기] (2026-12-02, spec-fee-consent 6.3)
// 로그인 비밀번호(본인 확인) + 내려받기 비밀번호 → 잠긴 개인키를 풀고 → 동의함 문서를 하나씩 풀어 →
//   학생별 동의서 한글 파일(학번_이름_동의서.hwpx) + 경비 지급 기초 조사서 엑셀 → zip 하나로 이 컴퓨터에 내려받는다.
// - 모두 이 브라우저 안에서만 한다. 서버로 보내지 않는다.
// - 비밀번호·풀린 개인키·풀린 내용은 변수에만 두었다가 끝나면 비운다. localStorage·Firestore·콘솔에 남기지 않는다.
// - 남기는 기록은 '누가 언제 몇 건 내려받았는지'뿐 (feeLogs · type download)
import { db, doc, getDoc, $, esc, toast, reauth } from "./common.js";
import { openModal, closeModal } from "./t-core.js";
import { zipStore } from "./guidance-hwpx.js";
import { setFeeDownload } from "./t-fee.js";

const MAX_WRONG = 5, REST_MS = 60000;
let wrong = 0, restUntil = 0;   // 내려받기 비밀번호를 잇달아 틀린 횟수 (이 화면을 닫으면 사라짐)
const ymd = () => { const d = new Date(Date.now() + 9 * 3600000); return d.toISOString().slice(0, 10); };
const safeName = (s) => String(s || "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").trim() || "이름없음";
function saveBlob(name, data, type) {
  const a = document.createElement("a"), url = URL.createObjectURL(new Blob([data], { type }));
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function open({ cfg, forms, reviewCount, students, user, log, pwErr, done }) {
  const agreed = forms.filter((f) => f.agree === true && f.enc).sort((a, b) => String(a.studentNo || a.id).localeCompare(String(b.studentNo || b.id)));
  const body = openModal("동의서 모두 내려받기", `<form id="feeDl" autocomplete="off">
    <div class="muted">동의한 학생 <b>${agreed.length}명</b>의 동의서를 이 컴퓨터로 내려받아요.</div>
    <div class="field" style="margin-top:10px"><label for="feeDlPw">① 로그인 비밀번호 (본인 확인)</label><input type="password" id="feeDlPw" autocomplete="current-password" required></div>
    <div class="field"><label for="feeDlKey">② 내려받기 비밀번호</label><input type="password" id="feeDlKey" autocomplete="off" required></div>
    <div class="field"><label>받을 것</label>
      <label style="display:flex;align-items:center;justify-content:flex-start;gap:8px;font-weight:400;margin:6px 0"><input type="checkbox" style="width:auto;flex:none;margin:0" id="feeDlH" checked> 학생별 동의서 (한글 파일 ${agreed.length}개)</label>
      <label style="display:flex;align-items:center;justify-content:flex-start;gap:8px;font-weight:400;margin:6px 0"><input type="checkbox" style="width:auto;flex:none;margin:0" id="feeDlX" checked> 경비 지급 기초 조사서 (엑셀 1개)</label>
      <label style="display:flex;align-items:center;justify-content:flex-start;gap:8px;font-weight:400;margin:6px 0"><input type="checkbox" style="width:auto;flex:none;margin:0" id="feeDlNoSign"> 서명 빼고 받기 <span class="muted sm">(인쇄해서 직접 서명받을 때)</span></label></div>
    <div class="pf-warn"><b>파일에는 계좌번호가 그대로 있어요.</b> 학교 컴퓨터에서만 받고, 교육청에 낸 뒤에는 파일을 지워 주세요. 메신저·메일로 보내지 마세요.</div>
    <div class="row" style="margin-top:12px"><span class="muted sm" id="feeDlMsg"></span><div class="spacer"></div><button type="button" id="feeDlNo">취소</button><button class="btn-primary" id="feeDlGo">내려받기</button></div></form>`);
  const f = $("#feeDl", body), msg = $("#feeDlMsg", body), go = $("#feeDlGo", body);
  $("#feeDlNo", body).onclick = () => { $("#feeDlPw", body).value = ""; $("#feeDlKey", body).value = ""; closeModal(); };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const wantH = $("#feeDlH", body).checked, wantX = $("#feeDlX", body).checked, withSign = !$("#feeDlNoSign", body).checked;
    if (!wantH && !wantX) return toast("받을 것을 하나 이상 골라 주세요.", "error");
    if (!agreed.length) return toast("동의한 학생이 아직 없어요.", "error");
    if (Date.now() < restUntil) return toast(`여러 번 틀렸어요. ${Math.ceil((restUntil - Date.now()) / 1000)}초 뒤에 다시 해 주세요.`, "error");
    let pw = $("#feeDlPw", body).value, key = $("#feeDlKey", body).value, priv = null, rows = [], files = [];
    go.disabled = true;
    const wipe = () => { pw = ""; key = ""; priv = null; rows.forEach((r) => { r.acc = ""; r.tel = ""; r.sign = ""; r.holder = ""; }); rows = []; files = []; };
    try {
      msg.textContent = "본인 확인 중…";
      try { await reauth(user, pw); } catch (err) { go.disabled = false; msg.textContent = ""; $("#feeDlPw", body).value = ""; wipe(); return toast(pwErr(err), "error", 7000); }
      pw = ""; $("#feeDlPw", body).value = "";
      msg.textContent = "열쇠를 푸는 중… (몇 초 걸려요)";
      const ks = await getDoc(doc(db, "feeAdmin", "key"));
      if (!ks.exists()) { go.disabled = false; msg.textContent = ""; wipe(); return toast("내려받기 열쇠가 없어요. (이미 모두 지웠을 수 있어요)", "error", 7000); }
      const C = await import("./fee-crypto.js");
      try { priv = await C.unwrapPrivateKey(ks.data(), key); }
      catch (err) {
        go.disabled = false; msg.textContent = ""; $("#feeDlKey", body).value = ""; wipe();
        if (err?.code !== "bad_password") throw err;
        wrong++;
        if (wrong >= MAX_WRONG) { wrong = 0; restUntil = Date.now() + REST_MS; return toast("내려받기 비밀번호를 5번 틀렸어요. 1분 뒤에 다시 해 주세요.", "error", 9000); }
        return toast(`내려받기 비밀번호가 맞지 않아요. (${wrong}/${MAX_WRONG})`, "error", 7000);
      }
      wrong = 0; key = ""; $("#feeDlKey", body).value = "";
      // 동의함 문서를 하나씩 푼다
      const bad = [];
      for (let i = 0; i < agreed.length; i++) {
        const fm = agreed[i], no = String(fm.studentNo || fm.id);
        msg.textContent = `푸는 중… ${i + 1}/${agreed.length}`;
        if (fm.enc.keyId !== cfg.keyId) { bad.push(no); continue; }
        try {
          const p = await C.decryptForm(priv, fm.enc);
          const st = students.find((s) => String(s.studentNo) === no);
          const at = fm.submittedAt?.toDate ? fm.submittedAt.toDate() : new Date(p.signedAtMs || Date.now());
          rows.push({ no, name: st?.name || p.name || "", tel: p.tel || "", bank: p.bank || "", holder: p.holder || "", acc: String(p.acc || ""), own: p.own === "school" ? "school" : "me", sign: p.sign || "", at, reviews: reviewCount(no) });
        } catch (_) { bad.push(no); }
      }
      priv = null;
      if (!rows.length) { go.disabled = false; msg.textContent = ""; wipe(); return toast("풀 수 있는 동의서가 없어요. 학생에게 다시 내 달라고 해 주세요.", "error", 9000); }
      msg.textContent = "파일을 만드는 중…";
      if (wantH) {
        const H = await import("./fee-hwpx.js"), T = await H.loadFeeForm();
        const used = new Set();
        for (const r of rows) {
          let nm = `${safeName(r.no)}_${safeName(r.name)}_동의서.hwpx`; if (used.has(nm)) nm = `${safeName(r.no)}_${safeName(r.name)}_동의서_${used.size}.hwpx`; used.add(nm);
          files.push({ name: "동의서/" + nm, data: H.buildFeeHwpx(T, r, { withSign }) });
        }
      }
      if (wantX) {
        const X = await import("./fee-xlsx.js"), TX = await X.loadFeeXlsx();
        files.push({ name: "경비지급기초조사서.xlsx", data: X.buildFeeXlsx(TX, rows) });
      }
      const n = rows.length;
      saveBlob(`원고료동의서_${ymd()}.zip`, zipStore(files), "application/zip");
      wipe();
      await log("download", { n });
      closeModal();
      toast(`동의서 ${n}명분을 내려받았어요.${bad.length ? ` 풀지 못한 학생 ${bad.length}명(${esc(bad.slice(0, 5).join(", "))})은 다시 내야 해요.` : ""} 교육청에 낸 뒤에는 파일을 지워 주세요.`, bad.length ? "error" : "ok", 12000);
      done?.();
    } catch (err) {
      wipe(); go.disabled = false; msg.textContent = "";
      toast(/permission/.test(err?.code || "") ? "읽을 권한이 없어요. 로그인 비밀번호를 다시 넣고 해 주세요. (본인 확인 뒤 10분 안에만 열려요)" : "내려받지 못했어요. 다시 해 주세요.", "error", 9000);
      console.warn("원고료 동의서 내려받기", err?.code || err?.name || "오류");   // 내용은 남기지 않음
    }
  };
}
setFeeDownload(open);
