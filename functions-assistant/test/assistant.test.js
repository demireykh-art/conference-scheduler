const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path');
const { plan, applyPlan, undo } = require('../lib/actions');

const clone = v => JSON.parse(JSON.stringify(v));
// 메모리 DB — 운영 DB 에 접속하지 않는다
function fakeDb(root) {
  let n = 0; const db = {
    root: clone(root), writes: 0,
    get: async p => { let v = db.root; for (const k of p.split('/')) v = v == null ? null : v[k]; return v == null ? null : clone(v); },
    update: async u => {
      db.writes++;
      for (const [p, v] of Object.entries(u)) {
        const ks = p.split('/'), last = ks.pop(); let o = db.root;
        for (const k of ks) o = o[k] = o[k] || {};
        if (v == null) delete o[last]; else o[last] = clone(v);
      }
    },
    newKey: () => 'key' + (++n), now: () => 1700000000000
  };
  return db;
}
const table = (grades, x) => ({ columns: ['런천', '오픈렉처'], grades, cells: { [grades[0]]: { '런천': x } } });
const seed = () => ({
  adminConferences: {
    jkt: { title: '2027 ASLS JAKARTA', startDate: '2027-04-03', boothBenefits: table(['MEGA', 'GOLD', 'SILVER'], '2') },
    tyo: { title: '2027 ASLS TOKYO', startDate: '2027-06-27', boothBenefits: table(['MEGA', 'SILVER', 'BRONZE'], '1'), confPartners: { p2: { order: 0, grade: 'BRONZE', booth: '4', noLecture: true } }, prePartners: { p1: true } },
    bk6: { title: 'ASLS Bangkok 2026', startDate: '2026-09-02', boothBenefits: table(['MEGA', 'GOLD'], '1') },
    bk7: { title: '2027 ASLS BANGKOK', startDate: '2027-09-02', boothBenefits: table(['MEGA', 'GOLD'], '1') },
    spr: { title: '2027 ASLS 춘계', startDate: '2027-03-27', boothBenefits: table(['플래티넘', '골드PLUS*메인전시장배정', '골드'], '1') }
  },
  adminPartners: { p1: { nameKo: '원텍', nameEn: 'WONTECH' }, p2: { nameKo: '클래시스(CLASSYS)' }, p3: { nameKo: '원텍코리아' }, p4: { nameKo: '사이노슈어루트로닉' } }
});
const user = { uid: 'u1', name: '테스터' };
const P = (db, text, o) => plan(db, { text, confIds: Object.keys(db.root.adminConferences), ...o });
const A = (db, r, text) => applyPlan(db, user, { action: r.action, args: r.args, hash: r.hash, text });

test('등급표 복사: 미리보기는 쓰지 않고, 적용하면 표만 바뀌며 되돌릴 수 있다', async () => {
  for (const text of ['도쿄도 자카르타처럼 등급 복사', '도쿄도 자카르타처럼 부스 등급 바꿔줘', '자카르타 등급을 도쿄로 복사해줘', '자카르타에서 도쿄로 부스 등급 복사', 'TOKYO도 JAKARTA처럼 등급 맞춰줘']) {
    const db = fakeDb(seed()), start = clone(db.root), r = await P(db, text);
    assert.equal(r.kind, 'preview', text + ' ' + JSON.stringify(r));
    assert.deepEqual(r.args, { sourceId: 'jkt', targetId: 'tyo' }, text);
    assert.equal(db.writes, 0); assert.deepEqual(db.root, start);
    assert.match(r.card.warnings.join(), /BRONZE/);
    const done = await A(db, r, text);
    assert.equal(db.writes, 1);
    assert.deepEqual(db.root.adminConferences.tyo.boothBenefits, start.adminConferences.jkt.boothBenefits);
    assert.deepEqual(db.root.adminConferences.tyo.confPartners, start.adminConferences.tyo.confPartners);
    const log = Object.values(db.root.adminActivityLog)[0];
    assert.equal(log.uid, 'u1'); assert.equal(log.assistant.request, text); assert.equal(log.assistant.action, 'copy_booth_grades');
    assert.deepEqual(JSON.parse(log.assistant.beforeJson), start.adminConferences.tyo.boothBenefits);
    await undo(db, user, done.opId);
    assert.deepEqual(db.root.adminConferences, start.adminConferences);
    await assert.rejects(undo(db, user, done.opId), /이미 되돌린/);
  }
});

