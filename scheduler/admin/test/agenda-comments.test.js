// 실행: node --test scheduler/admin/test/agenda-comments.test.js  (운영 DB 미사용)
// 보안 규칙 검사는 targaryen 이 있을 때만 실행: NODE_PATH=<설치 위치>/node_modules
const test = require('node:test'), assert = require('node:assert'), path = require('node:path');
const K = require('../js/agenda-comments-core.js'), CR = require('../js/change-requests-core.js');
const a = { uid: 'a', name: '이사A' };
const mk = (o, ts = 10) => ({ ...K.buildComment({ route: 'timetable.html', conferenceId: 'c1', conferenceTitle: '추계', day: '2026-10-31', roomId: 'r1', roomName: 'A룸', sessionId: 's1', lectureId: 'l1', label: '강의1', quote: '리프팅 장비', ...o }, { body: '확인', tags: [{ uid: 'b', name: '이사B' }], images: [] }, a, ts), id: (o && o.id) || 'x' });
const conf = { rooms: { r1: { sessions: { s1: { lectures: { l1: {} } }, s2: {} } }, r2: { sessions: { s3: { lectures: { l2: {} } } } } } };

test('앵커: 원문 일치(조각·공백 무시·n번째), 바뀌면 null', () => {
    const t = ['  09:00 ', '최신 리프팅', ' 장비 비교', '리프팅장비'];
    assert.deepEqual(K.matchQuote(t, '리프팅 장비', 0), { start: [1, 3], end: [2, 3] });
    assert.deepEqual(K.matchQuote(t, '리프팅 장비', 1), { start: [3, 0], end: [3, 5] });
    assert.deepEqual(K.matchQuote(t, '리프팅 장비', 9).start, [3, 0], '개수가 줄면 마지막 것');
    assert.equal(K.matchQuote(['최신 레이저 비교'], '리프팅 장비', 0), null);
    assert.equal(K.matchQuote(t, ' ', 0), null);
    assert.equal(K.countBefore(t.join(''), t.slice(0, 3).join(''), '리프팅 장비'), 1);
    assert.equal(K.bestRow(['이름 소속', '김리윤 루미의원 3점', '유경훈 루미의원 9점'], '유경훈 루미의원 7점', ''), 2);
    assert.equal(K.bestRow(['이름 소속'], '유경훈 루미의원', ''), -1);
});
test('앵커: 강의 이동은 따라가고, 삭제되면 세션 → 룸으로 대체', () => {
    const p = o => { const r = K.resolvePlace(conf, { roomId: 'r1', sessionId: 's1', lectureId: 'l1', ...o }); return [r.roomId, r.sessionId, r.lectureId, r.state].join('|'); };
    assert.equal(p({}), 'r1|s1|l1|ok');
    assert.equal(p({ lectureId: 'l2' }), 'r2|s3|l2|moved');
    assert.equal(p({ lectureId: 'zz' }), 'r1|s1||gone');
    assert.equal(p({ lectureId: '', sessionId: 's3' }), 'r2|s3||moved');
    assert.equal(p({ lectureId: '', sessionId: 's2' }), 'r1|s2||ok');
    assert.equal(p({ lectureId: 'zz', sessionId: 'zz' }), 'r1|||gone');
    assert.equal(p({ roomId: 'zz', lectureId: 'zz', sessionId: 'zz' }), '|||gone');
});
test('@태그 필터 + 좌측·행사·룸 배지 수', () => {
    const l = [mk({ id: '1' }), mk({ id: '2', roomId: 'r2', lectureId: 'l2', sessionId: 's3' }), mk({ id: '3', conferenceId: 'c2' }), { ...mk({ id: '4' }), taggedUsers: [] }, { ...mk({ id: '5' }), resolved: true }];
    const n = u => K.unreadCounts(l, u);
    assert.deepEqual(n('b'), { total: 3, byConf: { c1: 2, c2: 1 }, byRoom: { r1: 2, r2: 1 } });
    assert.equal(n('a').total, 0); assert.equal(n('c').total, 0);
    l[0].readBy.b = 11; assert.equal(n('b').total, 2, '열어 보면 감소');
    l[0].replies = { k: K.buildReply({ body: '다시', tags: [{ uid: 'b', name: 'B' }, { uid: 'a', name: 'A' }] }, a, 20) };
    assert.equal(n('b').total, 3, '답글 태그도 알림'); assert.equal(n('a').total, 0, '스스로 태그한 것은 제외');
    const f = (tab, o) => K.filterComments(l, { tab, ...o }, 'b').map(c => c.id).sort().join('');
    assert.deepEqual([f('tagged'), f('open'), f('resolved'), f('open', { conferenceId: 'c2' }), f('open', { ids: ['1', '4'] })], ['123', '1234', '5', '3', '14']);
    assert.deepEqual(K.unreadCounts([mk({})], 'b', () => 'r9').byRoom, { r9: 1 }, '이동한 강의는 현재 룸으로');
});
test('원클릭 이동 주소', () => {
    assert.equal(K.linkFor(mk({ id: 'k' })), 'timetable.html?id=c1&day=2026-10-31&room=r1&session=s1&lec=l1&comment=k');
    assert.equal(K.linkFor(mk({ id: 'k', route: 'speakers.html', conferenceId: '' })), 'speakers.html?comment=k');
    for (const route of ['javascript:alert(1)', '//evil.com/x.html', '../x.html', '']) assert.equal(K.linkFor(mk({ route })), '');
});
test('수정 요청함으로 보내기: 본문·캡처·태그 복사, 승인 대기', () => {
    const c = mk({}); c.images = [{ path: 'changeRequests/a/x/1.jpg', name: 'n' }];
    const r = K.toRequest(c, { uid: 'c', name: 'C' }, 50, 'ev', 'https://h/');
    assert.equal(r.status, 'pending_approval'); assert.equal(r.title, '확인');
    assert.ok(r.body.startsWith('확인\n') && r.body.includes('"리프팅 장비"') && r.body.includes('추계 · 2026-10-31 · A룸 · 강의1') && r.body.includes('https://h/timetable.html?id=c1'));
    assert.deepEqual(r.images, c.images); assert.deepEqual(r.taggedUsers, [{ uid: 'b', name: '이사B', by: 'c', at: 50 }]);
    assert.deepEqual(CR.notices(r, 'b', false), ['tag']);
    c.body = '가'.repeat(5000); assert.ok(K.toRequest(c, a, 1, 'e', '').body.length <= CR.LIMITS.body);
});

