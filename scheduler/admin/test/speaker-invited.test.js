// 실행: node --test scheduler/admin/test/speaker-invited.test.js  (메모리 모의 DB — 운영 DB 미사용)
// 실제 speakers.js 로 초청연자 체크 → 저장 → 재열기 → 필터 → 해제, 엑셀·ASLS 관계자 전체 필터를 확인한다.
const test = require('node:test'), assert = require('node:assert'), vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
const tick = () => new Promise(ok => setTimeout(ok, 20));

function load(db) {
    const els = {}, el = id => els[id] || (els[id] = { style: {}, value: '', checked: false, innerHTML: '', textContent: '', addEventListener() { }, removeAttribute() { }, focus() { }, classList: { add() { }, remove() { }, toggle() { } } });
    let push;
    const emit = () => push({ val: () => JSON.parse(JSON.stringify(db)) });
    const ref = p => ({
        on(_, cb) { if (p === '/adminSpeakers') push = cb; }, off() { }, once: () => Promise.resolve({ val: () => null }),
        child: id => ({
            update: d => { Object.assign(db[id], JSON.parse(JSON.stringify(d))); emit(); return Promise.resolve(); },
            set: d => { db[id] = JSON.parse(JSON.stringify(d)); emit(); return Promise.resolve(); }
        })
    });
    let n = 0; const out = {};
    const ctx = {
        console, setTimeout, clearTimeout, database: { ref }, fetch: () => Promise.resolve({ ok: true, json: () => ({}) }),
        document: { getElementById: el, addEventListener() { }, querySelectorAll: () => [], querySelector: () => null },
        Participation: require('../js/speaker-participation.js'), escapeHtml: s => String(s == null ? '' : s), speakerAvatar: () => '', sortOptionsHtml: () => '', sortList: l => l, renderSidebar() { },
        Contacts: { ready: true, merge: x => x, splitSpeaker: async (_, d) => d }, Toast: { success() { }, error() { }, info() { }, warning() { } },
        AdminAuth: { requireEdit: () => true }, logActivity() { }, uuid: () => 'new' + (++n), firebase: { database: { ServerValue: { TIMESTAMP: 1 } } },
        toOrderedArray: o => Object.entries(o || {}).map(([id, v]) => ({ ...v, id })),
        XLSX: { utils: { aoa_to_sheet: a => { out.rows = a; return {}; }, book_new: () => ({}), book_append_sheet() { } }, writeFile: (_, f) => { out.file = f; } }
    };
    ctx.window = ctx; vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/speakers.js'), 'utf8'), ctx);
    emit();
    return {
        ctx, els, out, el, html: () => els.spkBody.innerHTML,
        filter(role) { ctx.onSpkRoleFilter(''); if (role) ctx.onSpkRoleFilter(role, true); return [...els.spkBody.innerHTML.matchAll(/editSpeaker\('(.*?)'\)/g)].map(m => m[1]).sort(); }
    };
}
const seed = () => ({
    a: { nameKo: '김임원', roleExec: true }, b: { nameKo: '이좌장', roleModerator: true },
    c: { nameKo: '박일반' }, d: { nameKo: '최고문', roleAdvisor: true }, e: { nameKo: '정엠버', roleAmb: true }
});

test('체크 → 저장 → 재열기 유지 → 필터 → 해제', async () => {
    const db = seed(), r = load(db);
    assert.deepEqual(r.filter('invited'), []);   // 필드가 없으면 false
    r.filter('');
    r.ctx.editSpeaker('c');
    assert.equal(r.el('spkRoleInvited').checked, false);
    r.el('spkRoleInvited').checked = true;
    r.ctx.saveSpeaker(); await tick();
    assert.equal(db.c.roleInvited, true);
    r.ctx.editSpeaker('a'); assert.equal(r.el('spkRoleInvited').checked, false);
    r.ctx.editSpeaker('c'); assert.equal(r.el('spkRoleInvited').checked, true);
    assert.deepEqual(r.filter('invited'), ['c']);
    assert.match(r.html(), /asls-invited">초청연자</);
    r.el('spkRoleInvited').checked = false;
    r.ctx.saveSpeaker(); await tick();
    assert.equal(db.c.roleInvited, false);
    assert.deepEqual(r.filter('invited'), []);
});
test('신규 등록: 이전 체크가 남지 않고, 체크하면 저장', async () => {
    const db = seed(), r = load(db);
    r.el('spkRoleInvited').checked = true;
    r.ctx.openSpeakerModal();
    assert.equal(r.el('spkRoleInvited').checked, false);
    r.el('spkNameKo').value = '신규'; r.el('spkRoleInvited').checked = true;
    r.ctx.saveSpeaker(); await tick();
    assert.equal(db.new1.roleInvited, true);
    assert.deepEqual(r.filter('invited'), ['new1']);
});
test('ASLS 관계자 전체는 기존 그대로: 초청연자만인 사람은 제외', () => {
    const db = seed(); db.c.roleInvited = true; db.a.roleInvited = true;
    const r = load(db);
    assert.deepEqual(r.filter('asls'), ['a', 'b', 'd', 'e']);
    assert.deepEqual(r.filter('moderator'), ['b']);
    assert.deepEqual(r.filter('invited'), ['a', 'c']);
    assert.deepEqual(r.filter(''), ['a', 'b', 'c', 'd', 'e']);
});
test('검색어·참석 여부와 AND, 엑셀 ASLS 구분 열 포함', async () => {
    const db = seed(); db.c.roleInvited = true; db.a.roleInvited = true;
    const r = load(db); await tick();
    r.filter('invited');
    r.ctx.exportSpeakersExcel();
    assert.deepEqual([...r.out.rows].slice(1).map(x => x[5]), ['ASLS 임원, 초청연자', '초청연자']);
    assert.match(r.out.file, /^연자리스트_초청연자_/);
    vm.runInContext("SPK_SEARCH = '박'", r.ctx);
    assert.deepEqual(r.filter('invited'), ['c']);
    vm.runInContext("SPK_SEARCH = ''; CONFS = [{ id: 'k', title: 'T', speakerAttendance: { a: { status: 'yes' }, b: { status: 'yes' }, c: { status: 'no' } } }]; ATT_CONF_ID = 'k'; indexConfs(); ATT_FILTER = 'yes'", r.ctx);
    assert.deepEqual(r.filter('invited'), ['a']);
});
