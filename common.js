import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, createUserWithEmailAndPassword,
  connectAuthEmulator, EmailAuthProvider, reauthenticateWithCredential, updatePassword,
  setPersistence, browserSessionPersistence, browserLocalPersistence, inMemoryPersistence
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, connectFirestoreEmulator, collection, doc, getDoc, getDocs,
  setDoc as fsSetDoc, addDoc as fsAddDoc, updateDoc as fsUpdateDoc, deleteDoc as fsDeleteDoc, writeBatch as fsWriteBatch,
  query, where, serverTimestamp, deleteField, runTransaction, onSnapshot
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig, ADMIN_EMAILS, LOGIN_EMAIL_DOMAIN } from "./firebase-config.js";

export {
  collection, doc, getDoc, getDocs,
  query, where, serverTimestamp, deleteField, signOut, signInWithEmailAndPassword, runTransaction, onSnapshot
};

// ---- 에뮬레이터(로컬 테스트) 스위치: 주소 뒤에 ?emu=1 을 한 번 붙이면 켜지고 ?emu=0 이면 꺼짐
const params = new URLSearchParams(location.search);
try {
  if (params.get("emu") === "1") localStorage.setItem("useEmulator", "1");
  if (params.get("emu") === "0") localStorage.removeItem("useEmulator");
} catch (_) {}
let USE_EMU = false;
try { USE_EMU = localStorage.getItem("useEmulator") === "1"; } catch (_) {}

// firebase-config.js 에 설정값을 안 넣었으면 화면에 바로 알림
export const CONFIG_MISSING = !firebaseConfig.apiKey || /^YOUR_/.test(firebaseConfig.apiKey) || /^YOUR_/.test(firebaseConfig.projectId || "");
if (CONFIG_MISSING) {
  const show = () => document.body.insertAdjacentHTML("afterbegin",
    `<div style="position:fixed;top:0;left:0;right:0;z-index:999;background:#c2453c;color:#fff;padding:12px 16px;font-weight:600;line-height:1.5">
      firebase-config.js 에 Firebase 설정값이 아직 없습니다 (apiKey: "YOUR_API_KEY"). GitHub에서 firebase-config.js 를 열어 Firebase 콘솔의 firebaseConfig 값으로 바꿔 주세요.</div>`);
  document.body ? show() : addEventListener("DOMContentLoaded", show);
}
export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
if (USE_EMU) {
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  connectFirestoreEmulator(db, "127.0.0.1", 8080);
}

// ================= 상수 =================
export const TYPES = {
  document: { label: "학생부 기반", color: "blue", prep: 0, answer: 90 },
  passage: { label: "제시문", color: "violet", prep: 600, answer: 420 },
  personality: { label: "기본 인성", color: "green", prep: 0, answer: 60 },
  mmi: { label: "MMI", color: "orange", prep: 120, answer: 480 }   // 숙독 2분 · 답변 8분 (2026-11-29)
};
// 운영 원본의 '기본 트랙' 값
export const TRACKS = ["학생부 기반", "기본 인성", "학생부+기본 인성", "담임 기본지도"];
export const SPECIALS = ["없음", "제시문", "MMI", "제시문+MMI"];
// 질문은행 분류용 계열
export const FIELDS = ["공통", "자연·공학", "의약·보건", "생명·환경", "인문", "사회·경영", "교육"];
export const SUBJECTS = ["화학", "생명과학", "물리학", "지구과학", "수학", "국어", "영어", "사회", "역사", "정보", "교육학", "특정 교과와 관련 없음"];
export const STAGES = [
  { key: 1, label: "1차 담임" },
  { key: 2, label: "2차 교과" },
  { key: 3, label: "3차 모의면접" },
  { key: 4, label: "추가 지도" }
];
// 학생 트랙 → 대면 모의면접 기본 유형
export function defaultMeetingType(st) {
  if (!st) return "학생부 기반";
  if (st.special?.includes("제시문")) return "제시문";
  if (st.track?.includes("인성") && !st.track.includes("학생부")) return "기본 인성";
  if (st.track === "담임 기본지도") return "담임 기본지도";
  return "학생부 기반";
}
export const MEETING_TYPES = ["학생부 기반", "기본 인성", "제시문", "MMI", "복합형", "담임 기본지도"];
export const CRITERIA = [
  { key: "logic", label: "논리성", hint: "주장-근거-결론 흐름" },
  { key: "specific", label: "구체성", hint: "경험·수치·장면" },
  { key: "fit", label: "전공적합성", hint: "학업역량·진로 연결" },
  { key: "delivery", label: "전달력", hint: "시간·어휘·태도" }
];

// ================= 계정 =================
export const isAdminEmail = (email) =>
  !!email && ADMIN_EMAILS.map((e) => e.toLowerCase()).includes(email.toLowerCase());
const cleanId = (id) => String(id).trim().toLowerCase();
export const loginDocId = (kind, id) => `${kind === "student" ? "s" : "t"}_${cleanId(id)}`;
export const defaultEmail = (kind, id, version = 1) =>
  `${kind === "student" ? "s" : "t"}${cleanId(id)}${version > 1 ? ".v" + version : ""}@${LOGIN_EMAIL_DOMAIN}`;

// ---- 로그인 유지 방식
// 기본: 브라우저(창)를 닫으면 로그아웃 + 60분 동안 아무 조작이 없으면 자동 로그아웃 (학교 공용 PC 대비)
// '이 기기에서 로그인 유지'를 체크한 경우만 브라우저를 닫아도 유지
const KEEP_KEY = "keepLogin";
const IDLE_MIN = 60;
export function keepLoginOn() { try { return localStorage.getItem(KEEP_KEY) === "1"; } catch (_) { return false; } }
export async function signIn(email, pw, keep = false) {
  try { keep ? localStorage.setItem(KEEP_KEY, "1") : localStorage.removeItem(KEEP_KEY); } catch (_) {}
  try {
    await setPersistence(auth, keep ? browserLocalPersistence : browserSessionPersistence);
  } catch (e) {   // 브라우저가 이 사이트의 저장소를 막은 경우(쿠키·사이트 데이터 차단)에도 로그인은 되게
    console.warn("persistence", e);
    try { await setPersistence(auth, inMemoryPersistence); } catch (_) {}
    toast("이 브라우저가 사이트 데이터를 막고 있어, 창을 닫으면 로그아웃됩니다.", "error", 7000);
  }
  return signInWithEmailAndPassword(auth, email, pw);
}
function startIdleLogout() {
  if (keepLoginOn()) return;
  let last = Date.now();
  const bump = () => { last = Date.now(); };
  ["pointerdown", "keydown", "scroll", "touchstart", "mousemove"].forEach((ev) => window.addEventListener(ev, bump, { passive: true }));
  setInterval(() => { if (Date.now() - last > IDLE_MIN * 60000) logout("idle"); }, 30000);
}
// 로그인 이메일 → 화면에 보일 이름 (s3107@… → 학번 3107)
export function loginLabel(email) {
  const m = String(email || "").match(/^([st])([^@.]+)(?:\.v\d+)?@/);
  if (!m || !String(email).endsWith("@" + LOGIN_EMAIL_DOMAIN)) return email || "";
  return m[1] === "s" ? `학번 ${m[2]}` : `교사 ID ${m[2]}`;
}

