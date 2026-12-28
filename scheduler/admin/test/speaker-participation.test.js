// 실행: node --test scheduler/admin/test/speaker-participation.test.js  (DB 접근 없음)
const test = require('node:test'), assert = require('node:assert');
const P = require('../js/speaker-participation.js');

const SPK = [
    { id: 'a', nameKo: '김하나', nameEn: 'Hana Kim', affiliationKo: 'A의원' },
    { id: 'b', nameKo: '이둘', nameEn: 'Dul Lee' },
    { id: 'c1', nameKo: '박셋', affiliationKo: 'C의원' }, { id: 'c2', nameKo: '박셋', affiliationKo: 'D의원' }
];
const mk = c => ({ id: 'x', title: '2026 ASLS 추계', startDate: '2026-11-07', endDate: '2026-11-08', ...c });
const load = (...cs) => { const r = P.makeResolver(SPK); return cs.map(mk).map(c => ({ ...c, _m: P.confMembers(c, r) })); };
const T = '2026-12-28', of = (id, confs, h) => P.score({ id, manualHistory: h }, confs, T);
const lec = (...speakers) => ({ speakers });

test('한 행사에서 강의 3개·좌장·등록이 겹쳐도 1점', () => {
    const c = load({ lecturePool: { 1: lec({ id: 'a' }), 2: lec({ id: 'a' }), 3: lec({ id: 'a' }) }, confSpeakers: { a: {} }, rooms: { r: { sessions: { s: { moderator: { id: 'a' } } } } } });
    assert.equal(of('a', c).total, 1); assert.equal(of('b', c).total, 0);
});
test('좌장: 구형 moderator, 신형 moderators[] 둘 다 인정', () => {
    const c = load({ rooms: { r: { sessions: { s: { moderator: { id: 'a' } }, t: { moderators: [{ id: 'b' }] } } } } });
    assert.equal(of('a', c).total, 1); assert.equal(of('b', c).total, 1);
});
test('이름 보조 매칭: id 없음/사라진 id, 대소문자·공백 무시. 동명이인은 소속으로만', () => {
    const c = load({ lecturePool: { 1: lec({ nameKo: ' 김하나 ' }), 2: lec({ id: 'gone', nameEn: 'dul  LEE' }), 3: lec({ nameKo: '박셋', affiliationKo: 'D의원' }) } });
    assert.deepEqual(['a', 'b', 'c1', 'c2'].map(i => of(i, c).total), [1, 1, 0, 1]);
    assert.equal(of('c1', load({ lecturePool: { 1: lec({ nameKo: '박셋' }) } })).total, 0);
});
test('예정 행사는 점수에서 빠지고 upcoming 으로만', () => {
    const c = load({ startDate: '2027-03-27', endDate: '2027-03-28', confSpeakers: { a: {} } });
    assert.equal(of('a', c).total, 0); assert.equal(of('a', c).upcoming.length, 1);
});
test('참석 여부: 직접 지정 > 등록(자동 참여) > 미정, 불참이면 점수 제외', () => {
    const [c] = load({ confSpeakers: { a: {}, b: {} }, speakerAttendance: { b: { status: 'no' }, c1: { status: 'yes' } } });
    assert.deepEqual(P.attendance(c, 'a'), { status: 'yes', auto: true, assigned: false });
    assert.equal(P.attendance(c, 'b').status, 'no'); assert.equal(P.attendance(c, 'c2').status, 'tbd');
    assert.equal(of('b', [c]).total, 0); assert.equal(of('c1', [c]).total, 1);
});
test('수동 이력 합산 + 같은 행사 중복 방지', () => {
    const c = load({ confSpeakers: { a: {} } });
    const r = of('a', c, [{ title: 'ASLS 추계', year: '2026' }, { title: 'ASLS 추계', year: '2024' }, { title: '2024 asls추계' }, { title: 'ASLS 추계', year: '2023' }]);
    assert.equal(r.auto.length, 1); assert.deepEqual(r.manual.map(h => h.year), ['2024', '2023']); assert.equal(r.total, 3);
    assert.equal(of('b', c, [{ title: 'ASLS 추계', year: '2026' }]).total, 1);   // 자동 감지가 안 된 사람은 수동 인정
});
test('행사 기본 선택: 진행 중·가까운 순, 지난 행사는 뒤', () => {
    const f = (id, startDate, endDate) => ({ id, startDate, endDate });
    const r = P.orderConfs([f('far', '2027-09-02', '2027-09-03'), f('old', '2026-09-02', '2026-09-03'), f('now', '2026-12-27', '2026-12-28'), f('none')], T);
    assert.deepEqual(r.up.map(c => c.id), ['now', 'far']); assert.deepEqual(r.past.map(c => c.id), ['old', 'none']);
});