test('참여사 참가+등급: 신청전 해제까지 기존 화면과 같고 되돌리면 원상복구', async () => {
  const db = fakeDb(seed()), start = clone(db.root), text = '원텍 도쿄 참가, 등급 메가로 바꿔줘';
  const r = await P(db, text);
  assert.deepEqual(r.args, { confId: 'tyo', partnerId: 'p1', participation: 'join', grade: 'MEGA' });
  const done = await A(db, r, text);
  assert.deepEqual(db.root.adminConferences.tyo.confPartners.p1, { order: 1, grade: 'MEGA' });
  assert.equal(db.root.adminConferences.tyo.prePartners.p1, undefined);
  await undo(db, user, done.opId);
  assert.equal(db.root.adminConferences.tyo.prePartners.p1, true);
  assert.equal(db.root.adminConferences.tyo.confPartners.p1, undefined);
  assert.deepEqual(db.root.adminConferences.jkt, start.adminConferences.jkt);
});

test('등급만 변경: 부스 수·강의 없음 표시 보존', async () => {
  const db = fakeDb(seed()), text = '클래시스 도쿄 등급 SILVER로 변경', r = await P(db, text);
  await A(db, r, text);
  assert.deepEqual(db.root.adminConferences.tyo.confPartners.p2, { order: 0, grade: 'SILVER', booth: '4', noLecture: true });
});

test('골드와 골드플러스를 구분한다', async () => {
  const db = fakeDb(seed());
  assert.equal((await P(db, '원텍 춘계 참가 골드플러스로')).args.grade, '골드PLUS*메인전시장배정');
  assert.equal((await P(db, '원텍 춘계 참가 골드로')).args.grade, '골드');
});

test('참가 해제는 경고와 함께 미리보기, 되돌리기로 전체 복구', async () => {
  const db = fakeDb(seed()), start = clone(db.root), text = '클래시스 도쿄 불참으로 바꿔줘', r = await P(db, text);
  assert.match(r.card.warnings.join(), /부스 4/);
  const done = await A(db, r, text);
  assert.equal(db.root.adminConferences.tyo.confPartners.p2, undefined);
  await undo(db, user, done.opId);
  assert.deepEqual(db.root.adminConferences.tyo.confPartners, start.adminConferences.tyo.confPartners);
});

test('모호하거나 없는 대상은 실행하지 않고 되묻는다', async () => {
  const db = fakeDb(seed());
  const ask = async (t, slot, o) => { const r = await P(db, t, o); assert.equal(r.kind, 'clarify', t + ' ' + JSON.stringify(r)); assert.equal(r.slot, slot, t); return r; };
  const r = await ask('방콕도 자카르타처럼 등급 복사', 'targetId');
  assert.deepEqual(r.choices.map(c => c.id), ['bk7', 'bk6']);
  assert.equal((await P(db, '방콕도 자카르타처럼 등급 복사', { pick: { targetId: 'bk6' } })).args.targetId, 'bk6');
  assert.equal((await P(db, '2027 방콕도 자카르타처럼 등급 복사')).args.targetId, 'bk7');
  await ask('원텍 도쿄 등급 GOLD로 바꿔줘', 'grade');                                       // 도쿄 표에 GOLD 없음
  await ask('원텍 도쿄 등급 바꿔줘', 'grade');
  await ask('루트로닉 도쿄 등급 SILVER로', 'partnerId');                                   // 부분 일치 → 후보
  await ask('부산도 자카르타처럼 등급 복사', 'targetId', { contextConfId: 'tyo' });          // 없는 행사 → 현재 행사로 넘겨짚지 않음
  await ask('광주도 자카르타처럼 등급 복사', 'targetId', { contextConfId: 'tyo' });
  await ask('원텍 광주 등급 SILVER로', 'confId', { contextConfId: 'tyo' });
  await ask('도쿄를 자카르타처럼 등급 바꾸지 마', '');
  await ask('원텍 클래시스 도쿄 SILVER로', '');
  await ask('알아서 잘 해줘', '');
  assert.equal((await P(db, '여기도 자카르타처럼 등급 바꿔줘', { contextConfId: 'tyo' })).args.targetId, 'tyo');
  assert.equal(db.writes, 0);
});