let tg; try { tg = require('targaryen'); } catch (e) { }
test('보안 규칙', { skip: !tg && 'targaryen 미설치' }, () => {
    const now = Date.now(), rules = require(path.join(__dirname, '../../../database.rules.json'));
    const strip = o => { const { id, ...r } = o; return JSON.parse(JSON.stringify(r)); };
    const seed = { ...strip(mk({}, 5)), replies: { k: { uid: 'b', name: 'B', body: 'x', at: 6 } } };
    const db = x => tg.database(rules, { users: { dir: { role: 'admin' }, a: { role: 'editor' }, b: { role: 'editor' }, p: { role: 'pending' } }, agendaComments: { x: { ...seed, ...x } }, changeRequests: { old: { title: 't' } } }, now);
    const as = (u, x) => db(x).as(u && { uid: u });
    const w = (u, p, v, x) => as(u, x).write('/agendaComments/' + p, v, undefined, now).allowed;
    for (const [u, ok] of [[null, false], ['p', false], ['a', true], ['dir', true]]) assert.equal(as(u).read('/agendaComments').allowed, ok, 'read ' + u);
    const fresh = (u, o) => ({ ...strip(K.buildComment(mk({}), { body: 'b', tags: [{ uid: 'b', name: 'B' }], images: [{ path: 'changeRequests/a/n/1.jpg', name: '' }] }, { uid: u, name: 'n' }, now)), ...o });
    assert.ok(w('a', 'n', fresh('a')) && w('dir', 'n', fresh('dir')));
    assert.ok(!w(null, 'n', fresh('a')) && !w('p', 'n', fresh('p')) && !w('a', 'n', fresh('b')), '비로그인·승인대기·사칭 거부');
    assert.ok(!w('a', 'n', fresh('a', { route: 'javascript:x' })) && !w('a', 'n', fresh('a', { hack: 1 })) && !w('a', 'n', fresh('a', { createdAt: 1 })));
    assert.ok(!w('a', 'x/body', '고침') && !w('b', 'x', fresh('b')), '남의 댓글 덮어쓰기·본문 수정 거부');
    assert.ok(w('a', 'x', null) && w('dir', 'x', null) && !w('b', 'x', null), '삭제는 작성자·관리자');
    const rep = (u, o) => ({ ...strip(K.buildReply({ body: 'r', tags: [{ uid: 'a', name: 'A' }] }, { uid: u, name: 'n' }, now)), ...o });
    assert.ok(w('b', 'x/replies/n', rep('b')) && !w('b', 'x/replies/n', rep('a')) && !w('p', 'x/replies/n', rep('p')) && !w('b', 'none/replies/n', rep('b')));
    assert.ok(!w('b', 'x/replies/k', rep('b')) && w('b', 'x/replies/k', null) && !w('a', 'x/replies/k', null) && w('dir', 'x/replies/k', null));
    assert.ok(w('b', 'x/readBy/b', now) && !w('b', 'x/readBy/a', now) && !w('p', 'x/readBy/p', now) && !w('b', 'none/readBy/b', now));
    const up = (u, v, x) => as(u, x).update('/', v, now).allowed;
    const done = uid => ({ 'agendaComments/x/resolved': true, 'agendaComments/x/resolvedInfo': { uid, name: 'n', at: now } });
    assert.ok(up('b', done('b')) && !up('b', done('a')) && !up('p', done('p')));
    assert.ok(up('b', { 'agendaComments/x/resolved': false, 'agendaComments/x/resolvedInfo': null }, { resolved: true, resolvedInfo: { uid: 'a', name: 'n', at: 7 } }));
    const send = (u, x) => up(u, { 'changeRequests/n': strip(K.toRequest(seed, { uid: u, name: 'n' }, now, 'e', '')), 'agendaComments/x/promoted': { requestId: 'n', uid: u, at: now } }, x);
    assert.ok(send('b') && send('dir') && !send('p'), '승격 1회 저장');
    assert.ok(!send('b', { promoted: { requestId: 'old', uid: 'a', at: 1 } }) && send('b', { promoted: { requestId: 'gone', uid: 'a', at: 1 } }), '중복 승격 거부, 요청이 지워졌으면 다시 허용');
});
