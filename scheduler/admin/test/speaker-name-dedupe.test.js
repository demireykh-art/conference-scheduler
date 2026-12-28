// 실행: node --test scheduler/admin/test/speaker-name-dedupe.test.js  (모의 DB, 쓰기 호출 시 실패)
// 실제 speakers.js 를 그대로 올려 연자 표와 엑셀 출력을 확인한다.
const test = require('node:test'), assert = require('node:assert'), vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');

function load(speakers) {
    const els = {}, el = id => els[id] || (els[id] = { style: {}, value: '', innerHTML: '', textContent: '', addEventListener() { }, classList: { add() { }, remove() { }, toggle() { } } });
    const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const deny = () => { throw new Error('DB 쓰기 금지'); };
    const data = JSON.parse(JSON.stringify(speakers));
    let onSpeakers;   // 실제 Firebase 처럼 스크립트 로드가 끝난 뒤 전달
    const ref = p => ({
        on(_, cb) { if (p === '/adminSpeakers') onSpeakers = cb; }, off() { },
        once: () => Promise.resolve({ val: () => null }), set: deny, update: deny, push: deny, remove: deny
    });
    const out = {};
    const ctx = {
        console, setTimeout, clearTimeout, database: { ref }, fetch: () => Promise.resolve({ ok: true, json: () => ({}) }),
        document: { getElementById: el, addEventListener() { }, querySelectorAll: () => [], querySelector: () => null },
        Participation: require('../js/speaker-participation.js'), escapeHtml: esc, speakerAvatar: () => '', sortOptionsHtml: () => '', sortList: l => l, renderSidebar: () => '',
        Contacts: { ready: true, merge: x => x }, Toast: { success() { }, error() { } },
        toOrderedArray: o => Object.entries(o).map(([id, v]) => ({ ...v, id })),
        XLSX: { utils: { aoa_to_sheet: a => { out.rows = a; return {}; }, book_new: () => ({}), book_append_sheet() { } }, writeFile() { } }
    };
    ctx.window = ctx; vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/speakers.js'), 'utf8'), ctx);
    onSpeakers({ val: () => data });
    const texts = cls => [...els.spkBody.innerHTML.matchAll(new RegExp(`<div class="${cls}">(.*?)</div>`, 'g'))]
        .map(m => [...m[1].matchAll(/<span[^>]*>(.*?)<\/span>/g)].map(x => x[1]));
    return { ctx, out, data, name: () => texts('spk-l1'), aff: () => texts('spk-l2'), html: () => els.spkBody.innerHTML };
}
const one = (nameKo, nameEn, affiliationKo, affiliationEn) => { const r = load({ x: { nameKo, nameEn, affiliationKo, affiliationEn } }); return [r.name()[0], r.aff()[0]]; };

test('원장님 예시 3건: 동일한 이름·소속은 1개만', () => {
    assert.deepEqual(one('김범준', 'Beomjoon Kim', 'The University of Tokyo, Japan', 'The University of Tokyo, Japan'), [['김범준', 'Beomjoon Kim'], ['The University of Tokyo, Japan']]);
    assert.deepEqual(one('Akiko Imaizumi', 'Akiko Imaizumi', 'Japan', 'Japan'), [['Akiko Imaizumi'], ['Japan']]);
    assert.deepEqual(one('Janet Lee', 'Janet Lee', 'Seoul Aesthetic, Hong Kong', 'Seoul Aesthetic, Hong Kong'), [['Janet Lee'], ['Seoul Aesthetic, Hong Kong']]);
});
test('대소문자·앞뒤 공백·연속 공백 차이는 같은 값, 국문 칸 값을 표시', () => {
    assert.deepEqual(one('Janet Lee', ' JANET  lee ', 'Japan', 'japan '), [['Janet Lee'], ['Japan']]);
});
test('한쪽만 있으면 그 값 1개, 둘 다 없으면 -', () => {
    assert.deepEqual(one('김하나', '', 'A의원', undefined), [['김하나'], ['A의원']]);
    assert.deepEqual(one('', 'Akiko Imaizumi', '  ', 'Japan'), [['Akiko Imaizumi'], ['Japan']]);
    assert.deepEqual(one('김하나', '김하나', '', null), [['김하나'], ['-']]);
});
test('서로 다른 한/영은 둘 다 표시', () => {
    assert.deepEqual(one('유경훈', 'Kyunghoon Yoo', '루미의원', 'Lumi Clinic'), [['유경훈', 'Kyunghoon Yoo'], ['루미의원', 'Lumi Clinic']]);
});
test('국적 열은 소속과 같아도 유지, 원본·엑셀은 국문/영문 그대로', async () => {
    const src = { x: { nameKo: 'Akiko Imaizumi', nameEn: 'Akiko Imaizumi', affiliationKo: 'Japan', affiliationEn: 'Japan', nationalityKo: 'Japan' } };
    const r = load(src);
    assert.match(r.html(), /data-label="국적">Japan</);
    await new Promise(ok => setTimeout(ok, 20));   // 행사 정보 로딩 완료 대기
    r.ctx.exportSpeakersExcel();
    assert.deepEqual([...r.out.rows[1]].slice(0, 5), ['Akiko Imaizumi', 'Akiko Imaizumi', 'Japan', 'Japan', 'Japan']);
    assert.deepEqual(r.data, src);
});
