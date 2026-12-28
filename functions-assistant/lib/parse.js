/**
 * parse.js — 자연어 → 의도(intent). DB 를 읽거나 쓰지 않는 순수 함수만 둔다.
 * 여기서 만든 intent 는 '무엇을 말했는가'일 뿐이고, 실제 대상 확정·검증은 actions.js 가 한다.
 */
const Faq = require('../shared/ai-faq.js');

// 1단계에서 절대 하지 않는 일 (LLM 호출보다 먼저, 원문 기준으로 막는다)
const FORBIDDEN = [
  { re: /삭제|지워|지우|제거|없애|날려|초기화|리셋|비워|비우|몽땅\s*빼|delete|remove|erase|wipe|reset|truncate/i, why: '삭제·초기화' },
  { re: /권한|관리자로|편집자로|사용자\s*승인|계정\s*(추가|변경)|\brole\b/i, why: '사용자 권한 변경' },
  { re: /메일|문자\s*(를|을)?\s*보내|발송|카톡\s*(으로|을|를)?\s*보내|e-?mail|\bsend\b/i, why: '메일·메시지 발송' }
];
function forbiddenReason(text) {
  const hit = FORBIDDEN.find(f => f.re.test(text));
  return hit ? hit.why : null;
}

const CITY = [
  ['tokyo', '도쿄', '동경'], ['jakarta', '자카르타'], ['bangkok', '방콕'], ['seoul', '서울'], ['osaka', '오사카'],
  ['singapore', '싱가포르', '싱가폴'], ['hanoi', '하노이'], ['ho chi minh', '호치민', '호찌민'], ['taipei', '타이베이', '타이페이'],
  ['kuala lumpur', '쿠알라룸푸르'], ['manila', '마닐라'], ['bali', '발리'], ['shanghai', '상하이'], ['beijing', '베이징'],
  ['hong kong', '홍콩'], ['dubai', '두바이'], ['spring', '춘계'], ['autumn', '추계'], ['busan', '부산'], ['jeju', '제주']
];
const GENERIC = /^(asls|행사|학회|학술대회|컨퍼런스|conference|the|in|of|20\d\d|\d{2}년?)$/i;
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 행사명에서 구분되는 말(도시·춘계/추계 등) + 한/영 별칭
function confTerms(conf) {
  const title = String(conf.title || '').toLowerCase();
  const terms = new Set();
  title.split(/[\s·,()]+/).forEach(w => {
    w = w.replace(/(학술대회|학회)$/, '');
    if (w.length >= 2 && !GENERIC.test(w)) terms.add(w);
  });
  CITY.forEach(g => { if (g.some(a => title.includes(a))) g.forEach(a => terms.add(a)); });
  return [...terms];
}
const confYear = c => (String(c.title || '').match(/20\d\d/) || String(c.startDate || '').match(/^20\d\d/) || [''])[0];

/** 문장 속 행사 언급 [{ start, end, ids, word }] (앞에서부터). ids 가 여러 개면 모호, 0개면 없는 행사 */
function findConfs(text, confs) {
  const t = text.toLowerCase();
  const map = new Map();   // 용어 → 행사 id들
  CITY.forEach(g => g.forEach(a => map.set(a, new Set())));
  confs.forEach(c => confTerms(c).forEach(w => { if (!map.has(w)) map.set(w, new Set()); map.get(w).add(c.id); }));
  const words = [...map.keys()].sort((a, b) => b.length - a.length);
  const re = new RegExp(words.map(esc).join('|'), 'g');
  const out = [];
  for (const m of t.matchAll(re)) {
    // 영문 용어는 단어 경계 확인 (bali ⊂ balistic 방지)
    if (/^[a-z]/.test(m[0]) && (/[a-z]/.test(t[m.index - 1] || '') || /[a-z]/.test(t[m.index + m[0].length] || ''))) continue;
    if (/[가-힣]/.test(m[0]) && /[가-힣]/.test(t[m.index - 1] || '')) continue;
    let start = m.index, ids = [...map.get(m[0])];
    const y = t.slice(0, start).match(/(20\d\d|\b\d\d)\s*년?\s*(asls)?\s*$/);
    const after = t.slice(start + m[0].length).match(/^\s*(20\d\d)/);
    let end = start + m[0].length;
    const year = y ? (y[1].length === 2 ? '20' + y[1] : y[1]) : (after ? after[1] : '');
    if (y) start = y.index;
    if (after) end += after[0].length;
    if (year) ids = ids.filter(id => confYear(confs.find(c => c.id === id)) === year);
    out.push({ start, end, ids, word: text.slice(start, end).trim() });
  }
  return out;
}

