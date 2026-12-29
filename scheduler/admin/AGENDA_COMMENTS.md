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

## 위치 찾기
1. 시간표는 `lectureId` → `sessionId` → `roomId` 순. 강의가 다른 룸으로 옮겨졌으면 따라가고, 삭제됐으면 남은 상위 항목으로 간다.
2. 그 안에서 `quote` 를 공백을 무시하고 찾는다. 있으면 글자를 강조하고, 없으면 카드를 강조하며 '원문 변경됨'을 표시한다.

이동 주소: `timetable.html?id=<행사>&day=<날짜>&room=<룸>&session=<세션>&lec=<강의>&comment=<댓글 id>`

이동은 패널 카드, 화면의 '댓글 n' 표시, 숫자 배지(메뉴·룸·행사)에서 시작한다. 숫자 배지는 그 범위에서 가장 최근의 미확인 태그 댓글로 간다. 행사가 삭제돼 다른 행사가 열리면 한 번만 다시 이동하고 멈춘다.

## 권한 (database.rules.json)
관리자·편집자만 읽고 쓴다. 본문은 작성 뒤 고칠 수 없고, 삭제는 작성자·관리자만. 해결·답글·요청함으로 보내기는 모든 관리자·편집자가 할 수 있다.
