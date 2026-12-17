// 지도 일지 — 양식 '2027 대입 모의면접 결과 보고서'(guidance-form/, 한글 hwpx 를 푼 것)에 칸을 채워 hwpx 로 만든다.
// 한 장 = 1시간: 1차(60분)는 왼쪽 칸에 한 명, 이어지는 30분 두 개는 왼쪽·오른쪽 칸에 한 명씩 (guidance-check.js pagesOf)
// 브라우저·Node 둘 다에서 돈다 (fetch 만 바꿔 끼우면 됨). 압축하지 않는 zip(저장 방식)으로 묶는다 — 한글이 그대로 연다.

const FILES = ["mimetype", "version.xml", "settings.xml", "META-INF/container.xml", "META-INF/container.rdf", "META-INF/manifest.xml",
  "Contents/content.hpf", "Contents/header.xml", "Contents/section0.xml"];
// (2026-12-17) 제시문·MMI·논술 양식은 본문만 다르고 글자·문단 모양(header.xml)은 같은 파일이라 본문 한 개만 따로 둔다
const PM_SECTION = "Contents/section0-pm.xml";
let tpl = null, tplPm = null;
/** 양식 파일 읽기 (한 번만). loader(path) → 글자 */
export async function loadTemplate(loader = (p) => fetch("guidance-form/" + p, { cache: "no-cache" }).then((r) => { if (!r.ok) throw new Error("양식 파일을 못 읽었어요: " + p); return r.text(); })) {
  if (tpl) return tpl;
  const out = {};
  for (const f of FILES) out[f] = await loader(f);
  tpl = out;
  return tpl;
}
/** 제시문·MMI·논술 지도 결과 보고서 양식 */
export async function loadPmTemplate(loader) {
  if (tplPm) return tplPm;
  const base = await loadTemplate(loader);
  const sec = await (loader ? loader(PM_SECTION) : fetch("guidance-form/" + PM_SECTION, { cache: "no-cache" }).then((r) => { if (!r.ok) throw new Error("양식 파일을 못 읽었어요: " + PM_SECTION); return r.text(); }));
  tplPm = { ...base, "Contents/section0.xml": sec };
  return tplPm;
}

