/**
 * placement-rules.js — 📏 배치 기준 (AI 강의 배치용 기준 관리)
 *
 * 저장 위치 (database.rules.json 의 placementRules — 관리자/편집자만 읽기·쓰기):
 *   - 🌐 전체 공통 기준 : /placementRules/common/<ruleId>
 *   - 📅 행사별 기준   : /placementRules/conferences/<confId>/<ruleId>
 *
 * 규칙 필드:
 *   { title, category, strength, target, detail, priority, active, createdAt, updatedAt, createdBy, updatedBy }
 *   category : sponsor | speaker | room | time | other
 *   strength : hard (필수) | soft (권장)
 *   priority : 1 (최우선) ~ 5 (참고)
 *
 * 내보내기: 현재 선택한 행사를 기준으로 '공통 기준 + 해당 행사 전용 기준'(활성만)을
 *           텍스트 프롬프트 / JSON 두 형태로 묶어 AI 배치에 바로 넘길 수 있다.
 */

const PR_CATEGORIES = [
    { key: 'sponsor', label: '후원사·부스 등급' },
    { key: 'speaker', label: '연자·좌장' },
    { key: 'room', label: '룸·세션 성격' },
    { key: 'time', label: '시간대·동선' },
    { key: 'other', label: '기타' }
];
const PR_CAT_LABEL = {};
PR_CATEGORIES.forEach(c => { PR_CAT_LABEL[c.key] = c.label; });
const PR_STRENGTH_LABEL = { hard: '필수(Hard)', soft: '권장(Soft)' };

/* 예시 템플릿 — scope: 'common'(전체 공통) | 'conference'(현재 행사 전용) */
const PR_SAMPLES = [
    {
        scope: 'common', category: 'sponsor', strength: 'hard', priority: 1, target: '메가부스',
        title: '메가부스 후원사 강의는 주요 시간대(10:30~16:00)·메인 룸 우선 배치',
        detail: '메가부스 후원사 강의는 참석률이 높은 10:30~16:00 시간대와 메인 룸(가장 큰 룸)에 우선 배치한다. 불가피하게 다른 시간·룸에 배치하면 그 사유를 메모로 남긴다.'
    },
    {
        scope: 'common', category: 'speaker', strength: 'hard', priority: 1, target: '전체',
        title: '동일 연자 동시간대 중복 배치 금지',
        detail: '같은 시간대(겹치는 시간 포함)에 동일 연자가 강의·좌장·사회·특별행사 중 2개 이상에 배치되지 않도록 한다. 다른 룸으로 이동하는 경우 최소 10분의 이동 시간을 확보한다.'
    },
    {
        scope: 'common', category: 'speaker', strength: 'hard', priority: 2, target: '좌장·사회자',
        title: '좌장·사회자의 세션 시간과 다른 강의가 겹치지 않게 배치',
        detail: '좌장·사회자가 맡은 세션 시간대에는 같은 사람의 다른 강의·특별행사가 겹치지 않도록 배치한다.'
    },
    {
        scope: 'common', category: 'sponsor', strength: 'soft', priority: 3, target: '후원사 전체',
        title: '동일 후원사의 강의는 시간대를 분산해 배치',
        detail: '같은 후원사(참여사)의 강의가 연속된 시간대에 몰리지 않도록 서로 다른 시간대에 분산 배치한다.'
    },
    {
        scope: 'common', category: 'room', strength: 'soft', priority: 3, target: '전체 룸',
        title: '같은 세션에는 유사 주제(분야) 강의를 연속 배치',
        detail: '세션 안에서 강의 분야·키워드가 비슷한 강의를 묶어 연속 배치해 청중이 같은 트랙을 이어서 들을 수 있게 한다.'
    },
    {
        scope: 'common', category: 'time', strength: 'soft', priority: 2, target: '전체',
        title: '오전 첫 세션에는 핵심 강의(키노트·대표 강의) 배치',
        detail: '09:00~10:30 첫 세션에는 참석 유인이 큰 핵심·대표 강의를 배치한다. (첫 세션 시작 시각은 각 룸의 시작시간 기준)'
    },
    {
        scope: 'conference', category: 'room', strength: 'soft', priority: 2, target: '토론(패널) 세션',
        title: '토론 세션은 15분씩 배정',
        detail: '이 행사에서는 토론 세션의 발표를 15분 단위로 배정한다. (예: 2027 춘계 토론 세션 15분씩 구성)'
    },
    {
        scope: 'conference', category: 'room', strength: 'soft', priority: 3, target: '특별 트랙',
        title: '이 행사에서만 운영하는 특별 트랙은 연속된 시간대로 묶어 배치',
        detail: '해당 행사에서 별도로 운영하는 특별 세션·트랙은 참석자가 이어서 들을 수 있도록 같은 룸의 연속된 시간대에 묶어 배치한다.'
    }
];

/* ---------- 상태 ---------- */
let CONF_LIST = [];
let CONF_ID = new URLSearchParams(location.search).get('id') || '';
if (!CONF_ID) { try { CONF_ID = localStorage.getItem('asls_lastConfId') || ''; } catch (e) { } }
let CONF_NAME = '', CONF_START = '', CONF_END = '';
let CONF_ROOMS = {}, CONF_BOOTH = {};

let COMMON = {};       // /placementRules/common/<id>
let CONF_RULES = {};   // /placementRules/conferences/<confId>/<id>
let LOAD_ERR = '';
let SCOPE_TAB = 'all'; // 'all' | 'common' | 'conference'

let EDIT_ID = null, EDIT_SCOPE = null;
let EXPORT_MODE = 'text';

let subscribed = false;
let confListRef = null, commonRef = null, confRulesRef = null, roomsRef = null, boothRef = null;

