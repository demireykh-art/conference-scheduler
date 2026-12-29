/**
 * conf-speakers.js — 행사별 연자/사회자 선택
 * 데이터: /adminConferences/<id>/confSpeakers/<speakerId> = { role, order }
 * 상세(이름·소속·사진)는 연자 마스터(/adminSpeakers)에서 조회
 */

// ?id 없으면 마지막으로 보던 행사로 (사이드바 '행사별 연자/사회자' 탭 진입용)
const CONF_ID = new URLSearchParams(location.search).get('id') || (() => { try { return localStorage.getItem('asls_lastConfId') || ''; } catch (e) { return ''; } })();
try { if (CONF_ID) localStorage.setItem('asls_lastConfId', CONF_ID); } catch (e) { }
const cRef = () => database.ref('/adminConferences/' + CONF_ID);
let CONF_SPK = [];   // [{id, role, order}]
let CONF_ROOMS = {}; // 일정(강의/사회) 계산용
let CONF_POOL = {};  // 강의 풀(배치·미배치 모두 포함)
let CONF_SUBMIT = {}; // 원고·CV 접수 설정(submitConfig)
let CONF_VENUE = ''; // 행사 장소(conference.location)
let EXPANDED = new Set();          // 펼쳐진 사람 id
let FILTER_DATE = '', FILTER_Q = '', FILTER_SORT = 'time';
let CONF_CONFLICTS = new Set();    // 중복(연자 시간겹침) refId 집합 (강의 id + 'mod:세션id')
let CONF_DUPPLACE = new Set();     // 중복배치(같은 강의 2곳 이상) lectureId 집합
const SPEAKER_TRAVEL_MIN = 10;     // 다른 룸 이동 버퍼(분) — 시간표와 동일

document.getElementById('sidebarMount').innerHTML = renderSidebar('confspeakers');
Masters.init();
loadCsConfSelect();   // 상단 행사 선택 드롭다운

// 카카오 공유(반자동) 초기화 — 앱키 있으면 활성화
try { if (window.Kakao && window.KAKAO_JS_KEY && !Kakao.isInitialized()) Kakao.init(window.KAKAO_JS_KEY); } catch (e) { }
const ASLS_HOST = 'https://www.asls.kr';
const ASLS_LOGO = 'https://demireykh-art.github.io/conference-scheduler/scheduler/admin/assets/asls-logo.png';
function speakerPublicLink(id) { return `${ASLS_HOST}/html/?pmode=invited&speaker=${encodeURIComponent(id)}`; }

if (!CONF_ID) {
    document.getElementById('peopleList').innerHTML =
        '<div class="card empty-state">행사 id가 없습니다. <a href="index.html">행사 목록</a>에서 선택하세요.</div>';
} else {
    cRef().child('title').once('value').then(s => { document.getElementById('confName').textContent = s.val() || ''; });
    cRef().child('location').once('value').then(s => { CONF_VENUE = s.val() || ''; }).catch(() => { });
    cRef().child('confSpeakers').on('value', snap => { CONF_SPK = toOrderedArray(snap.val()); render(); });
    cRef().child('rooms').on('value', snap => { CONF_ROOMS = snap.val() || {}; populateDateFilter(); render(); });
    cRef().child('lecturePool').on('value', snap => { CONF_POOL = snap.val() || {}; POOL_LOADED = true; render(); });
    cRef().child('submitConfig').on('value', snap => { CONF_SUBMIT = snap.val() || {}; });
    cRef().child('submitLocked').on('value', snap => { SUBMIT_LOCKED = snap.val() === true; renderLockBar(); });
}

/* ---------- 상단 행사 선택 드롭다운 (사이드바 탭으로 들어왔을 때 전환용) ---------- */
function loadCsConfSelect() {
    const sel = document.getElementById('csConfSelect'); if (!sel) return;
    const DB = (window.AppConfig && AppConfig.firebase && AppConfig.firebase.databaseURL) || '';
    const fill = arr => {
        const list = arr.sort((a, b) => a.order - b.order || (a.title || '').localeCompare(b.title || '', 'ko'));
        sel.innerHTML = list.length ? list.map(c => `<option value="${c.id}" ${c.id === CONF_ID ? 'selected' : ''}>${escapeHtml(c.title || '(제목 없음)')}</option>`).join('') : '<option value="">(행사 없음)</option>';
        if (!CONF_ID && list.length) changeCsConf(list[0].id);   // 선택된 행사가 없으면 첫 행사로
    };
    fetch(DB + '/adminConferences.json?shallow=true&_=' + Date.now(), { cache: 'no-store' })
        .then(r => r.ok ? r.json() : null)
        .then(keymap => {
            if (!keymap) throw new Error('shallow');
            return Promise.all(Object.keys(keymap).map(id => Promise.all([
                database.ref('/adminConferences/' + id + '/title').once('value').then(s => s.val()).catch(() => ''),
                database.ref('/adminConferences/' + id + '/order').once('value').then(s => s.val()).catch(() => null)
            ]).then(([title, order]) => ({ id, title: title || '', order: order == null ? 9999 : order }))));
        })
        .then(fill)
        .catch(() => { database.ref('/adminConferences').once('value').then(s => fill(toOrderedArray(s.val() || {}))).catch(() => { }); });
}
window.changeCsConf = function (id) {
    if (!id || id === CONF_ID) return;
    try { localStorage.setItem('asls_lastConfId', id); } catch (e) { }
    location.href = 'conf-speakers.html?id=' + encodeURIComponent(id);
};

/* ---------- 강의/사회 연자 ↔ 연자/사회자 목록 자동 연동 ----------
   강의풀 연자·세션 사회자인데 confSpeakers 에 없는 사람을 이 목록에 자동 추가해
   '강의 관리'와 '연자/사회자 관리'가 어긋나지 않게 한다. (편집 권한자만)
   ★ 예전엔 '1회만' 실행이라, 시간표(rooms)가 강의풀(lecturePool)보다 먼저 로드되면
     강의풀이 빈 상태로 동기화가 끝나 잠겨버려 '강의엔 있는데 연자목록엔 없음'이 생겼다.
     → 강의풀이 실제 로드된 뒤에만 돌리고, 누락 연자가 있으면 매번 반영(재진입만 방지). */