export const xmlEsc = (s) => String(s ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// ---------- 본문 문단을 맨 위 단계로 나누기 ----------
function topParagraphs(body) {
  const re = /<(\/?)hp:p\b[^>]*?(\/?)>/g;
  const tops = []; let depth = 0, start = 0, m;
  while ((m = re.exec(body))) {
    if (!m[1] && !m[2]) { if (!depth) start = m.index; depth++; }
    else if (m[1]) { depth--; if (!depth) tops.push(body.slice(start, re.lastIndex)); }
  }
  return tops;
}

// ---------- 칸(<hp:tc>) 하나에 글 넣기: 여러 줄이면 문단 여러 개 ----------
function setCell(tc, lines, st = null) {   // st: { cp, pp } 를 주면 그 글자·문단 모양으로
  const a = tc.indexOf(">", tc.indexOf("<hp:subList")) + 1, b = tc.lastIndexOf("</hp:subList>");
  const inner = tc.slice(a, b);
  let pOpen = inner.match(/<hp:p [^>]*>/)[0].replace(/pageBreak="1"/, 'pageBreak="0"');
  if (st) pOpen = pOpen.replace(/paraPrIDRef="\d+"/, `paraPrIDRef="${st.pp}"`);
  const firstP = inner.slice(0, inner.indexOf("</hp:p>"));
  const ctrls = firstP.match(/<hp:run charPrIDRef="\d+"><hp:ctrl>[\s\S]*?<\/hp:ctrl><\/hp:run>/g) || [];
  const textRuns = [...firstP.matchAll(/<hp:run charPrIDRef="(\d+)"(\/>|>(?!<hp:ctrl>))/g)];
  const cp = st ? st.cp : (textRuns[textRuns.length - 1] || firstP.match(/<hp:run charPrIDRef="(\d+)"/))[1];
  const run = (t) => t ? `<hp:run charPrIDRef="${cp}"><hp:t>${xmlEsc(t)}</hp:t></hp:run>` : `<hp:run charPrIDRef="${cp}"/>`;
  const list = lines.length ? lines : [""];
  const ps = list.map((t, i) => pOpen + (i ? "" : ctrls.join("")) + run(t) + "</hp:p>").join("");
  return tc.slice(0, a) + ps + tc.slice(b);
}

// 양식 칸 순서 (section0.xml 표의 <hp:tc> 차례)
const C = { date: 2, teacher: 4, time: 6, noL: 14, noR: 16, nameL: 18, nameR: 20, univL: 22, univR: 24, typeL: 26, typeR: 28, bodyL: 30, bodyR: 31 };
// 제시문·MMI·논술 양식: 학생 칸이 하나(넓음), '구분' 칸
const CP = { date: 2, teacher: 4, time: 6, no: 14, name: 16, univ: 18, kind: 20, body: 22 };
const WEEK = "일월화수목금토";
function dateText(s) {
  const [y, m, d] = s.split("-").map(Number);
  return `${y}. ${m}. ${d}. (${WEEK[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]})`;
}
/** 글을 저장하는 칸 이름: 3차는 위원마다 따로 ('3차' = 1위원, '3차-2' = 2위원) */
export const noteKey = (r) => (r.round === "3차" && r.role === "2위원" ? "3차-2" : r.round);
export const ROUND_HEAD = { "1차": "1차 학생부 분석 지도 (60분)", "2차": "2차 모의면접 (30분)", "3차": "3차 실전 모의면접 (30분)" };

/**
 * teacher: 선생님 이름, pages: [{date,start,end,items:[row]}]
 * info(studentNo) → { univ:'대학 학과, …', type:'학생부 기반 …' }
 * note(studentNo, noteKey) → '면접 내용 및 피드백' 글 (줄바꿈 가능)
 * → { files:{경로:글자}, pages:n }
 */
// ---------- 지도교사 서명 그림 (2026-12-02) ----------
// '이름  [서명] (인)' — 글자처럼 줄 안에 놓는다. 칸(너비 15501 · 높이 4096)을 넘지 않게 가로 5400 · 세로 2400 안에 맞춘다. 단위 1/7200 인치 (화면 1px = 75)
const SIGN_W = 5400, SIGN_H = 1800;   // 세로 1800: 지도교사 칸(4096)이 늘지 않는 높이
function pngSizeOf(u8) { if (!u8 || u8.length < 24 || u8[1] !== 0x50 || u8[2] !== 0x4e) return null; const dv = new DataView(u8.buffer, u8.byteOffset); return { w: dv.getUint32(16), h: dv.getUint32(20) }; }
function dataUrlToBytes(url) { const b = atob(String(url).split(",")[1] || ""); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
function signPicXml(w, h, k) {
  const sc = Math.min(SIGN_W / w, SIGN_H / h), W = Math.max(300, Math.round(w * sc)), H = Math.max(300, Math.round(h * sc)), ow = w * 75, oh = h * 75;
  return `<hp:pic id="${1930000000 + k}" zOrder="${10 + k}" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="${730000000 + k}" reverse="0"><hp:offset x="0" y="0"/><hp:orgSz width="${ow}" height="${oh}"/><hp:curSz width="${W}" height="${H}"/><hp:flip horizontal="0" vertical="0"/><hp:rotationInfo angle="0" centerX="${Math.round(W / 2)}" centerY="${Math.round(H / 2)}" rotateimage="0"/><hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:scaMatrix e1="${(W / ow).toFixed(6)}" e2="0" e3="0" e4="0" e5="${(H / oh).toFixed(6)}" e6="0"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo><hc:img binaryItemIDRef="sign1" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/><hp:imgRect><hc:pt0 x="0" y="0"/><hc:pt1 x="${ow}" y="0"/><hc:pt2 x="${ow}" y="${oh}"/><hc:pt3 x="0" y="${oh}"/></hp:imgRect><hp:imgClip left="0" right="${ow}" top="0" bottom="${oh}"/><hp:inMargin left="0" right="0" top="0" bottom="0"/><hp:imgDim dimwidth="${ow}" dimheight="${oh}"/><hp:effects/><hp:sz width="${W}" widthRelTo="ABSOLUTE" height="${H}" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="1" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`;
}

// ---------- 한 장이 한 쪽에 들어오게 (2026-12-02) ----------
// 양식은 쪽에 꽉 차 있다(남는 높이 약 700). 위쪽 칸(성명·지원정보·면접유형)은 글이 두 줄 이상이면 줄 수만큼 늘어나므로,
// 그만큼 맨 아래 '면접 내용 및 피드백' 칸(높이 52030)을 줄여 표 전체 높이를 지킨다. 글자 12pt · 줄 간격 180% → 한 줄 2160.
const BODY_H = 52030, TBL_H = 65100, LINE_H = 2160, SAFE_H = 2500, SIDE_W = 14300, BODY_MIN = 20000;
const charW = (ch) => (ch.codePointAt(0) > 0x2e7f ? 1200 : ch === " " ? 500 : 680);
/** 칸 너비 w 에 글 t 가 몇 줄인지 어림 (낱말 단위로 넘김 — 양식의 줄 나눔 설정과 같게) */
export function linesOf(t, w = SIDE_W, k = 1) {   // k: 글자 크기 비율 (12pt = 1)
  let lines = 0;
  for (const para of String(t || "").split("\n")) {
    let x = 0; lines++;
    for (const word of para.split(" ")) {
      let ww = [...word].reduce((n, ch) => n + charW(ch) * k, 0);
      if (x && x + 500 * k + ww > w) { lines++; x = 0; }
      while (ww > w) { lines++; ww -= w; }   // 칸보다 긴 낱말은 잘려 넘어감
      x += (x ? 500 * k : 0) + ww;
    }
  }
  return Math.max(1, lines);
}

// '면접 내용 및 피드백' 글이 길면 글자 크기·줄 간격을 차례로 줄인다 (양식 12pt·180% → 가장 작게 8pt·130%)
export const FIT_STEPS = [[1200, 180], [1100, 160], [1000, 160], [1000, 140], [900, 140], [900, 130], [800, 130]];
const BODY_W = 19800, BODY_K = 0.95;   // 칸 글 너비 20332 · 양식 글자 장평 90% — 조금 넉넉히 잡음
/** 글(문단 배열)이 높이 h 안에 들어오는 첫 단계 번호. 끝까지 안 들어오면 마지막 단계 */
export function fitStep(paras, h, bw = BODY_W) {
  for (const [i, [sz, pct]] of FIT_STEPS.entries()) {
    const n = paras.reduce((m, t) => m + linesOf(t, bw, sz / 1200 * BODY_K), 0);
    if ((n + 1) * sz * pct / 100 + 300 <= h) return i;
  }
  return FIT_STEPS.length - 1;
}
/** 본문 칸의 글자·문단 모양(cp0·pp0)을 본떠 작은 모양들을 header.xml 에 더한다 → { header, cp: {크기: 번호}, pp: {줄 간격: 번호} } */
export function fitStyles(header, cp0, pp0) {
  const grab = (tag, id) => { const m = header.match(new RegExp(`<hh:${tag} id="${id}"[\\s\\S]*?</hh:${tag}>`)); if (!m) throw new Error("양식 모양이 예상과 달라요 (글자·문단 모양)"); return m[0]; };
  const cnt = (list) => Number(header.match(new RegExp(`<hh:${list} itemCnt="(\\d+)"`))[1]);
  const c0 = grab("charPr", cp0), p0 = grab("paraPr", pp0), cp = { 1200: cp0 }, pp = { 180: pp0 };
  let nc = cnt("charProperties"), np = cnt("paraProperties"), cs = "", ps = "";
  for (const sz of [...new Set(FIT_STEPS.map((x) => x[0]))]) if (!cp[sz]) { cp[sz] = String(nc); cs += c0.replace(/id="\d+" height="\d+"/, `id="${nc++}" height="${sz}"`); }
  for (const pct of [...new Set(FIT_STEPS.map((x) => x[1]))]) if (!pp[pct]) { pp[pct] = String(np); ps += p0.replace(/id="\d+"/, `id="${np++}"`).replace(/(<hh:lineSpacing type="PERCENT" value=")\d+"/g, `$1${pct}"`); }
  const h = header.replace(/<hh:charProperties itemCnt="\d+"/, `<hh:charProperties itemCnt="${nc}"`).replace("</hh:charProperties>", cs + "</hh:charProperties>")
    .replace(/<hh:paraProperties itemCnt="\d+"/, `<hh:paraProperties itemCnt="${np}"`).replace("</hh:paraProperties>", ps + "</hh:paraProperties>");
  return { header: h, cp, pp };
}

/** signSize: { w, h } 를 주면 지도교사 칸에 서명 그림(BinData sign1)을 넣는다 */
export function fillSection(t, teacher, pages, info, note, signSize = null) {
  const side = (r) => r ? {
    no: r.studentNo, name: r.studentName || "", univ: info(r.studentNo).univ || "", type: info(r.studentNo).type || "",
    body: [`[${ROUND_HEAD[r.round]}${r.role ? " · " + r.role : ""}]`, ...String(note(r.studentNo, noteKey(r)) || "").split(/\n+/).map((x) => x.trim()).filter(Boolean)]
  } : { no: "", name: "", univ: "", type: "", body: [] };
  return fillPages(t, teacher, pages, (pg) => {
    const L = side(pg.items[0]), R = side(pg.items[1]);
    return {
      val: {
        [C.date]: [dateText(pg.date)], [C.teacher]: [`${teacher}  (인)`], [C.time]: [`${pg.start} ~ ${pg.end}`],
        [C.noL]: [L.no], [C.noR]: [R.no], [C.nameL]: [L.name], [C.nameR]: [R.name], [C.univL]: [L.univ], [C.univR]: [R.univ],
        [C.typeL]: [L.type], [C.typeR]: [R.type], [C.bodyL]: L.body, [C.bodyR]: R.body
      },
      tops: [[L.name, R.name], [L.univ, R.univ], [L.type, R.type]], bodies: [C.bodyL, C.bodyR]
    };
  }, { body: C.bodyL, sideW: SIDE_W, bodyW: BODY_W }, signSize);
}
const PM_SIDE_W = 35000, PM_BODY_W = 40200;   // 넓은 칸(36126)·내용 칸(41461)의 글 너비
/** pages: [{ date, start, end, nos:[학번], names:[이름], univ, kind:'제시문'|'MMI'|'논술', head, text }] */
export function fillPmSection(t, teacher, pages, signSize = null) {
  return fillPages(t, teacher, pages, (pg) => {
    const no = pg.nos.join(", "), name = pg.names.join(", ");
    return {
      val: {
        [CP.date]: [dateText(pg.date)], [CP.teacher]: [`${teacher}  (인)`], [CP.time]: [`${pg.start} ~ ${pg.end}`],
        [CP.no]: [no], [CP.name]: [name], [CP.univ]: [pg.univ || ""], [CP.kind]: [["제시문", "MMI", "논술"].map((k) => (k === pg.kind ? "■ " : "□ ") + k).join("  ")],
        [CP.body]: [`[${pg.head}]`, ...String(pg.text || "").split(/\n+/).map((x) => x.trim()).filter(Boolean)]
      },
      tops: [[no], [name], [pg.univ || ""]], bodies: [CP.body]
    };
  }, { body: CP.body, sideW: PM_SIDE_W, bodyW: PM_BODY_W }, signSize);
}
// 두 양식이 같이 쓰는 쪽 채우기. make(쪽) → { val:{칸 번호:[문단]}, tops:[늘어날 수 있는 위쪽 줄마다 [글…]], bodies:[내용 칸 번호] }
function fillPages(t, teacher, pages, make, lay, signSize) {
  const sec = t["Contents/section0.xml"];
  const a = sec.indexOf(">", sec.indexOf("<hs:sec")) + 1, z = sec.lastIndexOf("</hs:sec>");
  const tops = topParagraphs(sec.slice(a, z));
  if (tops.length < 4 || !tops[3].includes("<hp:tbl")) throw new Error("양식 모양이 예상과 달라요");
  const [p0, p1, p2, p3] = tops;
  const cells = (tbl) => [...tbl.matchAll(/<hp:tc [^>]*>[\s\S]*?<\/hp:tc>/g)];
  const tblId = Number((p3.match(/<hp:tbl id="(\d+)"/) || [])[1] || 1000);
  const ST = bodyStyles(t, lay.body);
  const out = [];
  pages.forEach((pg, k) => {
    const { val, tops: grow, bodies } = make(pg);
    // 위쪽 칸이 늘어나는 만큼 아래 칸을 줄인다
    const extra = grow.reduce((n, l) => n + (Math.max(...l.map((x) => linesOf(x, lay.sideW))) - 1) * LINE_H, 0);
    const bodyH = Math.max(BODY_MIN, BODY_H - SAFE_H - extra);
    const [fsz, fpct] = FIT_STEPS[Math.max(...bodies.map((i) => fitStep(val[i], bodyH, lay.bodyW)))];   // 두 칸 가운데 더 긴 쪽에 맞춤
    const bodySt = fsz === 1200 && fpct === 180 ? null : { cp: ST.cp[fsz], pp: ST.pp[fpct] };
    let tbl = p3, shift = 0;
    for (const [i, m] of cells(p3).entries()) {
      if (!(i in val)) continue;
      const nw = setCell(m[0], val[i].filter((x) => x !== undefined), bodies.includes(i) ? bodySt : null);
      tbl = tbl.slice(0, m.index + shift) + nw + tbl.slice(m.index + shift + m[0].length);
      shift += nw.length - m[0].length;
    }
    tbl = tbl.replace(/<hp:tbl id="\d+"/, `<hp:tbl id="${tblId + k}"`);
    if (tbl.split(`height="${BODY_H}"`).length !== bodies.length + 2) throw new Error("양식 모양이 예상과 달라요 (면접 내용 칸 높이)");
    tbl = tbl.split(`height="${BODY_H}"`).join(`height="${bodyH}"`).replace(`height="${TBL_H}" heightRelTo`, `height="${TBL_H - (BODY_H - bodyH)}" heightRelTo`);
    if (signSize) {   // '이름  (인)' → '이름  ' + 서명 그림 + ' (인)'
      const mark = `<hp:t>${xmlEsc(`${teacher}  (인)`)}</hp:t></hp:run>`, at = tbl.indexOf(mark);
      const cp = at < 0 ? null : (tbl.slice(0, at).match(/<hp:run charPrIDRef="(\d+)">$/) || [])[1];
      if (cp) tbl = tbl.slice(0, at) + `<hp:t>${xmlEsc(teacher)}  </hp:t></hp:run><hp:run charPrIDRef="${cp}">${signPicXml(signSize.w, signSize.h, k)}<hp:t/></hp:run><hp:run charPrIDRef="${cp}"><hp:t> (인)</hp:t></hp:run>` + tbl.slice(at + mark.length);
    }
    if (k === 0) out.push(p0.replace(/<hp:t>[^<]*<\/hp:t>/, "<hp:t></hp:t>"), p1, p2, tbl);   // 첫 쪽: 쪽 설정 문단 그대로, '[양식]' 글만 지움
    else out.push(p1.replace(/pageBreak="0"/, 'pageBreak="1"'), p1, p2, tbl);
  });
  // 줄 자리 정보는 지운다 → 한글이 열 때 다시 계산
  const body = out.join("").replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, "");
  return sec.slice(0, a) + body + sec.slice(z);
}

/** 본문 칸의 글자·문단 모양 번호를 읽어 작은 모양들을 더한 header */
function bodyStyles(t, body = C.bodyL) {
  const tc = [...t["Contents/section0.xml"].matchAll(/<hp:tc [^>]*>[\s\S]*?<\/hp:tc>/g)][body];
  const pp0 = tc && (tc[0].match(/<hp:p [^>]*paraPrIDRef="(\d+)"/) || [])[1], cp0 = tc && (tc[0].match(/<hp:run charPrIDRef="(\d+)"/) || [])[1];
  if (!pp0 || !cp0) throw new Error("양식 모양이 예상과 달라요 (면접 내용 칸)");
  return fitStyles(t["Contents/header.xml"], cp0, pp0);
}

/** sign: 선생님 서명 그림(data:image/png…) — 있으면 모든 장의 지도교사 칸에 넣는다 */
export function buildHwpx(t, teacher, pages, info, note, sign = "") {
  return pack(t, (sz) => fillSection(t, teacher, pages, info, note, sz), C.bodyL, sign, `2027 대입 모의면접 결과 보고서 - ${teacher} (${pages.length}쪽)`);
}
/** 제시문·MMI·논술 지도 결과 보고서 (t = loadPmTemplate) */
export function buildPmHwpx(t, teacher, pages, sign = "") {
  return pack(t, (sz) => fillPmSection(t, teacher, pages, sz), CP.body, sign, `2027 대입 제시문·MMI·논술 지도 결과 보고서 - ${teacher} (${pages.length}쪽)`);
}
function pack(t, fill, body, sign, prv) {
  const png = sign ? dataUrlToBytes(sign) : null, sz = png ? pngSizeOf(png) : null, has = !!(sz && sz.w > 0 && sz.h > 0);
  const files = { ...t, "Contents/section0.xml": fill(has ? sz : null), "Contents/header.xml": bodyStyles(t, body).header };
  if (has) {
    const hpf = files["Contents/content.hpf"], at = '<opf:item id="section0"';
    if (hpf.split(at).length !== 2) throw new Error("양식 모양이 예상과 달라요 (파일 목록)");
    files["Contents/content.hpf"] = hpf.replace(at, '<opf:item id="sign1" href="BinData/sign1.png" media-type="image/png" isEmbeded="1"/>' + at);
    files["BinData/sign1.png"] = png;
  }
  files["Preview/PrvText.txt"] = prv;
  const order = ["mimetype", ...Object.keys(files).filter((f) => f !== "mimetype")];
  return zipStore(order.map((name) => ({ name, data: files[name] })));
}

// ---------- 압축 없는 zip ----------
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(u8) { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
/** files: [{name, data: 글자|Uint8Array}] → Uint8Array (첫 파일이 맨 앞에, 압축 없이) */
export function zipStore(files, when = new Date()) {
  const enc = new TextEncoder();
  const dosT = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
  const dosD = ((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  const parts = [], central = [];
  let off = 0;
  for (const f of files) {
    const name = enc.encode(f.name), data = typeof f.data === "string" ? enc.encode(f.data) : f.data;
    const crc = crc32(data), utf = /[^\x20-\x7e]/.test(f.name) ? 0x0800 : 0;
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, utf, true); lh.setUint16(8, 0, true);
    lh.setUint16(10, dosT, true); lh.setUint16(12, dosD, true); lh.setUint32(14, crc, true);
    lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
    parts.push(new Uint8Array(lh.buffer), name, data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, utf, true); ch.setUint16(10, 0, true);
    ch.setUint16(12, dosT, true); ch.setUint16(14, dosD, true); ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true);
    ch.setUint16(28, name.length, true); ch.setUint32(42, off, true);
    central.push(new Uint8Array(ch.buffer), name);
    off += 30 + name.length + data.length;
  }
  const cSize = central.reduce((n, x) => n + x.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cSize, true); end.setUint32(16, off, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const outp = new Uint8Array(all.reduce((n, x) => n + x.length, 0));
  let p = 0; for (const x of all) { outp.set(x, p); p += x.length; }
  return outp;
}
