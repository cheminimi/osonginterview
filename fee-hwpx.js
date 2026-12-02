// 원고료 동의서 — 교육청 서식 '[붙임 3] 개인정보 제공 및 이용 동의서'(fee-form/, 한글 hwpx 를 푼 것 · 개인정보 없음)에 칸을 채워 hwpx 로 만든다.
// 지도 일지(guidance-hwpx.js)와 같은 방식: 글자만 바꿔 넣고, 줄 배치 정보는 지워 한글이 다시 잡게 하고, 압축하지 않는 zip 으로 묶는다.
// 서식의 안내문·표 선·글자 모양은 건드리지 않는다. 브라우저·Node 둘 다에서 돈다 (읽는 함수만 바꿔 끼움).
// 채우는 곳: 소속(오송) · 성명 · 연락처 · 제출 자료 ■ 수시 면접 후기집 · (금융기관/ 예금주명) · 계좌번호 · 낸 날짜 · 아래 소속·성명 · 서명 그림
import { zipStore, xmlEsc } from "./guidance-hwpx.js";

const TEXT = ["mimetype", "version.xml", "settings.xml", "META-INF/container.xml", "META-INF/container.rdf", "META-INF/manifest.xml",
  "Contents/content.hpf", "Contents/header.xml", "Contents/section0.xml"];