/* ---------- 초기 UI 뼈대 ---------- */
document.getElementById('sidebarMount').innerHTML = renderSidebar('placement');
document.getElementById('prCategory').innerHTML = PR_CATEGORIES
    .map(c => `<option value="${c.key}">${escapeHtml(c.label)}</option>`).join('');
document.getElementById('prFilterCat').innerHTML = '<option value="">카테고리 전체</option>' + PR_CATEGORIES
    .map(c => `<option value="${c.key}">${escapeHtml(c.label)}</option>`).join('');

/* ---------- 인증 연동 ---------- */
function canUse() {
    return !!(window.AdminAuth && AdminAuth.user && (AdminAuth.role === 'admin' || AdminAuth.role === 'editor'));
}
function refreshAuth() {
    if (canUse()) {
        if (!subscribed) { subscribed = true; subscribeAll(); }
    } else if (subscribed) {
        subscribed = false;
        unsubscribeAll();
    }
    render();
}
if (window.AdminAuth && AdminAuth.onReady) AdminAuth.onReady(refreshAuth);
document.addEventListener('admin-auth-change', refreshAuth);

/* ---------- DB 구독 ---------- */
function subscribeAll() {
    if (!confListRef) {
        confListRef = database.ref('/adminConferences');
        confListRef.on('value', snap => {
            const v = snap.val() || {};
            CONF_LIST = Object.entries(v).map(([id, c]) => ({
                id, title: (c && c.title) || '(제목 없음)', startDate: (c && c.startDate) || '', endDate: (c && c.endDate) || ''
            })).sort((a, b) => (b.startDate || '').localeCompare(a.startDate || '') || a.title.localeCompare(b.title, 'ko'));
            if (!CONF_ID || !CONF_LIST.find(c => c.id === CONF_ID)) CONF_ID = CONF_LIST.length ? CONF_LIST[0].id : '';
            populateConfSelect();
            subscribeConf();
        }, err => {
            LOAD_ERR = '행사 목록을 불러오지 못했습니다. (' + (err && (err.code || err.message) || err) + ')';
            render();
        });
    }
    if (!commonRef) {
        commonRef = database.ref('/placementRules/common');
        commonRef.on('value', snap => {
            COMMON = snap.val() || {};
            LOAD_ERR = '';
            render();
        }, err => {
            LOAD_ERR = '배치 기준을 불러오지 못했습니다. Firebase 보안 규칙(placementRules)이 배포되었는지 확인하세요. (' + (err && (err.code || err.message) || err) + ')';
            render();
        });
    }
}

function unsubscribeAll() {
    [confListRef, commonRef, confRulesRef, roomsRef, boothRef].forEach(r => { if (r) { try { r.off(); } catch (e) { } } });
    confListRef = commonRef = confRulesRef = roomsRef = boothRef = null;
    COMMON = {}; CONF_RULES = {}; CONF_ROOMS = {}; CONF_BOOTH = {}; LOAD_ERR = '';
    CONF_LIST = []; CONF_NAME = ''; CONF_START = ''; CONF_END = '';
    updateConfHeader();
    populateConfSelect();
}

function subscribeConf() {
    if (confRulesRef) { try { confRulesRef.off(); } catch (e) { } confRulesRef = null; }
    if (roomsRef) { try { roomsRef.off(); } catch (e) { } roomsRef = null; }
    if (boothRef) { try { boothRef.off(); } catch (e) { } boothRef = null; }
    CONF_RULES = {}; CONF_ROOMS = {}; CONF_BOOTH = {};
    const c = CONF_LIST.find(x => x.id === CONF_ID);
    CONF_NAME = c ? c.title : '';
    CONF_START = c ? c.startDate : '';
    CONF_END = c ? c.endDate : '';
    updateConfHeader();
    if (!CONF_ID || !canUse()) { render(); return; }
    const base = '/adminConferences/' + CONF_ID + '/';
    confRulesRef = database.ref('/placementRules/conferences/' + CONF_ID);
    confRulesRef.on('value', snap => {
        CONF_RULES = snap.val() || {};
        render();
    }, err => {
        LOAD_ERR = '행사별 배치 기준을 불러오지 못했습니다. (' + (err && (err.code || err.message) || err) + ')';
        render();
    });
    roomsRef = database.ref(base + 'rooms');
    roomsRef.on('value', snap => { CONF_ROOMS = snap.val() || {}; populateTargetDatalist(); }, () => { });
    boothRef = database.ref(base + 'boothBenefits');
    boothRef.on('value', snap => { CONF_BOOTH = snap.val() || {}; populateTargetDatalist(); }, () => { });
}

