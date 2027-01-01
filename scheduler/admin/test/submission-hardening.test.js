// 실행: node --test scheduler/admin/test/submission-hardening.test.js  (메모리 데이터 — 운영 DB 미사용)
// 규칙 테스트는 targaryen 이 있을 때만 실행 (NODE_PATH 로 지정 가능)
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path'), vm = require('vm');
const JS = path.join(__dirname, '../js');
const BAD = '<img src=x onerror=1>', BADID = "a');x('";

function load(file) {
    const els = {}, calls = [];
    const el = id => els[id] || (els[id] = { id, innerHTML: '', style: {}, on: {}, addEventListener(t, f) { this.on[t] = f; } });
    const ref = p => ({ on() { }, off() { }, once: () => new Promise(() => { }), child: c => ref(p + '/' + c), set: v => { calls.push([p, v]); return Promise.resolve(); } });
    const common = fs.readFileSync(path.join(JS, 'admin-common.js'), 'utf8');
    const esc = common.match(/window\.escapeHtml = function[\s\S]*?\n\};/)[0];   // 화면과 같은 이스케이프 함수
    const ctx = vm.createContext({
        console, URL, Promise, setInterval() { }, setTimeout,
        document: { getElementById: el, addEventListener() { }, hidden: true }, renderSidebar: () => '', database: { ref },
        AdminAuth: { onReady() { }, requireEdit: () => true }, Masters: { init() { }, speaker: () => null }, Toast: { info() { }, success() { }, error() { } }
    });
    ctx.window = ctx; ctx.addEventListener = () => { };
    vm.runInContext(esc, ctx);
    vm.runInContext(fs.readFileSync(path.join(JS, file), 'utf8'), ctx);
    return { els, calls, show(subs) { ctx.__s = subs; vm.runInContext('SUBS = __s; render();', ctx); }, run: c => vm.runInContext(c, ctx) };
}
const clean = html => { assert.ok(!html.includes('<img src=x'), '태그가 그대로 들어가면 안 됨'); assert.ok(!html.includes("a');"), 'ID 따옴표 이스케이프'); assert.ok(!/\son\w+="/.test(html), '인라인 핸들러 없음'); assert.ok(!/href="(?!https:)/.test(html), 'https 링크만'); };

