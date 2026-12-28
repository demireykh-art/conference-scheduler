// 실제 함수 진입점의 권한 검사 — DB 는 메모리 스텁
process.env.GEMINI_API_KEY = '';
process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: 'demo-test', databaseURL: 'http://127.0.0.1:1' });
const test = require('node:test'), assert = require('node:assert'), admin = require('firebase-admin');
const roles = { ed: { role: 'editor' }, wait: { role: 'pending' } };
const db = () => ({ ref: p => ({ once: async () => ({ val: () => roles[String(p).split('/')[1]] || null }), update: async () => { throw new Error('쓰기 금지'); }, push: () => ({ key: 'k' }) }) });
Object.defineProperty(admin, 'database', { value: db });
const fns = require('../index.js');
const call = (f, uid, data) => fns[f].run({ data, auth: uid ? { uid } : undefined });
for (const f of ['adminAssistantPlan', 'adminAssistantApply']) {
  test(`${f}: 비로그인·승인대기·미등록 차단`, async () => {
    await assert.rejects(call(f, null, { text: 'x' }), e => e.code === 'unauthenticated');
    await assert.rejects(call(f, 'wait', { text: 'x' }), e => e.code === 'permission-denied');
    await assert.rejects(call(f, 'ghost', { undoOpId: 'k' }), e => e.code === 'permission-denied');
  });
}
test('편집자는 권한 검사를 통과한다(허용되지 않은 작업은 별도로 거부)', async () => {
  await assert.rejects(call('adminAssistantApply', 'ed', { action: 'delete_all' }), /허용되지 않은 작업/);
});
