/**
 * 사용법 도움말 봇 (codebase: help) — 설명: docs/HELP_BOT.md
 * helpChat: 로그인 확인(401) → 권한 확인(403) → 입력 확인(400) → 횟수 제한(429) → 매뉴얼 근거 답변
 * 관리자 AI 도우미(functions-assistant)와 코드·배포가 분리되어 있다.
 */
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const admin = require('firebase-admin');
const { answer, cleanInput, InputError } = require('./lib/help');
const { consume, takeAi, LimitError } = require('./lib/limit');

admin.initializeApp();
const GEMINI_API_KEY = defineSecret('GEMINI_API_KEY');

async function requireMember(request) {
  if (!request.auth) throw new HttpsError('unauthenticated', '로그인이 필요합니다.');
  const role = (await admin.database().ref(`users/${request.auth.uid}/role`).once('value')).val();
  if (role !== 'admin' && role !== 'editor') throw new HttpsError('permission-denied', '승인된 계정만 사용할 수 있습니다. 관리자에게 승인을 요청해 주세요.');
  return request.auth.uid;
}
const tx = async (path, fn) => {
  const r = await admin.database().ref(path).transaction(fn);
  return { committed: r.committed, value: r.snapshot.val() };
};

exports.helpChat = onCall({ region: 'asia-northeast3', timeoutSeconds: 30, memory: '256MiB', maxInstances: 3, secrets: [GEMINI_API_KEY] }, async request => {
  try {
    const uid = await requireMember(request);
    const input = cleanInput(request.data);
    const { remaining } = await consume(tx, uid);
    const { tokens, ...res } = await answer(input, { key: GEMINI_API_KEY.value(), takeAi: () => takeAi(tx) });
    console.log('helpChat', { kind: res.kind, engine: res.engine, tokens });   // 질문·답변·사용자 정보는 남기지 않는다
    return { ...res, remaining };
  } catch (e) {
    if (e instanceof HttpsError) throw e;
    if (e instanceof InputError) throw new HttpsError('invalid-argument', e.message);
    if (e instanceof LimitError) throw new HttpsError('resource-exhausted', e.message, e.details);
    console.error('helpChat error', e.name, e.code || '');
    throw new HttpsError('internal', '처리 중 오류가 났어요. 잠시 후 다시 시도해 주세요.');
  }
});