const GRADE_ALIAS = [
  ['mega', '메가'], ['gold', '골드'], ['silver', '실버'], ['bronze', '브론즈'], ['platinum', '플래티넘', '플래티늄'],
  ['diamond', '다이아몬드', '다이아'], ['emerald', '에메랄드'], ['elite', '엘리트'], ['ultimate', '얼티밋', '얼티메이트'],
  ['classic', '클래식'], ['basic', '베이직']
];
function gradeKey(s) {
  let k = String(s || '').toLowerCase().split('*')[0].replace(/플러스|\+/g, 'plus').replace(/등급|\s/g, '');
  GRADE_ALIAS.forEach(g => g.slice(1).forEach(a => { k = k.replace(a, g[0]); }));
  return k;
}
/** 문장 속 등급 언급 [{ start, end, key, to }] — to: '~로' 가 붙은(바꿀 목표) 등급 */
function findGrades(text, extra) {
  const words = GRADE_ALIAS.flat().concat((extra || []).map(g => String(g).toLowerCase().split('*')[0].trim()).filter(g => g.length >= 2));
  const re = new RegExp('(?<![a-z가-힣])(' + [...new Set(words)].sort((a, b) => b.length - a.length).map(esc).join('|') + ')(\\s*(?:플러스|plus|\\+))?(?![a-z])', 'gi');
  return [...text.matchAll(re)].map(m => ({
    start: m.index, end: m.index + m[0].length, key: gradeKey(m[0]), word: m[0],
    to: /^\s*(등급)?\s*(으로|로)(?![가-힣])/.test(text.slice(m.index + m[0].length))
  }));
}

const cleanName = s => String(s || '').toLowerCase().replace(/\(주\)|㈜|주식회사/g, '').replace(/\([^)]*\)/g, '').trim();
function partnerNames(p) {
  const inner = [p.nameKo, p.nameEn].map(n => (String(n || '').match(/\(([^)]{2,})\)/) || [])[1]).filter(Boolean).map(cleanName);
  return [...new Set([cleanName(p.nameKo), cleanName(p.nameEn), ...inner])].filter(n => n.replace(/\s/g, '').length >= 2);
}
const JOSA = '(?:은|는|이|가|을|를|도|의|에|와|과|랑|이랑|만|측|사)?(?=[\\s,.·!?]|$)';
/** 문장 속 등록 업체 언급 [{ start, end, ids, word }] — 긴 이름 우선, 겹침 제거 */
function findPartners(text, partners) {
  const t = text.toLowerCase(), hits = [];
  partners.forEach(p => partnerNames(p).forEach(n => {
    const body = n.replace(/\s+/g, '').split('').map(esc).join('\\s*');
    const m = t.match(new RegExp('(?<![a-z0-9가-힣])' + body + (/[a-z0-9]$/.test(n) ? '(?![a-z0-9])' : JOSA)));
    if (m) hits.push({ start: m.index, end: m.index + m[0].length, id: p.id });
  }));
  hits.sort((a, b) => (b.end - b.start) - (a.end - a.start));
  const out = [];
  hits.forEach(h => {
    const same = out.find(o => o.start === h.start && o.end === h.end);
    if (same) { if (!same.ids.includes(h.id)) same.ids.push(h.id); return; }
    if (out.some(o => h.start < o.end && o.start < h.end)) return;
    out.push({ start: h.start, end: h.end, ids: [h.id], word: text.slice(h.start, h.end) });
  });
  return out.sort((a, b) => a.start - b.start);
}

const mask = (text, ms) => ms.reduce((s, m) => s.slice(0, m.start) + ' '.repeat(m.end - m.start) + s.slice(m.end), text);
// 의미상 무시해도 되는 말. 여기에 없는 말이 남으면 '모르는 대상'일 수 있으므로 현재 행사로 넘겨짚지 않는다.
const FILLER = /^(이|그|여기|현재|지금|행사|부스|등급|혜택|표|종류|구성|좀|그냥|다시|참가|참여|불참|바꿔|바꾸|변경|복사|적용|맞춰|맞추|똑같|같이|동일|처럼|대로|해|하|줘|주세|부탁|설정|지정|수정|올려|내려|추가|등록|으로|로|은|는|을|를|도|에|의|업체|참여사|파트너사|asls|please)/i;
function leftovers(text) { return text.split(/[\s,.!?~]+/).filter(w => w && !FILLER.test(w)); }