const BIN = ["BinData/image1.jpg"];
let tpl = null;
/** 서식 읽기 (한 번만). loader(path, binary) → 글자 또는 Uint8Array */
export async function loadFeeForm(loader = async (p, bin) => { const r = await fetch("fee-form/" + p, { cache: "no-cache" }); if (!r.ok) throw new Error("서식 파일을 못 읽었어요: " + p); return bin ? new Uint8Array(await r.arrayBuffer()) : r.text(); }) {
  if (tpl) return tpl;
  const out = {};
  for (const f of TEXT) out[f] = await loader(f, false);
  for (const f of BIN) out[f] = await loader(f, true);
  // 서식이 바뀌어 채울 자리를 못 찾으면 조용히 빈 파일을 만들지 않게 미리 확인
  const s = out["Contents/section0.xml"];
  for (const [k, v] of Object.entries(MARK)) if (s.split(v).length - 1 !== (k === "school1" ? 1 : 1)) throw new Error("동의서 서식에서 채울 자리를 찾지 못했어요: " + k);
  tpl = out;
  return tpl;
}
// 서식 안의 글 (그대로 찾아서 바꿈)
const MARK = {
  school1: "<hp:t>고등학교</hp:t>",
  nameLabel: "<hp:t>성명</hp:t>",
  telLabel: "<hp:t>연락처(H.P.)</hp:t>",
  kind: "<hp:t>□ 수시 면접 후기집</hp:t>",
  bank: '<hp:run charPrIDRef="16"><hp:t>(           은행/ 예금주명:           ) </hp:t>',
  acc: "<hp:t>계좌번호:</hp:t>",
  date: "<hp:t>2026.    .    .</hp:t>",
  school2: "<hp:t>소속 :               고등학교  </hp:t>",
  sign: "<hp:t><hp:fwSpace/>성명 :                  (서명)</hp:t>"
};
const one = (s, a, b) => { const i = s.indexOf(a); if (i < 0 || s.indexOf(a, i + a.length) >= 0) throw new Error("서식에서 자리를 못 찾았어요: " + a.slice(0, 30)); return s.slice(0, i) + b + s.slice(i + a.length); };
// 머리칸(성명·연락처) 다음 칸의 빈 글자 묶음에 값을 넣는다
const fillAfter = (s, label, emptyRun, value) => {
  const i = s.indexOf(label); if (i < 0) throw new Error("서식에서 자리를 못 찾았어요: " + label);
  const j = s.indexOf(emptyRun, i); if (j < 0) throw new Error("서식에서 빈 칸을 못 찾았어요: " + label);
  return s.slice(0, j) + emptyRun.replace("/>", `><hp:t>${xmlEsc(value)}</hp:t></hp:run>`) + s.slice(j + emptyRun.length);
};
/** PNG 의 가로·세로 (IHDR) */
/** 이름 칸에 들어가면 안 되는 기호(< > & 따옴표 등)를 뺀다 */
export const cleanName = (v) => String(v ?? "").replace(/[<>&"'`\\|{}\[\]]/g, "").replace(/\s+/g, " ").trim();
// 계좌 칸 너비(36265)에서 칸 여백을 뺀 값보다 조금 작게. 글자 너비 어림: 한글·전각 = 글자 크기, 그 밖 = 0.55배
const BANK_W = 33000;
const lineWidth = (t, h) => [...String(t)].reduce((n, ch) => n + (ch.codePointAt(0) > 0x2e7f ? h : h * 0.55), 0);
export function pngSize(u8) { if (u8.length < 24 || u8[1] !== 0x50 || u8[2] !== 0x4e) return null; const dv = new DataView(u8.buffer, u8.byteOffset); return { w: dv.getUint32(16), h: dv.getUint32(20) }; }
export function dataUrlBytes(url) { const b = atob(String(url).split(",")[1] || ""); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
// 서명 그림 요소 — 서식에 있던 그림(image1)의 모양을 따름. 글자처럼 줄 안에 놓임. 크기 단위는 1/7200 인치 (화면 1px = 75)
function signPic(w, h) {
  const H = 2700, W = Math.max(600, Math.min(9000, Math.round(H * w / h))), ow = w * 75, oh = h * 75;
  const id = 1900000000 + Math.floor(Math.random() * 90000000), inst = 700000000 + Math.floor(Math.random() * 90000000);
  return `<hp:pic id="${id}" zOrder="2" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="${inst}" reverse="0"><hp:offset x="0" y="0"/><hp:orgSz width="${ow}" height="${oh}"/><hp:curSz width="${W}" height="${H}"/><hp:flip horizontal="0" vertical="0"/><hp:rotationInfo angle="0" centerX="${Math.round(W / 2)}" centerY="${Math.round(H / 2)}" rotateimage="0"/><hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:scaMatrix e1="${(W / ow).toFixed(6)}" e2="0" e3="0" e4="0" e5="${(H / oh).toFixed(6)}" e6="0"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo><hc:img binaryItemIDRef="sign1" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/><hp:imgRect><hc:pt0 x="0" y="0"/><hc:pt1 x="${ow}" y="0"/><hc:pt2 x="${ow}" y="${oh}"/><hc:pt3 x="0" y="${oh}"/></hp:imgRect><hp:imgClip left="0" right="${ow}" top="0" bottom="${oh}"/><hp:inMargin left="0" right="0" top="0" bottom="0"/><hp:imgDim dimwidth="${ow}" dimheight="${oh}"/><hp:effects/><hp:sz width="${W}" widthRelTo="ABSOLUTE" height="${H}" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="1" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`;
}
/**
 * 한 학생의 동의서 → hwpx (Uint8Array).
 * d = { name, tel, bank, holder, acc, sign(data:image/png… 또는 ""), at(Date — 낸 날) } · withSign false 면 서명 칸을 비워 둠(인쇄해서 자필 서명)
 */
export function buildFeeHwpx(t, d, { withSign = true } = {}) {
  let s = t["Contents/section0.xml"], hpf = t["Contents/content.hpf"];
  const files = {};
  const at = d.at instanceof Date ? d.at : new Date(d.at || Date.now());
  s = one(s, MARK.school1, "<hp:t>오송고등학교</hp:t>");
  s = fillAfter(s, MARK.nameLabel, '<hp:run charPrIDRef="13"/>', d.name || "");
  s = fillAfter(s, MARK.telLabel, '<hp:run charPrIDRef="12"/>', d.tel || "");
  s = one(s, MARK.kind, "<hp:t>■ 수시 면접 후기집</hp:t>");
  // 서식의 "(   은행/ 예금주명:   )" — 금융기관 이름을 양식 목록 글자 그대로 넣는다 (이름에 '은행'이 들어 있으므로 서식의 '은행' 자리에 통째로)
  // 칸 너비를 넘으면 줄이 하나 늘어 2쪽으로 넘어가므로, 길면 같은 모양의 작은 글자(서식에 더해 둔 32번 13pt · 33번 11pt)로 넣는다
  const holder = cleanName(d.holder), bankLine = `( ${d.bank || ""} / 예금주명: ${holder} ) `;
  const cp = lineWidth(bankLine, 1500) <= BANK_W ? 16 : lineWidth(bankLine, 1300) <= BANK_W ? 32 : 33;
  s = one(s, MARK.bank, `<hp:run charPrIDRef="${cp}"><hp:t>${xmlEsc(bankLine)}</hp:t>`);
  s = one(s, MARK.acc, `<hp:t>계좌번호: ${xmlEsc(d.acc || "")}</hp:t>`);
  s = one(s, MARK.date, `<hp:t>${at.getFullYear()}. ${at.getMonth() + 1}. ${at.getDate()}.</hp:t>`);
  s = one(s, MARK.school2, "<hp:t>소속 :   오송고등학교  </hp:t>");
  d = { ...d, name: cleanName(d.name) };
  const png = withSign && d.sign ? dataUrlBytes(d.sign) : null, sz = png ? pngSize(png) : null;
  if (png && sz && sz.w > 0 && sz.h > 0) {
    s = one(s, MARK.sign, `<hp:t><hp:fwSpace/>성명 :   ${xmlEsc(d.name || "")}  </hp:t></hp:run><hp:run charPrIDRef="19">${signPic(sz.w, sz.h)}<hp:t/></hp:run><hp:run charPrIDRef="19"><hp:t> (서명)</hp:t>`);
    files["BinData/sign1.png"] = png;
    hpf = one(hpf, '<opf:item id="section0"', '<opf:item id="sign1" href="BinData/sign1.png" media-type="image/png" isEmbeded="1"/><opf:item id="section0"');
  } else {
    s = one(s, MARK.sign, `<hp:t><hp:fwSpace/>성명 :   ${xmlEsc(d.name || "")}           (서명)</hp:t>`);
  }
  s = s.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, "");   // 줄 배치는 한글이 다시 잡음
  const all = { ...t, ...files, "Contents/section0.xml": s, "Contents/content.hpf": hpf, "Preview/PrvText.txt": `개인정보 제공 및 이용 동의서 - ${d.name || ""}` };
  const order = ["mimetype", ...Object.keys(all).filter((f) => f !== "mimetype")];
  return zipStore(order.map((name) => ({ name, data: all[name] })));
}
