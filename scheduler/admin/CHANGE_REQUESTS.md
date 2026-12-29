# 수정 요청함 — 데이터 구조와 연동 방법

DB 는 Firestore 가 아니라 **Realtime Database** 다 (프로젝트 `conference-scheduler-a5656`).

## `/changeRequests/<id>`
| 필드 | 내용 |
|---|---|
| `title`, `body` | 제목, 본문 |
| `status` | `draft` · `pending_approval` · `approved` · `in_progress` · `done` · `rejected` |
| `createdAt/By/ByName`, `updatedAt/By`, `submittedAt/By` | 시각은 ms 숫자, By 는 uid |
| `images` | `[{ path, name }]` — Storage 경로 `changeRequests/<uid>/<요청 id>/<이미지 id>.jpg` |
| `taggedUsers` | `[{ uid, name, by, at }]` — `at` 은 태그 알림 기준 시각 |
| `approvedAt/By/ByName` | 승인 기록 |
| `rejectedAt/By`, `rejectReason` | 보류 기록 |
| `doneAt`, `doneBy`, `implementation` | `{ summary(필수), screens, version, commit }` |
| `readBy/<uid>` | 마지막 확인 시각. 알림 시각이 이보다 크면 미확인 |
| `timeline/<key>` | `{ ts, uid, name, type: create·edit·status, from, to, note, prevBody }` |

`/staffDirectory/<uid>` = `{ name, role, photoURL }`: 태그용 명단. 관리자가 접속할 때 `/users` 의 관리자·편집자로 자동 갱신된다.

## 자동 처리 순서
1. `/changeRequests` 를 읽어 `status === 'approved'` 인 건을 고른다 (`status` 인덱스가 없으므로 전체를 읽어 거른다).
2. 작업을 시작하면 `status: 'in_progress'`, `updatedAt` 과 timeline 1건을 한 번의 update 로 쓴다.
3. 끝나면 아래를 한 번의 update(PATCH) 로 쓴다. `doneAt` 이 있어야 요청자·태그된 이사에게 배지가 뜬다.

```json
{
  "status": "done", "updatedAt": {".sv": "timestamp"}, "updatedBy": "ai",
  "doneAt": {".sv": "timestamp"}, "doneBy": "ai",
  "implementation": { "summary": "어떤 화면이 어떻게 바뀌었는지", "screens": "timetable.html", "version": "2026.12.30-1", "commit": "abc1234" },
  "timeline/<새 키>": { "ts": {".sv": "timestamp"}, "uid": "ai", "name": "AI", "type": "status", "from": "in_progress", "to": "done", "note": "summary 와 같은 내용" }
}
```

서버 권한(프로젝트 소유자 토큰)으로 쓰면 보안 규칙 검사를 거치지 않으므로 위 형식을 그대로 지킨다.

## 권한
- 읽기: 관리자·편집자. 작성자는 본인 요청의 작성·수정·승인 요청까지, 승인 이후 단계와 보류는 관리자만.
- 이미지: 로그인 필수, 본인 폴더에만 업로드. Storage 규칙은 DB 의 role 을 볼 수 없어, 승인대기 계정도 정확한 경로를 알면 열 수 있다. 경로는 관리자·편집자만 읽는 위 데이터에만 있다.
- Storage 규칙(`storage.rules`)은 GitHub Actions 배포 대상이 아니다. 바꾸면 `firebase deploy --only storage` 로 직접 배포한다.
