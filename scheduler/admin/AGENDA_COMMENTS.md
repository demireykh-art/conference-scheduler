# 화면 댓글 — 데이터 구조와 동작

DB 는 Realtime Database 다. 원본 행사·강의·세션 데이터에는 아무것도 쓰지 않는다.

## `/agendaComments/<id>`
| 필드 | 내용 |
|---|---|
| `quote`, `nth` | 드래그한 원문(칸 전체 댓글이면 빈 문자열), 같은 문구 중 몇 번째인지 |
| `route`, `conferenceId`, `day`, `roomId`, `sessionId`, `lectureId` | 화면 파일명과 대상 ID. 시간표의 `lectureId` 는 배치본 ID, 강의 관리·구성표는 강의 풀 ID |
| `conferenceTitle`, `roomName`, `label`, `context` | 목록 표시용 이름. `context` 는 ID 가 없는 표·카드를 다시 찾기 위한 앞부분 글 |
| `body`, `images`, `taggedUsers` | `/changeRequests` 와 같은 형식. 이미지 Storage 경로도 `changeRequests/<uid>/<댓글 id>/` 를 함께 쓴다(요청함으로 보낼 때 파일 복사가 필요 없음) |
| `replies/<key>` | `{ body, images, taggedUsers, uid, name, at }` |
| `resolved`, `resolvedInfo` | 해결 여부, `{ uid, name, at }` |
| `promoted` | 수정 요청함으로 보낸 기록 `{ requestId, uid, at }` |
| `readBy/<uid>` | 마지막 확인 시각. 본인 태그의 `at` 이 이보다 크면 미확인 |

## 단계
- 1단계(현재): 작성(드래그·우클릭·길게 누르기), 우측 패널, 태그 배지, 수정 요청함으로 보내기.
- 2단계(예정): 카드 클릭 시 해당 화면·룸으로 이동하고 원문을 강조. 필요한 값(`quote`, `nth`, 대상 ID, `context`)은 1단계부터 저장한다.

룸 배지는 강의가 다른 룸으로 옮겨졌으면 현재 룸에 표시한다(`resolvePlace`).

## 권한 (database.rules.json)
관리자·편집자만 읽고 쓴다. 본문은 작성 뒤 고칠 수 없고, 삭제는 작성자·관리자만. 해결·답글·요청함으로 보내기는 모든 관리자·편집자가 할 수 있다.