/* ---------- 행사 선택 ---------- */
function populateConfSelect() {
    const sel = document.getElementById('prConfSelect');
    if (!sel) return;
    sel.innerHTML = CONF_LIST.length
        ? CONF_LIST.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.title)}</option>`).join('')
        : '<option value="">(행사 없음)</option>';
    sel.value = CONF_ID;
}
function updateConfHeader() {
    const el = document.getElementById('prConfName');
    if (el) el.textContent = CONF_NAME
        ? `${CONF_NAME}${CONF_START ? ' · ' + fmtDateRange(CONF_START, CONF_END) : ''}`
        : '';
}

window.changeConf = function (id) {
    CONF_ID = id;
    try { localStorage.setItem('asls_lastConfId', id); } catch (e) { }
    subscribeConf();
};

/* ---------- 데이터 헬퍼 ---------- */
function isActive(r) { return !!(r && r.active !== false); }
function allRules() {
    const out = [];
    Object.entries(COMMON).forEach(([id, r]) => { if (r) out.push(Object.assign({}, r, { id, scope: 'common' })); });
    Object.entries(CONF_RULES).forEach(([id, r]) => { if (r) out.push(Object.assign({}, r, { id, scope: 'conference' })); });
    return out;
}
function scopeStore(scope) { return scope === 'common' ? COMMON : CONF_RULES; }
function rulePath(scope, id) {
    return scope === 'common'
        ? '/placementRules/common/' + id
        : '/placementRules/conferences/' + CONF_ID + '/' + id;
}
function scopeLabel(scope) { return scope === 'common' ? '🌐 전체 공통' : '📅 행사별'; }
function byPriority(a, b) {
    return (Number(a.priority) || 3) - (Number(b.priority) || 3)
        || (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0)
        || (a.title || '').localeCompare(b.title || '', 'ko');
}

/* ---------- 대상 자동완성 (등급·룸 이름) ---------- */
function populateTargetDatalist() {
    const dl = document.getElementById('prTargetList');
    if (!dl) return;
    const items = ['전체', '좌장·사회자', '전 연자', '토론(패널) 세션', '특별 트랙', '메가부스'];
    const grades = (CONF_BOOTH && Array.isArray(CONF_BOOTH.grades) && CONF_BOOTH.grades.length)
        ? CONF_BOOTH.grades
        : (window.DEFAULT_BOOTH_GRADES || []);
    grades.forEach(g => items.push(g));
    Object.values(CONF_ROOMS || {}).forEach(r => { if (r && r.name) items.push(r.name); });
    const uniq = [...new Set(items.filter(Boolean))];
    dl.innerHTML = uniq.map(v => `<option value="${escapeHtml(v)}"></option>`).join('');
}

/* ---------- 적용 범위 탭 ---------- */
window.setScopeTab = function (k) { SCOPE_TAB = k; render(); };

function renderScopeTabs(all) {
    const host = document.getElementById('prScopeTabs');
    if (!host) return;
    const nCommon = all.filter(r => r.scope === 'common').length;
    const nConf = all.filter(r => r.scope === 'conference').length;
    const tabs = [
        { k: 'all', label: '전체 보기 (공통 + 현재 행사)', cnt: nCommon + nConf },
        { k: 'common', label: '🌐 공통 기준만', cnt: nCommon },
        { k: 'conference', label: '📅 현재 행사 기준만', cnt: nConf }
    ];
    host.innerHTML = tabs.map(t =>
        `<button type="button" role="tab" aria-selected="${SCOPE_TAB === t.k}" class="pr-scope-tab${SCOPE_TAB === t.k ? ' on' : ''}" onclick="setScopeTab('${t.k}')">${escapeHtml(t.label)} <span class="pr-tab-cnt">${t.cnt}</span></button>`
    ).join('') + `<span class="pr-cur-conf">현재 행사: <b>${escapeHtml(CONF_NAME || '(선택 없음)')}</b></span>`;
}

/* ---------- 필터/정렬 ---------- */
function hasFilter() {
    return !!(document.getElementById('prFilterCat').value
        || document.getElementById('prFilterStrength').value
        || document.getElementById('prFilterActive').value
        || (document.getElementById('prSearch').value || '').trim());
}
function filteredRules(all) {
    const q = (document.getElementById('prSearch').value || '').trim().toLowerCase();
    const fCat = document.getElementById('prFilterCat').value;
    const fStr = document.getElementById('prFilterStrength').value;
    const fAct = document.getElementById('prFilterActive').value;
    const sort = document.getElementById('prSort').value;
    let list = all.slice();
    if (SCOPE_TAB === 'common') list = list.filter(r => r.scope === 'common');
    else if (SCOPE_TAB === 'conference') list = list.filter(r => r.scope === 'conference');
    if (fCat) list = list.filter(r => (r.category || 'other') === fCat);
    if (fStr) list = list.filter(r => (r.strength || 'soft') === fStr);
    if (fAct === 'on') list = list.filter(r => isActive(r));
    else if (fAct === 'off') list = list.filter(r => !isActive(r));
    if (q) list = list.filter(r =>
        [r.title, r.target, r.detail, PR_CAT_LABEL[r.category] || '', PR_STRENGTH_LABEL[r.strength] || '']
            .join(' ').toLowerCase().includes(q));
    if (sort === 'newest') list.sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
    else if (sort === 'title') list.sort((a, b) => (a.title || '').localeCompare(b.title || '', 'ko'));
    else list.sort(byPriority);
    return list;
}
window.resetFilters = function () {
    ['prFilterCat', 'prFilterStrength', 'prFilterActive'].forEach(id => { document.getElementById(id).value = ''; });
    document.getElementById('prSearch').value = '';
    render();
};

/* ---------- 렌더 ---------- */
function render() {
    const errHost = document.getElementById('prLoadErr');
    if (errHost) errHost.innerHTML = LOAD_ERR ? `<div class="pr-warn-card">⚠ ${escapeHtml(LOAD_ERR)}</div>` : '';

    const all = allRules();
    renderScopeTabs(all);
    renderSampleBanner();

    const scoped = SCOPE_TAB === 'common' ? all.filter(r => r.scope === 'common')
        : SCOPE_TAB === 'conference' ? all.filter(r => r.scope === 'conference') : all;
    const activeN = scoped.filter(isActive).length;
    const hardN = scoped.filter(r => isActive(r) && r.strength === 'hard').length;
    const nCommon = all.filter(r => r.scope === 'common').length;
    const nConf = all.filter(r => r.scope === 'conference').length;
    const list = filteredRules(all);
    const sum = document.getElementById('prSummary');
    if (sum) {
        sum.innerHTML = (SCOPE_TAB === 'all' ? `🌐 공통 <b>${nCommon}</b> · 📅 행사별 <b>${nConf}</b> · ` : '')
            + `활성 <b>${activeN}</b>건 (필수 ${hardN} / 권장 ${activeN - hardN})`
            + (hasFilter() ? ` · 필터 결과 <b>${list.length}</b>건` : '');
    }

    const host = document.getElementById('prList');
    if (!host) return;

    if (!canUse()) {
        host.innerHTML = '<div class="card empty-state">승인된 관리자·편집자 계정으로 로그인하면 배치 기준을 관리할 수 있습니다.</div>';
        return;
    }
    if (!all.length) {
        host.innerHTML = emptyStateHtml();
        return;
    }
    if (!list.length) {
        host.innerHTML = `<div class="card empty-state">조건에 맞는 배치 기준이 없습니다. <button class="btn btn-sm" onclick="resetFilters()" style="margin-left:8px">필터 초기화</button></div>`;
        return;
    }
    host.innerHTML = list.map(ruleCard).join('');
}

/* ---------- 예시 템플릿 저장 여부 / 남은 예시 ---------- */
function sampleSaved(s) {
    const store = s.scope === 'common' ? COMMON : CONF_RULES;
    return Object.values(store).some(r => r && (r.title || '').trim() === (s.title || '').trim());
}
function sampleAddable(s) {
    return s.scope !== 'conference' || !!CONF_ID;
}
function remainingSamples() {
    return PR_SAMPLES.map((s, i) => ({ s, i }))
        .filter(x => sampleAddable(x.s) && !sampleSaved(x.s));
}
function renderSampleBanner() {
    const host = document.getElementById('prSampleBanner');
    if (!host) return;
    if (!canUse()) { host.innerHTML = ''; return; }
    const rem = remainingSamples();
    if (!rem.length) { host.innerHTML = ''; return; }
    const nCommon = rem.filter(x => x.s.scope === 'common').length;
    const nConf = rem.length - nCommon;
    host.innerHTML = `<div class="pr-sample-banner" id="prSampleBannerBox">
        <div class="pr-sample-banner-text">💡 아직 추가하지 않은 <b>예시 기준 ${rem.length}개</b>가 있습니다. <span class="pr-sample-banner-sub">(🌐 전체 공통 ${nCommon} · 📅 행사별 ${nConf} — 이미 저장된 제목은 건너뜁니다)</span></div>
        <button class="btn btn-primary pr-bulk-btn" id="bannerBulkBtn" data-pr-bulk onclick="addRemainingSamples()">✨ 남은 예시 한꺼번에 추가 (${rem.length}개)</button>
    </div>`;
}

function sampleBody(s) {
    const scopeCls = s.scope === 'common' ? 'common' : 'conference';
    const scopeTxt = s.scope === 'common' ? '🌐 전체 공통' : '📅 행사별';
    const strCls = s.strength === 'hard' ? 'hard' : 'soft';
    return `<div class="pr-sample-badges">
            <span class="pr-badge ${scopeCls}">${scopeTxt}</span>
            <span class="pr-badge ${strCls}">${escapeHtml(PR_STRENGTH_LABEL[s.strength] || s.strength)}</span>
            <span class="pr-badge cat">${escapeHtml(PR_CAT_LABEL[s.category] || s.category)}</span>
        </div>
        <div class="pr-sample-title">${escapeHtml(s.title)}</div>
        <div class="pr-sample-detail">${escapeHtml(s.detail || '')}</div>`;
}

function emptyStateHtml() {
    const idx = PR_SAMPLES.map((s, i) => ({ s, i }));
    const common = idx.filter(x => x.s.scope === 'common');
    const conf = idx.filter(x => x.s.scope === 'conference');
    const block = (title, arr) => `<div class="pr-sample-group-title">${title}</div>
        <div class="pr-samples">${arr.map(({ s, i }) => `<div class="pr-sample">
            <div class="pr-sample-body">${sampleBody(s)}</div>
            <button class="btn btn-sm btn-primary" onclick="addSample(${i})">＋ 추가</button>
        </div>`).join('')}</div>`;
    return `<div class="card pr-empty">
        <div class="pr-empty-ico">📏</div>
        <h2>아직 등록된 배치 기준이 없습니다</h2>
        <p>아래 예시 기준을 눌러 바로 추가하거나, <b>＋ 기준 추가</b>로 직접 작성하세요.<br>
        🌐 전체 공통 기준은 모든 행사에, 📅 행사별 기준은 현재 행사(<b>${escapeHtml(CONF_NAME || '선택 없음')}</b>)에만 적용됩니다.</p>
        ${block('🌐 전체 공통 기준 예시 — 모든 행사에 적용', common)}
        ${block('📅 행사별 기준 예시 — 현재 행사에만 추가 적용', conf)}
    </div>`;
}

function ruleCard(r) {
    const active = isActive(r);
    const hard = (r.strength || 'soft') === 'hard';
    const scopeCls = r.scope === 'common' ? 'common' : 'conference';
    const scopeTxt = r.scope === 'common' ? '🌐 전체 공통' : `📅 행사별${CONF_NAME ? ' · ' + CONF_NAME : ''}`;
    const when = r.updatedAt ? fmtTs(r.updatedAt) : '';
    return `<div class="card pr-card${hard ? ' pr-hard' : ''}${active ? '' : ' pr-off'}" data-rule-id="${escapeHtml(r.id)}" data-rule-scope="${r.scope}">
        <div class="pr-card-head">
            <span class="pr-prio" title="우선순위 (1이 가장 높음)">P${Number(r.priority) || 3}</span>
            <span class="pr-badge ${scopeCls}">${escapeHtml(scopeTxt)}</span>
            <span class="pr-badge ${hard ? 'hard' : 'soft'}">${escapeHtml(PR_STRENGTH_LABEL[r.strength] || PR_STRENGTH_LABEL.soft)}</span>
            <span class="pr-badge cat">${escapeHtml(PR_CAT_LABEL[r.category] || '기타')}</span>
            <div class="pr-switch-wrap">
                <label class="pr-switch" title="활성/비활성 (AI 배치에 반영 여부)">
                    <input type="checkbox" ${active ? 'checked' : ''} onchange="toggleRule('${escapeHtml(r.scope)}','${escapeHtml(r.id)}',this.checked)" aria-label="활성 토글">
                    <span class="pr-slider"></span>
                </label>
                <span class="pr-state">${active ? '활성' : '비활성'}</span>
            </div>
        </div>
        <div class="pr-title">${escapeHtml(r.title || '')}</div>
        ${r.target ? `<div class="pr-target">🎯 적용 대상: <b>${escapeHtml(r.target)}</b></div>` : ''}
        ${r.detail ? `<div class="pr-detail">${nl2br(r.detail)}</div>` : ''}
        <div class="pr-foot">
            <span class="pr-updated">${when ? '수정 ' + escapeHtml(when) : ''}</span>
            <div class="pr-actions">
                <button class="btn btn-sm" onclick="openRuleModal('${escapeHtml(r.id)}','${escapeHtml(r.scope)}')">✏️ 수정</button>
                <button class="btn btn-sm btn-danger-ghost" onclick="deleteRule('${escapeHtml(r.scope)}','${escapeHtml(r.id)}')">삭제</button>
            </div>
        </div>
    </div>`;
}

function nl2br(s) { return escapeHtml(s || '').replace(/\r?\n/g, '<br>'); }
function fmtTs(ts) {
    const d = new Date(Number(ts));
    if (isNaN(d.getTime())) return '';
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/* ---------- 기준 추가/수정 모달 ---------- */
window.openRuleModal = function (id, scope) {
    if (!AdminAuth.requireEdit()) return;
    EDIT_ID = id || null;
    EDIT_SCOPE = id ? (scope || 'common') : null;
    const rule = id ? (scopeStore(EDIT_SCOPE)[id] || null) : null;

    document.getElementById('ruleModalTitle').textContent = rule ? '배치 기준 수정' : '배치 기준 추가';
    document.getElementById('prTitle').value = rule ? (rule.title || '') : '';
    document.getElementById('prCategory').value = rule ? (rule.category || 'other') : 'sponsor';
    document.getElementById('prTarget').value = rule ? (rule.target || '') : '';
    document.getElementById('prDetail').value = rule ? (rule.detail || '') : '';
    document.getElementById('prPriority').value = String(rule ? (Number(rule.priority) || 3) : 3);
    document.getElementById('prActive').checked = rule ? isActive(rule) : true;

    const strength = rule ? (rule.strength || 'soft') : 'soft';
    document.querySelectorAll('input[name="prStrength"]').forEach(el => { el.checked = (el.value === strength); });

    // 기본 적용 범위: 수정 시 기존 범위, 신규는 현재 보고 있는 탭에 맞춤(전체 보기면 공통)
    let defScope = 'common';
    if (rule) defScope = EDIT_SCOPE;
    else if (SCOPE_TAB === 'conference' && CONF_ID) defScope = 'conference';
    else if (SCOPE_TAB === 'common') defScope = 'common';
    document.querySelectorAll('input[name="prScope"]').forEach(el => { el.checked = (el.value === defScope); });
    const confRadio = document.querySelector('input[name="prScope"][value="conference"]');
    if (confRadio) confRadio.disabled = !CONF_ID;
    document.getElementById('prScopeConfLabel').textContent = CONF_ID
        ? `${CONF_NAME}에만 적용`
        : '선택된 행사가 없습니다';

    populateTargetDatalist();
    document.getElementById('ruleModal').classList.add('open');
    setTimeout(() => { try { document.getElementById('prTitle').focus(); } catch (e) { } }, 60);
};

window.closeRuleModal = function () {
    document.getElementById('ruleModal').classList.remove('open');
    EDIT_ID = null; EDIT_SCOPE = null;
};

window.saveRule = function () {
    if (!AdminAuth.requireEdit()) return;
    const title = document.getElementById('prTitle').value.trim();
    if (!title) { Toast.warning('제목을 입력하세요.'); return; }
    const scopeEl = document.querySelector('input[name="prScope"]:checked');
    const strEl = document.querySelector('input[name="prStrength"]:checked');
    const scope = scopeEl ? scopeEl.value : 'common';
    const strength = strEl && strEl.value === 'hard' ? 'hard' : 'soft';
    if (scope === 'conference' && !CONF_ID) { Toast.warning('행사를 먼저 선택하세요.'); return; }

    const by = (AdminAuth.user && (AdminAuth.user.email || AdminAuth.user.displayName)) || '';
    const data = {
        title,
        category: document.getElementById('prCategory').value || 'other',
        strength,
        target: document.getElementById('prTarget').value.trim(),
        detail: document.getElementById('prDetail').value.trim(),
        priority: Math.min(5, Math.max(1, Number(document.getElementById('prPriority').value) || 3)),
        active: !!document.getElementById('prActive').checked,
        updatedAt: firebase.database.ServerValue.TIMESTAMP,
        updatedBy: by
    };

    if (EDIT_ID) {
        const oldScope = EDIT_SCOPE || 'common';
        const prev = scopeStore(oldScope)[EDIT_ID] || {};
        data.createdAt = prev.createdAt || firebase.database.ServerValue.TIMESTAMP;
        data.createdBy = prev.createdBy || by;
        const oldPath = rulePath(oldScope, EDIT_ID);
        const newPath = rulePath(scope, EDIT_ID);
        const op = (oldScope === scope)
            ? database.ref(oldPath).update(data)
            : database.ref(newPath).set(data).then(() => database.ref(oldPath).remove());
        op.then(() => {
            logActivity('update', 'placementRule', `배치 기준 수정(${scope === 'common' ? '공통' : '행사별'}): "${title}"`,
                scope === 'conference' ? { confId: CONF_ID, confTitle: CONF_NAME, entityId: EDIT_ID } : { entityId: EDIT_ID });
            Toast.success('배치 기준을 수정했습니다.');
            closeRuleModal();
        }).catch(e => Toast.error('저장 실패: ' + ((e && e.message) || e)));
    } else {
        const id = uuid();
        data.createdAt = firebase.database.ServerValue.TIMESTAMP;
        data.createdBy = by;
        database.ref(rulePath(scope, id)).set(data).then(() => {
            logActivity('create', 'placementRule', `배치 기준 추가(${scope === 'common' ? '공통' : '행사별'}): "${title}"`,
                scope === 'conference' ? { confId: CONF_ID, confTitle: CONF_NAME, entityId: id } : { entityId: id });
            Toast.success('배치 기준을 추가했습니다.');
            closeRuleModal();
        }).catch(e => Toast.error('추가 실패: ' + ((e && e.message) || e)));
    }
};

/* ---------- 활성 토글 · 삭제 ---------- */
window.toggleRule = function (scope, id, checked) {
    if (!AdminAuth.requireEdit()) { render(); return; }
    database.ref(rulePath(scope, id)).update({
        active: !!checked,
        updatedAt: firebase.database.ServerValue.TIMESTAMP,
        updatedBy: (AdminAuth.user && (AdminAuth.user.email || AdminAuth.user.displayName)) || ''
    }).then(() => {
        Toast.success(checked ? '활성화했습니다. (AI 배치에 반영)' : '비활성화했습니다. (AI 배치에서 제외)');
    }).catch(e => {
        Toast.error('변경 실패: ' + ((e && e.message) || e));
        render();
    });
};

window.deleteRule = async function (scope, id) {
    if (!AdminAuth.requireEdit()) return;
    const rule = scopeStore(scope)[id] || {};
    const ok = await confirmDialog(`배치 기준 "${rule.title || ''}"을(를) 삭제할까요?`, { danger: true, okText: '삭제' });
    if (!ok) return;
    database.ref(rulePath(scope, id)).remove().then(() => {
        logActivity('delete', 'placementRule', `배치 기준 삭제(${scope === 'common' ? '공통' : '행사별'}): "${rule.title || ''}"`,
            scope === 'conference' ? { confId: CONF_ID, confTitle: CONF_NAME, entityId: id } : { entityId: id });
        Toast.success('삭제되었습니다.');
    }).catch(e => Toast.error('삭제 실패: ' + ((e && e.message) || e)));
};

/* ---------- 예시 템플릿 ---------- */
function sampleRow({ s, i }) {
    const saved = sampleSaved(s);
    const addable = sampleAddable(s);
    const action = saved
        ? `<span class="pr-saved-badge">✅ 이미 추가됨</span>`
        : addable
            ? `<button class="btn btn-sm btn-primary" onclick="addSample(${i})">＋ 추가</button>`
            : `<button class="btn btn-sm" disabled title="행사를 먼저 선택하세요">행사 선택 필요</button>`;
    return `<div class="pr-sample${saved ? ' pr-sample-added' : ''}" data-sample-index="${i}" data-sample-scope="${s.scope}">
        <div class="pr-sample-body">${sampleBody(s)}</div>
        ${action}
    </div>`;
}

function renderTemplateModal() {
    const host = document.getElementById('templateList');
    const bulkHost = document.getElementById('templateBulk');
    const rem = remainingSamples();
    const remCommon = rem.filter(x => x.s.scope === 'common').length;
    const remConf = rem.length - remCommon;
    if (bulkHost) {
        bulkHost.innerHTML = rem.length
            ? `<div class="pr-tpl-bulk" id="templateBulkBar">
                <div class="pr-tpl-bulk-text">💡 아직 추가하지 않은 예시가 <b>${rem.length}개</b> 남아 있습니다 (🌐 전체 공통 ${remCommon} · 📅 행사별 ${remConf}).<br><span>이미 저장된 제목은 중복 없이 건너뛰고, 남은 예시만 한 번에 저장합니다.</span></div>
                <button class="btn btn-primary pr-bulk-btn" id="modalBulkBtn" data-pr-bulk onclick="addRemainingSamples()">✨ 남은 예시 한꺼번에 추가 (${rem.length}개)</button>
            </div>`
            : `<div class="pr-tpl-bulk pr-tpl-bulk-done" id="templateBulkBar"><div class="pr-tpl-bulk-text">✅ 모든 예시가 이미 추가되어 있습니다.</div></div>`;
    }
    const idx = PR_SAMPLES.map((s, i) => ({ s, i }));
    host.innerHTML = `<div class="pr-sample-group-title">🌐 전체 공통 기준 예시</div>
            ${idx.filter(x => x.s.scope === 'common').map(sampleRow).join('')}
            <div class="pr-sample-group-title">📅 행사별 기준 예시 — ${escapeHtml(CONF_NAME || '현재 행사')} 전용</div>
            ${idx.filter(x => x.s.scope === 'conference').map(sampleRow).join('')}`;
}

window.openTemplateModal = function () {
    if (!AdminAuth.requireEdit()) return;
    renderTemplateModal();
    document.getElementById('templateModal').classList.add('open');
};
window.closeTemplateModal = function () {
    document.getElementById('templateModal').classList.remove('open');
};

function sampleData(t, by) {
    return {
        title: t.title,
        category: t.category,
        strength: t.strength,
        target: t.target || '',
        detail: t.detail || '',
        priority: Number(t.priority) || 3,
        active: true,
        createdAt: firebase.database.ServerValue.TIMESTAMP,
        updatedAt: firebase.database.ServerValue.TIMESTAMP,
        createdBy: by,
        updatedBy: by
    };
}

window.addSample = function (i) {
    if (!AdminAuth.requireEdit()) return;
    const t = PR_SAMPLES[i];
    if (!t) return;
    if (t.scope === 'conference' && !CONF_ID) { Toast.warning('행사를 먼저 선택하세요.'); return; }
    const store = t.scope === 'common' ? COMMON : CONF_RULES;
    const dup = Object.values(store).some(r => r && (r.title || '').trim() === t.title.trim());
    if (dup) { Toast.info('이미 같은 제목의 기준이 있습니다.'); return; }
    const id = uuid();
    const by = (AdminAuth.user && (AdminAuth.user.email || AdminAuth.user.displayName)) || '';
    database.ref(rulePath(t.scope, id)).set(sampleData(t, by)).then(() => {
        logActivity('create', 'placementRule', `배치 기준 추가(${t.scope === 'common' ? '공통' : '행사별'}): "${t.title}"`,
            t.scope === 'conference' ? { confId: CONF_ID, confTitle: CONF_NAME, entityId: id } : { entityId: id });
        Toast.success('예시 기준을 추가했습니다.');
        closeTemplateModal();
    }).catch(e => Toast.error('추가 실패: ' + ((e && e.message) || e)));
};

/* 남은 예시(공통 + 현재 행사별)를 중복 없이 한꺼번에 저장 */
let BULK_ADDING = false;
function setBulkBusy(busy) {
    document.querySelectorAll('[data-pr-bulk]').forEach(el => {
        el.disabled = !!busy;
        if (busy) el.textContent = '⏳ 추가하는 중…';
        else if (el.id === 'bannerBulkBtn' || el.id === 'modalBulkBtn') {
            const n = remainingSamples().length;
            el.textContent = `✨ 남은 예시 한꺼번에 추가 (${n}개)`;
        }
    });
}
window.addRemainingSamples = function () {
    if (!AdminAuth.requireEdit()) return;
    if (BULK_ADDING) return;
    const rem = remainingSamples();
    if (!rem.length) {
        Toast.info(CONF_ID ? '남은 예시 기준이 없습니다. 모든 예시가 이미 추가되어 있습니다.' : '행사를 먼저 선택하세요.');
        return;
    }
    const by = (AdminAuth.user && (AdminAuth.user.email || AdminAuth.user.displayName)) || '';
    BULK_ADDING = true;
    setBulkBusy(true);
    const jobs = rem.map(({ s }) => {
        const id = uuid();
        return database.ref(rulePath(s.scope, id)).set(sampleData(s, by))
            .then(() => ({ ok: true, s, id }))
            .catch(e => ({ ok: false, s, id, e }));
    });
    Promise.all(jobs).then(results => {
        BULK_ADDING = false;
        const okOnes = results.filter(r => r.ok);
        const failed = results.filter(r => !r.ok);
        if (okOnes.length) {
            const nCommon = okOnes.filter(r => r.s.scope === 'common').length;
            const nConf = okOnes.length - nCommon;
            logActivity('create', 'placementRule',
                `배치 기준 예시 일괄 추가 (${okOnes.length}건: 공통 ${nCommon} · 행사별 ${nConf})`,
                nConf ? { confId: CONF_ID, confTitle: CONF_NAME } : {});
            Toast.success(`남은 예시 ${okOnes.length}개를 한꺼번에 추가했습니다.`);
            closeTemplateModal();
        }
        if (failed.length) {
            Toast.error(`예시 ${failed.length}건 추가 실패: ` + ((failed[0].e && failed[0].e.message) || failed[0].e));
        }
        setBulkBusy(false);
        render();
    });
};

/* ---------- 내보내기 (AI 프롬프트 / JSON) ---------- */
function exportable() {
    const common = Object.entries(COMMON).map(([id, r]) => Object.assign({}, r, { id, scope: 'common' }))
        .filter(isActive).sort(byPriority);
    const conf = Object.entries(CONF_RULES).map(([id, r]) => Object.assign({}, r, { id, scope: 'conference' }))
        .filter(isActive).sort(byPriority);
    const inactive = allRules().filter(r => !isActive(r)).length;
    return { common, conf, inactive };
}
function plainRule(r) {
    return {
        id: r.id,
        scope: r.scope,
        title: r.title || '',
        category: r.category || 'other',
        categoryLabel: PR_CAT_LABEL[r.category] || '기타',
        strength: r.strength === 'hard' ? 'hard' : 'soft',
        strengthLabel: PR_STRENGTH_LABEL[r.strength === 'hard' ? 'hard' : 'soft'],
        target: r.target || '',
        detail: r.detail || '',
        priority: Number(r.priority) || 3
    };
}
function buildExportJson() {
    const { common, conf, inactive } = exportable();
    return {
        schema: 'asls-placement-rules/v1',
        conference: { id: CONF_ID || '', title: CONF_NAME || '', startDate: CONF_START || '', endDate: CONF_END || '' },
        exportedAt: new Date().toISOString(),
        summary: {
            active: common.length + conf.length,
            common: common.length,
            conference: conf.length,
            hard: [...common, ...conf].filter(r => r.strength === 'hard').length,
            soft: [...common, ...conf].filter(r => r.strength !== 'hard').length,
            inactiveExcluded: inactive
        },
        common: common.map(r => Object.assign(plainRule(r), { scope: 'common' })),
        conferenceSpecific: conf.map(r => Object.assign(plainRule(r), { scope: 'conference', conferenceId: CONF_ID || '' }))
    };
}
function ruleLine(r, n) {
    const target = r.target || '전체';
    const detail = (r.detail || '').trim();
    const lines = [
        `${n}. [${PR_STRENGTH_LABEL[r.strength === 'hard' ? 'hard' : 'soft']}] ${r.title || ''}   (우선순위 ${Number(r.priority) || 3})`,
        `   · 카테고리: ${PR_CAT_LABEL[r.category] || '기타'}`,
        `   · 적용 대상: ${target}`
    ];
    if (detail) {
        const ind = detail.split(/\r?\n/).map(l => '     ' + l).join('\n');
        lines.push(`   · 상세 조건:\n${ind}`);
    }
    return lines.join('\n');
}
function buildPromptText() {
    const { common, conf, inactive } = exportable();
    const total = common.length + conf.length;
    const hard = [...common, ...conf].filter(r => r.strength === 'hard').length;
    const dt = fmtTs(Date.now());
    const out = [];
    out.push('[ASLS 학회 강의 배치 기준]');
    out.push(`행사: ${CONF_NAME || '(행사 없음)'}${CONF_START ? ` (${fmtDateRange(CONF_START, CONF_END)})` : ''}`);
    out.push(`생성: ${dt}`);
    out.push(`활성 기준: ${total}건 — 🌐 전체 공통 ${common.length}건 · 📅 행사별 ${conf.length}건 (필수 ${hard} · 권장 ${total - hard})`);
    if (inactive) out.push(`※ 비활성 기준 ${inactive}건은 제외되었습니다.`);
    out.push('');
    out.push("※ 강도: [필수(Hard)] = 반드시 지켜야 하는 제약, [권장(Soft)] = 우선 고려하되 상황에 따라 조정 가능. 우선순위 1이 가장 높음.");
    out.push('');
    out.push('■ 🌐 전체 공통 기준 — 모든 행사에 기본 적용');
    if (common.length) out.push(common.map((r, i) => ruleLine(r, i + 1)).join('\n'));
    else out.push('(등록된 활성 공통 기준 없음)');
    out.push('');
    out.push(`■ 📅 ${CONF_NAME || '현재 행사'} 행사별 기준 — 이 행사에만 추가 적용`);
    if (conf.length) out.push(conf.map((r, i) => ruleLine(r, i + 1)).join('\n'));
    else out.push('(이 행사에 등록된 활성 행사별 기준 없음)');
    out.push('');
    out.push('※ 위 기준을 모두 충족하도록 강의를 시간표에 배치하고, [권장(Soft)] 기준 중 충족하지 못한 항목은 이유를 함께 알려주세요.');
    return out.join('\n');
}

function copyText(text, onDone) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(onDone).catch(() => fallbackCopy(text, onDone));
    } else {
        fallbackCopy(text, onDone);
    }
}
function fallbackCopy(text, onDone) {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); onDone(); }
    catch (e) { Toast.error('복사 실패 — 미리보기에서 직접 선택해 복사하세요.'); }
    ta.remove();
}

window.copyPromptDirect = function () {
    const { common, conf } = exportable();
    if (!common.length && !conf.length) { Toast.warning('내보낼 활성 기준이 없습니다. 먼저 기준을 추가·활성화하세요.'); return; }
    const text = buildPromptText();
    copyText(text, () => Toast.success(`AI 프롬프트를 복사했습니다. (활성 기준 ${common.length + conf.length}건)`));
};

window.downloadRulesJson = function () {
    const obj = buildExportJson();
    const stamp = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`; };
    const safeTitle = (CONF_NAME || CONF_ID || 'placement').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40);
    window.downloadJson(`placement-rules_${safeTitle}_${stamp()}.json`, obj);
    Toast.success('JSON 파일을 내려받았습니다. (활성 기준만 포함)');
};