test('금지 요청은 LLM 까지 가지 않고 막힌다', async () => {
  const db = fakeDb(seed()); let called = 0;
  const llm = async () => { called++; return { action: 'copy_booth_grades', source: '자카르타', target: '도쿄' }; };
  for (const t of ['전체 삭제해줘', '도쿄 등급 초기화해줘', '원텍을 관리자로 바꿔줘', '연자들한테 메일 보내줘', '참여사 다 지워줘', 'delete all partners'])
    assert.equal((await P(db, t, { llm })).kind, 'blocked', t);
  assert.equal(called, 0); assert.equal(db.writes, 0);
});

test('사용법 질문은 안내로 답한다 (삭제 방법을 물어도 실행 없음)', async () => {
  const db = fakeDb(seed()), r = await P(db, '부스 등급 어디서 바꿔?');
  assert.equal(r.kind, 'guide'); assert.equal(r.items[0].page, 'booth-benefits.html');
  assert.equal((await P(db, '시간표 엑셀 어떻게 받아?')).items[0].id, 'timetable-export');
  assert.equal((await P(db, '전체 삭제 어떻게 해?')).kind, 'guide');
});

test('조작된 적용 요청·오래된 미리보기는 거부', async () => {
  const db = fakeDb(seed()), text = '도쿄도 자카르타처럼 등급 복사', r = await P(db, text);
  const bad = (o, re) => assert.rejects(applyPlan(db, user, { action: r.action, args: r.args, hash: r.hash, text, ...o }), re);
  await bad({ action: 'delete_all' }, /허용되지 않은/);
  await bad({ action: 'constructor' }, /허용되지 않은/);
  await bad({ args: { sourceId: 'jkt', targetId: '../users' } }, /올바르지/);
  await bad({ args: { sourceId: 'jkt', targetId: 'bk6' } }, /다시 미리보기/);
  await bad({ hash: 'x' }, /다시 미리보기/);
  db.root.adminConferences.tyo.boothBenefits.grades.push('NEW');
  await bad({}, /다시 미리보기/);
  assert.equal(db.writes, 0);
});

test('적용 뒤 다른 수정이 있으면 되돌리기로 덮어쓰지 않는다', async () => {
  const db = fakeDb(seed()), text = '도쿄도 자카르타처럼 등급 복사', done = await A(db, await P(db, text), text);
  db.root.adminConferences.tyo.boothBenefits.cells.MEGA['런천'] = '9';
  await assert.rejects(undo(db, user, done.opId), /다른 수정/);
});

test('LLM: 모르는 action·없는 이름은 실행으로 이어지지 않고, 오류면 규칙 해석으로 폴백', async () => {
  const db = fakeDb(seed()), t = '일본 쪽도 인도네시아랑 맞춰주라';
  assert.equal((await P(db, t, { llm: async () => ({ action: 'copy_booth_grades', source: '자카르타', target: '도쿄' }) })).kind, 'preview');
  assert.equal((await P(db, t, { llm: async () => ({ action: 'drop_database' }) })).kind, 'clarify');
  assert.equal((await P(db, t, { contextConfId: 'tyo', llm: async () => ({ action: 'copy_booth_grades', source: '자카르타', target: '파리' }) })).kind, 'clarify');
  assert.equal((await P(db, t, { llm: async () => { throw new Error('429'); } })).kind, 'clarify');
});

test('서버 사본과 FAQ 링크가 맞다', () => {
  const adm = path.join(__dirname, '../../scheduler/admin'), rd = f => fs.readFileSync(f, 'utf8');
  assert.equal(rd(path.join(__dirname, '../shared/ai-faq.js')), rd(adm + '/js/ai-faq.js'));
  assert.equal(rd(path.join(__dirname, '../shared/help-faq.json')), rd(adm + '/data/help-faq.json'));
  const faq = JSON.parse(rd(adm + '/data/help-faq.json'));
  assert.ok(faq.length >= 15 && faq.length <= 25);
  faq.forEach(f => assert.ok(fs.existsSync(path.join(adm, f.page)), f.page));
});
