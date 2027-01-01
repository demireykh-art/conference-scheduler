// 실행: node --test scheduler/admin/test/uploads.test.js  (메모리 데이터 — 운영 DB·Storage 미사용, functions-speaker 에서 npm ci 필요)
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.join(__dirname, '../../..'), JS = path.join(__dirname, '../js');
const { _test: U } = require(path.join(ROOT, 'functions-speaker/uploads.js'));
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]), PDF = Buffer.from('%PDF-1.7 test file content');
const b64 = b => b.toString('base64');

function env(seed) {
    const data = Object.assign({
        '/users/ed/role': 'editor', '/users/wait/role': 'pending',
        '/adminConferences/conf1/title': '행사', '/adminConferences/conf2/title': '마감 행사', '/adminConferences/conf2/submitLocked': true,
        '/adminSpeakers/spk1/nameKo': '연자', '/adminSpeakers/spk2/nameEn': 'Speaker'
    }, seed);
    const files = [];
    const snap = v => ({ val: () => (v === undefined ? null : v), exists: () => v != null });
    return {
        files, data, now: Date.UTC(2027, 0, 1),
        db: { ref: p => ({
            once: async () => snap(data[p]), remove: async () => { delete data[p]; },
            transaction: async f => { const n = f(data[p] === undefined ? null : data[p]); if (n !== undefined) data[p] = n; return { committed: n !== undefined, snapshot: snap(data[p]) }; }
        }) },
        bucket: { name: 'b', file: p => ({ save: async (buf, o) => { files.push({ p, size: buf.length, o }); } }) }
    };
}
const code = c => e => e.code === c;

test('연자 사진: 관리자·편집자만 올릴 수 있다', async () => {
    const e = env(), d = { speakerId: 'spk1', file: b64(JPG) };
    await assert.rejects(U.speakerPhoto(e, null, d), code('permission-denied'));
    await assert.rejects(U.speakerPhoto(e, { uid: 'wait' }, d), code('permission-denied'));
    await assert.rejects(U.speakerPhoto(e, { uid: 'none' }, d), code('permission-denied'));
    assert.equal(e.files.length, 0);
    const r = await U.speakerPhoto(e, { uid: 'ed' }, d);
    assert.equal(e.files[0].p, 'speakerPhotos/spk1.jpg');
    assert.match(r.url, /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/b\/o\/speakerPhotos%2Fspk1\.jpg\?alt=media&token=[\w-]{36}$/);
});
test('연자 사진: 형식·용량·ID 확인', async () => {
    const e = env(), a = { uid: 'ed' };
    await assert.rejects(U.speakerPhoto(e, a, { speakerId: 'spk1', file: b64(PDF) }), code('invalid-argument'));
    await assert.rejects(U.speakerPhoto(e, a, { speakerId: '../x/y', file: b64(JPG) }), code('invalid-argument'));
    await assert.rejects(U.speakerPhoto(e, a, { speakerId: 'spk1', file: b64(Buffer.concat([JPG, Buffer.alloc(5 * 1024 * 1024)])) }), code('invalid-argument'));
    assert.equal(e.files.length, 0);
});
test('제출 첨부: 정상 파일은 추측할 수 없는 경로에 저장', async () => {
    const e = env();
    for (const [sid, kind, f] of [['spk1', 'ticket', JPG], ['spk2', 'cv', PDF], ['spk1', 'lec0_abstract', PDF]])
        assert.match((await U.tripFile(e, '1.1.1.1', { confId: 'conf1', speakerId: sid, kind, file: b64(f) })).url, /^https:\/\//);
    assert.match(e.files[1].p, /^tripUploads\/[0-9a-f-]{36}\/cv\.pdf$/);
    assert.notEqual(e.files[0].p.split('/')[1], e.files[1].p.split('/')[1]);
});
test('제출 첨부: 형식·종류·행사·연자·마감·용량 확인', async () => {
    const e = env(), ok = { confId: 'conf1', speakerId: 'spk1', kind: 'cv', file: b64(PDF) };
    const bad = [[{ file: b64(Buffer.from('<html><body>page</body></html>')) }, 'invalid-argument'], [{ file: b64(Buffer.from('<svg xmlns="x"></svg>')) }, 'invalid-argument'],
        [{ file: '' }, 'invalid-argument'], [{ kind: '../cv' }, 'invalid-argument'], [{ confId: 'a/b/c' }, 'invalid-argument'],
        [{ confId: 'nope' }, 'not-found'], [{ speakerId: 'nope' }, 'not-found'], [{ confId: 'conf2' }, 'failed-precondition'],
        [{ file: b64(Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)])) }, 'invalid-argument']];
    for (const [o, c] of bad) await assert.rejects(U.tripFile(e, '1.1.1.1', { ...ok, ...o }), code(c), JSON.stringify(Object.keys(o)));
    assert.equal(e.files.length, 0);
});
test('제출 첨부: 하루 개수 제한', async () => {
    const ok = { confId: 'conf1', speakerId: 'spk1', kind: 'cv', file: b64(PDF) };
    let e = env();
    for (let i = 0; i < U.LIMIT.pair; i++) await U.tripFile(e, 'ip' + i, ok);
    await assert.rejects(U.tripFile(e, 'x', ok), code('resource-exhausted'));
    assert.equal(e.files.length, U.LIMIT.pair);
    e = env({ '/uploadQuota/2027-01-01/total': U.LIMIT.total });
    await assert.rejects(U.tripFile(e, 'x', ok), code('resource-exhausted'));
    e = env({ '/uploadQuota/2026-12-30/total': 5 });
    await U.tripFile(e, 'x', ok);
    assert.equal(e.data['/uploadQuota/2026-12-30'], undefined);
    assert.ok(!JSON.stringify(e.data).includes('"x"'), '접속 주소를 그대로 남기지 않음');
});

