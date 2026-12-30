// 실행: node --test scheduler/admin/test/speaker-delete-stays.test.js  (메모리 모의 DB — 운영 DB 미사용)
// 삭제한 연자가 '강의목록 → 연자 자동 반영'으로 되살아나지 않는지 실제 speakers.js 로 확인한다.
const test = require('node:test'), assert = require('node:assert'), vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
const tick = () => new Promise(ok => setTimeout(ok, 30));

// 페이지를 한 번 여는 것과 같다. db·confs 는 여러 번 열어도 공유된다.
async function open(db, confs) {
    const els = {}, el = id => els[id] || (els[id] = { style: {}, value: '', innerHTML: '', textContent: '', addEventListener() { }, classList: { add() { }, remove() { }, toggle() { } } });
    let push; const dialogs = [];
    const emit = () => push({ val: () => JSON.parse(JSON.stringify(db)) });
    const ref = p => ({
        on(_, cb) { if (p === '/adminSpeakers') push = cb; }, off() { },
        once: () => { const [, , id, f] = p.split('/'); return Promise.resolve({ val: () => (confs[id] || {})[f] || null }); },
        update: d => { assert.equal(p, '/adminSpeakers'); Object.assign(db, JSON.parse(JSON.stringify(d))); emit(); return Promise.resolve(); },
        child: id => ({ remove: () => { delete db[id]; emit(); return Promise.resolve(); } })
    });
    const ctx = {
        console, setTimeout, clearTimeout, database: { ref },
        fetch: () => Promise.resolve({ ok: true, json: () => Object.fromEntries(Object.keys(confs).map(k => [k, true])) }),
        document: { getElementById: el, addEventListener() { }, querySelectorAll: () => [], querySelector: () => null },
        Participation: require('../js/speaker-participation.js'), escapeHtml: s => String(s == null ? '' : s), speakerAvatar: () => '', sortOptionsHtml: () => '', sortList: l => l, renderSidebar() { },
        Contacts: { ready: true, merge: x => x }, Toast: { success() { }, error() { }, info() { }, warning() { } },
        AdminAuth: { requireEdit: () => true, canEdit: () => true, isAdmin: () => true, onReady() { } }, logActivity() { },
        uuid: () => require('node:crypto').randomUUID(), firebase: { database: { ServerValue: { TIMESTAMP: 1 } } },
        confirmDialog: async m => { dialogs.push(m); return true; },
        toOrderedArray: o => Object.entries(o || {}).map(([id, v]) => ({ ...v, id }))
    };
    ctx.window = ctx; vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/speakers.js'), 'utf8'), ctx);
    emit(); await tick();
    return { ctx, dialogs };
}
const names = db => Object.values(db).map(s => s.nameKo).sort();
const sp = (id, nameKo) => ({ id, nameKo, nameEn: '', affiliationKo: '', affiliationEn: '' });
const conf = (speakers, moderator) => ({ c1: { title: '추계', startDate: '2026-01-01', lecturePool: { l1: { speakers } }, rooms: { r1: { sessions: { s1: { moderator } } } } } });

test('실제 사례: 이름 표기가 다른 중복(Pual Han / Paul Han) 중 하나를 지우면 다시 열어도 안 살아남', async () => {
    const db = { typo: { nameKo: 'Pual Han' }, dup: { nameKo: 'Paul Han' } }, confs = conf([sp('dup', 'Paul Han')]);
    const before = JSON.stringify(confs);
    const p = await open(db, confs);
    await p.ctx.deleteSpeaker('dup'); await tick();
    assert.match(p.dialogs[0], /"Paul Han" 연자를 삭제할까요\? 강의·좌장에 배정된 연자입니다\(추계\)/);
    assert.deepEqual(names(db), ['Pual Han']);
    await open(db, confs); await open(db, confs);
    assert.deepEqual(names(db), ['Pual Han']);
    assert.equal(JSON.stringify(confs), before);   // 강의 데이터는 그대로
});
test('예전에 되살아난 레코드(강의는 삭제된 옛 id를 가리킴)도 지우면 끝, 좌장도 동일', async () => {
    const db = { revived: { nameKo: 'Paul Han', fromLecture: true } }, confs = conf([sp('old', 'Paul Han')], sp('old2', '김좌장'));
    const p = await open(db, confs);
    await p.ctx.deleteSpeaker('revived'); await tick();
    await open(db, confs);
    assert.deepEqual(names(db), []);
});
test('배정이 없으면 안내 문구 없이 묻고, 영문 이름만 있어도 이름을 표시', async () => {
    const db = { a: { nameKo: '', nameEn: 'Jane Doe' } };
    const p = await open(db, conf([]));
    await p.ctx.deleteSpeaker('a');
    assert.equal(p.dialogs[0], '"Jane Doe" 연자를 삭제할까요?');
});
test('엑셀로 들어온 id 없는 새 이름은 지금처럼 1명만 자동 추가', async () => {
    const db = { a: { nameKo: '기존' } }, confs = conf([sp('', '신규'), sp('', '신규'), sp('', '기존')], sp('', '새좌장'));
    await open(db, confs); await open(db, confs);
    assert.deepEqual(names(db), ['기존', '새좌장', '신규']);
});