let POOL_LOADED = false;
let SYNC_INFLIGHT = false;
function syncConfSpeakers() {
    if (!CONF_ID || SYNC_INFLIGHT) return;
    if (!(window.AdminAuth && AdminAuth.canEdit && AdminAuth.canEdit())) return;
    if (!(Masters.speakers && Masters.speakers.length)) return;         // 이름 매칭 위해 마스터 필요
    if (!POOL_LOADED) return;                                           // 강의풀 로드 전엔 동기화 금지(레이스 방지)
    const inConf = new Set(CONF_SPK.map(e => e.id));
    const toAdd = new Map();   // id -> role
    const consider = (sp, role) => {
        if (!sp) return;
        let id = sp.id || '';
        if (!id && sp.nameKo) { const mm = Masters.speakers.find(x => (x.nameKo || '').trim() === (sp.nameKo || '').trim()); if (mm) id = mm.id; }
        if (!id && sp.nameEn) { const mm = Masters.speakers.find(x => (x.nameEn || '').trim().toLowerCase() === (sp.nameEn || '').trim().toLowerCase()); if (mm) id = mm.id; }
        if (!id || inConf.has(id) || toAdd.has(id)) return;
        toAdd.set(id, role);
    };
    Object.values(CONF_POOL).forEach(lec => (lec && lec.speakers || []).forEach(sp => consider(sp, '연자')));
    Object.values(CONF_ROOMS).forEach(room => Object.values((room && room.sessions) || {}).forEach(s => consider(s && s.moderator, '좌장')));
    if (!toAdd.size) return;
    SYNC_INFLIGHT = true;
    const updates = {}; let order = CONF_SPK.length;
    toAdd.forEach((role, id) => { updates['confSpeakers/' + id] = { role, order: order++ }; });
    cRef().update(updates)
        .then(() => logActivity('update', 'speaker', `강의·사회에서 연자 ${toAdd.size}명 자동 연동(연자/사회자 목록)`, { confId: CONF_ID }))
        .catch(() => { })
        .then(() => { SYNC_INFLIGHT = false; });
}
// 수동 재동기화 — 혹시 자동으로 안 되면 버튼으로 강제 실행
window.resyncConfSpeakers = function () {
    if (!AdminAuth.requireEdit()) return;
    if (!POOL_LOADED) { Toast.info('강의 데이터를 불러오는 중입니다. 잠시 후 다시 시도하세요.'); return; }
    const before = CONF_SPK.length;
    syncConfSpeakers();
    setTimeout(() => {
        const added = CONF_SPK.length - before;
        Toast.success(added > 0 ? `강의에서 연자 ${added}명을 불러왔습니다.` : '새로 불러올 연자가 없습니다. (이미 모두 연동됨)');
    }, 600);
};

/* ---------- 강의 수정 마감(락) — 연자 입력 링크 제출/수정 잠금 ---------- */
let SUBMIT_LOCKED = false;
function renderLockBar() {
    const txt = document.getElementById('lockStateText');
    const btn = document.getElementById('lockToggleBtn');
    const bar = document.getElementById('lockBar');
    if (!txt || !btn) return;
    if (SUBMIT_LOCKED) {
        txt.innerHTML = '<span style="color:var(--danger)">🔒 마감됨 (연자 수정 불가)</span>';
        btn.textContent = '🔓 수정 다시 열기';
        btn.className = 'btn btn-sm';
        if (bar) bar.style.borderColor = 'var(--danger)';
    } else {
        txt.innerHTML = '<span style="color:var(--primary)">🔓 열림 (연자 수정 가능)</span>';
        btn.textContent = '🔒 강의 수정 마감';
        btn.className = 'btn btn-sm btn-danger-ghost';
        if (bar) bar.style.borderColor = 'var(--border)';
    }
}
window.toggleSubmitLock = async function () {
    if (!AdminAuth.requireEdit()) return;
    const next = !SUBMIT_LOCKED;
    const ok = await confirmDialog(
        next
            ? '강의 수정을 마감할까요?\n연자 입력 링크의 제출·수정이 잠기고, 연자 화면에 안내(국내 국문·해외 영문)가 표시됩니다.\n(인쇄물 제작 전 마감용 — 언제든 다시 열 수 있습니다)'
            : '강의 수정을 다시 열까요?\n연자가 입력 링크에서 다시 제출·수정할 수 있게 됩니다.',
        { okText: next ? '마감하기' : '다시 열기', danger: next });
    if (!ok) return;
    try {
        await cRef().child('submitLocked').set(next);
        logActivity('update', 'lecture', `연자 강의 수정 ${next ? '마감(락)' : '재개(언락)'}`, { confId: CONF_ID });
        Toast.success(next ? '강의 수정을 마감했습니다.' : '강의 수정을 다시 열었습니다.');
    } catch (e) { Toast.error('변경 실패: ' + (e.message || e)); }
};