// 로그인 ID → 실제 이메일 (비밀번호 재발급으로 바뀐 경우 logins 문서에 기록됨)
export async function resolveLoginEmail(kind, id) {
  if (kind !== "student" && id.includes("@")) return id.trim();
  try {
    const snap = await getDoc(doc(db, "logins", loginDocId(kind, id)));
    if (snap.exists() && snap.data().email) return snap.data().email;
  } catch (e) { console.warn("login lookup", e); }
  return defaultEmail(kind, id);
}

/**
 * 로그인 확인 후 사용자 정보 반환.
 * want: 'staff' | 'student'
 * 반환: { user, account: {role, key}, profile }  profile = staff 또는 students 문서
 */
// 화면이 영영 '불러오는 중'으로 멈추지 않도록, 막힌 이유를 알리고 스스로 고칠 수 있게 한다
export function holdScreen(title, detail, { retry = true } = {}) {
  document.querySelectorAll(".boot-hold").forEach((x) => x.remove());
  const box = document.createElement("div");
  box.className = "boot-hold";
  box.style.cssText = "position:fixed;inset:0;z-index:9998;background:#fff;display:flex;align-items:center;justify-content:center;padding:24px";
  box.innerHTML = `<div style="max-width:430px;width:100%;text-align:center">
    <h2 style="margin:0 0 10px;font-size:1.15rem">${esc(title)}</h2>
    <p style="margin:0 0 6px;color:#5a5f66;line-height:1.6">${esc(detail)}</p>
    <p style="margin:0 0 18px;color:#8b9098;font-size:.85rem">인터넷이 느리거나 잠시 끊겼을 수 있어요.</p>
    <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">
      ${retry ? '<button type="button" class="btn-primary" data-a="retry">다시 시도</button>' : ""}
      <button type="button" data-a="out">로그아웃</button>
      <button type="button" data-a="reset">처음부터 다시</button>
    </div></div>`;
  box.addEventListener("click", (e) => {
    const a = e.target.closest("[data-a]")?.dataset.a;
    if (a === "retry") location.reload();
    else if (a === "out") logout("out");
    else if (a === "reset") location.replace("index.html?reset=1");
  });
  (document.body || document.documentElement).appendChild(box);
}

const withTimeout = (p, ms, what) => Promise.race([p,
  new Promise((_, no) => setTimeout(() => no(Object.assign(new Error(what + " 응답이 없습니다."), { timeout: true })), ms))]);
// 한 번은 다시 시도해 본다 (잠깐 끊긴 경우 대비)
async function getDocT(ref, what, ms = 8000) {
  try { return await withTimeout(getDoc(ref), ms, what); }
  catch (e) { return await withTimeout(getDoc(ref), ms, what); }
}

export function requireRole(want) {
  return new Promise((resolve) => {
    let answered = false;
    // 로그인 상태 확인 자체가 돌아오지 않는 경우 (오프라인·차단 등)
    const watchdog = setTimeout(() => {
      if (answered) return; answered = true;
      try { unsub(); } catch (_) {}
      holdScreen("로그인 상태를 확인하지 못했어요", "로그인 정보를 확인하는 데 너무 오래 걸립니다.");
    }, 12000);
    const unsub = onAuthStateChanged(auth, async (user) => {
      if (answered) return; answered = true;
      clearTimeout(watchdog);
      unsub();
      if (!user) { location.replace("index.html"); return; }
      try {
        let account = null;
        const a = await getDocT(doc(db, "accounts", user.uid), "계정 정보");
        if (a.exists()) account = a.data();
        else if (isAdminEmail(user.email)) account = { role: "admin", key: null, bootstrap: true };
        if (!account) {
          holdScreen("계정 정보가 없습니다", "이 계정은 아직 등록되어 있지 않아요. 관리자에게 문의하세요.", { retry: false });
          return;
        }
        if (account.role === "sync") {
          holdScreen("이 계정으로는 들어올 수 없어요", "시트 동기화 전용 계정입니다. 본인 계정으로 로그아웃 후 다시 로그인하세요.", { retry: false });
          return;
        }
        const isStaff = account.role === "admin" || account.role === "teacher";
        if (want === "staff" && !isStaff) { location.replace("student.html"); return; }
        if (want === "student" && isStaff) { location.replace("teacher.html"); return; }
        let profile = null;
        if (account.key) {
          const p = await getDocT(doc(db, isStaff ? "staff" : "students", account.key), "사용자 정보");
          if (p.exists()) profile = { id: p.id, ...p.data() };
        }
        if (!isStaff && !profile) {
          holdScreen("학생 정보를 찾지 못했어요", "명렬표에 이 학번이 없습니다. 선생님께 문의하세요.", { retry: false });
          return;
        }
        const ctx = { user, account, profile, isAdmin: account.role === "admin", isStaff };
        bumpAsStudent = !isStaff;
        if (profile?.mustChangePw) await forcePasswordChange(ctx);
        startIdleLogout();
        resolve(ctx);
      } catch (e) {
        console.warn("requireRole", e);
        holdScreen(e?.timeout ? "정보를 불러오지 못했어요" : "로그인 정보를 확인하지 못했어요",
          e?.timeout ? "서버 응답이 너무 늦습니다. 잠시 뒤 다시 시도해 주세요." : (e?.message || "알 수 없는 오류"));
      }
      // 어느 실패 경로에서도 resolve 하지 않는다 — 보호된 화면은 절대 실행되지 않음
    });
  });
}

export async function logout(reason = "out") {
  try { await signOut(auth); } catch (e) { console.warn("signOut", e); }
  clearDataCache();
  try { sessionStorage.clear(); localStorage.removeItem(KEEP_KEY); localStorage.removeItem("myStaffName"); } catch (_) {}
  location.replace(`index.html?${reason === "idle" ? "idle" : "out"}=1`);
}

// ---- 계정 생성 (현재 로그인을 유지하려고 보조 앱 인스턴스 사용)
let secondary = null;
function secondaryAuth() {
  if (!secondary) {
    const secApp = initializeApp(firebaseConfig, "secondary");
    secondary = getAuth(secApp);
    if (USE_EMU) connectAuthEmulator(secondary, "http://127.0.0.1:9099", { disableWarnings: true });
  }
  return secondary;
}
// 이미 있는 계정이면 같은 비밀번호로 로그인해 uid를 되찾는다.
export async function createAuthUser(email, password) {
  const sa = secondaryAuth();
  let cred;
  try {
    cred = await createUserWithEmailAndPassword(sa, email, password);
  } catch (e) {
    if (e.code !== "auth/email-already-in-use") throw e;
    try { cred = await signInWithEmailAndPassword(sa, email, password); } catch (_) { throw e; }
  }
  const uid = cred.user.uid;
  await signOut(sa);
  return uid;
}