test('제출함: 모든 제출 필드에 태그를 넣어도 글자로만 표시', () => {
    const t = load('trip-inbox.js');
    for (const st of ['confirmed', 'undecided', BAD]) for (const status of ['pending', 'approved', BAD]) {
        const travel = { status: st }; ['arriveDate', 'arriveTime', 'departDate', 'departTime', 'nights', 'companions', 'companionInfo', 'flight', 'requests', 'ticketUrl'].forEach(k => { travel[k] = BAD; });
        const lec = {}; ['title', 'type', 'sponsor', 'lang', 'duration', 'note', 'abstractUrl'].forEach(k => { lec[k] = BAD; });
        const s = { id: BADID, travel, lectures: [lec], status, submittedAt: BAD };
        ['confId', 'speakerId', 'nameEn', 'nameKo', 'affiliationEn', 'nationality', 'email', 'phone', 'cvFileUrl', 'note', 'lang', 'source'].forEach(k => { s[k] = BAD; });
        t.show([s]); clean(t.els.tiList.innerHTML);
    }
    t.show([{ id: BADID, nameKo: 5, get travel() { throw new Error(BAD); } }]); clean(t.els.tiList.innerHTML);
});
test('제출함: 첨부는 https 만 링크', () => {
    const t = load('trip-inbox.js');
    for (const u of ['javascript:1', ' JavaScript:1', 'data:text/html,1', 'http://a.b/c', '//a.b']) {
        t.show([{ id: 'x', nameEn: 'A', cvFileUrl: u, travel: { status: 'confirmed', ticketUrl: u }, lectures: [{ title: 'T', abstractUrl: u }] }]);
        assert.ok(!t.els.tiList.innerHTML.includes('<a '), u);
    }
    t.show([{ id: 'x', nameEn: 'A', cvFileUrl: 'https://f.test/a%2Fb?alt=media&token=1' }]);
    assert.ok(t.els.tiList.innerHTML.includes('href="https://f.test/a%2Fb?alt=media&amp;token=1"'));
});
test('제출함: 정상 제출 표시 그대로', () => {
    const t = load('trip-inbox.js');
    t.show([{ id: 'c__s', nameEn: 'Jane Doe', travel: { status: 'confirmed', arriveDate: '2027-04-01', arriveTime: '09:30', departDate: '2027-04-03', departTime: '', nights: 2, companions: 1, flight: 'KE001' }, lectures: [{ title: 'Filler', duration: 20, lang: 'EN' }] }]);
    const h = t.els.tiList.innerHTML;
    for (const x of ['도착 2027-04-01 09:30 · 출발 2027-04-03 · <b>2박</b> · 동반 1 · KE001', '<b>Filler</b> · 20분 · EN', 'data-act="approveTrip" data-id="c__s"']) assert.ok(h.includes(x), x);
});
test('버튼 클릭은 data-id 그대로 해당 동작에 전달, 모르는 동작은 무시', () => {
    const t = load('trip-inbox.js');
    const click = act => t.els.tiList.on.click({ target: { closest: () => ({ dataset: { act, id: 'c__s' } }) } });
    click('rejectTrip'); click('reopenTrip'); click('constructor');
    assert.deepEqual(t.calls, [['/tripSubmissions/c__s/status', 'rejected'], ['/tripSubmissions/c__s/status', 'pending']]);
});
test('CV 제출함: 이스케이프 + 사진 형식 확인', () => {
    const t = load('cv-inbox.js'), s = { id: BADID, status: 'pending' };
    ['confId', 'speakerId', 'nameKo', 'nameEn', 'affiliationKo', 'affiliationEn', 'email', 'cv', 'photo', 'submittedAt'].forEach(k => { s[k] = BAD; });
    t.show([s]); clean(t.els.cvList.innerHTML); assert.ok(t.els.cvList.innerHTML.includes('사진없음'));
    t.show([{ id: 'n', nameKo: '가', photo: 'data:image/jpeg;base64,AAAA' }]);
    assert.ok(t.els.cvList.innerHTML.includes('<img src="data:image/jpeg;base64,AAAA"') && t.els.cvList.innerHTML.includes('data-act="approveSub" data-id="n"'));
});
test('강의 관리 대기 안내: 행사 ID 를 코드에 넣지 않음', () => {
    const src = fs.readFileSync(path.join(JS, 'lectures.js'), 'utf8');
    assert.ok(src.includes('data-goto-conf="${escapeHtml(c)}"') && !src.includes("value='${c}'"));
});

