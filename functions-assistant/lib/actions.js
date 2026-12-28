/**
 * actions.js — 화이트리스트 액션의 미리보기(plan)와 실행(apply)·되돌리기(undo)
 *
 * db 어댑터: { get(path) → 값|null, update({ path: value }) 원자적 다중 경로 쓰기, newKey(), now() }
 *  - plan 은 get 만 쓴다. 쓰기는 applyPlan / undo 의 update 한 번뿐이다.
 *  - 미리보기를 신뢰하지 않는다: apply 는 id 만 받아 현재 DB 로 변경안을 다시 만들고,
 *    미리보기 때의 지문(hash)과 다르면 실행하지 않는다.
 */
const crypto = require('crypto');
const { forbiddenReason, parseRules, findConfs, findPartners, gradeKey, partnerNames } = require('./parse');
const Faq = require('../shared/ai-faq.js');
const FAQ = require('../shared/help-faq.json');

const WRITE_ACTIONS = ['copy_booth_grades', 'update_partner_status'];
const ALL_ACTIONS = [...WRITE_ACTIONS, 'guide_howto', 'list_clarification'];
const DEFAULT_GRADES = ['얼티밋', '엘리트', '다이아몬드', '에메랄드', '플래티넘', '골드', '클래식', '베이직'];   // admin-common.js DEFAULT_BOOTH_GRADES
const KEY = /^[^.#$/[\]\s]{1,120}$/;   // RTDB 키로 안전한 id 만 (경로 조작 방지)

class AssistantError extends Error { constructor(code, message) { super(message); this.code = code; } }
const fail = (code, msg) => { throw new AssistantError(code, msg); };

// 키 순서·빈 값에 흔들리지 않는 지문
function canon(v) {
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().filter(k => v[k] != null).map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  return JSON.stringify(v == null ? null : v);
}
const same = (a, b) => canon(a) === canon(b);
const hash = v => crypto.createHash('sha256').update(canon(v)).digest('hex').slice(0, 32);
const clone = v => (v == null ? null : JSON.parse(JSON.stringify(v)));

const validTable = v => !!(v && Array.isArray(v.columns) && Array.isArray(v.grades));
const boothPath = id => `adminConferences/${id}/boothBenefits`;

/** 해석에 필요한 최소 데이터만 읽는다 (시간표·강의풀·포스터·연락처는 읽지 않음) */
async function loadDirectory(db, confIds) {
  const confs = await Promise.all(confIds.map(async id => {
    const [title, startDate, grades] = await Promise.all(['title', 'startDate', 'boothBenefits/grades'].map(k => db.get(`adminConferences/${id}/${k}`)));
    return { id, title: title || '', startDate: startDate || '', grades: Array.isArray(grades) ? grades.filter(Boolean) : [] };
  }));
  const p = (await db.get('adminPartners')) || {};
  const partners = Object.entries(p).filter(([, v]) => v).map(([id, v]) => ({ id, nameKo: v.nameKo || '', nameEn: v.nameEn || '' }));
  return { confs: confs.filter(c => c.title), partners };
}

/* ---------- 변경안 만들기: { summary, updates, before, after, watch, card } | { noop } ---------- */
async function buildCopy(db, { sourceId, targetId }) {
  if (![sourceId, targetId].every(x => typeof x === 'string' && KEY.test(x))) fail('invalid-argument', '행사 정보가 올바르지 않습니다.');
  if (sourceId === targetId) fail('invalid-argument', '같은 행사끼리는 복사할 수 없습니다.');
  const [srcTitle, dstTitle, src, before, cp] = await Promise.all([
    db.get(`adminConferences/${sourceId}/title`), db.get(`adminConferences/${targetId}/title`),
    db.get(boothPath(sourceId)), db.get(boothPath(targetId)), db.get(`adminConferences/${targetId}/confPartners`)
  ]);
  if (!srcTitle || !dstTitle) fail('not-found', '행사를 찾을 수 없습니다.');
  if (!validTable(src) || !src.grades.length) fail('failed-precondition', `"${srcTitle}"에 복사할 등급·혜택표가 없습니다.`);
  // booth-benefits.js doCopyBooth 와 같은 규격
  const after = { columns: src.columns.slice(), grades: src.grades.slice(), cells: clone(src.cells) || {} };
  if (same(before, after)) return { noop: `"${dstTitle}"의 등급·혜택표는 이미 "${srcTitle}"와(과) 같습니다. 바꿀 내용이 없어요.` };

  const b = validTable(before) ? before : { columns: [], grades: [], cells: {} };
  const cell = (t, g, c) => (t.cells && t.cells[g] && t.cells[g][c]) || '';
  const both = after.grades.filter(g => b.grades.includes(g));
  const changed = both.reduce((n, g) => n + new Set([...after.columns, ...b.columns].filter(c => cell(b, g, c) !== cell(after, g, c))).size, 0);
  const assigned = Object.values(cp || {}).map(v => v && v.grade).filter(Boolean);
  const orphan = assigned.filter(g => !after.grades.includes(g));
  const warnings = [];
  if (orphan.length) warnings.push(`이미 지정된 참여사 ${orphan.length}곳의 등급(${[...new Set(orphan)].join(', ')})은 새 표에 없습니다. 지정은 그대로 남으니 적용 후 확인해 주세요.`);
  return {
    before, after, watch: before,
    updates: { [boothPath(targetId)]: after },
    log: { action: 'update', entity: 'booth', confId: targetId, confTitle: dstTitle, summary: `"${srcTitle}" 등급·혜택표 불러오기 (등급 ${after.grades.length})` },
    card: {
      title: '부스 등급·혜택표 복사', target: dstTitle, page: `booth-benefits.html?id=${targetId}`,
      rows: [
        { label: '등급 종류', before: b.grades.join(' · ') || '(없음)', after: after.grades.join(' · ') },
        { label: '혜택 열', before: b.columns.join(' · ') || '(없음)', after: after.columns.join(' · ') },
        ...(both.length ? [{ label: '같은 등급의 혜택 칸', before: '현재 값', after: changed ? `${changed}칸 바뀜` : '변화 없음' }] : [])
      ],
      impact: [`"${dstTitle}"의 등급·혜택표 전체가 "${srcTitle}" 내용으로 바뀝니다.`, `참여사 ${Object.keys(cp || {}).length}곳의 참가·등급 지정은 그대로 둡니다.`],
      warnings
    }
  };
}

async function gradesFor(db, confId) {
  const own = await db.get(`${boothPath(confId)}/grades`);
  if (Array.isArray(own) && own.length) return own.filter(Boolean);
  const tpl = await db.get('adminBoothBenefits/grades');
  return Array.isArray(tpl) && tpl.length ? tpl.filter(Boolean) : DEFAULT_GRADES;
}

async function buildPartner(db, { confId, partnerId, participation, grade }) {
  if (![confId, partnerId].every(x => typeof x === 'string' && KEY.test(x))) fail('invalid-argument', '행사·업체 정보가 올바르지 않습니다.');
  if (!['', 'join', 'leave'].includes(participation || '')) fail('invalid-argument', '참가 상태 값이 올바르지 않습니다.');
  if (grade != null && typeof grade !== 'string') fail('invalid-argument', '등급 값이 올바르지 않습니다.');
  if (!participation && !grade) fail('invalid-argument', '바꿀 내용이 없습니다.');
  if (participation === 'leave' && grade) fail('invalid-argument', '불참 처리와 등급 변경은 함께 할 수 없습니다.');
  const base = `adminConferences/${confId}`;
  const [title, partner, cps, pre] = await Promise.all([
    db.get(`${base}/title`), db.get(`adminPartners/${partnerId}`), db.get(`${base}/confPartners`), db.get(`${base}/prePartners/${partnerId}`)
  ]);
  if (!title) fail('not-found', '행사를 찾을 수 없습니다.');
  if (!partner) fail('not-found', '참여사를 찾을 수 없습니다.');
  if (grade && !(await gradesFor(db, confId)).includes(grade)) fail('failed-precondition', `"${title}"에는 "${grade}" 등급이 없습니다.`);
  const name = partner.nameKo || partner.nameEn || '';
  const cur = (cps && cps[partnerId]) || null;
  const before = { cp: cur, pre: pre == null ? null : pre };
  const cpPath = `${base}/confPartners/${partnerId}`, prePath = `${base}/prePartners/${partnerId}`;
  const stateLabel = (c, p) => (c ? '참가' : p ? '신청전' : '미참가');
  const updates = {}, warnings = [];
  let after;
  if (participation === 'leave') {
    if (!cur) return { noop: `"${name}"은(는) "${title}"에 이미 참가하지 않는 상태입니다.` };
    updates[cpPath] = null;
    after = { cp: null, pre: before.pre };
    const lost = [cur.grade && `등급 ${cur.grade}`, cur.booth && `부스 ${cur.booth}`, cur.paidLectures && '유료강의 신청', cur.noLecture && '강의 없음 표시'].filter(Boolean);
    if (lost.length) warnings.push(`이 행사에 저장된 ${lost.join(', ')} 정보도 함께 빠집니다. (되돌리기로 복구 가능)`);
  } else if (cur) {
    if (!grade || (cur.grade || '') === grade) return { noop: `"${name}"은(는) "${title}"에 이미 참가 중이고${cur.grade ? ` 등급은 ${cur.grade}입니다` : ' 등급은 미지정입니다'}. 바꿀 내용이 없어요.` };
    updates[`${cpPath}/grade`] = grade;   // partners.js setPartnerGrade 와 동일 — 부스 수·유료강의 등은 보존
    after = { cp: { ...cur, grade }, pre: before.pre };
  } else {
    const rec = { order: Object.keys(cps || {}).length, grade: grade || '' };   // partners.js toggleParticipation 과 동일
    updates[cpPath] = rec; updates[prePath] = null;
    after = { cp: rec, pre: null };
    if (!participation) warnings.push('지금은 참가하지 않는 업체라서, 적용하면 참가로 함께 등록됩니다.');
  }
  const what = participation === 'leave' ? '참가 해제' : cur ? `등급 → ${grade}` : `참가 추가${grade ? ` · 등급 → ${grade}` : ''}`;
  return {
    before, after, watch: before, updates,
    log: { action: !cur || participation === 'leave' ? 'participate' : 'update', entity: 'partner', confId, confTitle: title, entityId: partnerId, summary: `파트너사 "${name}" ${what}` },
    card: {
      title: participation === 'leave' ? '참여사 참가 해제' : '참여사 참가·등급 변경', target: `${name} — ${title}`, page: 'partners.html',
      rows: [
        { label: '참가 여부', before: stateLabel(cur, pre), after: stateLabel(after.cp, after.pre) },
        { label: '등급', before: (cur && cur.grade) || '미지정', after: (after.cp && after.cp.grade) || '미지정' }
      ],
      impact: [`"${title}"의 "${name}" 한 곳만 바뀝니다. 다른 행사·업체는 그대로입니다.`], warnings
    }
  };
}

function build(db, action, args) {
  if (action === 'copy_booth_grades') return buildCopy(db, args || {});
  if (action === 'update_partner_status') return buildPartner(db, args || {});
  return fail('permission-denied', '허용되지 않은 작업입니다.');
}
const planHash = (action, args, c) => hash({ action, args, watch: c.watch, after: c.after });

/* ---------- 계획(미리보기) ---------- */
const clarify = (message, slot, choices) => ({ kind: 'clarify', action: 'list_clarification', message, slot: slot || '', choices: choices || [] });
const guide = q => {
  const items = Faq.search(FAQ, q);
  return items.length ? { kind: 'guide', action: 'guide_howto', items }
    : { kind: 'guide', action: 'guide_howto', items: [], message: '해당하는 안내를 찾지 못했어요. 화면 이름이나 하려는 일을 조금 더 적어 주세요.' };
};

async function toArgs(db, dir, intent, ctxConfId, pick) {
  const confChoice = ids => dir.confs.filter(c => ids.includes(c.id)).sort((a, b) => b.startDate.localeCompare(a.startDate)).map(c => ({ id: c.id, label: c.title }));
  const known = id => dir.confs.some(c => c.id === id);
  const notes = [];
  // 언급 → 행사 1개로 확정. 확정 못 하면 { ask } 반환
  const conf = (mention, slot, label, useCtx) => {
    if (known(pick[slot])) return { id: pick[slot] };
    if (mention) {
      if (mention.ids.length === 1) return { id: mention.ids[0] };
      if (!mention.ids.length) return { ask: clarify(`"${mention.word}"에 해당하는 행사가 없어요. ${label}를 골라 주세요.`, slot, confChoice(dir.confs.map(c => c.id))) };
      return { ask: clarify(`"${mention.word}" 행사가 여러 개예요. ${label}를 골라 주세요.`, slot, confChoice(mention.ids)) };
    }
    if (useCtx && known(ctxConfId)) { notes.push('행사를 따로 적지 않아 지금 보고 있는 행사로 잡았습니다.'); return { id: ctxConfId }; }
    return { ask: clarify(`${label}를 골라 주세요.`, slot, confChoice(dir.confs.map(c => c.id))) };
  };

  if (intent.action === 'copy_booth_grades') {
    const s = conf(intent.source, 'sourceId', '복사해 올(원본) 행사', false); if (s.ask) return s;
    const t = conf(intent.target, 'targetId', '바꿀 행사', !(intent.unknown || []).length); if (t.ask) return t;
    if (s.id === t.id) return { ask: clarify('원본 행사와 바꿀 행사가 같아요. 바꿀 행사를 골라 주세요.', 'targetId', confChoice(dir.confs.map(c => c.id).filter(id => id !== s.id))) };
    return { args: { sourceId: s.id, targetId: t.id }, notes };
  }

  // update_partner_status
  let partnerId = dir.partners.some(p => p.id === pick.partnerId) ? pick.partnerId : '';
  if (!partnerId) {
    const label = ids => dir.partners.filter(p => ids.includes(p.id)).slice(0, 8).map(p => ({ id: p.id, label: [p.nameKo, p.nameEn].filter(Boolean).join(' / ') }));
    if (intent.partner && intent.partner.ids.length === 1) partnerId = intent.partner.ids[0];
    else if (intent.partner && intent.partner.ids.length) return { ask: clarify(`"${intent.partner.word}" 이름의 참여사가 여러 곳이에요. 골라 주세요.`, 'partnerId', label(intent.partner.ids)) };
    else {
      const words = (intent.unknown || []).map(w => w.toLowerCase()).filter(w => w.length >= 2);
      const near = dir.partners.filter(p => partnerNames(p).some(n => words.some(w => n.includes(w) || (n.length >= 3 && w.includes(n))))).map(p => p.id);
      return { ask: clarify(near.length ? '정확히 일치하는 참여사가 없어요. 이 중에 있나요?' : '어느 참여사인지 찾지 못했어요. 전체 참여사 리스트에 등록된 이름으로 다시 적어 주세요.', 'partnerId', label(near)) };
    }
  }
  const c = conf(intent.target, 'confId', '바꿀 행사', intent.partner ? !(intent.unknown || []).length : false); if (c.ask) return c;
  const grades = await gradesFor(db, c.id);
  const title = dir.confs.find(x => x.id === c.id).title;
  const gradeChoices = grades.map(g => ({ id: g, label: g }));
  let grade = grades.includes(pick.grade) ? pick.grade : '';
  if (!grade && intent.gradeKey) {
    const hit = grades.filter(g => gradeKey(g) === intent.gradeKey);
    if (hit.length !== 1) return { ask: clarify(`"${title}"에는 "${intent.gradeWord || intent.gradeKey}" 등급이 없어요. 이 행사의 등급 중에서 골라 주세요.`, 'grade', gradeChoices) };
    grade = hit[0];
  }
  if (!grade && intent.participation !== 'leave' && (intent.wantsGrade || !intent.participation)) return { ask: clarify('어떤 등급으로 바꿀까요?', 'grade', gradeChoices) };
  return { args: { confId: c.id, partnerId, participation: intent.participation || '', grade }, notes };
}

/** LLM 결과(이름 문자열) → 규칙 해석과 같은 intent 형태. 이름은 반드시 등록 목록과 다시 대조한다 */
function intentFromLlm(r, dir) {
  if (!r || !ALL_ACTIONS.includes(r.action)) return { action: 'unknown' };
  const s = v => (typeof v === 'string' ? v.trim().slice(0, 80) : '');
  const conf = v => (s(v) ? (findConfs(s(v), dir.confs)[0] || { ids: [], word: s(v) }) : null);
  if (r.action === 'copy_booth_grades') return { action: r.action, source: conf(r.source), target: conf(r.target), unknown: s(r.target) ? [] : ['?'] };
  if (r.action === 'update_partner_status') {
    return {
      action: r.action, partner: findPartners(s(r.partner), dir.partners)[0] || null, target: conf(r.target), unknown: s(r.partner) ? [s(r.partner)] : ['?'],
      participation: ['join', 'leave'].includes(r.participation) ? r.participation : '', gradeKey: gradeKey(s(r.grade)), gradeWord: s(r.grade), wantsGrade: !!s(r.grade)
    };
  }
  return { action: r.action };
}

/**
 * @param llm (선택) async (text, { confTitles, grades }) → { action, ... }. 키가 없으면 null → 규칙 해석만
 */
async function plan(db, { text, confIds, contextConfId, pick, llm }) {
  text = typeof text === 'string' ? text.trim() : '';
  if (!text) fail('invalid-argument', '요청 내용을 적어 주세요.');
  if (text.length > 300) fail('invalid-argument', '요청은 300자 이내로 적어 주세요.');
  pick = pick && typeof pick === 'object' ? pick : {};
  if (Faq.isHowto(text)) return { ...guide(text), engine: 'rules' };
  const why = forbiddenReason(text);
  if (why) return { kind: 'blocked', message: `${why} 작업은 AI 도우미가 할 수 없어요. 아무것도 바꾸지 않았습니다. 필요하면 해당 화면에서 직접 진행해 주세요.` };

  const dir = await loadDirectory(db, confIds);
  let intent = parseRules(text, dir), engine = 'rules';
  if (intent.action === 'unknown' && llm) {
    try {
      intent = intentFromLlm(await llm(text, { confTitles: dir.confs.map(c => c.title), grades: [...new Set(dir.confs.flatMap(c => c.grades))] }), dir);
      engine = 'gemini';
    } catch (e) { console.warn('assistant llm fallback:', e.message); }
  }
  if (intent.action === 'guide_howto') return { ...guide(text), engine };
  if (intent.action === 'list_clarification') return { ...clarify(intent.message || '무엇을 바꿀지 조금 더 자세히 적어 주세요.'), engine };
  if (!WRITE_ACTIONS.includes(intent.action)) {
    const g = guide(text);
    if (g.items.length) return { ...g, engine };
    return { ...clarify('무엇을 도와드릴지 이해하지 못했어요. 지금은 "부스 등급표 복사", "참여사 참가·등급 변경", "화면 사용법"을 할 수 있어요.'), engine };
  }
  const r = await toArgs(db, dir, intent, contextConfId, pick);
  if (r.ask) return { ...r.ask, engine };
  let c;
  try { c = await build(db, intent.action, r.args); } catch (e) { if (e instanceof AssistantError) return { kind: 'noop', message: e.message, engine }; throw e; }
  if (c.noop) return { kind: 'noop', message: c.noop, engine };
  return { kind: 'preview', action: intent.action, args: r.args, hash: planHash(intent.action, r.args, c), card: { ...c.card, warnings: [...r.notes, ...c.card.warnings] }, engine };
}

/* ---------- 적용 ---------- */
function logEntry(db, user, base, extra) {
  const e = { ts: db.now(), uid: user.uid, userName: user.name || '', source: 'ai-assistant', ...base, assistant: extra };
  Object.keys(e).forEach(k => { if (e[k] == null || e[k] === '') delete e[k]; });
  return e;
}

async function applyPlan(db, user, { action, args, hash: h, text }) {
  if (!WRITE_ACTIONS.includes(action)) fail('permission-denied', '허용되지 않은 작업입니다.');
  const request = String(text || '').trim().slice(0, 300);
  if (!request) fail('invalid-argument', '원래 요청 문장이 없습니다.');
  if (forbiddenReason(request)) fail('permission-denied', '허용되지 않은 작업입니다.');
  const c = await build(db, action, args);
  if (c.noop) fail('failed-precondition', c.noop);
  if (planHash(action, args, c) !== h) fail('aborted', '미리보기 이후 데이터가 바뀌었어요. 다시 미리보기를 확인해 주세요.');
  const opId = db.newKey(), logId = db.newKey();
  // 스냅샷은 JSON 문자열로 둔다 — RTDB 가 null·빈 객체를 지워 원래 상태가 달라지는 것을 막기 위함
  const snap = { beforeJson: JSON.stringify(c.before == null ? null : c.before), afterJson: JSON.stringify(c.after) };
  await db.update({
    ...c.updates,
    [`adminAssistantOps/${opId}`]: { ts: db.now(), uid: user.uid, userName: user.name || '', request, action, args, summary: c.log.summary, status: 'applied', ...snap },
    [`adminActivityLog/${logId}`]: logEntry(db, user, { ...c.log, summary: `[AI 도우미] ${c.log.summary}` }, { opId, request, action, ...snap })
  });
  return { ok: true, opId, message: c.log.summary };
}

/* ---------- 되돌리기: 적용 직후 상태 그대로일 때만 ---------- */
async function undo(db, user, opId) {
  if (typeof opId !== 'string' || !KEY.test(opId)) fail('invalid-argument', '되돌릴 작업 정보가 올바르지 않습니다.');
  const op = await db.get(`adminAssistantOps/${opId}`);
  if (!op || !WRITE_ACTIONS.includes(op.action)) fail('not-found', '되돌릴 작업을 찾을 수 없습니다.');
  if (op.status !== 'applied') fail('failed-precondition', '이미 되돌린 작업입니다.');
  const before = JSON.parse(op.beforeJson), after = JSON.parse(op.afterJson), a = op.args;
  const updates = {};
  let now, confId, entity, entityId;
  if (op.action === 'copy_booth_grades') {
    confId = a.targetId; entity = 'booth';
    now = await db.get(boothPath(confId));
    updates[boothPath(confId)] = before;
  } else {
    confId = a.confId; entity = 'partner'; entityId = a.partnerId;
    const cp = `adminConferences/${confId}/confPartners/${a.partnerId}`, pre = `adminConferences/${confId}/prePartners/${a.partnerId}`;
    now = { cp: await db.get(cp), pre: await db.get(pre) };
    updates[cp] = before.cp; updates[pre] = before.pre;
  }
  if (!same(now, after)) fail('aborted', '적용 후 다른 수정이 있어 자동으로 되돌리지 않았어요. 변경이력을 확인해 주세요.');
  const confTitle = await db.get(`adminConferences/${confId}/title`);
  if (!confTitle) fail('not-found', '행사를 찾을 수 없습니다.');
  await db.update({
    ...updates,
    [`adminAssistantOps/${opId}/status`]: 'undone',
    [`adminAssistantOps/${opId}/undoneAt`]: db.now(),
    [`adminAssistantOps/${opId}/undoneBy`]: user.uid,
    [`adminActivityLog/${db.newKey()}`]: logEntry(db, user, { action: 'update', entity, confId, confTitle, entityId, summary: `[AI 도우미] 되돌리기: ${op.summary}` },
      { opId, request: op.request, action: 'undo', beforeJson: op.afterJson, afterJson: op.beforeJson })
  });
  return { ok: true, message: `되돌렸습니다: ${op.summary}` };
}

module.exports = { plan, applyPlan, undo, AssistantError, WRITE_ACTIONS };
