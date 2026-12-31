// 실행: node --test scheduler/admin/test/speaker-role-multiselect.test.js  (메모리 모의 DB — 운영 DB 미사용)
// 전체 연자 리스트의 ASLS 구분 다중선택 필터: OR 조합·중복 없음·검색/참석 AND·카운트·엑셀·열고 닫기·초기화
const test = require('node:test'), assert = require('node:assert'), vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');

const DB = {
    a: { nameKo: '김임원', roleExec: true, roleAmb: true },   // 여러 구분을 가진 연자
    b: { nameKo: '이좌장', roleModerator: true },
    c: { nameKo: '박일반' },                                  // 미분류
    d: { nameKo: '최고문', roleAdvisor: true },
    e: { nameKo: '정엠버', roleAmb: true },
    f: { nameKo: '박초청', roleInvited: true }
};

function load() {
    const els = {}, docOn = {}, out = {};
    const mk = id => {
        const on = {}, attrs = {};
        return {
            id, on, attrs, style: {}, value: '', innerHTML: '', textContent: '', hidden: id === 'spkRoleList' || id === 'spkRoleReset', focused: 0,
            addEventListener(t, f) { on[t] = f; }, setAttribute(k, v) { attrs[k] = v; }, focus() { this.focused++; },
            contains: t => ['spkRoleBox', 'spkRoleFilter', 'spkRoleList', 'spkRoleReset'].includes(t && t.id),
            classList: { add() { }, remove() { }, toggle() { } }
        };
    };
    const el = id => els[id] || (els[id] = mk(id));
    // 목록 innerHTML 의 체크박스를 읽어 체크 상태를 흉내낸다
    let boxes;
    const inputs = () => boxes || (boxes = [...el('spkRoleList').innerHTML.matchAll(/value="(.*?)"/g)].map(m => ({ value: m[1], checked: false })));
    let push;
    const ctx = {
        console, setTimeout, clearTimeout, fetch: () => Promise.resolve({ ok: true, json: () => ({}) }),
        database: { ref: p => ({ on(_, cb) { if (p === '/adminSpeakers') push = cb; }, off() { }, once: () => Promise.resolve({ val: () => null }) }) },
        document: {
            getElementById: el, querySelector: () => null, querySelectorAll: q => q === '#spkRoleList input' ? inputs() : [],
            addEventListener(t, f) { (docOn[t] = docOn[t] || []).push(f); }
        },
        Participation: require('../js/speaker-participation.js'), escapeHtml: s => String(s == null ? '' : s), speakerAvatar: () => '', sortOptionsHtml: () => '', sortList: l => l, renderSidebar() { },
        Contacts: { ready: true, merge: x => x }, Toast: { success(m) { out.toast = m; }, error() { }, info() { }, warning() { } },
        AdminAuth: { requireEdit: () => true, isAdmin: () => true }, logActivity() { },
        toOrderedArray: o => Object.entries(o || {}).map(([id, v]) => ({ ...v, id })),
        XLSX: { utils: { aoa_to_sheet: a => { out.rows = a; return {}; }, book_new: () => ({}), book_append_sheet() { } }, writeFile: (_, f) => { out.file = f; } }
    };
    ctx.window = ctx; vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/speakers.js'), 'utf8'), ctx);
    push({ val: () => JSON.parse(JSON.stringify(DB)) });
    return {
        ctx, el, out, run: code => vm.runInContext(code, ctx),
        fire: (t, e) => (docOn[t] || []).forEach(f => f(e)),
        pick(...roles) { ctx.onSpkRoleFilter(''); roles.forEach(r => ctx.onSpkRoleFilter(r, true)); },
        ids: () => [...el('spkBody').innerHTML.matchAll(/editSpeaker\('(.*?)'\)/g)].map(m => m[1]).sort(),   // 중복은 지우지 않고 순서만 맞춘다
        text: () => el('spkRoleText').textContent, count: () => el('spkShownCount').textContent,
        checked: () => inputs().filter(i => i.checked).map(i => i.value)
    };
}