/* ---------- 일정(강의/사회) 계산 ---------- */
const DOW = ['일', '월', '화', '수', '목', '금', '토'];
function dowDate(d) {
    if (!d) return '';
    const dt = new Date(d + 'T00:00:00');
    const w = isNaN(dt.getTime()) ? '' : ' (' + DOW[dt.getDay()] + ')';
    return d + w;
}
/* ---------- 중복(연자 겹침) · 중복배치 계산 (시간표 로직과 동일) ---------- */
function _speakerKeysOf(speakers) {
    return (speakers || []).map(s => (typeof s === 'string' ? s : (s.id || s.nameKo || '')).trim()).filter(Boolean);
}
function _panelKeysOfSession(session) {
    const keys = new Set();
    (session.lectures || []).forEach(l => { if (l.isBreak || l.isPanel) return; _speakerKeysOf(l.speakers).forEach(k => keys.add(k)); });
    return [...keys];
}
function _collectOccupancy() {
    const out = [];
    toOrderedArray(CONF_ROOMS).forEach(room => {
        (computeRoom(room) || []).forEach(session => {
            (session.lectures || []).forEach(lec => {
                if (lec.isBreak) return;
                const keys = lec.isPanel ? _panelKeysOfSession(session) : _speakerKeysOf(lec.speakers);
                out.push({ roomId: room.id, sessionId: session.id, date: room.date || '', refId: lec.id, start: lec._start, end: lec._end, keys });
            });
            const mod = session.moderator, modKey = mod && (mod.id || mod.nameKo);
            if (modKey) out.push({ roomId: room.id, sessionId: session.id, date: room.date || '', refId: 'mod:' + session.id, start: session._start, end: session._end, keys: [String(modKey).trim()].filter(Boolean) });
        });
    });
    return out;
}
function computeConflictIds() {
    const occ = _collectOccupancy(), ids = new Set();
    for (let i = 0; i < occ.length; i++) for (let j = i + 1; j < occ.length; j++) {
        const a = occ[i], b = occ[j];
        if ((a.date || '') !== (b.date || '')) continue;
        if (a.roomId === b.roomId && a.sessionId === b.sessionId) continue;
        if (!a.keys.some(k => b.keys.includes(k))) continue;
        const buffer = (a.roomId === b.roomId) ? 0 : SPEAKER_TRAVEL_MIN;
        if (a.start < b.end + buffer && b.start < a.end + buffer) { ids.add(a.refId); ids.add(b.refId); }
    }
    return ids;
}
function computeDupPlaceIds() {
    const cnt = {};
    Object.values(CONF_ROOMS || {}).forEach(room => Object.values(room.sessions || {}).forEach(sess =>
        Object.values(sess.lectures || {}).forEach(lec => { if (lec.lectureId) cnt[lec.lectureId] = (cnt[lec.lectureId] || 0) + 1; })));
    const set = new Set();
    Object.keys(cnt).forEach(id => { if (cnt[id] >= 2) set.add(id); });
    return set;
}

function personSchedule(id) {
    const m = Masters.speaker(id) || {};
    // 강의 관리 목록은 연자를 이름 기준으로 표시하므로, id가 달라도(중복 마스터 등) 이름이 같으면 동일인으로 매칭
    const nameMatch = sp => (sp.id && sp.id === id) || (m.nameKo && sp.nameKo === m.nameKo) || (m.nameEn && sp.nameEn === m.nameEn);
    const lectures = [], sessionsMod = [];
    const placedIds = new Set();
    toOrderedArray(CONF_ROOMS).forEach(room => {
        (computeRoom(room) || []).forEach(s => {
            const mod = s.moderator;
            if (mod && (mod.id === id || (!mod.id && (mod.nameKo === m.nameKo)))) {
                sessionsMod.push({ session: s.name || '(세션)', room: room.name || '룸', date: room.date || '', start: s._start, end: s._end, roomId: room.id, conflict: CONF_CONFLICTS.has('mod:' + s.id) });
            }
            (s.lectures || []).forEach(lec => {
                if (lec.isBreak) return;
                if (lec.lectureId) placedIds.add(lec.lectureId);
                if ((lec.speakers || []).some(nameMatch)) {
                    lectures.push({
                        title: lec.titleKo || lec.titleEn || '(제목 없음)', session: s.name || '', room: room.name || '룸', date: room.date || '',
                        start: lec._start, end: lec._end, roomId: room.id, lecId: lec.id, lectureId: lec.lectureId || '',
                        conflict: CONF_CONFLICTS.has(lec.id), dupPlace: !!lec.lectureId && CONF_DUPPLACE.has(lec.lectureId)
                    });
                }
            });
        });
    });
    // 강의 풀 중 시간표에 미배치된 강의(배치는 위에서 이미 반영) — 강의 관리 목록과 일치시키기 위함
    toOrderedArray(CONF_POOL).forEach(lec => {
        if (placedIds.has(lec.id)) return;
        if ((lec.speakers || []).some(nameMatch)) {
            lectures.push({ title: lec.titleKo || lec.titleEn || '(제목 없음)', session: '', room: '', date: '', start: null, end: null, unplaced: true });
        }
    });
    return { lectures, sessionsMod };
}
function applyFilterSort(arr, textKeys) {
    let out = arr.filter(x => (!FILTER_DATE || x.date === FILTER_DATE)
        && (!FILTER_Q || textKeys.map(k => x[k] || '').join(' ').toLowerCase().includes(FILTER_Q)));
    out.sort((a, b) => {
        if (FILTER_SORT === 'title') return (a.title || a.session || '').localeCompare(b.title || b.session || '', 'ko');
        // 시간순: 미배치(날짜·시간 없음)는 항상 뒤로
        if (!!a.unplaced !== !!b.unplaced) return a.unplaced ? 1 : -1;
        return (a.date || '').localeCompare(b.date || '') || ((a.start ?? 0) - (b.start ?? 0));
    });
    return out;
}
function schedRow(kind, x) {
    const time = (x.start != null) ? `${formatTime(x.start)}-${formatTime(x.end)}` : '';
    const title = kind === 'lec' ? x.title : x.session;
    const badges = (x.conflict ? '<span class="sch-badge dup" title="같은 날 동일 연자 시간 겹침">중복</span>' : '')
        + (x.dupPlace ? '<span class="sch-badge dupplace" title="같은 강의가 다른 룸/세션에도 배치됨">중복배치</span>' : '');
    const meta = x.unplaced
        ? '<span class="sch-unplaced">미배치</span>'
        : `📍 ${escapeHtml(x.room)}${x.date ? ' · ' + escapeHtml(dowDate(x.date)) : ''}${time ? ' · ⏰ ' + time : ''}`;
    const clickable = (!x.unplaced && x.roomId) ? ` class="sch-row sch-link" title="시간표에서 보기" onclick="gotoTimetable('${x.roomId}','${x.lecId || ''}')"` : ' class="sch-row"';
    return `<div${clickable}>
        <span class="sch-title">${escapeHtml(title)}${badges}</span>
        <span class="sch-meta">${meta}</span>
    </div>`;
}

