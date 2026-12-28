# AI 도우미 1단계 설계 (미리보기 → 적용)

관리자가 문장으로 요청하면 변경 전/후를 먼저 보여주고, [적용]을 누를 때만 저장한다.

## 구성

| 위치 | 역할 |
|---|---|
| `functions-assistant/index.js` | 함수 2개의 진입점, 로그인·권한 검사 |
| `functions-assistant/lib/parse.js` | 금지 요청 차단, 규칙 기반 문장 해석 (DB 접근 없음) |
| `functions-assistant/lib/actions.js` | 미리보기, 적용, 되돌리기 |
| `functions-assistant/lib/gemini.js` | 규칙으로 못 푼 문장만 Gemini 로 분류 |
| `scheduler/admin/js/ai-assistant-widget.js`, `css/ai-assistant-widget.css` | 화면 오른쪽 아래 `?` 버튼과 패널. `admin-common.js` 가 1회 로드 |
| `scheduler/admin/js/ai-faq.js`, `data/help-faq.json` | 사용법 질문 판별과 안내 25개. 서버에는 `npm run sync` 로 사본을 둔다 |

별도 코드베이스(`assistant`)로 둔 이유: `functions/` 는 `ANTHROPIC_API_KEY` Secret 에 묶여 있고 아직 배포되지 않았다(2026-12-28 확인, 404). `functions-speaker/` 를 분리한 것과 같은 방식이다.

## 흐름

1. `adminAssistantPlan({ text, contextConfId, pick })`: DB 를 읽기만 한다. 결과 `kind` 는 `preview` · `guide` · `clarify` · `blocked` · `noop`.
2. `preview` 에는 액션명, 대상 id, 지문(hash)이 들어 있다. 지문은 액션, 대상, 변경 전 상태, 변경 후 값으로 만든다.
3. `adminAssistantApply({ action, args, hash, text })`: 권한과 액션을 다시 검사하고 현재 DB 로 변경안을 새로 만든다. 지문이 다르면(그사이 누가 수정함) 저장하지 않는다.
4. `adminAssistantApply({ undoOpId })`: 적용 직후 상태 그대로일 때만 이전 값으로 되돌린다.

## 허용 액션과 스키마

| 액션 | 쓰는 경로 | 기준 코드 |
|---|---|---|
| `copy_booth_grades` | `adminConferences/<대상>/boothBenefits` = `{ columns, grades, cells }` | `booth-benefits.js` `doCopyBooth` |
| `update_partner_status` (등급) | `adminConferences/<행사>/confPartners/<업체>/grade` | `partners.js` `setPartnerGrade` |
| `update_partner_status` (참가) | `confPartners/<업체>` = `{ order, grade }`, `prePartners/<업체>` 제거 | `partners.js` `toggleParticipation` |
| `update_partner_status` (불참) | `confPartners/<업체>` 제거 | `partners.js` `toggleParticipation` |
| `guide_howto`, `list_clarification` | 쓰기 없음 | |

- 등급은 그 행사의 등급표에 있는 이름만 허용한다.
- 불참 처리는 그 행사의 등급·부스 수·유료강의 정보도 함께 빼므로 카드에 경고하고, 되돌리기로 전부 복구한다.
- 행사·업체가 여러 개이거나 없으면 되묻는다. 문장에 모르는 말이 남아 있으면 현재 화면의 행사로 넘겨짚지 않는다.

## 보안

- 두 함수 모두 `/users/<uid>/role` 이 `admin` 또는 `editor` 여야 한다(`database.rules.json` 과 같은 기준).
- 삭제·초기화·권한 변경·메일 발송 문구는 Gemini 호출 전에 막는다. 실행 코드에도 해당 기능이 없다.
- Gemini 는 이름만 뽑는다. 결과는 등록 목록과 다시 대조하며, 키가 없거나 오류면 규칙 해석만 쓴다.
- Gemini 로 보내는 것은 요청 문장, 행사명, 등급명이다. 참여사 목록·연락처·사용자 정보는 보내지 않는다. 단, 사용자가 문장에 적은 내용은 그대로 전달된다.
- `GEMINI_API_KEY` 는 Secret Manager 에만 둔다. 모델은 환경변수 `GEMINI_MODEL` 로 바꿀 수 있다(기본 `gemini-flash-lite-latest`, 실패하면 `gemini-flash-latest` 로 한 번 더).

## 기록과 복구

- 변경, 백업, 변경이력은 한 번의 다중 경로 쓰기로 저장되어 일부만 남지 않는다.
- 변경이력 `adminActivityLog`: 기존 필드 + `source: 'ai-assistant'`, `assistant: { opId, request, action, beforeJson, afterJson }`. `activity.html` 에서 "[AI 도우미]"로 검색한다.
- 백업 `adminAssistantOps/<opId>`: 이전·이후 값과 상태(`applied` / `undone`). 규칙에 없는 경로라 브라우저에서는 읽거나 쓸 수 없다.
- 화면의 [되돌리기]는 패널을 새로고침하면 사라진다. 그 뒤에는 변경이력의 `beforeJson` 으로 복구한다.
- 한계: 지문 확인과 저장 사이의 아주 짧은 순간에 다른 사람이 같은 곳을 고치면 나중 저장이 남는다(기존 화면과 같음).

## 배포

```bash
firebase functions:secrets:set GEMINI_API_KEY --project conference-scheduler-a5656
cd functions-assistant && npm ci && npm test && cd ..
firebase deploy --only functions:assistant --project conference-scheduler-a5656
```

함수를 먼저 배포하고 화면(main 반영 → GitHub Pages)을 나중에 올린다. 함수가 없어도 사용법 안내는 동작한다.

## 2단계 후보

부스 수 변경, 여러 업체 한 번에 변경, 신청전 지정, 변경이력 화면의 되돌리기 버튼, 강의 등록 초안.