let tg; try { tg = require('targaryen'); } catch (e) { }
const C = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa', S = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb', L = 'cccccccc-3333-4333-8333-cccccccccccc', ID = C + '__' + S, PUSH = '-OabcDEF_123-xyzABCD';
const now = Date.now();
const overseas = o => ({
    confId: C, speakerId: S, nameEn: 'Jane', nameKo: '', affiliationEn: 'X', nationality: 'Japan', email: 'a@b.c', phone: '', cvFileUrl: 'https://f.test/a?x=1',
    travel: { status: 'confirmed', arriveDate: '2027-04-01', arriveTime: '09:30', departDate: '', departTime: '', nights: 2, companions: 1, companionInfo: 'n', flight: 'KE1', requests: '', ticketUrl: '' },
    lectures: [{ title: 'T', type: '', sponsor: '', lang: 'EN/KO', duration: 20, note: '', abstractUrl: '' }], note: '', lang: 'en', status: 'pending', submittedAt: now, ...o
});
const board = o => { const b = overseas({ source: 'board', travel: { status: 'domestic' }, speakerId: '', cvFileUrl: '', ...o }); return b; };
test('제출 규칙', { skip: !tg && 'targaryen 미설치' }, () => {
    const rules = require('../../../database.rules.json');
    const db = (subs = {}) => tg.database(rules, { users: { e: { role: 'editor' }, p: { role: 'pending' } }, adminConferences: { [C]: { title: 't' }, [L]: { submitLocked: true } }, tripSubmissions: subs }, now);
    const w = (id, v, subs, uid) => db(subs).as(uid ? { uid } : null).write('/tripSubmissions/' + id, v, undefined, now).allowed;
    assert.ok(w(ID, overseas()) && w(ID, overseas({ source: 'link', travel: { status: 'domestic' } })) && w(PUSH, board()) && w(PUSH, board({ source: null })), '정상 신규');
    for (const st of ['pending', 'approved', 'rejected']) assert.ok(w(ID, overseas({ note: '수정' }), { [ID]: overseas({ status: st, lectureIds: ['x1'] }) }), '재제출 ' + st);
    assert.ok(!w(PUSH, board(), { [PUSH]: board() }) && !w(ID, null, { [ID]: overseas() }), '접수된 제출 덮어쓰기·삭제 거부');
    assert.ok(!w(L + '__' + S, overseas({ confId: L })), '마감 행사 거부');
    assert.ok(!w(C + '__other', overseas()) && !w(BADID, overseas()) && !w('x', overseas()), 'ID 형식·소유 불일치');
    const t = x => overseas({ travel: { ...overseas().travel, ...x } }), l = x => overseas({ lectures: [{ ...overseas().lectures[0], ...x }] });
    const bad = [{ status: 'approved' }, { status: null }, { lectureIds: ['x'] }, { cvFileUrl: 'javascript:1' }, { travel: BAD }, { lectures: BAD }, { source: BAD }, { confId: BADID }, { submittedAt: BAD }, { submittedAt: now + 1e9 }, { extra: 1 }].map(overseas)
        .concat([{ status: BAD }, { arriveDate: BAD }, { arriveTime: BAD }, { nights: BAD }, { companions: BAD }, { ticketUrl: 'javascript:1' }, { flight: 'a'.repeat(2001) }, { extra: 1 }].map(t), [{ duration: BAD }, { abstractUrl: 'javascript:1' }, { extra: 1 }].map(l));
    bad.forEach((b, i) => { assert.ok(!w(ID, b), '거부돼야 함 #' + i); });
    assert.ok(!w(ID + '/status', 'approved', { [ID]: overseas() }) && !w(ID + '/status', 'approved', { [ID]: overseas() }, 'p'), '상태 변경은 편집자만');
    for (const st of ['approved', 'rejected', 'pending']) assert.ok(w(ID + '/status', st, { [ID]: overseas() }, 'e'), '편집자 ' + st);
    assert.ok(w(ID, null, { [ID]: overseas() }, 'e') && w('old id', null, { 'old id': overseas() }, 'e'), '편집자 삭제');
});
test('사용자 등록 규칙', { skip: !tg && 'targaryen 미설치' }, () => {
    const rules = require('../../../database.rules.json');
    const go = (data, token, v, p = '/users/u') => tg.database(rules, { users: { dir: { role: 'admin' } }, preApproved: { 'k@x,com': { email: 'k@x.com', role: 'editor' } }, ...data }, now).as({ uid: 'u', token }).write(p, v, undefined, now).allowed;
    const tk = (email, v = true) => ({ email, email_verified: v });
    assert.ok(go({}, tk('n@x.com'), { email: 'n@x.com', role: 'pending' }) && go({}, tk('k@x.com'), { email: 'k@x.com', role: 'editor' }));
    assert.ok(!go({}, tk('n@x.com'), { email: 'k@x.com', role: 'pending' }), '다른 이메일로 등록 거부');
    assert.ok(!go({}, tk('n@x.com'), { email: 'n@x.com', role: 'editor' }) && !go({}, tk('k@x.com', false), { email: 'k@x.com', role: 'editor' }), '사전승인 없음·미인증 거부');
    const ex = { users: { u: { email: 'n@x.com', role: 'editor' } } };
    assert.ok(go(ex, tk('n@x.com'), { email: 'n@x.com', role: 'editor', lastLogin: now }) && !go(ex, tk('n@x.com'), 'z@x.com', '/users/u/email') && !go(ex, tk('n@x.com'), 'admin', '/users/u/role'));
});