// 강의/사회 목록에서 배치 위치 클릭 → 시간표의 해당 룸/강의로 이동
window.gotoTimetable = function (roomId, lecId) {
    if (!roomId) return;
    location.href = `timetable.html?id=${encodeURIComponent(CONF_ID)}&room=${encodeURIComponent(roomId)}${lecId ? '&lec=' + encodeURIComponent(lecId) : ''}`;
};
function scheduleHtml(id) {
    const m = Masters.speaker(id) || {};
    const { lectures, sessionsMod } = personSchedule(id);
    const lec = applyFilterSort(lectures, ['title', 'session']);
    const mod = applyFilterSort(sessionsMod, ['session']);
    const shareBtn = (navigator.canShare) ? `<button class="btn btn-sm" onclick="shareSchedule('${id}')">📤 공유</button>` : '';
    return `<div class="sch-panel">
        <div class="sch-toolbar">
            <span class="sch-tb-label">이 일정 전송</span>
            <button class="btn btn-sm btn-primary" title="${m.email ? '이 일정을 메일로 보내기(Gmail 작성창)' : '이메일이 없습니다 — Gmail 작성창에서 수신인 직접 입력'}" onclick="mailSchedule('${id}')">📧 일정 메일 보내기</button>
            <button class="btn btn-sm" title="이 일정 내용을 복사(카톡·문자에 붙여넣기)" onclick="copySchedule('${id}')">📋 일정 복사(카톡)</button>
            <button class="btn btn-sm" title="카카오톡으로 이 연자에게 일정 카드 보내기 — 카톡 대화상대 선택 후 전송" onclick="kakaoSchedule('${id}')">💬 카톡 보내기</button>
            <button class="btn btn-sm" title="강의·일정 입력 링크 — 국내/해외를 링크 안에서 선택해 제출" onclick="copySubmitLink('${id}')">📝 강의·일정 입력 링크</button>
            ${shareBtn}
        </div>
        <div class="sch-grid">
            <div class="sch-sec"><div class="sch-sec-h">강의 <span>${lec.length}</span></div>
                ${lec.length ? lec.map(x => schedRow('lec', x)).join('') : '<div class="sch-empty">해당 없음</div>'}</div>
            <div class="sch-sec"><div class="sch-sec-h">사회/좌장 <span>${mod.length}</span></div>
                ${mod.length ? mod.map(x => schedRow('mod', x)).join('') : '<div class="sch-empty">해당 없음</div>'}</div>
        </div>
    </div>`;
}

/* ---------- 일정 텍스트 & 전송(메일/카톡/공유) ---------- */
function scheduleText(id) {
    const m = Masters.speaker(id) || {};
    const name = (m.nameKo || '') + (m.nameEn ? ` (${m.nameEn})` : '');
    const { lectures, sessionsMod } = personSchedule(id);
    const lec = applyFilterSort(lectures, ['title', 'session']);
    const mod = applyFilterSort(sessionsMod, ['session']);
    let t = `[${confTitleText()}] 일정 안내 — ${name}\n`;
    t += `\n■ 강의 (${lec.length})\n` + scheduleSectionText(lec);
    t += `\n\n■ 사회/좌장 (${mod.length})\n` + scheduleSectionText(mod);
    return t;
}
// 카톡 가독성용 섹션 텍스트: 배치 항목은 [날짜(요일)]로 묶고 ▶시간 장소 / - 제목, 미배치는 📍(미배치)
function scheduleSectionText(items) {
    if (!items.length) return '- 없음';
    const placed = items.filter(x => !x.unplaced && x.date);
    const undated = items.filter(x => !x.unplaced && !x.date);   // 배치됐지만 날짜 미지정
    const unplaced = items.filter(x => x.unplaced);
    const blocks = [];

    const byDate = {}, order = [];
    placed.forEach(x => { if (!(x.date in byDate)) { byDate[x.date] = []; order.push(x.date); } byDate[x.date].push(x); });
    order.sort((a, b) => a.localeCompare(b));
    order.forEach(d => {
        const rows = byDate[d].slice().sort((a, b) => (a.start ?? 0) - (b.start ?? 0)).map(x => {
            const time = x.start != null ? `${formatTime(x.start)}-${formatTime(x.end)} ` : '';
            return `▶${time}${x.room || ''}\n- ${x.title || x.session}`;
        }).join('\n\n');
        blocks.push(`[${dowDate(d)}]\n${rows}`);
    });
    undated.forEach(x => blocks.push(`📍${x.room || '룸'}\n- ${x.title || x.session}`));
    unplaced.forEach(x => blocks.push(`📍(미배치)\n- ${x.title || x.session}`));
    return blocks.join('\n\n');
}
window.mailSchedule = function (id) {
    const m = Masters.speaker(id) || {};
    const name = m.nameKo || m.nameEn || '';
    const subject = `${confTitleText()} 강의/사회 일정 안내`;
    const body =
`안녕하세요, ${name ? name + ' 선생님' : '선생님'}.

${ORG_NAME} 사무국입니다.
${confTitleText()} 관련 선생님의 강의/사회 일정을 안내드립니다.

${scheduleText(id)}

변경이 필요하시면 본 메일로 회신 주시기 바랍니다.
감사합니다.

${ORG_NAME} 사무국 드림`;
    const gmail = 'https://mail.google.com/mail/?view=cm&fs=1'
        + '&to=' + encodeURIComponent(m.email || '')
        + '&su=' + encodeURIComponent(subject)
        + '&body=' + encodeURIComponent(body);
    window.open(gmail, '_blank');
    if (!m.email) Toast.info('이 연자의 이메일이 없습니다. Gmail 작성창에서 수신인을 직접 입력하세요.');
};
window.copyTitleEditLink = async function (id) {
    if (!AdminAuth.requireEdit()) return;
    try {
        const url = await lectureEditLink(id, CONF_ID);
        const m = Masters.speaker(id) || {};
        const ct = (await database.ref('/adminConferences/' + CONF_ID + '/title').once('value')).val() || '학술대회';
        const text = `[ASLS] ${m.nameKo || m.nameEn || ''} 선생님, ${ct} 강의 입력 링크입니다.\n아래 링크에서 강의 제목(주제·스폰서·희망 시간)을 보내주시고, 이미 등록된 강의 제목도 직접 고치실 수 있습니다.\n(개인 링크이니 다른 분께 공유하지 마세요)\n${url}`;
        const done = () => Toast.success('강의 입력 링크를 복사했습니다. 카톡·문자로 보내세요.');
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
        else fallbackCopy(text, done);
    } catch (e) { Toast.error('링크 생성 실패 — DB 규칙에 lectureEditTokens 가 있는지 확인해 주세요. (' + (e.message || e) + ')'); }
};
window.copySchedule = function (id) {
    const done = () => Toast.success('일정을 복사했습니다. 카톡·문자에 붙여넣으세요.');
    const text = scheduleText(id);
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
    else fallbackCopy(text, done);
};
window.shareSchedule = async function (id) {
    try {
        if (navigator.share) await navigator.share({ title: confTitleText() + ' 일정', text: scheduleText(id) });
        else copySchedule(id);
    } catch (e) { if (e && e.name !== 'AbortError') Toast.error('공유 실패: ' + e.message); }
};
// 카카오톡 공유(반자동): 버튼 클릭 → 카톡 대화상대(해당 연자) 선택 → '내 일정 보기' 카드 전송
window.kakaoSchedule = function (id) {
    if (!(window.Kakao && Kakao.isInitialized && Kakao.isInitialized())) {
        Toast.warning('카카오 공유 설정 전입니다. config.js의 KAKAO_JS_KEY 입력 + 카카오 developers에 도메인 등록이 필요합니다. (지금은 "일정 복사(카톡)"를 이용해 주세요)');
        return;
    }
    const m = Masters.speaker(id) || {};
    const name = m.nameKo || m.nameEn || '연자';
    const lec = applyFilterSort(personSchedule(id).lectures, ['title', 'session']);
    const mod = applyFilterSort(personSchedule(id).sessionsMod, ['session']);
    const link = speakerPublicLink(id);
    try {
        Kakao.Share.sendDefault({
            objectType: 'feed',
            content: {
                title: `[${confTitleText()}] ${name}님 강의 일정`,
                description: `강의 ${lec.length}건 · 사회/좌장 ${mod.length}건\n탭하여 상세 일정을 확인하세요.`,
                imageUrl: ASLS_LOGO,
                link: { mobileWebUrl: link, webUrl: link }
            },
            buttons: [{ title: '내 일정 보기', link: { mobileWebUrl: link, webUrl: link } }]
        });
    } catch (e) { Toast.error('카톡 공유 실패: ' + (e && e.message || e)); }
};

