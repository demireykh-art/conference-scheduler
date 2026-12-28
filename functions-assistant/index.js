/**
 * AI 도우미 함수 (codebase: assistant) — 설계: scheduler/admin/AI_ASSISTANT_DESIGN.md
 *  - adminAssistantPlan  : 자연어 → 미리보기/안내/되묻기. DB 쓰기 없음
 *  - adminAssistantApply : 확인된 변경안 1건 실행, 또는 undoOpId 로 되돌리기
 * functions/(Claude 키 필요)와 분리해 단독 배포한다.
 */
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const admin = require('firebase-admin');
const { plan, applyPlan, undo, AssistantError } = require('./lib/actions');
const gemini = require('./lib/gemini');

admin.initializeApp();
const GEMINI_API_KEY = defineSecret('GEMINI_API_KEY');
const OPTS = { region: 'asia-northeast3', timeoutSeconds: 30, memory: '256MiB', maxInstances: 5 };

const adapter = {
  get: async p => (await admin.database().ref(p).once('value')).val(),
  update: u => admin.database().ref().update(u),
  newKey: () => admin.database().ref('adminActivityLog').push().key,
  now: () => admin.database.ServerValue.TIMESTAMP
};

// database.rules.json 과 같은 기준: /users/<uid>/role 이 admin 또는 editor
async function requireStaff(request) {
  if (!request.auth) throw new HttpsError('unauthenticated', '로그인이 필요합니다.');
  const u = await adapter.get(`users/${request.auth.uid}`);
  if (!u || (u.role !== 'admin' && u.role !== 'editor')) throw new HttpsError('permission-denied', '편집 권한이 있는 계정만 사용할 수 있습니다.');
  return { uid: request.auth.uid, name: u.displayName || u.email || '' };
}

// 행사 전체(포스터·시간표 포함)를 내려받지 않도록 id 만 조회
async function confIds() {
  const app = admin.app();
  const { access_token: token } = await app.options.credential.getAccessToken();
  const r = await fetch(`${app.options.databaseURL}/adminConferences.json?shallow=true`, { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) throw new Error('conference index HTTP ' + r.status);
  return Object.keys((await r.json()) || {});
}

async function guard(fn) {
  try { return await fn(); } catch (e) {
    if (e instanceof HttpsError) throw e;
    if (e instanceof AssistantError) throw new HttpsError(e.code, e.message);
    console.error('assistant error', e);
    throw new HttpsError('internal', '처리 중 오류가 났습니다. 잠시 후 다시 시도해 주세요.');
  }
}

exports.adminAssistantPlan = onCall({ ...OPTS, secrets: [GEMINI_API_KEY] }, request => guard(async () => {
  const user = await requireStaff(request);
  const d = request.data || {};
  const key = GEMINI_API_KEY.value();
  const res = await plan(adapter, { text: d.text, contextConfId: d.contextConfId, pick: d.pick, confIds: await confIds(), llm: key ? gemini(key) : null });
  console.log('adminAssistantPlan', { uid: user.uid, kind: res.kind, action: res.action, engine: res.engine });
  return res;
}));

exports.adminAssistantApply = onCall(OPTS, request => guard(async () => {
  const user = await requireStaff(request);
  const d = request.data || {};
  const res = d.undoOpId ? await undo(adapter, user, d.undoOpId) : await applyPlan(adapter, user, d);
  console.log('adminAssistantApply', { uid: user.uid, action: d.undoOpId ? 'undo' : d.action, opId: res.opId || d.undoOpId });
  return res;
}));