test('옵션 7개 유지, 기본값은 미선택 = 전체 연자(미분류 포함)', () => {
    const r = load();
    assert.deepEqual([...r.el('spkRoleList').innerHTML.matchAll(/value="(.*?)".*?> (.*?)<\/label>/g)].map(m => [m[1], m[2]]), [
        ['', '전체 연자'], ['asls', '⭐ ASLS 관계자 전체'], ['amb', '엠베서더'], ['exec', 'ASLS 임원'],
        ['advisor', 'ASLS 고문'], ['moderator', '좌장(사회 가능)'], ['invited', '초청연자']]);
    assert.equal(r.text(), '전체 연자');
    assert.deepEqual(r.checked(), ['']);
    assert.equal(r.el('spkRoleReset').hidden, true);
    assert.deepEqual(r.ids(), ['a', 'b', 'c', 'd', 'e', 'f']);
});
test('1개 선택: 해당 구분만, 버튼에 라벨', () => {
    const r = load(); r.pick('amb');
    assert.deepEqual(r.ids(), ['a', 'e']);
    assert.equal(r.text(), '엠베서더');
    assert.deepEqual(r.checked(), ['amb']);
    assert.equal(r.el('spkRoleReset').hidden, false);
});
test('2개 이상은 OR, 여러 구분을 가진 연자도 1행, 체크 해제하면 좁혀진다', () => {
    const r = load(); r.pick('exec', 'amb');
    assert.deepEqual(r.ids(), ['a', 'e']);
    assert.equal(r.text(), '엠베서더 외 1건');   // 누른 순서와 무관하게 목록 순서
    r.ctx.onSpkRoleFilter('invited', true);
    assert.deepEqual(r.ids(), ['a', 'e', 'f']);
    assert.equal(r.text(), '엠베서더 외 2건');
    r.ctx.onSpkRoleFilter('amb', false);
    assert.deepEqual(r.ids(), ['a', 'f']);
});
test('관계자 전체 + 개별 옵션: 중복 행 없음, 미분류 제외', () => {
    const r = load(); r.pick('asls', 'amb', 'exec');
    assert.deepEqual(r.ids(), ['a', 'b', 'd', 'e']);
    r.ctx.onSpkRoleFilter('invited', true);
    assert.deepEqual(r.ids(), ['a', 'b', 'd', 'e', 'f']);
});
test('검색·참석 여부와 AND, 표시 인원 카운트 반영', () => {
    const r = load(); r.pick('amb', 'invited');
    assert.equal(r.count(), 3);
    assert.equal(r.el('spkCount').textContent, 6);
    r.el('spkSearch').on.input({ target: { value: '박' } });
    assert.deepEqual(r.ids(), ['f']);   // 박일반(미분류)은 제외
    assert.equal(r.count(), 1);
    r.el('spkSearch').on.input({ target: { value: '' } });
    r.run("CONFS = [{ id: 'k', title: 'T', speakerAttendance: { a: { status: 'yes' }, b: { status: 'yes' }, e: { status: 'no' } } }]; ATT_CONF_ID = 'k'; indexConfs(); ATT_FILTER = 'yes'; renderSpeakers()");
    assert.deepEqual(r.ids(), ['a']);
});
test('엑셀: 화면과 같은 명단, 파일명 태그는 요약', () => {
    const r = load(); r.run("CONFS_STATE = 'ready'");
    const names = () => [...r.out.rows].slice(1).map(x => x[0]);
    r.pick('moderator', 'invited'); r.ctx.exportSpeakersExcel();
    assert.deepEqual(names(), ['박초청', '이좌장']);
    assert.match(r.out.file, /^연자리스트_좌장외1건_\d{8}\.xlsx$/);
    assert.equal(r.out.toast, '엑셀 2명 다운로드 (좌장 외 1건)');
    r.pick('asls'); r.ctx.exportSpeakersExcel();
    assert.match(r.out.file, /^연자리스트_ASLS관계자_\d{8}\.xlsx$/);
    r.pick(); r.ctx.exportSpeakersExcel();
    assert.equal(names().length, 6);
    assert.match(r.out.file, /^연자리스트_\d{8}\.xlsx$/);
});
test('버튼으로 열고, 안쪽 클릭은 유지, 바깥 클릭·Esc 로 닫힘', () => {
    const r = load(), list = r.el('spkRoleList'), btn = r.el('spkRoleFilter');
    btn.on.click(); assert.equal(list.hidden, false); assert.equal(btn.attrs['aria-expanded'], 'true');
    r.fire('pointerdown', { target: list }); assert.equal(list.hidden, false);
    r.fire('pointerdown', { target: { id: 'other' } }); assert.equal(list.hidden, true); assert.equal(btn.attrs['aria-expanded'], 'false');
    btn.on.click(); r.fire('keydown', { key: 'a' }); assert.equal(list.hidden, false);
    r.fire('keydown', { key: 'Escape' }); assert.equal(list.hidden, true); assert.equal(btn.focused, 1);
    btn.on.click(); btn.on.click(); assert.equal(list.hidden, true);
});
test('초기화 버튼과 전체 연자 항목: 한 번에 전체로', () => {
    for (const reset of [r => r.ctx.clearSpkRoles(), r => r.ctx.onSpkRoleFilter('', false)]) {
        const r = load(); r.pick('amb', 'invited'); reset(r);
        assert.equal(r.ids().length, 6); assert.equal(r.text(), '전체 연자');
        assert.deepEqual(r.checked(), ['']); assert.equal(r.el('spkRoleReset').hidden, true);
    }
});