/* ---------- 일괄 전송 (현재 필터 기준) ---------- */
function currentPeople() {
    // 전체 참여자 대상 (각자의 일정 내용은 상단 일정필터 날짜·검색이 반영됨)
    return CONF_SPK.slice();
}
window.bulkMailSchedule = function () {
    const people = currentPeople().map(e => ({ e, m: Masters.speaker(e.id) || {} })).filter(x => x.m.email);
    if (!people.length) { Toast.warning('이메일이 등록된 참여자가 없습니다. 연자 정보에 이메일을 먼저 등록하세요.'); return; }
    if (!confirm(`이메일이 있는 ${people.length}명에게 각각 Gmail 작성창을 엽니다.\n(팝업 차단 시 브라우저에서 허용해 주세요.)\n계속할까요?`)) return;
    people.forEach((x, i) => setTimeout(() => mailSchedule(x.e.id), i * 400));
    Toast.success(`${people.length}명 Gmail 작성창을 엽니다.`);
};
window.bulkCopySchedule = function () {
    const blocks = currentPeople().map(e => scheduleText(e.id)).join('\n\n────────────\n\n');
    const done = () => Toast.success(`${CONF_SPK.length}명 일정을 복사했습니다.`);
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(blocks).then(done).catch(() => fallbackCopy(blocks, done));
    else fallbackCopy(blocks, done);
};

function populateDateFilter() {
    const sel = document.getElementById('csvDate');
    if (!sel) return;
    const dates = [...new Set(toOrderedArray(CONF_ROOMS).map(r => r.date).filter(Boolean))].sort();
    sel.innerHTML = '<option value="">전체 날짜</option>' + dates.map(d => `<option value="${d}" ${d === FILTER_DATE ? 'selected' : ''}>${escapeHtml(dowDate(d))}</option>`).join('');
}
window.onCsvFilter = function () {
    FILTER_DATE = document.getElementById('csvDate').value;
    FILTER_Q = document.getElementById('csvSearch').value.trim().toLowerCase();
    FILTER_SORT = document.getElementById('csvSort').value;
    render();
};
window.toggleSchedule = function (id) {
    if (EXPANDED.has(id)) EXPANDED.delete(id); else EXPANDED.add(id);
    render();
};

document.addEventListener('masters-change', render);

// 검색: 아래 참여 목록도 필터 (등록된 연자에서 추가하는 자동완성과 별개로, 이미 추가된 목록을 걸러줌)
let SPK_Q = '';
document.getElementById('spkInput').addEventListener('input', e => { SPK_Q = e.target.value.trim().toLowerCase(); render(); });

