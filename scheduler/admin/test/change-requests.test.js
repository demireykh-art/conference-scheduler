// 실행: node --test scheduler/admin/test/change-requests.test.js  (운영 DB 미사용)
// 보안 규칙 검사는 targaryen 이 있을 때만 실행: NODE_PATH=<설치 위치>/node_modules
const test = require('node:test'), assert = require('node:assert'), path = require('node:path');
const CR = require('../js/change-requests-core.js');
const dir = { uid: 'dir', name: '원장', isAdmin: true }, a = { uid: 'a', name: '이사A', isAdmin: false };
const apply = (r, u) => { const n = structuredClone(r); for (const [k, v] of Object.entries(u)) { const p = k.split('/'); let o = n; while (p.length > 1) o = o[p.shift()] ||= {}; o[p[0]] = v; } return n; };
const base = () => ({ title: 't', body: 'b', status: 'draft', createdBy: 'a', createdByName: '이사A', createdAt: 1, updatedAt: 1, taggedUsers: [{ uid: 'b', name: '이사B', by: 'a', at: 1 }], timeline: { c: { ts: 1, uid: 'a', name: '이사A', type: 'create' } }, readBy: { a: 1 } });

test('붙여넣기: 캡처 이미지만 받고, 글자가 함께 있으면 글자로 처리', () => {
    const png = { type: 'image/png', size: 10 };
    const dt = (files, items, text) => ({ files, items, getData: () => text || '' });
    assert.deepEqual(CR.imagesFrom(dt([png], []), true), [png]);
    assert.deepEqual(CR.imagesFrom(dt([], [{ kind: 'file', getAsFile: () => png }, { kind: 'string' }]), true), [png]);
    assert.deepEqual(CR.imagesFrom(dt([png], [], '엑셀 글자'), true), []);
    assert.equal(CR.checkImage(png, 0), '');
    assert.ok(CR.checkImage({ type: 'image/svg+xml', size: 1 }, 0) && CR.checkImage({ type: 'image/png', size: 11e6 }, 0) && CR.checkImage(png, 10));
});
test('@태그: 검색어 인식·명단 검색·기존 태그 시각 유지·내게 태그된 요청 필터', () => {
    assert.deepEqual(CR.mentionAt('확인 @유경', 6), { start: 3, query: '유경' });
    assert.equal(CR.mentionAt('a@b', 3), null);
    assert.deepEqual(CR.searchStaff([{ name: '유경훈' }, { name: '김리윤' }], '경훈'), [{ name: '유경훈' }]);
    const m = CR.mergeTags([{ uid: 'b', name: 'B', by: 'a', at: 5 }], [{ uid: 'b', name: 'B' }, { uid: 'c', name: 'C' }, { uid: 'c', name: 'C' }], 'dir', 9);
    assert.deepEqual(m.map(t => [t.uid, t.at]), [['b', 5], ['c', 9]]);
    const l = [{ ...base(), id: '1' }, { ...base(), id: '2', taggedUsers: null }];
    assert.deepEqual(CR.filterRequests(l, { scope: 'tagged' }, 'b', false).map(r => r.id), ['1']);
    assert.deepEqual(Object.keys(CR.directoryFrom({ x: { role: 'pending' }, y: { role: 'editor', displayName: 'Y', email: 'e' } })), ['y']);
    assert.equal(JSON.stringify(CR.directoryFrom({ y: { role: 'editor', displayName: 'Y', email: 'e@e' } })).includes('e@e'), false);
});
test('상태 전이 draft → approved → done + 배지 카운트', () => {
    let r = base(); const n = (u, ad) => CR.unreadCount([r], u, ad);
    assert.equal(n('b'), 0, '임시 저장은 태그 알림 없음');
    assert.throws(() => CR.transition(r, 'approved', a, 2, 'k'));
    r = apply(r, CR.transition(r, 'approved', dir, 10, 'k1'));
    assert.equal(r.approvedBy, 'dir'); assert.deepEqual(CR.notices(r, 'b'), ['tag']); assert.equal(n('dir', true), 0);
    r.readBy.b = 11; assert.equal(n('b'), 0, '읽으면 감소');
    assert.throws(() => CR.transition(r, 'done', dir, 20, 'k2', { implementation: { summary: ' ' } }));
    r = apply(r, CR.transition(r, 'done', dir, 20, 'k2', { implementation: { summary: '버튼 추가' } }));
    assert.deepEqual([n('a'), n('b'), n('c'), n('dir', true)], [1, 1, 0, 0]);
    assert.equal(r.timeline.k2.note, '버튼 추가');
    r.readBy.a = 21; assert.equal(n('a'), 0);
});