const SRC_MARK = /^\s*(행사)?\s*(의|꺼|거|것)?\s*(부스)?\s*(등급|혜택)?\s*(표|종류)?\s*(을|를|이|가)?\s*(처럼|같이|(이?랑|와|과|하고)\s*(똑|동일|같)|대로|에서|기준|복사\s*해서|가져)/;
const DST_MARK = /^\s*(행사)?\s*(으로|로|에도|에다|에)(?!서)/;
const NEGATED = /(하|바꾸|복사하|변경하|적용하)?지\s*(마|말|않)|안\s*(해도|바꿔도)/;
const LEAVE = /불참|미참가|참가\s*(를|을)?\s*(해제|취소|안)|참여\s*(를|을)?\s*(해제|취소|안)|빠졌|빠지/;
const JOIN = /참가|참여/;

/** 규칙 기반 해석. 반환 intent: { action, ... } 또는 { action:'unknown' } */
function parseRules(text, db) {
  if (Faq.isHowto(text)) return { action: 'guide_howto', query: text };
  if (NEGATED.test(text)) return { action: 'list_clarification', message: '하지 말라는 뜻인지 바꾸라는 뜻인지 확실하지 않아 실행하지 않았어요. 원하는 변경만 다시 적어 주세요.' };

  const ptn = findPartners(text, db.partners);
  const noPtn = mask(text, ptn);
  const confs = findConfs(noPtn, db.confs);
  const allGrades = [...new Set(db.confs.flatMap(c => c.grades || []))];
  const grades = findGrades(mask(noPtn, confs), allGrades);

  // 1) 행사 → 행사 등급표 복사
  const src = confs.filter(c => SRC_MARK.test(noPtn.slice(c.end)));
  const wantsCopy = !ptn.length && !grades.length && /등급|혜택/.test(text) && (src.length || (confs.length >= 2 && /복사|똑같|동일|맞춰/.test(text)));
  if (wantsCopy) {
    if (confs.length > 2) return { action: 'list_clarification', message: '한 번에 한 행사씩만 복사할 수 있어요. "도쿄도 자카르타처럼 등급 복사"처럼 두 행사만 적어 주세요.' };
    let s = src.length === 1 ? src[0] : null, d = null;
    if (confs.length === 2) {
      if (s) d = confs.find(c => c !== s);
      else { const ds = confs.filter(c => DST_MARK.test(noPtn.slice(c.end))); if (ds.length === 1) { d = ds[0]; s = confs.find(c => c !== d); } }
      if (!s) return { action: 'list_clarification', message: '어느 행사에서 어느 행사로 복사할지 헷갈려요. "도쿄도 자카르타처럼 등급 복사"처럼 적어 주세요.' };
    }
    return { action: 'copy_booth_grades', source: s, target: d, unknown: d ? [] : leftovers(mask(noPtn, confs)) };
  }

  // 2) 업체 참가/등급
  const leave = LEAVE.test(text), join = !leave && JOIN.test(text);
  if (ptn.length || grades.length || leave || join) {
    if (ptn.length > 1) return { action: 'list_clarification', message: '한 번에 한 업체씩만 바꿀 수 있어요. 업체를 하나만 적어 주세요.' };
    if (confs.length > 1) return { action: 'list_clarification', message: '한 번에 한 행사씩만 바꿀 수 있어요. 행사를 하나만 적어 주세요.' };
    let g = grades.length > 1 ? grades.filter(x => x.to) : grades;
    if (grades.length && g.length !== 1) return { action: 'list_clarification', message: '어떤 등급으로 바꿀지 헷갈려요. "GOLD로"처럼 등급을 하나만 적어 주세요.' };
    if (leave && g.length) return { action: 'list_clarification', message: '불참 처리와 등급 변경이 함께 적혀 있어요. 하나만 적어 주세요.' };
    const rest = leftovers(mask(mask(noPtn, confs), grades));
    return {
      action: 'update_partner_status', partner: ptn[0] || null, target: confs[0] || null,
      participation: leave ? 'leave' : (join ? 'join' : ''), gradeKey: g[0] ? g[0].key : '', gradeWord: g[0] ? g[0].word : '',
      wantsGrade: /등급/.test(text), unknown: rest
    };
  }
  return { action: 'unknown' };
}

module.exports = { forbiddenReason, parseRules, findConfs, findPartners, gradeKey, cleanName, partnerNames };
