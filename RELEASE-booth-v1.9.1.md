# 면접 부스 v1.9.1 — MMI 기본 답변 시간 8분 (2026-11-29)

기준: GitHub main `d0e4d68` (부스 v1.9). 요청 `handoff/booth-release/webapp-request-mmi-passage.md` 맨 아래 덧붙임 (사용자 결정: MMI 는 모두 숙독 2분 · 답변 8분).
바뀐 파일은 **booth.html 하나, 한 줄** (`CONFIG.mmiAnswer` 180 → 480). 규칙·Apps Script·SETUP 은 그대로.

## 무엇이 바뀌나
- MMI 문항에 답변 시간이 **비어 있을 때** 쓰는 값이 3분 → 8분 (숙독은 그대로 2분)
- 지금 질문은행 MMI 20개는 모두 시간(2분·8분)이 들어 있어서 **당장 달라지는 것은 없음**. 나중에 시간 없이 들어온 MMI 문항을 위한 것
- 급하지 않음 — 다음에 booth.html 을 올릴 일이 있을 때 같이 올려도 됨

## 수정한 기존 파일
- `booth.html`

## 새로 만든 파일
- 없음 (이 설명서만)

## 배포 순서
1. GitHub 에 `booth.html` 올리기 — 규칙 게시 없음 (설명서 파일은 올리지 않아도 됨)
2. 부스 PC Ctrl+Shift+R

## 직접 확인할 것
- 없음 (v1.9 의 확인 3가지는 그대로)

## 되돌리는 방법
- main `d0e4d68` 의 booth.html 을 다시 올리면 됨

## 시험 (handoff/testenv)
- mmitest 40 · voicetest 135 · passagetest 41 통과 (기대값을 8분으로: mmitest B1·B3·B4·D3, voicetest T20). 나머지 묶음은 이 값과 무관해 다시 돌리지 않음

## 웹앱 작업에 넘길 요청
- 없음
