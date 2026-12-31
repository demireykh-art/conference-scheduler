// 실행: node --test scheduler/admin/test/lecture-filters.test.js  (메모리 데이터 — 운영 DB 미사용)
const test = require('node:test'), assert = require('node:assert');
const F = require('../js/lecture-filters.js');

const MASTERS = { s1: { roleAmb: true, roleExec: true }, s2: { roleInvited: true }, s3: {}, s4: { roleModerator: true } };
const POOL = [
    { id: 'a', types: ['학회강의(비스폰)/토요일'], tags: ['Thread'], speakers: [{ id: 's1', nameKo: '김엠버' }], duration: 60 },
    { id: 'b', types: ['정규강의(일,15분)'], tags: ['thread', 'HA'], speakers: [{ id: 's2', nameKo: '이초청' }], partnerId: 'p1', partnerKo: '가', productCategory: 'Injectables & Threads', duration: 15 },
    { id: 'c', types: ['오픈렉처'], speakers: [{ id: 's3', nameKo: '박일반' }, { id: 's4', nameKo: '최좌장' }], partnerId: 'p2', partnerKo: '나', categories: ['Regeneratives & Bio'], duration: 5 },
    { id: 'd', speakers: [], partnerId: 'p3', partnerKo: '다', duration: '15' },
    { id: 'e', types: ['정규룸 런천(20분)'], speakers: [{ id: 'gone', nameEn: 'Smith' }], partnerId: 'p1', partnerKo: '가' }
];
const ctx = {
    placed: { a: [{ room: 'A Room' }], b: [{ room: 'A Room' }, { room: 'B Room' }] },
    speaker: s => MASTERS[s.id] || null, grades: ['골드', '클래식'], grade: l => ({ p1: '클래식', p2: '골드' })[l.partnerId] || ''
};
const run = sel => { const st = F.newState(); Object.entries(sel).forEach(([f, ks]) => ks.forEach(k => st[f].set(k, k))); return F.apply(POOL, st, ctx).map(l => l.id).join(''); };
const opts = (col, st = F.newState()) => F.options(col, POOL, st, ctx).map(s => [s.title, ...s.items.map(o => `${o.label}=${o.count}`)]);

test('미선택 = 전체', () => assert.equal(run({}), 'abcde'));
test('강의 종류: 학회/스폰/오픈렉처/기타, 다중선택은 OR', () => {
    assert.equal(run({ kind: ['k:학회강의'] }), 'a');
    assert.equal(run({ kind: ['k:스폰강의'] }), 'be');
    assert.equal(run({ kind: ['k:오픈렉처', 'k:기타'] }), 'cd');
    assert.equal(run({ kind: ['k:학회강의', 't:정규강의(일,15분)'] }), 'ab');
    ['정규강의(15분)', '일반강의(토,20분)', '일반룸 런천(20분)', '온부스렉처(15분)'].forEach(t => assert.equal(F.kindOfType(t), '스폰강의'));
    assert.equal(F.kindOfType('학회강의(비스폰)요일미정'), '학회강의');
});
test('태그: 대소문자 무시, 종류와 태그는 AND', () => {
    assert.equal(run({ tag: ['thread'] }), 'ab');
    assert.equal(run({ tag: ['thread'], kind: ['k:스폰강의'] }), 'b');
    assert.equal(run({ tag: [''] }), 'cde');
});
test('연자: ASLS 구분 다중선택 + 연자명, 마스터가 없으면 구분 없음', () => {
    assert.equal(run({ role: ['amb', 'invited'] }), 'ab');
    assert.equal(run({ role: ['asls'] }), 'ac');
    assert.equal(run({ role: ['none'] }), 'ce');
    assert.equal(run({ name: ['smith', ''] }), 'de');
    assert.equal(run({ role: ['amb'], name: ['이초청'] }), '');
});
test('파트너사: 제품 분류·참여행사 등급', () => {
    assert.equal(run({ cat: ['Injectables & Threads', 'Regeneratives & Bio'] }), 'bc');
    assert.equal(run({ grade: ['g:클래식'] }), 'be');
    assert.equal(run({ grade: ['g:클래식'], cat: ['Injectables & Threads'] }), 'b');
    assert.equal(run({ grade: [''] }), 'd');
    assert.equal(run({ grade: ['-'] }), 'a');
});
test('시간·배치: 문자열 시간도 같은 값, 상태와 룸', () => {
    assert.equal(run({ time: ['15', '60'] }), 'abd');
    assert.equal(run({ status: ['off'] }), 'cde');
    assert.equal(run({ status: ['dup'] }), 'b');
    assert.equal(run({ status: ['on'], room: ['a room'] }), '');
    assert.equal(run({ room: ['A Room'] }), 'ab');
});
test('선택지: 실제 있는 값만, 건수·순서', () => {
    assert.deepEqual(opts('time'), [['강의 시간', '0분=1', '5분=1', '15분=2', '60분=1']]);
    assert.deepEqual(opts('partner')[1], ['참여행사 등급', '골드=1', '클래식=2', '(등급 미지정)=1', '(파트너사 없음)=1']);
    assert.deepEqual(opts('type')[0], ['강의 종류', '학회강의=1', '스폰강의=2', '오픈렉처=1', '기타 (유형 없음)=1']);
    assert.deepEqual(opts('place')[0], ['배치 상태', '배치됨=1', '배치/중복=1', '미배치=3']);
});
test('선택지: 다른 열 조건은 반영, 자기 묶음은 유지, 0건이 된 선택값은 남긴다', () => {
    const st = F.newState(); st.kind.set('k:학회강의', '학회강의'); st.time.set('5', '5분');
    assert.deepEqual(opts('time', st), [['강의 시간', '60분=1', '5분=0']]);
    assert.deepEqual(opts('type', st)[0], ['강의 종류', '오픈렉처=1', '학회강의=0']);
    assert.equal(F.summary(F.selected('type', st)), '학회강의');
    assert.equal(F.summary(['가', '나', '다']), '가 외 2건');
});
