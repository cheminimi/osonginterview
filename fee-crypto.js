// 원고료 동의서 암호화 (2026-12-02) — 브라우저 기본 기능 WebCrypto 만 씀 (바깥 라이브러리 없음). Node 22 에서도 같은 코드로 시험
// - 열쇠 한 쌍: RSA-OAEP 3072비트(SHA-256). 공개키는 누구나 봐도 되는 값(config/fee.pubKey), 개인키는 '내려받기 비밀번호'로 잠가 둠(feeAdmin/key)
// - 개인키 잠그기: PBKDF2(SHA-256, 60만 번, salt 16바이트) → AES-GCM 256. 비밀번호 자체는 어디에도 저장하지 않음
// - 학생 제출: 임의 AES-GCM 256 열쇠로 내용(JSON)을 잠그고, 그 열쇠를 공개키로 감쌈 → { keyId, ek, iv, ct }
// 풀린 내용·개인키·비밀번호는 이 모듈이 저장하지 않는다 (돌려줄 뿐). 부르는 쪽도 변수에만 두고 비울 것
const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder(), dec = new TextDecoder();
export const PBKDF2_ITER = 600000;
const RSA = { name: "RSA-OAEP", modulusLength: 3072, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };

export const b64 = (buf) => { const u = new Uint8Array(buf); let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
export const unb64 = (str) => { const s = atob(String(str || "")); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };
const rand = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));

/** 새 열쇠 한 쌍 → { keyId, pubKey(JWK — 공개돼도 됨), pkcs8(개인키 원문 — 바로 wrapPrivateKey 로 잠글 것) } */
export async function makeKeyPair() {
  const kp = await subtle.generateKey(RSA, true, ["encrypt", "decrypt"]);
  const pubKey = await subtle.exportKey("jwk", kp.publicKey);
  const pkcs8 = new Uint8Array(await subtle.exportKey("pkcs8", kp.privateKey));
  return { keyId: b64(rand(9)).replace(/[^A-Za-z0-9]/g, "").slice(0, 10) || "k" + Date.now(), pubKey, pkcs8 };
}
async function pwKey(password, salt, iter) {
  const base = await subtle.importKey("raw", enc.encode(String(password)), "PBKDF2", false, ["deriveKey"]);
  return subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: iter }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
/** 개인키를 내려받기 비밀번호로 잠금 → { wrapped, salt, iv, iter } (모두 저장해도 되는 값) */
export async function wrapPrivateKey(pkcs8, password, iter = PBKDF2_ITER) {
  const salt = rand(16), iv = rand(12);
  const k = await pwKey(password, salt, iter);
  const ct = await subtle.encrypt({ name: "AES-GCM", iv }, k, pkcs8);
  return { wrapped: b64(ct), salt: b64(salt), iv: b64(iv), iter };
}
/** 잠근 개인키를 비밀번호로 풀어 쓸 수 있는 열쇠로 (내보낼 수 없게). 비밀번호가 틀리면 예외(code "bad_password") */
export async function unwrapPrivateKey(rec, password) {
  try {
    const k = await pwKey(password, unb64(rec.salt), Number(rec.iter) || PBKDF2_ITER);
    const pkcs8 = await subtle.decrypt({ name: "AES-GCM", iv: unb64(rec.iv) }, k, unb64(rec.wrapped));
    return await subtle.importKey("pkcs8", pkcs8, { name: "RSA-OAEP", hash: "SHA-256" }, false, ["decrypt"]);
  } catch (_) { throw Object.assign(new Error("비밀번호가 맞지 않아요"), { code: "bad_password" }); }
}
/** 학생 제출 내용(객체)을 공개키로 잠금 → { keyId, ek, iv, ct } */
export async function encryptForm(pubKeyJwk, keyId, obj) {
  const pub = await subtle.importKey("jwk", pubKeyJwk, { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]);
  const aes = await subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"]);
  const iv = rand(12);
  const ct = await subtle.encrypt({ name: "AES-GCM", iv }, aes, enc.encode(JSON.stringify(obj)));
  const raw = await subtle.exportKey("raw", aes);
  const ek = await subtle.encrypt({ name: "RSA-OAEP" }, pub, raw);
  return { keyId, ek: b64(ek), iv: b64(iv), ct: b64(ct) };
}
/** 잠긴 덩어리를 개인키로 풀어 객체로. 내용이 바뀌었거나 열쇠가 다르면 예외(code "bad_data") */
export async function decryptForm(privKey, e) {
  try {
    const raw = await subtle.decrypt({ name: "RSA-OAEP" }, privKey, unb64(e.ek));
    const aes = await subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["decrypt"]);
    const pt = await subtle.decrypt({ name: "AES-GCM", iv: unb64(e.iv) }, aes, unb64(e.ct));
    return JSON.parse(dec.decode(pt));
  } catch (_) { throw Object.assign(new Error("풀 수 없는 자료예요"), { code: "bad_data" }); }
}