/** 초기 비밀번호 문서 id (secrets): 학생 s_학번 · 선생님 t_staffId */
export const secretId = (kind, key) => (kind === "student" ? "s_" : "t_") + String(key);

/**
 * 계정 발급/재발급 (관리자만).
 * kind: 'student' | 'staff', key: 학번 또는 staffId, loginId, role: 'student'|'teacher'|'admin'
 * 재발급이면 새 이메일(.v2, .v3…)로 새 Auth 계정을 만들고 기존 uid의 권한을 지운다.
 */
export async function issueAccount({ kind, key, loginId, role, name, oldUid = null, version = 1 }) {
  const pw = randomPw(8);
  const email = defaultEmail(kind, loginId, version);
  const uid = await createAuthUser(email, pw);
  const batch = writeBatch(db);
  batch.set(doc(db, "accounts", uid), { role, key, name: name || "", createdAt: serverTimestamp() });
  batch.set(doc(db, "logins", loginDocId(kind, loginId)), { email });
  // (2026-12-02) 초기 비밀번호는 관리자만 읽는 secrets 에 (staff·students 문서에는 넣지 않고, 남아 있던 칸은 지움)
  batch.update(doc(db, kind === "student" ? "students" : "staff", key), {
    uid, loginId, loginVersion: version, initialPw: deleteField(), mustChangePw: true, issuedAt: serverTimestamp()
  });
  batch.set(doc(db, "secrets", secretId(kind, key)), { initialPw: pw, issuedAtMs: Date.now() });
  if (oldUid && oldUid !== uid) batch.delete(doc(db, "accounts", oldUid));
  await batch.commit();
  return { uid, pw, email };
}

/** 방금 본인 확인: 로그인 비밀번호로 재인증하고 토큰을 새로 받는다 (규칙이 auth_time 10분을 보는 곳 — 원고료 동의서 제출·내려받기) */
export async function reauth(user, password) {
  await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
  await user.getIdToken(true);
}

// ---- 비밀번호 변경
export async function changePassword(ctx, current, next) {
  if (next.length < 8) throw Object.assign(new Error("새 비밀번호는 8자 이상이어야 합니다."), { code: "weak" });
  const cred = EmailAuthProvider.credential(ctx.user.email, current);
  await reauthenticateWithCredential(ctx.user, cred);
  await updatePassword(ctx.user, next);
  if (ctx.account.key) {
    const col = ctx.isStaff ? "staff" : "students";
    await updateDoc(doc(db, col, ctx.account.key), { mustChangePw: false, initialPw: deleteField(), pwChangedAt: serverTimestamp() });
    if (ctx.profile) { ctx.profile.mustChangePw = false; delete ctx.profile.initialPw; }
  }
}

function pwModalHtml(forced) {
  return `<div class="modal-bg" id="pwModal"><div class="modal" style="max-width:420px">
    <div class="modal-head"><h2>${forced ? "처음 로그인 · 비밀번호 변경" : "비밀번호 변경"}</h2>${forced ? "" : '<button type="button" id="pwClose">닫기</button>'}</div>
    ${forced ? '<p class="muted">받은 초기 비밀번호를 본인만 아는 비밀번호로 바꿔 주세요.</p>' : ""}
    <form id="pwForm">
      <div class="field"><label>현재 비밀번호</label><input type="password" id="pwCur" autocomplete="current-password" required></div>
      <div class="field"><label>새 비밀번호 (8자 이상)</label><input type="password" id="pwNew" autocomplete="new-password" minlength="8" required></div>
      <div class="field"><label>새 비밀번호 확인</label><input type="password" id="pwNew2" autocomplete="new-password" minlength="8" required></div>
      <button class="btn-primary" style="width:100%;justify-content:center">변경</button>
    </form></div></div>`;
}
export function openPasswordModal(ctx, forced = false) {
  return new Promise((resolve) => {
    document.body.insertAdjacentHTML("beforeend", pwModalHtml(forced));
    const m = document.getElementById("pwModal");
    const close = () => { m.remove(); resolve(); };
    m.querySelector("#pwClose")?.addEventListener("click", close);
    m.querySelector("#pwForm").onsubmit = async (e) => {
      e.preventDefault();
      const cur = m.querySelector("#pwCur").value, n1 = m.querySelector("#pwNew").value, n2 = m.querySelector("#pwNew2").value;
      if (n1 !== n2) return toast("새 비밀번호가 서로 다릅니다.", "error");
      if (n1 === cur) return toast("현재 비밀번호와 다른 비밀번호를 쓰세요.", "error");
      const btn = m.querySelector("button.btn-primary"); btn.disabled = true;
      try { await changePassword(ctx, cur, n1); toast("비밀번호를 바꿨습니다."); close(); }
      catch (err) { showError(err, "비밀번호 변경"); btn.disabled = false; }
    };
  });
}
const forcePasswordChange = (ctx) => openPasswordModal(ctx, true);