test('화면: 사진·첨부는 서버 함수로 보내고 Storage 에 직접 쓰지 않는다', () => {
    const c = fs.readFileSync(path.join(JS, 'admin-common.js'), 'utf8'), t = fs.readFileSync(path.join(JS, 'trip-submit.js'), 'utf8');
    assert.ok(c.includes('/uploadSpeakerPhoto`') && !c.includes("storage.ref('speakerPhotos"));
    assert.ok(t.includes('/uploadTripFile`') && !t.includes('storage.ref('));
});
test('부스 혜택 템플릿: 로그인 전 기본값 → 승인 계정 로그인 후 다시 읽기', async () => {
    const src = fs.readFileSync(path.join(JS, 'admin-auth.js'), 'utf8').match(/window\.onBoothTemplate = function[\s\S]*?\n\};/)[0];
    let allow = false, on = null; const log = [], AdminAuth = { role: null };
    const ctx = vm.createContext({ window: {}, AdminAuth, document: { addEventListener: (_, f) => { on = f; }, removeEventListener: () => { on = null; } },
        database: { ref: () => ({ once: () => (allow ? Promise.resolve('T') : Promise.reject(new Error('denied'))) }) } });
    vm.runInContext(src, ctx);
    ctx.window.onBoothTemplate(v => log.push(v), () => log.push('default'));
    await new Promise(r => setTimeout(r, 5)); assert.deepEqual(log, ['default']);
    AdminAuth.role = 'pending'; on(); assert.ok(on);
    allow = true; AdminAuth.role = 'editor'; on(); await new Promise(r => setTimeout(r, 5));
    assert.deepEqual(log, ['default', 'T']); assert.equal(on, null);
});
test('편집자 자동 승인: 로그인 시스템의 인증된 이메일로만 계정을 찾는다', () => {
    const s = fs.readFileSync(path.join(ROOT, 'functions-speaker/index.js'), 'utf8');
    const g = s.slice(s.indexOf("d.action === 'grantEditor'"), s.indexOf("d.action === 'list'"));
    assert.ok(g.includes('getUserByEmail(email)') && g.includes('acc.emailVerified') && !g.includes("orderByChild('email')"));
});