function render() {
    syncConfSpeakers();                       // 강의·사회 연자 자동 연동(편집자, 1회)
    CONF_CONFLICTS = computeConflictIds();   // 중복(연자 겹침) 재계산
    CONF_DUPPLACE = computeDupPlaceIds();     // 중복배치 재계산
    document.getElementById('spkCount').textContent = CONF_SPK.length;
    const box = document.getElementById('peopleList');
    if (!CONF_SPK.length) {
        box.innerHTML = `<div class="card empty-state">아직 추가된 연자/사회자가 없습니다.<br>위 검색창에 이름을 입력해 추가하세요.</div>`;
        return;
    }
    let list = CONF_SPK;
    if (SPK_Q) {
        list = CONF_SPK.filter(e => {
            const m = Masters.speaker(e.id) || {};
            return [m.nameKo, m.nameEn, m.affiliationKo, m.affiliationEn].some(v => (v || '').toLowerCase().includes(SPK_Q));
        });
    }
    if (!list.length) {
        box.innerHTML = `<div class="card empty-state">"${escapeHtml(SPK_Q)}" 참여 목록 검색 결과가 없습니다.<br>등록된 연자면 목록에서 선택해 추가하세요.</div>`;
        return;
    }
    box.innerHTML = list.map(e => {
        const m = Masters.speaker(e.id) || {};
        const nameKo = m.nameKo || '', nameEn = m.nameEn || '';
        const name = nameKo && nameEn ? `${nameKo} (${nameEn})` : (nameKo || nameEn || '(삭제된 연자)');
        const aff = m.affiliationKo || '';
        const open = EXPANDED.has(e.id);
        const sch = personSchedule(e.id);
        return `
        <div class="person-row">
            ${speakerAvatar(m, 40)}
            <div class="p-main">
                <div class="p-name">${escapeHtml(name)}</div>
                ${aff ? `<div class="p-aff">${escapeHtml(aff)}</div>` : ''}
            </div>
            <button class="btn btn-sm ${open ? 'btn-dark' : ''}" title="이 연자의 강의·사회 일정 보기·전송" onclick="toggleSchedule('${e.id}')">📋 강의/사회 목록 <span class="sch-count">${sch.lectures.length}/${sch.sessionsMod.length}</span> ${open ? '▲' : '▾'}</button>
            <div class="cv-group">
                ${SHOW_CV_REQUEST ? `
                <button class="btn btn-sm" title="${m.email ? 'CV 등록 요청 메일(Gmail 작성창)' : '이메일이 없습니다 — 연자 정보에 이메일을 추가하세요'}" onclick="requestCV('${e.id}')">✉️ CV요청 메일보내기</button>
                <button class="btn btn-sm" title="CV 등록 링크 복사(카톡·문자 등에 붙여넣기)" onclick="copyCVLink('${e.id}')">🔗 CV요청 링크복사</button>` : ''}
                <button class="btn btn-sm" title="강의·일정 입력 링크 — 국내/해외를 링크 안에서 선택해 강의 제목(해외는 여행 일정·동반자 포함)을 제출" onclick="copySubmitLink('${e.id}')">📝 강의·일정 입력 링크</button>
                <button class="btn btn-sm btn-danger-ghost" onclick="removePerson('${e.id}')">제거</button>
            </div>
        </div>
        ${open ? scheduleHtml(e.id) : ''}`;
    }).join('');
}

const ORG_NAME = '대한미용성형레이저의학회(ASLS)';
// CV요청(메일/링크) 버튼 숨김 — 필요해지면 true 로 바꾸면 다시 보인다. (연자 행 / 사용자 요청 2026-11)
const SHOW_CV_REQUEST = false;

// (행사,연자) → 짧은 결정적 토큰. /cvTokens/<t> = {c,s} 매핑 저장 후 짧은 링크 반환.
function shortToken(id) {
    const key = CONF_ID + '|' + id;
    let h = 0x811c9dc5;
    for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(36);
}
function cvLink(id) {
    const t = shortToken(id);
    database.ref('/cvTokens/' + t).set({ c: CONF_ID, s: id }).catch(() => { });   // 매핑 저장(멱등)
    // 저장소 루트의 짧은 진입 페이지로 연결: .../conference-scheduler/cv.html?t=<t>
    const base = new URL('../../cv.html', location.href);
    base.searchParams.set('t', t);
    return base.href;
}
// 강의·일정 제출 링크(통합) — 토큰 없이 행사·연자 ID 직접 전달. 링크 안에서 국내/해외 선택.
function tripLink(id) {
    const base = new URL('../../trip.html', location.href);
    base.searchParams.set('c', CONF_ID);
    base.searchParams.set('s', id);
    return base.href;
}

// 통합 '강의·일정 입력 링크' 복사 — 국내/해외 공통
window.copySubmitLink = async function (id) {
    if (!AdminAuth.requireEdit()) return;
    try {
        const m = Masters.speaker(id) || {};
        const ct = (await database.ref('/adminConferences/' + CONF_ID + '/title').once('value')).val() || '학술대회';
        const url = tripLink(id);
        const text = `[ASLS] ${m.nameKo || m.nameEn || ''} 선생님, ${ct} 강의·일정 입력 링크입니다.\n링크에서 국내/해외를 선택해 강의 제목(해외는 여행 일정·동반자 포함)을 입력·제출해 주세요.\n(개인 링크이니 다른 분께 공유하지 마세요)\n${url}`;
        const done = () => Toast.success('강의·일정 입력 링크를 복사했습니다. 카톡·문자로 보내세요.');
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
        else fallbackCopy(text, done);
    } catch (e) { Toast.error('링크 생성 실패: ' + (e.message || e)); }
};

// 이 연자의 강의 목록(필터 없이 전체) → 메일용 평문 텍스트
function personLectureListText(id) {
    const { lectures } = personSchedule(id);
    const sorted = lectures.slice().sort((a, b) => {
        if (!!a.unplaced !== !!b.unplaced) return a.unplaced ? 1 : -1;
        return (a.date || '').localeCompare(b.date || '') || ((a.start ?? 0) - (b.start ?? 0));
    });
    return scheduleSectionText(sorted);
}
function deadlineText() {
    const d = CONF_SUBMIT.deadline;
    if (!d) return '';
    return dowDate(d);   // YYYY-MM-DD (요일)
}