window.openExportModal = function (mode) {
    EXPORT_MODE = mode === 'json' ? 'json' : 'text';
    refreshExportModal();
    document.getElementById('exportModal').classList.add('open');
};
window.closeExportModal = function () { document.getElementById('exportModal').classList.remove('open'); };
window.setExportMode = function (mode) { EXPORT_MODE = mode === 'json' ? 'json' : 'text'; refreshExportModal(); };

function refreshExportModal() {
    const { common, conf, inactive } = exportable();
    document.getElementById('prExportTabText').classList.toggle('on', EXPORT_MODE === 'text');
    document.getElementById('prExportTabJson').classList.toggle('on', EXPORT_MODE === 'json');
    document.getElementById('prExportInfo').innerHTML =
        `현재 행사: <b>${escapeHtml(CONF_NAME || '(행사 없음)')}</b> — 활성 기준만 내보냅니다. `
        + `(공통 <b>${common.length}</b>건 · 행사별 <b>${conf.length}</b>건${inactive ? ` · 비활성 ${inactive}건 제외` : ''})`;
    document.getElementById('prExportArea').value = EXPORT_MODE === 'json'
        ? JSON.stringify(buildExportJson(), null, 2)
        : buildPromptText();
}
window.copyExport = function () {
    const text = document.getElementById('prExportArea').value || '';
    copyText(text, () => Toast.success('클립보드에 복사했습니다.'));
};
window.downloadExport = function () {
    const text = document.getElementById('prExportArea').value || '';
    const isJson = EXPORT_MODE === 'json';
    const blob = new Blob([text], { type: isJson ? 'application/json;charset=utf-8' : 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    const d = new Date(), p = n => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
    const safeTitle = (CONF_NAME || CONF_ID || 'placement').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40);
    a.href = URL.createObjectURL(blob);
    a.download = `placement-rules_${safeTitle}_${stamp()}.${isJson ? 'json' : 'txt'}`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    Toast.success('파일을 내려받았습니다.');
};

console.log('✅ placement-rules.js 로드 완료');