// ---- 선 아이콘 한 세트 (굵기 1.6 · 이모지 대신 씀)
export const ICONS = {
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9.5V20h13V9.5"/><path d="M9.5 20v-5.5h5V20"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M9 21h6"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M8 3v4M16 3v4M3 10h18"/>',
  chat: '<path d="M21 12a8 8 0 0 1-8 8H7l-4 3 1.2-4.2A8 8 0 1 1 21 12Z"/><path d="M8.5 11.5h7M8.5 14.5h4"/>',
  user: '<circle cx="12" cy="8" r="3.6"/><path d="M4.5 20c1.3-3.6 4-5.4 7.5-5.4s6.2 1.8 7.5 5.4"/>',
  users: '<circle cx="9" cy="8" r="3.3"/><path d="M2.5 20c1.2-3.4 3.6-5 6.5-5s5.3 1.6 6.5 5"/><path d="M16 5.2a3.3 3.3 0 0 1 0 5.6M17.5 15.2c2 .6 3.3 2 4 4.8"/>',
  sheet: '<rect x="4" y="3" width="16" height="18" rx="3"/><path d="M8 8h8M8 12h8M8 16h5"/>',
  lock: '<rect x="4.5" y="10" width="15" height="10.5" rx="3"/><path d="M8.5 10V7.5a3.5 3.5 0 1 1 7 0V10"/>',
  phone: '<rect x="6.5" y="2.5" width="11" height="19" rx="3"/><path d="M10.5 18.5h3"/>',
  logout: '<path d="M14 4.5H6.5v15H14"/><path d="M11 12h9"/><path d="m16.5 8.5 3.5 3.5-3.5 3.5"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  back: '<path d="m15 5-7 7 7 7"/>',
  gear: '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v2.4M12 18.8v2.4M21.2 12h-2.4M5.2 12H2.8M18.5 5.5l-1.7 1.7M7.2 16.8l-1.7 1.7M18.5 18.5l-1.7-1.7M7.2 7.2 5.5 5.5"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 1.8"/>',
  note: '<path d="M5 4.5A1.5 1.5 0 0 1 6.5 3h8L19 7.5V20a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 20Z"/><path d="M14 3v5h5M8.5 13h7M8.5 16.5h4"/>',
  list: '<path d="M4 6.5h1M4 12h1M4 17.5h1M9 6.5h11M9 12h11M9 17.5h11"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  pin: '<path d="M12 21s7-5.6 7-11a7 7 0 1 0-14 0c0 5.4 7 11 7 11Z"/><circle cx="12" cy="10" r="2.6"/>',
  pen: '<path d="M4 20h4L19 9l-4-4L4 16Z"/><path d="m14.5 5.5 4 4"/>',
  star: '<path d="m12 3.6 2.7 5.5 6.1.9-4.4 4.3 1 6-5.4-2.8-5.4 2.8 1-6L3.2 10l6.1-.9Z"/>',
  sparkle: '<path d="m12 3.2 1.8 3.9 3.9 1.8-3.9 1.8L12 14.6l-1.8-3.9-3.9-1.8 3.9-1.8Z"/><path d="m18.3 14.6.9 2 2 .9-2 .9-.9 2-.9-2-2-.9 2-.9Z"/>',
  external: '<path d="M14 4h6v6M20 4l-8 8"/><path d="M18 14v5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 19V8a1.5 1.5 0 0 1 1.5-1.5H10"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 7.8h.01"/>',
  book: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5Z"/><path d="M4 20.5A2.5 2.5 0 0 1 6.5 18H20v3H6.5"/>',
  heart: '<path d="M12 20s-7.5-4.6-7.5-10A4.3 4.3 0 0 1 12 7.5 4.3 4.3 0 0 1 19.5 10c0 5.4-7.5 10-7.5 10Z"/>',
  history: '<path d="M4 12a8 8 0 1 0 2.4-5.7L4 8.5"/><path d="M4 4v4.5h4.5M12 8v4l3 2"/>',
  trend: '<path d="M4 18 9 12l4 3 7-8"/><path d="M15 7h5v5"/>',
  alert: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v5.5M12 16.5h.01"/>'
};
export function icon(name, size = 20) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ""}</svg>`;
}

// ---- 상단 바 계정 메뉴 (이름 두 글자 동그라미 → 아래에서 올라오는 메뉴)
export function initials(name) {
  const s = String(name || "").trim().replace(/\s+/g, "");
  if (!s) return "나";
  if (/^[가-힣]+$/.test(s)) return s.length <= 2 ? s : s.length === 3 ? s.slice(1) : s.slice(2, 4);
  return s.slice(0, 2).toUpperCase();
}
/** opts.subtitle: 이름 아래 한 줄 · opts.items: [{icon,label,desc,href,onClick,info,danger}] (비밀번호·로그아웃 앞에 붙음) */
export function mountAccountMenu(ctx, el, opts = {}) {
  const name = ctx.profile?.name || ctx.user.email;
  el.classList.add("acct");
  el.innerHTML = `<span class="acct-name lg-only">${esc(name)}</span>${ctx.isAdmin ? ' <span class="badge badge-red lg-only">관리자</span>' : ""}
    <button type="button" class="avatar" id="acctBtn" aria-label="내 정보 열기">${esc(initials(name))}</button>`;
  el.querySelector("#acctBtn").onclick = () => openAccountSheet(ctx, opts);
}
// ---- 새 디자인 틀: 왼쪽 레일(컴퓨터) 머리·꼬리, 탭 단추, 머리줄
export function railHead(name) {
  return `<button type="button" class="me-btn" id="railMe" aria-label="내 정보 열기"><span class="avatar">${esc(initials(name))}</span><small>${esc(name)}</small></button>`;
}
export const railFoot = `<div class="rspace"></div><div class="school"><img src="osong-logo.png" alt="오송고등학교" width="46" height="46"><small>제작_김형민</small></div>`;
export function tabButton(t, active) {
  return `<button type="button" class="${active ? "active" : ""}" data-tab="${t.key}"><span class="ic">${icon(t.ic, 22)}</span><span>${t.label}</span>${t.dot ? `<span class="tb-dot" id="${t.dot}"></span>` : ""}</button>`;
}
/** 레일의 이름 동그라미 → 머리줄의 계정 단추와 같은 메뉴 */
export function wireRailMe() {
  const b = document.getElementById("railMe");
  if (b) b.onclick = () => document.getElementById("acctBtn")?.click();
}
/** 머리줄 글자 바꾸기 (pillHtml 이 undefined 면 알약은 그대로) */
export function setHead(title, sub = "", pillHtml) {
  const t = document.getElementById("ahTitle"), s = document.getElementById("ahSub"), p = document.getElementById("ahPill");
  if (t) t.textContent = title || "";
  if (s) { s.textContent = sub || ""; s.hidden = !sub; }
  if (p && pillHtml !== undefined) p.innerHTML = pillHtml || "";
}
/** 확인 창 (거절 · 취소처럼 되돌리기 어려운 일). 누르면 true, 닫으면 false */
export function confirmBox({ title, what = "", note = "", yes = "확인", no = "취소" }) {
  return new Promise((done) => {
    document.getElementById("cfmBox")?.remove();
    document.body.insertAdjacentHTML("beforeend", `<div class="cfm-dim" id="cfmBox"><div class="cfm" role="alertdialog" aria-modal="true" aria-labelledby="cfmT">
      <div class="ci">${icon("alert", 22)}</div><h4 id="cfmT">${esc(title)}</h4><div class="what">${what}</div>${note ? `<p>${esc(note)}</p>` : ""}
      <div class="acts"><button type="button" class="no" id="cfmNo">${esc(no)}</button><button type="button" class="yes" id="cfmYes">${esc(yes)}</button></div></div></div>`);
    const box = document.getElementById("cfmBox");
    const end = (v) => { box.remove(); document.removeEventListener("keydown", onKey, true); done(v); };
    const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); end(false); } };
    document.addEventListener("keydown", onKey, true);
    box.onclick = (e) => { if (e.target === box) end(false); };
    box.querySelector("#cfmNo").onclick = () => end(false);
    box.querySelector("#cfmYes").onclick = () => end(true);
    box.querySelector("#cfmNo").focus();
  });
}
export function openAccountSheet(ctx, opts = {}) {
  const name = ctx.profile?.name || ctx.user.email;
  const items = [...(opts.items || []).filter(Boolean)];
  if (!ctx.account?.bootstrap) items.push({ icon: "lock", label: "비밀번호 바꾸기", onClick: () => openPasswordModal(ctx) });
  items.push({ icon: "logout", label: "로그아웃", danger: true, onClick: () => logout() });

  const row = (it, i) => {
    const body = `<span class="sheet-ic ${it.danger ? "danger" : ""}">${icon(it.icon || "user", 19)}</span>
      <span class="sheet-tx"><b ${it.danger ? 'style="color:var(--danger)"' : ""}>${esc(it.label)}</b>${it.desc ? `<small>${esc(it.desc)}</small>` : ""}</span>
      ${it.info || it.danger ? "" : `<span class="sheet-ch">${icon("chevron", 18)}</span>`}`;
    const idAttr = it.id ? ` id="${esc(it.id)}"` : "";
    if (it.info) return `<div class="sheet-row info"${idAttr}>${body}</div>`;
    if (it.href) return `<a class="sheet-row" href="${esc(it.href)}" target="_blank" rel="noopener" data-i="${i}"${idAttr}>${body}</a>`;
    return `<button type="button" class="sheet-row" data-i="${i}"${idAttr}>${body}</button>`;
  };
  document.body.insertAdjacentHTML("beforeend", `
    <div class="sheet-bg" id="acctSheet">
      <div class="sheet" role="dialog" aria-label="내 정보">
        <div class="sheet-grip"></div>
        <div class="sheet-head">
          <span class="avatar avatar-lg">${esc(initials(name))}</span>
          <span class="sheet-who"><b>${esc(name)}</b><small>${esc(opts.subtitle || ctx.account?.loginId || ctx.profile?.studentNo || "")}${ctx.isAdmin ? " · 관리자" : ""}</small></span>
        </div>
        <div class="sheet-list">${items.map(row).join("")}</div>
      </div>
    </div>`);
  const bg = document.getElementById("acctSheet");
  const close = () => { bg.classList.remove("on"); setTimeout(() => bg.remove(), 180); document.removeEventListener("keydown", onKey); };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  bg.onclick = (e) => { if (e.target === bg) close(); };
  bg.querySelectorAll(".sheet-row[data-i]").forEach((b) => b.addEventListener("click", () => {
    const it = items[Number(b.dataset.i)];
    if (!it.href) { close(); it.onClick?.(); } else close();
  }));
  requestAnimationFrame(() => bg.classList.add("on"));
  return close;
}

// ================= 읽기 줄이기: 변경 표시 + 브라우저 캐시 =================
// Firebase 무료 요금제는 하루 읽기 5만 건. 자주 안 바뀌는 목록(학생·교사·면접일·대면 기록·질문은행·교사 불가 시간)은
// 브라우저에 저장해 두고, meta/versions 문서 1건만 읽어 바뀐 목록만 서버에서 다시 받는다.
// 이 목록에 쓰는 코드는 모두 아래 setDoc/updateDoc/addDoc/deleteDoc/writeBatch 를 거치므로 자동으로 '바뀜'이 표시된다.
// (Apps Script 가 시트 내용을 앱에 쓸 때도 같은 표시를 남긴다)
export const CACHED = ["students", "staff", "interviews", "meetings", "questions", "availability"];
// 자주 바뀌는 목록은 바뀐 문서만 받아 합친다 (이 필드에 수정 시각(ms)을 항상 기록)
const INCREMENTAL = { meetings: "updatedAtMs", interviews: "updatedAt" };
// 표시가 같아도 열 때마다 바뀐 문서만 확인하는 목록 — 학생이 면접일 문서(1차 발표일·결과)를 바꿔도 규칙상 표시를 못 남김 (2026-10-28)
const ALWAYS_CHECK = ["interviews"];
const CLOCK_SLACK = 15 * 60 * 1000;   // 기기 시계 차이 대비 여유
const PUBLIC_CACHE = ["questions", "availability"];   // 개인정보 아님 → 기기에 오래 보관
const CACHE_PREFIX = "c1:";
const CACHE_TTL = 12 * 3600 * 1000;
let metaPromise = null;
const pendingBump = new Set();
let bumpTimer = null;
// 학생 계정: 규칙상 학생 목록(students) '바뀜' 표시 하나만, 서버 시각으로만 쓸 수 있다 (예상질문 개수 때문)
let bumpAsStudent = false;

function topCollection(path) { return String(path || "").split("/")[0]; }
const pendingDeleted = {};
function flushBumps() {
  if (!pendingBump.size) return;
  const now = Date.now();
  const patch = {};
  if (bumpAsStudent) {
    if (pendingBump.has("students")) patch.students = serverTimestamp();
    for (const k in pendingDeleted) delete pendingDeleted[k];
  } else pendingBump.forEach((c) => { patch[c] = now; });
  pendingBump.clear();
  if (!bumpAsStudent && Object.keys(pendingDeleted).length) { patch.deleted = { ...pendingDeleted }; for (const k in pendingDeleted) delete pendingDeleted[k]; }
  if (!Object.keys(patch).length) return;
  fsSetDoc(doc(db, "meta", "versions"), patch, { merge: true }).catch((e) => {
    if (e?.code !== "permission-denied") console.warn("meta bump", e);   // 학생 계정은 표시 권한 없음 (영향 없음)
  });
}
function markChanged(path, deleted = false) {
  const c = topCollection(path);
  if (!CACHED.includes(c)) return;
  if (/^students\/[^/]+\/cardNotes\//.test(path)) return;   // 암기 카드 상태(학생이 자주 씀)는 학생 목록 캐시와 무관 (2026-11-03)
  const parts = String(path).split("/");
  if (deleted && parts.length === 2 && INCREMENTAL[c]) (pendingDeleted[c] ||= {})[parts[1]] = Date.now();
  dropCache(c);
  metaPromise = null;
  pendingBump.add(c);
  clearTimeout(bumpTimer);
  bumpTimer = setTimeout(flushBumps, 400);
}
addEventListener("pagehide", flushBumps);

// 증분 목록(대면 기록·면접일)에 쓸 때 수정 시각을 빠뜨리지 않게 자동으로 넣는다
function stamp(path, data) {
  const c = topCollection(path), f = INCREMENTAL[c];
  if (!f || String(path).split("/").length !== 2 || !data || typeof data !== "object" || Array.isArray(data)) return data;
  return f in data ? data : { ...data, [f]: Date.now() };
}
export async function setDoc(ref, data, opts) { const r = await fsSetDoc(ref, stamp(ref.path, data), opts); markChanged(ref.path); return r; }
export async function updateDoc(ref, data) { const r = await fsUpdateDoc(ref, stamp(ref.path, data)); markChanged(ref.path); return r; }
export async function addDoc(col, data) { const r = await fsAddDoc(col, stamp(col.path + "/x", data)); markChanged(r.path); return r; }
export async function deleteDoc(ref) { const r = await fsDeleteDoc(ref); markChanged(ref.path, true); return r; }
export function writeBatch(d) {
  const b = fsWriteBatch(d), ops = [];
  return {
    set(ref, data, opts) { ops.push([ref.path, false]); b.set(ref, stamp(ref.path, data), opts); return this; },
    update(ref, data) { ops.push([ref.path, false]); b.update(ref, stamp(ref.path, data)); return this; },
    delete(ref) { ops.push([ref.path, true]); b.delete(ref); return this; },
    async commit() { const r = await b.commit(); ops.forEach(([p, del]) => markChanged(p, del)); return r; }
  };
}

function cacheStore(name) {
  try { return PUBLIC_CACHE.includes(name) || keepLoginOn() ? localStorage : sessionStorage; } catch (_) { return null; }
}
function cacheKey(name) { return `${CACHE_PREFIX}${auth.currentUser?.uid || "-"}:${name}`; }
function dropCache(name) {
  try { localStorage.removeItem(cacheKey(name)); sessionStorage.removeItem(cacheKey(name)); } catch (_) {}
}
export function clearDataCache(publicToo = false) {
  for (const st of [localStorage, sessionStorage]) {
    try {
      Object.keys(st).filter((k) => k.startsWith(CACHE_PREFIX)).forEach((k) => {
        if (publicToo || !PUBLIC_CACHE.some((n) => k.endsWith(":" + n))) st.removeItem(k);
      });
    } catch (_) {}
  }
}
// Firestore 날짜(Timestamp)를 저장했다가 되살림
function reviveTs(v) {
  if (Array.isArray(v)) return v.map(reviveTs);
  if (v && typeof v === "object") {
    if (typeof v.seconds === "number" && typeof v.nanoseconds === "number") {
      const ms = v.seconds * 1000 + Math.floor(v.nanoseconds / 1e6);
      return { seconds: v.seconds, nanoseconds: v.nanoseconds, toDate: () => new Date(ms), toMillis: () => ms };
    }
    const o = {}; for (const k in v) o[k] = reviveTs(v[k]); return o;
  }
  return v;
}
export function getMetaVersions(force = false) {
  if (!metaPromise || force) {
    metaPromise = getDoc(doc(db, "meta", "versions")).then((s) => (s.exists() ? s.data() : {})).catch(() => null);
  }
  return metaPromise;
}
export const readStats = { server: {}, cache: {} };
/** 목록 전체를 캐시 우선으로 읽기. force: 서버에서 다시 받기 */
// '바뀜' 표시 값: 보통 숫자(ms), 학생 계정이 쓴 것은 서버 시각(Timestamp) → 둘 다 ms 숫자로
const verOf = (x) => (x && typeof x === "object"
  ? (typeof x.toMillis === "function" ? x.toMillis() : (Number(x.seconds) || 0) * 1000 + Math.floor((Number(x.nanoseconds) || 0) / 1e6))
  : x || 0);
export async function cachedCollection(name, { force = false } = {}) {
  const meta = await getMetaVersions();
  // 앱에서 바뀐 표시(name) + 시트 동기화가 바꾼 표시(s_name). null = 표시 문서를 못 읽음(규칙 미반영) → 캐시 안 씀
  const ver = meta ? `${verOf(meta[name])}:${verOf(meta["s_" + name])}` : null;
  const store = cacheStore(name), key = cacheKey(name);
  const save = (rows, at) => {
    if (ver === null || !store) return;
    try { store.setItem(key, JSON.stringify({ v: ver, at, rows })); }
    catch (_) { try { store.removeItem(key); } catch (__) {} }   // 저장 공간 부족 → 캐시 없이 사용
  };
  let c = null;
  if (!force && ver !== null && store) {
    try { c = JSON.parse(store.getItem(key) || "null"); } catch (_) { c = null; }
    if (c && Date.now() - c.at >= CACHE_TTL) c = null;
    if (c && c.v === ver && !ALWAYS_CHECK.includes(name)) { readStats.cache[name] = c.rows.length; return reviveTs(c.rows); }
    // 바뀐 문서만 받아 합치기
    const f = INCREMENTAL[name];
    if (c && f && Array.isArray(c.rows)) {
      const since = Math.max(0, ...c.rows.map((r) => Number(r[f]) || 0)) - CLOCK_SLACK;
      const snap = await getDocs(query(collection(db, name), where(f, ">", since)));
      const byId = new Map(c.rows.map((r) => [r.id, r]));
      snap.docs.forEach((d) => byId.set(d.id, { id: d.id, ...d.data() }));
      const gone = (meta.deleted || {})[name] || {};
      Object.entries(gone).forEach(([id, ms]) => { if (ms >= c.at - CLOCK_SLACK) byId.delete(id); });
      const rows = [...byId.values()];
      readStats.server[name] = snap.size;
      save(JSON.parse(JSON.stringify(rows)), c.at);
      return reviveTs(JSON.parse(JSON.stringify(rows)));
    }
  }
  const snap = await getDocs(collection(db, name));
  const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  readStats.server[name] = rows.length;
  save(rows, Date.now());
  return rows;
}

// ---- 예상질문 개수 (students/{학번} 의 pqCount·pqMine·pqPending). 학생 질문 = by:"student", 검토 전 = reviewedAt 없음
export const isStudentPq = (q) => q?.by === "student";
export function pqStats(list) {
  const mine = (list || []).filter(isStudentPq);
  return { pqCount: (list || []).length, pqMine: mine.length, pqPending: mine.filter((q) => !q.reviewedAt).length };
}

// ================= UI 도우미 =================
export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
export function $(sel, root = document) { return root.querySelector(sel); }
export function $$(sel, root = document) { return [...root.querySelectorAll(sel)]; }

function toastBox() {
  let box = document.getElementById("toast-box");
  if (!box) { box = document.createElement("div"); box.id = "toast-box"; document.body.appendChild(box); }
  return box;
}
export function toast(msg, type = "ok", ms = 3000) {
  const t = document.createElement("div");
  t.className = `toast toast-${type}`;
  t.textContent = msg;
  toastBox().appendChild(t);
  setTimeout(() => t.remove(), ms);
}

const ERR_KO = {
  "auth/invalid-credential": "아이디 또는 비밀번호가 맞지 않습니다.",
  "auth/invalid-api-key": "firebase-config.js 의 apiKey 가 올바르지 않습니다. Firebase 설정값을 다시 붙여넣으세요.",
  "auth/api-key-not-valid.-please-pass-a-valid-api-key.": "firebase-config.js 의 apiKey 가 올바르지 않습니다. Firebase 설정값을 다시 붙여넣으세요.",
  "auth/operation-not-allowed": "Firebase Authentication 에서 '이메일/비밀번호' 로그인이 꺼져 있습니다.",
  "auth/configuration-not-found": "Firebase Authentication 이 아직 시작되지 않았습니다 (콘솔 → Authentication → 시작하기).",
  "auth/invalid-email": "로그인 ID 형식이 맞지 않습니다.",
  "auth/wrong-password": "비밀번호가 맞지 않습니다.",
  "auth/user-not-found": "등록되지 않은 아이디입니다.",
  "auth/email-already-in-use": "이미 존재하는 로그인 ID입니다.",
  "auth/weak-password": "비밀번호는 6자 이상이어야 합니다.",
  "auth/too-many-requests": "시도가 너무 많습니다. 잠시 후 다시 시도하세요.",
  "auth/network-request-failed": "네트워크 연결을 확인하세요.",
  "auth/requires-recent-login": "보안을 위해 다시 로그인한 뒤 시도하세요.",
  "permission-denied": "권한이 없습니다.",
  "unavailable": "서버에 연결할 수 없습니다. 인터넷 연결을 확인하세요."
};
// 실패를 조용히 넘기지 않기: 모든 오류는 화면에 표시하고 콘솔에도 남긴다.
export function showError(e, where = "") {
  console.error(where, e);
  const msg = ERR_KO[e?.code] || e?.message || String(e);
  toast(`${where ? where + " 실패: " : ""}${msg}`, "error", 7000);
}

export async function copyText(text, msg = "클립보드에 복사했습니다.") {
  try {
    await navigator.clipboard.writeText(text);
  } catch (_) {
    const ta = document.createElement("textarea");
    ta.value = text; document.body.appendChild(ta); ta.select();
    document.execCommand("copy"); ta.remove();
  }
  toast(msg);
}

export function toDate(v) {
  if (!v) return null;
  if (v.toDate) return v.toDate();
  if (typeof v === "string") { const m = v.match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/); if (m) return new Date(+m[1], +m[2] - 1, +m[3]); }
  const d = new Date(v); return isNaN(d) ? null : d;
}
export function fmtDate(ts) {
  const d = toDate(ts); if (!d) return "-";
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
export function fmtDay(v) {
  const d = toDate(v); if (!d) return "-";
  const w = "일월화수목금토"[d.getDay()];
  return `${d.getMonth() + 1}/${d.getDate()}(${w})`;
}
export function isoDay(v = new Date()) {
  const d = toDate(v); if (!d) return "";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
export function dday(v) {
  const d = toDate(v); if (!d) return null;
  const t = new Date(); t.setHours(0, 0, 0, 0);
  const x = new Date(d); x.setHours(0, 0, 0, 0);
  return Math.round((x - t) / 86400000);
}
export function ddayBadge(v) {
  const n = dday(v); if (n == null) return "";
  if (n < 0) return `<span class="badge badge-gray">종료</span>`;
  const cls = n <= 7 ? "red" : n <= 21 ? "orange" : "blue";
  return `<span class="badge badge-${cls}">${n === 0 ? "D-DAY" : "D-" + n}</span>`;
}
// ---- 학교 이름 (2026-10-29) — 줄임말·영문·메모가 섞여 들어와도 같은 학교로 묶는다
//   univName: 정식 이름 ('청주대' → '청주대학교', '카이스트' → '한국과학기술원(KAIST)', '…(재제출)' 메모 빼기)
//   sameUniv: 같은 학교인지. 한 칸에 여러 학교('청주대, 우송대')는 학교마다 정식 이름으로 바꿔 ', ' 로 잇는다
const UNIV_ALIAS = {
  "한국과학기술원(KAIST)": ["KAIST", "카이스트", "한국과학기술원"],
  "광주과학기술원(GIST)": ["GIST", "지스트", "광주과학기술원"],
  "대구경북과학기술원(DGIST)": ["DGIST", "디지스트", "대구경북과학기술원"],
  "울산과학기술원(UNIST)": ["UNIST", "유니스트", "울산과학기술원"],
  "한국에너지공과대학교(KENTECH)": ["KENTECH", "켄텍", "한국에너지공과대학교", "한국에너지공대"],
  "포항공과대학교": ["포항공과대학", "포항공대", "POSTECH", "포스텍"],
  "서울과학기술대학교": ["서울과기대", "과기대", "서울과학기술대"],
  "한국교원대학교": ["교원대", "교원대학교", "한국교원대"],
  "공주대학교": ["국립공주대학교", "국립공주대", "공주대"],
  "건국대학교(글로컬)": ["건국대글로컬", "건국대학교글로컬", "건국대글로컬캠퍼스", "건국대학교글로컬캠퍼스", "건국대(글로컬)", "건국대글로컬(충주캠퍼스)", "건국대충주캠퍼스"],
  "한국외국어대학교": ["한국외대"],
  "한국기술교육대학교": ["한기대", "코리아텍"]
};
const UNIV_CAMPUS = /캠퍼스|분교|글로컬|세종|원주|미래|ERICA|에리카|천안|충주|안성|죽전|국제|경주|익산/i;   // 괄호 안이 이 말이면 캠퍼스로 보고 남김 ('서울'은 본교라 뺌)
const UNIV_BY = new Map(Object.entries(UNIV_ALIAS).flatMap(([name, al]) => [name, ...al].map((a) => [a.replace(/\s+/g, "").toUpperCase(), name])));
export function univName(v) {
  const t = String(v ?? "").trim();
  if (!t) return "";
  if (/[,，/]/.test(t)) return t.split(/[,，/]/).map(univName).filter(Boolean).join(", ");
  const k = t.replace(/\s+/g, "");
  const hit = UNIV_BY.get(k.toUpperCase());
  if (hit) return hit;
  // 괄호는 빼되(메모), 캠퍼스를 적은 괄호는 이름 뒤에 다시 붙인다 (다른 학교로 봐야 함)
  let camp = "";
  let s = k.replace(/\(([^)]*)\)|\[([^\]]*)\]/g, (m, a, b) => { if (UNIV_CAMPUS.test(a || b || "")) camp += `(${(a || b).replace(/캠퍼스$/, "")})`; return ""; }).replace(/댜학교$/, "대학교");
  if (!s) return t;
  if (!camp && UNIV_BY.has(s.toUpperCase())) return UNIV_BY.get(s.toUpperCase());
  if (/교대$/.test(s)) s = s.replace(/교대$/, "교육대학교");        // 청주교대 → 청주교육대학교
  else if (/여대$/.test(s)) s = s.replace(/여대$/, "여자대학교");   // 성신여대 → 성신여자대학교
  else if (/대$/.test(s)) s += "학교";                              // 청주대 → 청주대학교
  s = UNIV_BY.get(s.toUpperCase()) || s;
  return camp ? UNIV_BY.get((s + camp).toUpperCase()) || s + camp : s;
}
export const sameUniv = (a, b) => univName(a) === univName(b);
/** 1차 불합격(학생·선생님이 결과를 '불합격'으로 남긴 대학) — 앞으로 볼 면접·면접 알림·후기 요청에서 뺀다 (2026-10-26) */
export const announceFailed = (u) => u?.announceResult === "fail";
// 학생의 다음 면접일 (지원 대학 면접일·최초 면접일 중 오늘 이후 가장 가까운 날)
export function nextInterview(st) {
  // 대학별 면접일이 있으면 그것만, 없을 때만 최초 면접일을 쓴다. 1차 불합격한 대학은 뺀다
  const dated = (st.universities || []).filter((u) => u.date);
  const list = dated.filter((u) => !announceFailed(u)).map((u) => u.date);
  const dates = (dated.length ? list : [st.firstInterview]).map(toDate).filter(Boolean);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const up = dates.filter((d) => d >= today).sort((a, b) => a - b);
  return up[0] || null;
}
export function fmtSec(s) {
  const neg = s < 0; s = Math.abs(Math.round(s));
  return `${neg ? "+" : ""}${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
export function typeBadge(type) {
  const t = TYPES[type] || { label: type, color: "gray" };
  return `<span class="badge badge-${t.color}">${esc(t.label)}</span>`;
}
export function randomPw(n = 8) {
  const chars = "abcdefghjkmnpqrstuvwxyz23456789";
  let s = ""; const arr = crypto.getRandomValues(new Uint32Array(n));
  for (const v of arr) s += chars[v % chars.length];
  return s;
}
export function shuffle(a) {
  a = [...a];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
// 학생 한 명의 대학별 면접일 (interviews 컬렉션) → 날짜순
export async function loadInterviewsFor(studentNo) {
  const snap = await getDocs(query(collection(db, "interviews"), where("studentNo", "==", String(studentNo))));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999"));
}

// 학생 트랙 → 추천 연습 모드
export function recommendedModes(st) {
  const t = st.track || "", sp = st.special || "";
  const out = [];
  if (t.includes("학생부")) out.push("personal", "document");
  if (t.includes("인성") || t.includes("담임")) out.push("personality");
  if (sp.includes("제시문") || sp.includes("MMI")) out.push("pm");     // 제시문 · MMI 묶음 (2026-10-06: 기본 인성과 MMI 를 나눔)
  if (!out.length) out.push("document", "personality");
  return [...new Set(out)];
}
// ---- 제시문 세트 (2026-10-26) — questions/{id} type "passage" 에 학교·전형·주제·문항 목록·숙독/답변 시간
//   univ(학교, 필수) · admission(전형) · topic(주제, 필수) · items [{ q }](문항, 순서 = 번호) · prepSec(숙독) · answerSec(답변, 세트 합)
//   text 는 1번 문항과 같은 값(예전 화면 호환). 학교가 없는 예전 제시문은 부스·연습에서 쓰지 않는다
export const PASSAGE_MAX_ITEMS = 10;
/** 문항 목록 [{ q, pre? }] — 빈 문항은 뺀다 (pre 는 MMI 의 '문항 앞에 보여 줄 글', 제시문 유형은 쓰지 않음) */
export function passageItems(q) {
  return (Array.isArray(q?.items) ? q.items : []).map((x) => {
    const pre = String((x && typeof x === "object" && x.pre) || "").trim();
    return { q: String((x && typeof x === "object" ? x.q : x) || "").trim(), ...(pre ? { pre } : {}) };
  }).filter((x) => x.q);
}
/** MMI 문항 목록 [{ q, pre? }] (2026-11-28) — 제시문처럼 1번부터 차례로 묻는다. pre = 그 문항을 묻기 직전에 보여 줄 글(추가 제시문, 없으면 칸 없음)
 *  items 가 없는 예전 MMI 는 text 한 줄을 문항 1개로 본다 */
export function mmiItems(q) {
  const its = passageItems(q);
  if (its.length) return its;
  const t = String(q?.text || "").trim();
  return t ? [{ q: t }] : [];
}
/** 부스·연습에서 쓸 수 있는 제시문인지 (학교·주제·제시문·문항 1개 이상·숙독·답변 시간이 모두 있음) */
export function passageReady(q) {
  return !!q && q.type === "passage" && !!String(q.univ || "").trim() && !!String(q.topic || "").trim() && !!String(q.passage || "").trim()
    && passageItems(q).length > 0 && Number(q.prepSec) > 0 && Number(q.answerSec) > 0;
}
/** 학교·전형 한 줄 이름 ("가나대 · 학생부종합 (면접형)") */
export const passageSchool = (q) => [univName(q?.univ), q?.admission].map((x) => String(x || "").trim()).filter(Boolean).join(" · ");

/** '제시문 · MMI' 에서 먼저 고를 쪽: 특별 트랙이 MMI 만이면 "mmi", 아니면 "passage" */
export function pmKindOf(st) {
  const sp = st?.special || "";
  return sp.includes("MMI") && !sp.includes("제시문") ? "mmi" : "passage";
}

// AI 답변 붙여넣기 파서: 코드블록·앞뒤 설명·요청문이 섞여 있어도 질문 목록(JSON)만 뽑아낸다.
// 여러 후보가 있으면 항목이 가장 많은 배열(보통 Claude 답변)을 고른다.
export function parseLooseJSON(text) {
  const t = String(text || "").replace(/[\u201C\u201D]/g, '"').trim();
  if (!t) throw new Error("붙여넣은 내용이 없습니다. Claude 답변을 복사해 붙여넣으세요.");
  const found = [];
  const blocks = [...t.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map((m) => m[1]);
  for (const src of [...blocks, t]) {
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (ch !== "[" && ch !== "{") continue;
      const end = matchBracket(src, i);
      if (end < 0) continue;
      try {
        const v = JSON.parse(src.slice(i, end + 1));
        const arr = Array.isArray(v) ? v : [v];
        const real = arr.filter((q) => q && typeof q === "object" && typeof q.text === "string" && q.text.trim() && q.text.trim() !== "질문");
        if (real.length) found.push({ v, n: real.length, at: i });
        i = end;  // 이 덩어리 안쪽은 다시 보지 않음
      } catch (_) { /* 이 위치는 JSON이 아님 → 다음 괄호 */ }
    }
    if (found.length) break;
  }
  if (found.length) return found.sort((a, b) => b.n - a.n || b.at - a.at)[0].v;
  if (/\[작성 원칙\]|\[출력 형식\]|너는 대한민국 대학/.test(t))
    throw new Error("Claude에게 보낼 '요청문'을 붙여넣으셨어요. 요청문은 Claude 채팅에 보내고, Claude가 답한 내용을 복사해 여기에 붙여넣으세요.");
  throw new Error("Claude 답변에서 질문 목록을 찾지 못했습니다. 답변 전체를 복사했는지 확인하세요. (답변이 중간에 끊겼다면 Claude에게 '이어서 JSON만 다시 출력해 줘'라고 요청)");
}
function matchBracket(s, i) {
  const stack = []; let inStr = false, esc = false;
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "[" || c === "{") stack.push(c);
    else if (c === "]" || c === "}") {
      const o = stack.pop();
      if ((c === "]" && o !== "[") || (c === "}" && o !== "{")) return -1;
      if (!stack.length) return j;
    }
  }
  return -1;
}