/* 스팸에 안 걸리도록 자연스럽고 전문적인 안내문 (명확한 발신 주체, 서명 포함) — CV·사진·강의 초록 접수 안내 */
function cvEmailParts(id) {
    const m = Masters.speaker(id) || {};
    const title = confTitleText();
    const name = m.nameKo || m.nameEn || '';
    const sc = CONF_SUBMIT || {};
    const subject = `${title} 강의원고·CV 및 사진 접수 안내`;

    const lines = [];
    lines.push(`안녕하세요, ${name ? name + ' 선생님' : '선생님'}.`);
    lines.push('');
    lines.push(`${ORG_NAME} 사무국입니다.`);
    lines.push(`${title} 연자로 모시게 되어 진심으로 감사드립니다.`);
    lines.push('원활한 학술대회 준비를 위해 강의원고(초록)·CV·사진 접수를 아래와 같이 안내드립니다.');

    // 행사 개요
    const overview = [];
    if (sc.deadline) overview.push(`○ 접수 마감: ${deadlineText()} 까지`);
    if (CONF_VENUE) overview.push(`○ 장소: ${CONF_VENUE}`);
    if (sc.programUrl) overview.push(`○ 프로그램 바로가기: ${sc.programUrl}`);
    if (overview.length) { lines.push(''); lines.push(...overview); }

    // 강의 일정
    lines.push('');
    lines.push('■ 선생님의 강의 일정');
    lines.push(personLectureListText(id));

    // 제출 방법
    lines.push('');
    lines.push('■ 제출 방법');
    lines.push('① CV(약력)·사진·강의 초록: 아래 온라인 제출 페이지에서 직접 입력·제출');
    lines.push(cvLink(id));
    if (sc.manuscriptUploadUrl) {
        lines.push('');
        lines.push('② 강의원고(워드/PPT) 파일: 아래 링크로 업로드');
        lines.push(sc.manuscriptUploadUrl);
    }

    if (sc.formatNote) { lines.push(''); lines.push('■ 접수 형식'); lines.push(sc.formatNote); }
    if (sc.inquiry) { lines.push(''); lines.push('■ 문의처'); lines.push(sc.inquiry); }

    lines.push('');
    lines.push('강의 시간은 준비 상황에 따라 변경될 수 있으며, 변경 시 다시 안내드립니다.');
    lines.push('늘 감사드립니다.');
    lines.push('');
    lines.push(`${ORG_NAME} 사무국 드림`);

    return { m, subject, body: lines.join('\n') };
}

/* CV 요청 메일 — Gmail 작성창을 열어 안내문 + CV 등록 링크를 채워준다 */
window.requestCV = function (id) {
    const { m, subject, body } = cvEmailParts(id);
    const gmail = 'https://mail.google.com/mail/?view=cm&fs=1'
        + '&to=' + encodeURIComponent(m.email || '')
        + '&su=' + encodeURIComponent(subject)
        + '&body=' + encodeURIComponent(body);
    window.open(gmail, '_blank');
    if (!m.email) Toast.info('이 연자의 이메일이 없습니다. Gmail 작성창에서 수신인을 직접 입력하거나, 연자 정보에 이메일을 등록하세요.');
};

/* 제출 링크만 클립보드로 복사 — 카톡·문자·다른 메일에 붙여넣기 용 (라벨 + 링크) */
window.copyCVLink = function (id) {
    const url = 'ASLS 연자 정보 · CV 제출\n' + cvLink(id);
    const done = () => Toast.success('제출 링크를 복사했습니다. 원하는 곳에 붙여넣으세요.');
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(done).catch(() => fallbackCopy(url, done));
    } else { fallbackCopy(url, done); }
};
/* 해외 연자 여행·강의 제출 링크 복사 (영문 폼) */
window.copyTripLink = function (id) {
    const url = 'ASLS · Speaker Travel & Lecture\n' + tripLink(id);
    const done = () => Toast.success('일정요청 링크를 복사했습니다. 해외 연자에게 보내세요.');
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(done).catch(() => fallbackCopy(url, done));
    } else { fallbackCopy(url, done); }
};
function fallbackCopy(text, done) {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { Toast.info('복사 실패 — 링크: ' + text); }
    ta.remove();
}

/* 자동완성 (마스터에서 검색 + 새 연자 등록) */
setupAutocomplete(
    document.getElementById('spkInput'),
    document.getElementById('spkAc'),
    q => {
        const ql = q.toLowerCase();
        const inConf = new Set(CONF_SPK.map(e => e.id));
        const items = Masters.speakers
            .filter(s => !inConf.has(s.id) && [s.nameKo, s.nameEn, s.affiliationKo, s.affiliationEn].join(' ').toLowerCase().includes(ql))
            .map(s => ({ label: `${escapeHtml(s.nameKo || '')} <span class="sub">${escapeHtml(s.nameEn || '')}${s.affiliationKo ? ' · ' + escapeHtml(s.affiliationKo) : ''}</span>`, value: { type: 'existing', s } }));
        const exact = Masters.speakers.some(s => (s.nameKo || '').toLowerCase() === ql);
        if (q && !exact) items.push({ label: `➕ "<b>${escapeHtml(q)}</b>" 새 연자로 등록`, value: { type: 'new', name: q } });
        return items;
    },
    async val => {
        if (!AdminAuth.requireEdit()) return;
        if (val.type === 'existing') { addPerson(val.s.id); return; }
        const name = (val.name || '').trim(); if (!name) return;
        // 신규 연자 → 연자 관리와 동일한 전체 등록창을 연다 (사진·영문명·소속·ASLS 역할)
        openNewSpeakerModal(name);
    }
);

/* ============================================================
   새 연자 등록 모달 (연자 관리 speakers.js와 동일한 필드 → 마스터에 저장 후 이 행사에 추가)
   ============================================================ */
let spkPhotoData = '';

