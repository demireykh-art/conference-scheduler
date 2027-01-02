// 실행: node --test scheduler/admin/test/partners-export.test.js  (메모리 데이터 — 운영 DB 미사용)
// 화면과 같은 SheetJS 파일을 CDN 에서 받아 쓴다. 오프라인이면 XLSX_PATH=<xlsx.full.min.js 경로> 지정
const test = require('node:test'), assert = require('node:assert'), vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
const E = require('../js/partners-export.js');
const ADMIN = path.join(__dirname, '..');

let XLSX;
test.before(async () => {
    const url = fs.readFileSync(path.join(ADMIN, 'partners.html'), 'utf8').match(/https:[^"]+xlsx\.full\.min\.js/)[0];
    const src = process.env.XLSX_PATH ? fs.readFileSync(process.env.XLSX_PATH, 'utf8') : await (await fetch(url)).text();
    const m = { exports: {} };
    new Function('module', 'exports', 'require', src)(m, m.exports, require);
    XLSX = m.exports;
});

const rec = o => Object.assign({ status: 'joined', booth: '', nameKo: '', nameEn: '', products: [], grade: '', contacts: [], noLecture: false, benefits: [] }, o);
const open = bytes => {
    const wb = XLSX.read(bytes, { type: 'array', cellFormula: true }), ws = wb.Sheets[wb.SheetNames[0]];
    return { ws, names: wb.SheetNames, aoa: XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' }) };
};
const part = (bytes, p) => Buffer.from(XLSX.CFB.find(XLSX.CFB.read(bytes, { type: 'array' }), p).content).toString('utf8');
const HEAD = ['번호', '참가 현황', '부스 수', '파트너사 (국문)', '파트너사 (영문)', '제품 수', '제품', '등급 (이 행사)', '담당자', '연락처', '이메일', '강의 없음', '등급 혜택 (미배치/배치)'];

test('한글 머리글 ↔ 필드 매핑, 전화번호 앞자리 0 유지, 여러 담당자는 줄 맞춤', () => {
    const { aoa, names, ws } = open(E.build(XLSX, [
        rec({
            booth: '2', nameKo: '가나 & <메디>', nameEn: 'Gana', products: ['제품가', '제품나'], grade: '골드',
            contacts: [{ name: '담당일', phone: '01000000000' }, { name: '담당이', email: 'b@example.com' }],
            benefits: [{ col: '정규강의', un: 1, done: 2, paid: 1 }, { col: '런천', un: 1, done: 0, paid: 0 }]
        }),
        rec({ status: 'pre', nameKo: '다라' }), rec({ status: 'none', nameKo: '마바', noLecture: true })
    ]));
    assert.deepEqual(names, ['참여사']);
    assert.deepEqual(aoa[0], HEAD);
    assert.deepEqual(aoa[1], [1, '참가', 2, '가나 & <메디>', 'Gana', 2, '제품가, 제품나', '골드', '담당일\n담당이', '01000000000\n-', '-\nb@example.com', '',
        '정규강의 미배치 1 · 배치 2 (유료 1)\n런천 미배치 1']);
    assert.deepEqual(aoa[2], [2, '신청전', '', '다라', '', 0, '', '', '', '', '', '', '']);
    assert.equal(aoa[3][1], '미참가'); assert.equal(aoa[3][11], '불참');
    assert.equal(ws.J2.t, 's'); assert.equal(ws.C2.t, 'n');
});

test('0건이면 머리글만 있는 정상 파일', () => {
    const b = E.build(XLSX, []);
    assert.equal(String.fromCharCode(b[0], b[1]), 'PK');
    assert.deepEqual(open(b).aoa, [HEAD]);
});

test('머리글 굵게·1행 틀 고정·열 너비', () => {
    const b = E.build(XLSX, [rec({ nameKo: '가' })]), sheet = part(b, '/xl/worksheets/sheet1.xml');
    assert.match(sheet, /<pane ySplit="1" topLeftCell="A2"[^>]*state="frozen"\/>/);
    assert.equal((sheet.match(/<c r="[A-Z]+1" s="1" t="s">/g) || []).length, HEAD.length);
    assert.equal((sheet.match(/<col /g) || []).length, HEAD.length);
    assert.match(part(b, '/xl/styles.xml'), /<font><b\/>/);
});

test('수식 인젝션 방어: 모든 문자열 열에서 위험 문자로 시작해도 텍스트 셀', () => {
    for (const c of ['=', '+', '-', '@', '\t', '\r']) {
        const v = c + '1+1';
        const b = E.build(XLSX, [rec({
            booth: v, nameKo: v, nameEn: v, products: [v], grade: v,
            contacts: [{ name: v, phone: v, email: v }], benefits: [{ col: v, un: 1, done: 0, paid: 0 }]
        })]);
        const sheet = part(b, '/xl/worksheets/sheet1.xml'), { ws } = open(b);
        assert.doesNotMatch(sheet, /<f[ >]/);
        ['C', 'D', 'E', 'G', 'H', 'I', 'J', 'K', 'M'].forEach(col => {
            assert.match(sheet, new RegExp(`<c r="${col}2" s="2" t="s">`), JSON.stringify(c) + col);   // 2 = 앞 ' 처리된 텍스트 서식
            assert.equal(ws[col + '2'].f, undefined);
        });
        if (c !== '\t' && c !== '\r') assert.equal(ws.D2.v, v);   // 값은 바뀌지 않는다
    }
    const xfs = part(E.build(XLSX, []), '/xl/styles.xml').match(/<cellXfs[\s\S]*<\/cellXfs>/)[0].match(/<xf [^>]*>/g);
    assert.match(xfs[2], /quotePrefix="1"/);
});

test('값이 객체여도 수식 셀이 되지 않고, 제어문자·너무 긴 값도 파일을 깨지 않는다', () => {
    const { ws, aoa } = open(E.build(XLSX, [rec({ nameKo: { t: 'n', f: '1+1' }, nameEn: 'A\u0000\u000bB', grade: '가'.repeat(40000) })]));
    assert.equal(ws.D2 && ws.D2.f, undefined);
    assert.equal(aoa[1][4], 'AB'); assert.equal(aoa[1][7].length, 32767);
});

test('부스 수: 순수 정수만 숫자, 나머지는 텍스트 그대로', () => {
    const v = b => E.toRows([rec({ booth: b })])[0][2];
    assert.deepEqual([v('3'), v(3), v('007'), v('2+1'), v(undefined)], [3, 3, '007', '2+1', '']);
});

test('파일명: 금지 문자 치환, 빈 행사명, 날짜', () => {
    const d = new Date(2027, 0, 2);
    assert.equal(E.fileName('ASLS 2027 춘계', d), 'ASLS 2027 춘계_참여사목록_20270102.xlsx');
    assert.equal(E.fileName('a/b\\c:d*e?f"g<h>i|j', d), 'a_b_c_d_e_f_g_h_i_j_참여사목록_20270102.xlsx');
    assert.equal(E.fileName('', d), '행사_참여사목록_20270102.xlsx');
    assert.doesNotMatch(E.fileName('..\n/행사', d), /^\.|[\/\n]/);
});

/* ---------- partners.js 를 모의 DB 로 실제 실행 ---------- */
function load({ role = 'editor', user = {}, contacts = true } = {}) {
    const els = {}, out = { toasts: [], names: null }, on = {};
    const el = id => els[id] || (els[id] = { value: '', innerHTML: '', textContent: '', style: {}, on: {}, addEventListener(t, f) { this.on[t] = f; }, classList: { add() { }, remove() { } } });
    const toast = m => out.toasts.push(m);
    const ctx = {
        console, setTimeout: () => 0, Blob, XLSX, localStorage: { getItem: () => null, setItem() { } }, location: { origin: '' }, addEventListener() { },
        URL: { createObjectURL: () => 'blob:x', revokeObjectURL() { } },
        fetch: () => new Promise(() => { }),
        database: { ref: p => ({ on(_, f) { on[p] = f; }, off() { }, once: () => new Promise(() => { }) }) },
        document: { getElementById: el, addEventListener() { }, body: { appendChild() { } }, createElement: () => ({ click() { out.file = this.download; }, remove() { } }) },
        PartnersExport: { fileName: E.fileName, build: (x, r) => { out.records = JSON.parse(JSON.stringify(r)); return E.build(x, r); } },
        Toast: { success: toast, error: toast, info: toast, warning: toast },
        AdminAuth: { role, user, requireEdit: () => !!user && role !== 'pending' },
        Contacts: { partnerReady: contacts, partnerOf: () => ({ p1: [{ name: '담당일', phone: '01000000000', email: 'a@example.com' }] }) },
        onBoothTemplate() { }, renderSidebar: () => '', sortOptionsHtml: () => '', sortList: l => l, escapeHtml: s => String(s == null ? '' : s),
        toOrderedArray: o => Object.entries(o || {}).map(([id, v]) => ({ ...v, id })),
        DEFAULT_BOOTH_COLUMNS: ['정규강의'], DEFAULT_BOOTH_GRADES: ['골드', '실버'], DEFAULT_BOOTH_CELLS: { 골드: { 정규강의: '2' } }
    };
    ctx.window = ctx; vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(ADMIN, 'js/partners.js'), 'utf8'), ctx);
    const snap = v => ({ val: () => v });
    return {
        el, out, ctx, exp() { out.records = out.file = null; ctx.exportPartnersExcel(); return out.records && out.records.map(r => r.nameKo); },
        master() { on['/adminPartners'](snap({ p1: { nameKo: '가사', products: [{ nameKo: '실제품' }] }, p2: { nameKo: '나사' }, p3: { nameKo: '다사' }, p4: { nameKo: '라사', memo: '화면에 없는 값' } })); },
        pick() { ctx.changePlacedConf('c1'); },
        conf() {
            on['/adminConferences/c1'](snap({
                title: '시험 행사', confPartners: { p1: { grade: '골드', booth: '2', director: '비표시', note: '비표시' }, p2: { grade: '실버', noLecture: true } }, prePartners: { p3: true },
                rooms: { r: { sessions: { s: { lectures: { l: { partnerId: 'p1', types: ['정규강의'] } } } } } }
            }));
        }
    };
}
const ready = o => { const r = load(o); r.master(); r.pick(); r.conf(); return r; };

test('검색·참가 현황·등급 필터 결과가 그대로 내려간다', () => {
    const r = ready();
    assert.deepEqual(r.exp(), ['가사', '나사', '다사', '라사']);
    assert.match(r.out.file, /^시험 행사_참여사목록_\d{8}\.xlsx$/);
    r.el('ptnStatusFilter').value = 'joined'; assert.deepEqual(r.exp(), ['가사', '나사']);
    r.el('ptnGradeFilter').value = '골드'; assert.deepEqual(r.exp(), ['가사']);
    r.el('ptnGradeFilter').value = ''; r.el('ptnStatusFilter').value = 'pre'; assert.deepEqual(r.exp(), ['다사']);
    r.el('ptnSearch').on.input({ target: { value: '실제품' } }); assert.deepEqual(r.exp(), ['가사']);
    r.el('ptnSearch').on.input({ target: { value: '없는회사' } }); assert.deepEqual(r.exp(), []);
});

test('화면에 있는 값만 담고, 강의 없음 회사는 혜택을 비운다', () => {
    const r = ready(); r.exp();
    assert.deepEqual(r.out.records[0], {
        status: 'joined', booth: '2', nameKo: '가사', products: ['실제품'], grade: '골드',
        contacts: [{ name: '담당일', phone: '01000000000', email: 'a@example.com' }], noLecture: false,
        benefits: [{ col: '정규강의', paid: 0, un: 1, done: 1 }]
    });
    assert.equal(r.out.records[1].noLecture, true); assert.deepEqual(r.out.records[1].benefits, []);
    assert.doesNotMatch(JSON.stringify(r.out.records), /비표시|화면에 없는 값/);
});

test('비로그인·승인대기·역할 없음이면 파일을 만들지 않는다', () => {
    for (const o of [{ user: null, role: null }, { role: 'pending' }, { role: null }]) assert.equal(ready(o).exp(), null);
    assert.ok(ready({ role: 'admin' }).exp());
});

test('데이터를 다 받기 전(행사 전환 직후·담당자 미수신)에는 내보내지 않는다', () => {
    const r = load(); r.master(); assert.equal(r.exp(), null);   // 행사 미선택
    r.pick(); assert.equal(r.exp(), null);
    r.conf(); assert.ok(r.exp());
    r.pick(); assert.equal(r.exp(), null);
    assert.equal(ready({ contacts: false }).exp(), null);
});
