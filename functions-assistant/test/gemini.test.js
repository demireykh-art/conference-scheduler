// Gemini 호출부 — fetch 는 스텁. 네트워크를 쓰지 않는다
const test = require('node:test'), assert = require('node:assert');
delete process.env.GEMINI_MODEL;   // 개발자 셸 설정과 무관하게 기본 모델을 시험한다
const gemini = require('../lib/gemini');
const ctx = { confTitles: ['A'], grades: ['GOLD'] };
const ok = v => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(v) }] } }] }) });
const run = async replies => {
  const urls = [], f = async u => { urls.push(u); const r = replies[urls.length - 1]; if (r instanceof Error) throw r; return r; };
  return { urls, p: gemini('k', f)('x', ctx) };
};
test('첫 모델이 성공하면 한 번만 호출한다', async () => {
  const { urls, p } = await run([ok({ action: 'guide_howto' })]);
  assert.equal((await p).action, 'guide_howto'); assert.equal(urls.length, 1); assert.match(urls[0], /lite/);
});
test('혼잡(503)·시간 초과·깨진 응답이면 다음 모델로 넘어간다', async () => {
  for (const bad of [{ ok: false, status: 503 }, new Error('timeout'), { ok: true, json: async () => ({}) }]) {
    const { urls, p } = await run([bad, ok({ action: 'guide_howto' })]);
    assert.equal((await p).action, 'guide_howto'); assert.equal(urls.length, 2); assert.notEqual(urls[0], urls[1]);
  }
});
test('모두 실패하면 오류를 던져 규칙 해석으로 폴백하게 한다', async () => {
  const { urls, p } = await run([{ ok: false, status: 503 }, { ok: false, status: 429 }]);
  await assert.rejects(p, /429/); assert.equal(urls.length, 2);
});