window.openNewSpeakerModal = function (name) {
    if (!AdminAuth.requireEdit()) return;
    document.getElementById('spkNameKo').value = name || '';
    ['spkNameEn', 'spkAffKo', 'spkAffEn', 'spkCv', 'spkEmail'].forEach(id => document.getElementById(id).value = '');
    document.getElementById('spkRoleExec').checked = false;
    document.getElementById('spkRoleAdvisor').checked = false;
    document.getElementById('spkRoleAmb').checked = false;
    document.getElementById('spkRoleInvited').checked = false;
    spkPhotoData = '';
    document.getElementById('spkPhotoFile').value = '';
    refreshSpkPhotoPreview();
    document.getElementById('spkModal').classList.add('open');
    setTimeout(() => document.getElementById('spkNameKo').focus(), 50);
    // 검색창 비우기
    const inp = document.getElementById('spkInput'); if (inp) inp.value = '';
};

window.closeSpeakerModal = function () { document.getElementById('spkModal').classList.remove('open'); };

window.saveNewSpeaker = function () {
    if (!AdminAuth.requireEdit()) return;
    const nameKo = document.getElementById('spkNameKo').value.trim();
    if (!nameKo) { Toast.warning('연자 이름(국문)을 입력하세요.'); return; }
    const affKo = document.getElementById('spkAffKo').value.trim();
    // 마스터 중복 체크 (이름+소속국문) → 있으면 그 연자를 이 행사에 추가
    const dup = Masters.speakers.find(s => (s.nameKo || '').trim() === nameKo && (s.affiliationKo || '').trim() === affKo);
    if (dup) {
        Toast.info('이미 등록된 연자입니다. 이 행사에 추가합니다.');
        closeSpeakerModal(); addPerson(dup.id); return;
    }
    const id = uuid();
    const data = {
        nameKo,
        nameEn: document.getElementById('spkNameEn').value.trim(),
        affiliationKo: affKo,
        affiliationEn: document.getElementById('spkAffEn').value.trim(),
        cv: document.getElementById('spkCv').value.trim(),
        email: document.getElementById('spkEmail').value.trim(),
        roleExec: document.getElementById('spkRoleExec').checked,
        roleAdvisor: document.getElementById('spkRoleAdvisor').checked,
        roleAmb: document.getElementById('spkRoleAmb').checked,
        roleInvited: document.getElementById('spkRoleInvited').checked,
        photo: spkPhotoData || '',
        order: Masters.speakers.length,
        createdAt: firebase.database.ServerValue.TIMESTAMP,
        updatedAt: firebase.database.ServerValue.TIMESTAMP
    };
    Contacts.splitSpeaker(id, data).then(d => database.ref('/adminSpeakers/' + id).set(d))
        .then(() => {
            logActivity('create', 'speaker', `연자 "${nameKo}" 등록`, { entityId: id });
            closeSpeakerModal();
            addPerson(id);
            Toast.success(`"${nameKo}" 연자 관리에 등록 후 이 행사에 추가했습니다.`);
        })
        .catch(e => Toast.error('등록 실패: ' + e.message));
};

/* 사진 업로드/미리보기 (speakers.js와 동일) */
function refreshSpkPhotoPreview() {
    const img = document.getElementById('spkPhotoPreview');
    const empty = document.getElementById('spkPhotoEmpty');
    const clr = document.getElementById('spkPhotoClear');
    if (spkPhotoData) {
        img.src = spkPhotoData; img.style.display = ''; empty.style.display = 'none'; clr.style.display = '';
    } else {
        img.removeAttribute('src'); img.style.display = 'none'; empty.style.display = ''; clr.style.display = 'none';
    }
}
window.clearSpkPhoto = function () {
    spkPhotoData = '';
    document.getElementById('spkPhotoFile').value = '';
    refreshSpkPhotoPreview();
};
document.getElementById('spkPhotoFile').addEventListener('change', async e => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) { Toast.warning('이미지 파일만 업로드할 수 있습니다.'); e.target.value = ''; return; }
    try {
        const cropped = await openImageCropper(file, { out: 400 });
        if (cropped) { spkPhotoData = cropped; refreshSpkPhotoPreview(); }   // 취소 시 기존 사진 유지
    } catch (err) { Toast.error('이미지 처리 실패: ' + err.message); }
    e.target.value = '';
});

function confTitleText() { return document.getElementById('confName').textContent || ''; }

function addPerson(id) {
    if (!AdminAuth.requireEdit()) return;
    if (CONF_SPK.find(e => e.id === id)) { Toast.info('이미 추가된 연자입니다.'); return; }
    const m = Masters.speaker(id) || {};
    cRef().child('confSpeakers/' + id).set({ role: '연자', order: CONF_SPK.length })
        .then(() => logActivity('participate', 'speaker', `연자 "${m.nameKo || m.nameEn || ''}" 행사 추가`, { confId: CONF_ID, confTitle: confTitleText(), entityId: id }))
        .catch(e => Toast.error('추가 실패: ' + e.message));
}
window.setRole = function (id, role) {
    if (!AdminAuth.requireEdit()) return;
    const m = Masters.speaker(id) || {};
    cRef().child('confSpeakers/' + id + '/role').set(role)
        .then(() => logActivity('update', 'speaker', `연자 "${m.nameKo || m.nameEn || ''}" 역할 → ${role}`, { confId: CONF_ID, confTitle: confTitleText(), entityId: id }))
        .catch(e => Toast.error('저장 실패: ' + e.message));
};
window.removePerson = async function (id) {
    if (!AdminAuth.requireEdit()) return;
    const m = Masters.speaker(id) || {};
    const ok = await confirmDialog(`"${m.nameKo || m.nameEn || ''}" 을(를) 이 행사에서 제거할까요?\n(연자 마스터에서는 삭제되지 않습니다.)`, { danger: true, okText: '제거' });
    if (!ok) return;
    cRef().child('confSpeakers/' + id).remove()
        .then(() => logActivity('participate', 'speaker', `연자 "${m.nameKo || m.nameEn || ''}" 행사 제거`, { confId: CONF_ID, confTitle: confTitleText(), entityId: id }))
        .catch(e => Toast.error('제거 실패: ' + e.message));
};
