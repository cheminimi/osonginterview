// 원고료 — 교육청 '[붙임 5] 경비 지급 기초 조사서' 엑셀 양식(fee-xlsx/, xlsx 를 푼 것 · 예시 줄만 있고 개인정보 없음)에 한 줄씩 채워 xlsx 로 만든다.
// 3~5행 예시 줄, 오른쪽의 금융기관·구분 목록(N·P 열), 드롭다운(B·G 열 데이터 유효성), 메모, 열 너비, 인쇄 설정은 그대로 둔다.
// 6행부터 채우고, 30명(35행)을 넘으면 35행과 같은 모양으로 줄을 이어 가며 드롭다운 범위도 늘린다. 압축하지 않는 zip 으로 묶는다.
// 저장소에는 밑줄로 시작하는 이름을 둘 수 없어(_rels 등 — GitHub Pages 가 내보내지 않음) 안전한 이름으로 두고, 묶을 때 원래 자리로 돌려놓는다.
import { zipStore, xmlEsc } from "./guidance-hwpx.js";
import { cleanName } from "./fee-hwpx.js";

// [저장소 안 이름, xlsx 안 자리, 2진 파일인지]
const PARTS = [
  ["content-types.xml", "[Content_Types].xml"], ["root-rels.xml", "_rels/.rels"], ["workbook.xml", "xl/workbook.xml"], ["workbook-rels.xml", "xl/_rels/workbook.xml.rels"],
  ["sheet1.xml", "xl/worksheets/sheet1.xml"], ["sheet1-rels.xml", "xl/worksheets/_rels/sheet1.xml.rels"], ["theme1.xml", "xl/theme/theme1.xml"], ["styles.xml", "xl/styles.xml"],
  ["sharedStrings.xml", "xl/sharedStrings.xml"], ["vmlDrawing1.vml.xml", "xl/drawings/vmlDrawing1.vml"], ["printerSettings1.bin", "xl/printerSettings/printerSettings1.bin", true],
  ["comments1.xml", "xl/comments1.xml"], ["core.xml", "docProps/core.xml"], ["app.xml", "docProps/app.xml"]
];
const FIRST = 6, LAST = 35;   // 양식의 채울 줄 (30명)
let tpl = null;
export async function loadFeeXlsx(loader = async (p, bin) => { const r = await fetch("fee-xlsx/" + p, { cache: "no-cache" }); if (!r.ok) throw new Error("엑셀 양식을 못 읽었어요: " + p); return bin ? new Uint8Array(await r.arrayBuffer()) : r.text(); }) {
  if (tpl) return tpl;
  const out = {};
  for (const [src, , bin] of PARTS) out[src] = await loader(src, !!bin);
  const sh = out["sheet1.xml"];
  if (!sh.includes(`<row r="${FIRST}" `) || !sh.includes(`<row r="${LAST}" `) || !sh.includes('sqref="B3:B35"') || !sh.includes('sqref="G3:G35"')) throw new Error("엑셀 양식의 모양이 달라졌어요 (채울 줄·드롭다운을 찾지 못함)");
  tpl = out;
  return tpl;
}
// 글자 칸: 문자열로 바로 넣는다 (수식으로 읽히지 않음 · 계좌번호 앞자리 0 유지). 모양(s)은 양식 그대로
const str = (ref, s, v) => `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(v)}</t></is></c>`;
const num = (ref, s, v) => `<c r="${ref}" s="${s}"><v>${Number(v) || 0}</v></c>`;
// 양식 6~35행의 칸 모양: A 11 · B 11 · C~G 9 · H 10 · I 10 · J 9
function rowCells(r, i, x) {
  return num("A" + r, 11, i) + str("B" + r, 11, "면접") + str("C" + r, 9, "오송고") + str("D" + r, 9, cleanName(x.name)) + str("E" + r, 9, cleanName(x.holder)) + num("F" + r, 9, x.reviews)
    + str("G" + r, 9, x.bank) + str("H" + r, 10, x.acc) + str("I" + r, 10, x.own === "school" ? "스쿨뱅킹" : "본인") + str("J" + r, 9, x.tel);
}
/**
 * rows: [{ name, holder, reviews(후기 건수), bank(양식 목록 글자 그대로), acc(숫자만), own("me"|"school"), tel("010-0000-0000") }] — 학번 순으로 넘길 것
 * → xlsx (Uint8Array)
 */
export function buildFeeXlsx(t, rows) {
  let sh = t["sheet1.xml"];
  rows.forEach((x, k) => {
    const r = FIRST + k, cells = rowCells(r, k + 1, x);
    const re = new RegExp(`<row r="${r}"([^>]*)>([\\s\\S]*?)</row>`);
    const m = sh.match(re);
    if (m) {
      // 그 줄에 원래 있던 A~J 칸은 새 것으로 바꾸고, 오른쪽 목록(N 열 등)의 칸은 그대로 둔다
      const rest = (m[2].match(/<c r="[A-Z]+\d+"[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) || []).filter((c) => !/^<c r="[A-J]\d+"/.test(c)).join("");
      sh = sh.replace(re, `<row r="${r}"${m[1]}>${cells}${rest}</row>`);
    } else {
      sh = sh.replace("</sheetData>", `<row r="${r}" spans="1:14">${cells}</row></sheetData>`);
    }
  });
  const last = Math.max(LAST, FIRST + rows.length - 1);
  if (last > LAST) {
    sh = sh.replace('sqref="B3:B35"', `sqref="B3:B${last}"`).replace('sqref="G3:G35"', `sqref="G3:G${last}"`);
    sh = sh.replace(/<dimension ref="A1:([A-Z]+)(\d+)"\/>/, (m, c, n) => `<dimension ref="A1:${c}${Math.max(Number(n), last)}"/>`);
  }
  const files = PARTS.map(([src, dst]) => ({ name: dst, data: src === "sheet1.xml" ? sh : t[src] }));
  return zipStore(files);
}