let tg; try { tg = require('targaryen'); } catch (e) { }
test('보안 규칙', { skip: !tg && 'targaryen 미설치' }, () => {
    const now = Date.now(), rules = require(path.join(__dirname, '../../../database.rules.json'));
    const db = (st, extra) => tg.database(rules, { users: { dir: { role: 'admin' }, a: { role: 'editor' }, b: { role: 'editor' }, p: { role: 'pending' } }, changeRequests: { r: { ...base(), status: st, ...extra } } }, now);
    const A = uid => uid && { uid };
    const upd = (st, uid, u, extra) => { const p = {}; for (const k in u) p['changeRequests/r/' + k] = u[k]; return db(st, extra).as(A(uid)).update('/', p, now).allowed; };
    const go = (st, to, who, o) => upd(st, who.uid, CR.transition({ ...base(), status: st }, to, { ...who, isAdmin: true }, now, 'n', o));
    for (const [u, ok] of [[null, false], ['p', false], ['a', true], ['dir', true]]) for (const p of ['/changeRequests', '/staffDirectory']) assert.equal(db('draft').as(A(u)).read(p).allowed, ok, u + p);
    const mk = (uid, x) => db('draft').as(A(uid)).write('/changeRequests/new', { ...base(), createdBy: uid, createdAt: now, timeline: { c: { ts: now, uid, name: 'x', type: 'create' } }, readBy: null, ...x }, undefined, now).allowed;
    assert.ok(mk('a') && mk('a', { status: 'pending_approval' }) && mk('dir', { status: 'approved', approvedAt: now }));
    assert.ok(!mk(null) && !mk('p') && !mk('a', { status: 'approved' }) && !mk('a', { createdBy: 'b' }) && !mk('a', { approvedAt: now }));
    const im = { implementation: { summary: '완료' } };
    for (const from of Object.keys(CR.STATUS)) for (const to of Object.keys(CR.STATUS)) if (from !== to) {
        const u = { status: to, updatedAt: now, ...(to === 'done' ? im : {}) };
        assert.equal(upd(from, 'dir', u), CR.canTransition(from, to, true), `관리자 ${from}→${to}`);
        const own = ['draft', 'pending_approval', 'rejected'].includes(from);
        assert.equal(upd(from, 'a', u), own && CR.canTransition(from, to, false), `작성자 ${from}→${to}`);
        assert.equal(upd(from, 'b', u), false, `타인 ${from}→${to}`);
    }
    assert.ok(go('draft', 'pending_approval', a) && go('pending_approval', 'approved', dir) && go('approved', 'done', dir, im));
    assert.ok(!go('pending_approval', 'approved', a) && !go('approved', 'done', a, im));
    assert.ok(!upd('approved', 'dir', { status: 'done' }), '구현 요약 없는 완료 거부');
    assert.ok(!upd('approved', 'a', { body: 'x' }) && upd('draft', 'a', { body: 'x' }) && upd('approved', 'dir', { body: 'x' }));
    assert.ok(!upd('draft', 'a', { 'timeline/z': { ts: now, uid: 'dir', name: '사칭', type: 'edit' } }));
    const read = (as, u) => db('done').as(A(as)).write('/changeRequests/r/readBy/' + u, now, undefined, now).allowed;
    assert.ok(read('b', 'b') && !read('b', 'a') && !read('p', 'p') && !read(null, 'a'));
    const del = (st, uid) => db(st).as(A(uid)).write('/changeRequests/r', null, undefined, now).allowed;
    assert.ok(del('draft', 'a') && !del('approved', 'a') && !del('draft', 'b') && del('done', 'dir'));
    const sd = (uid, v) => db('draft').as(A(uid)).write('/staffDirectory/a', v, undefined, now).allowed;
    assert.ok(sd('dir', { name: 'A', role: 'editor' }) && !sd('a', { name: 'A', role: 'admin' }) && !sd('dir', { name: 'A', role: 'editor', email: 'x' }));
});