// ---- AI (booth-ai Apps Script 웹 앱 → Claude API) — 2026-11-03 AI 맞춤 예상질문 · 관리자 비용 보기
// booth.html 의 AI_ENDPOINT 와 같은 주소 (부스는 아직 자기 상수를 씀. 바꾸면 두 곳을 같이 — 시험이 같은지 확인)
export const AI_ENDPOINT = "https://script.google.com/macros/s/AKfycbwjf8A45r6UmWsRO0Ut8oNNNii1j68zGNNXm-lJHKgmTvouMmgyY3ENUP9_HvHhB9VC/exec";
/** 선생님·관리자 액션 부르기 (aiq · usage · usage-set). 실패하면 { ok:false, error } — 예외를 던지지 않음 */
export async function aiCall(user, action, data = {}, timeoutMs = 400000) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const idToken = await user.getIdToken();
    const res = await fetch(AI_ENDPOINT, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, signal: ctl.signal,
      body: JSON.stringify({ action, idToken, ...data }) });
    const j = await res.json();
    // (2026-11-20) booth-ai 가 크레딧 부족 표시(creditOut: 시각 ms, 없으면 0)를 같이 보냄 → 교사 화면이 관리자 빨간 줄을 켜고 끔
    if (j && typeof j === "object" && "creditOut" in j) window.dispatchEvent(new CustomEvent("ai-credit", { detail: { at: Number(j.creditOut) || 0 } }));
    return j;
  } catch (e) { return { ok: false, error: e?.name === "AbortError" ? "timeout" : "network" }; }
  finally { clearTimeout(timer); }
}
