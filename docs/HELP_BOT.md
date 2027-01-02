# 사용법 도움말 봇 (`? 사용법`)

승인된 계정(관리자·편집자)이 관리자 화면에서 사용법을 물으면, 내장 매뉴얼만 근거로 답한다.
데이터를 바꾸는 기존 AI 도우미(`functions-assistant/`, `?` 버튼)와는 코드·배포가 분리되어 있다.

| 파일 | 내용 |
|---|---|
| `functions-help/manual.js` | 매뉴얼. 유일한 답변 근거 |
| `functions-help/config.js` | 모델·temperature·길이·호출 제한 상수 |
| `functions-help/lib/help.js` | 입력 확인, 모델 호출, 키워드 검색, 거절 처리 |
| `functions-help/lib/limit.js` | 호출 횟수 제한 |
| `scheduler/admin/js/help-bot-widget.js`, `css/help-bot-widget.css` | 버튼과 채팅 드로어 |

## 동작
`helpChat`(callable, asia-northeast3): 로그인 확인(401) → 역할 확인(403) → 입력 확인(400) → 횟수 제한(429) → 답변.

- 보내는 것: 매뉴얼, 질문, 최근 대화. DB 에서는 호출자의 역할과 사용 횟수만 읽는다. 질문에 든 이메일·전화번호는 가린 뒤 보낸다. 사람 이름은 자동으로 가리지 못한다.
- 모델이 근거 항목을 대지 못하거나 답에 연락처 꼴의 글자가 있으면 서버가 거절 문구로 바꾼다.
- 키가 없거나 모델 호출이 실패하면 매뉴얼 키워드 검색으로 답한다.
- AI 답변은 전체 합산 월 120회(`MONTHLY_AI_LIMIT`)까지다. 월 300원 예산에 맞춘 추정치이며, 넘으면 다음 달까지 키워드 검색으로 답한다. 실제 토큰 수는 함수 로그의 `tokens` 로 확인해 조정한다.
- 사용 횟수는 Realtime Database `/helpBotUsage`(`users/<uid>` = `{ start, n }`, `daily` = `{ day, n }`, `monthlyAi` = `{ month, n }`). 규칙에 없는 경로라 브라우저에서는 읽거나 쓸 수 없다. 질문·답변은 저장하지도 로그에 남기지도 않는다.

## 매뉴얼 고치기
화면의 버튼 이름이 바뀌면 `manual.js` 를 고친다. 테스트가 `[버튼]` 이름이 화면 코드에 있는지 검사한다.

## 배포
키는 기존 Secret `GEMINI_API_KEY` 를 함께 쓴다. 없으면 `firebase functions:secrets:set GEMINI_API_KEY --project conference-scheduler-a5656` 또는 Google Cloud 콘솔 Secret Manager 에서 같은 이름으로 등록한 뒤 다시 배포한다.

```bash
cd functions-help && npm ci && npm test && cd ..
firebase deploy --only functions:help --project conference-scheduler-a5656
```

GitHub Actions 는 이 함수를 배포하지 않는다. 화면은 main 에 올리면 GitHub Pages 로 나간다.
되돌리기: 커밋을 revert 해서 push 하고 `firebase functions:delete helpChat --region asia-northeast3`. 필요하면 `/helpBotUsage` 를 지운다.
