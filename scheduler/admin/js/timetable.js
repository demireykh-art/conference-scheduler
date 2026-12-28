/**
 * timetable.js — 시간표 및 프로그램 구성 (리스트형)
 * 구조: 행사 > 룸(탭) > 세션 > 강의(순서대로, 시작시각 자동 계산)
 * 데이터: /adminConferences/<id>/rooms/<roomId>/sessions/<sessionId>/lectures/<lecId>
 */

const CONF_ID = new URLSearchParams(location.search).get('id');
try { if (CONF_ID) localStorage.setItem('asls_lastConfId', CONF_ID); } catch (e) { }
const confRef = () => database.ref('/adminConferences/' + CONF_ID);
const ctitle = () => (CONF && CONF.title) || '';   // 변경이력 기록용 행사명

let CONF = null;              // 전체 행사 객체
let CURRENT_ROOM = null;      // 현재 선택된 룸 id
let ROOM_TAB_CENTER = false;  // 다음 룸탭 렌더에서 선택된 탭을 가로 중앙으로 스크롤할지
let editingSession = null;    // { roomId, sessionId } | { roomId }(신규)
let movingLecture = null;     // { roomId, sessionId, lecId }
let placingTarget = null;     // { roomId, sessionId } (배치 대상 세션)
let editingDuration = null;   // { roomId, sessionId, lecId }
let POOL = [];                // 이 행사의 강의 풀
let newRoomDate = '';         // 룸 추가 모달에서 선택한 날짜
let CONFLICT_IDS = new Set(); // 현재 중복(연자 겹침) 강의 id 집합
let CONFLICT_MAP = {};        // refId → 겹친 상대 목록 [{roomId,lecId,roomName,title,start,end,via}]
let DUP_PLACE_IDS = new Set(); // 같은 강의(lectureId)가 2곳 이상 배치됨 = 중복배치
let CONFS = [];               // 전체 행사 목록 (전환기용)

const SPEAKER_TRAVEL_MIN = 10; // 다른 룸 이동 시간(분)

/* ---------- 초기화 ---------- */
document.getElementById('sidebarMount').innerHTML = renderSidebar('timetable');
Masters.init();   // 연자 이름·사진 표시(중복 알림)용
// 마스터(연자 사진 등) 로드/변경 시 시간표 다시 그림
document.addEventListener('masters-change', () => { if (CONF) renderAll(); });

// 행사 목록 로드 → 좌우 전환기 (id 없으면 첫 행사로 이동)
// 행사 목록(전환기용): 제목·기간만 가볍게 조회. 현재 행사 데이터는 CONF_ID로 따로 로드. shallow 실패 시 폴백.
(function loadTtConfs() {
    const DB = (window.AppConfig && AppConfig.firebase && AppConfig.firebase.databaseURL) || '';
    const apply = () => {
        if (!CONF_ID && CONFS.length) {
            let last = ''; try { last = localStorage.getItem('asls_lastConfId') || ''; } catch (e) { }  // 마지막 보던 행사
            const target = CONFS.find(c => c.id === last) ? last : CONFS[0].id;
            location.replace('timetable.html?id=' + target); return;
        }
        renderConfSwitcher();
    };
    fetch(DB + '/adminConferences.json?shallow=true&_=' + Date.now(), { cache: 'no-store' })
        .then(r => r.ok ? r.json() : null)
        .then(keymap => {
            if (!keymap) throw new Error('shallow unavailable');
            const ids = Object.keys(keymap);
            return Promise.all(ids.map(id => Promise.all([
                database.ref('/adminConferences/' + id + '/title').once('value').then(s => s.val()).catch(() => ''),
                database.ref('/adminConferences/' + id + '/order').once('value').then(s => s.val()).catch(() => null),
                database.ref('/adminConferences/' + id + '/startDate').once('value').then(s => s.val()).catch(() => ''),
                database.ref('/adminConferences/' + id + '/endDate').once('value').then(s => s.val()).catch(() => '')
            ]).then(([title, order, startDate, endDate]) => ({ id, title: title || '', order: order == null ? 9999 : order, startDate: startDate || '', endDate: endDate || '' }))));
        })
        .then(arr => { CONFS = arr.sort((a, b) => a.order - b.order || (a.title || '').localeCompare(b.title || '', 'ko')); apply(); })
        .catch(() => { database.ref('/adminConferences').once('value').then(s => { CONFS = toOrderedArray(s.val() || {}); apply(); }).catch(() => { }); });
})();

function renderConfSwitcher() {
    const el = document.getElementById('confSwitcher');
    if (!el) return;
    if (!CONFS.length) { el.innerHTML = ''; return; }
    const idx = CONFS.findIndex(c => c.id === CONF_ID);
    const cur = CONFS[idx] || null;
    const prev = idx > 0 ? CONFS[idx - 1].id : '';
    const next = (idx >= 0 && idx < CONFS.length - 1) ? CONFS[idx + 1].id : '';
    const opts = CONFS.map(c => `<option value="${c.id}" ${c.id === CONF_ID ? 'selected' : ''}>${escapeHtml(c.title || '(제목 없음)')}</option>`).join('');
    el.innerHTML = `
        <button class="cs-arrow" ${prev ? '' : 'disabled'} onclick="gotoConf('${prev}')" title="이전 행사">‹</button>
        <select class="cs-select" onchange="gotoConf(this.value)">${opts}</select>
        <button class="cs-arrow" ${next ? '' : 'disabled'} onclick="gotoConf('${next}')" title="다음 행사">›</button>
        ${cur && cur.startDate ? `<span class="cs-date">${escapeHtml(fmtDateRange(cur.startDate, cur.endDate))}</span>` : ''}`;
}
window.gotoConf = function (id) { if (id && id !== CONF_ID) location.href = 'timetable.html?id=' + id; };
// 변경 이력 — 이 행사로 필터해서 열기
window.gotoActivity = function () {
    const t = (CONF && CONF.title) || '';
    location.href = 'activity.html?conf=' + encodeURIComponent(CONF_ID || '') + (t ? '&t=' + encodeURIComponent(t) : '');
};

// 배치 모달 분류 필터 + 검색 이벤트
document.getElementById('placeCatFilter').innerHTML =
    '<option value="">전체 분류</option>' + PRODUCT_CATEGORIES.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
document.getElementById('placeSearch').addEventListener('input', renderPlaceList);
document.getElementById('placeCatFilter').addEventListener('change', renderPlaceList);
document.getElementById('placeHidePlaced').addEventListener('change', renderPlaceList);
['placeGradeFilter', 'placeTypeFilter', 'placeSort'].forEach(id => { const el = document.getElementById(id); if (el) el.addEventListener('change', renderPlaceList); });
document.getElementById('ttSearch').addEventListener('input', runTtSearch);

if (!CONF_ID) {
    document.getElementById('sessions').innerHTML =
        '<div class="card empty-state">행사 id가 없습니다. <a href="index.html">행사 목록</a>에서 시간표를 선택하세요.</div>';
} else {
    confRef().on('value', snap => {
        CONF = snap.val();
        if (!CONF) {
            document.getElementById('sessions').innerHTML =
                '<div class="card empty-state">행사를 찾을 수 없습니다.</div>';
            return;
        }
        renderAll();
        if (document.getElementById('placeModal').classList.contains('open')) renderPlaceList();
        if (ttQuery()) runTtSearch();
        handleDeepLink();   // 강의 관리에서 배치 위치 클릭으로 진입 시 해당 룸/강의로 이동
    });
    confRef().child('lecturePool').on('value', snap => {
        POOL = toOrderedArray(snap.val());
        if (document.getElementById('placeModal').classList.contains('open')) renderPlaceList();
        if (ttQuery()) runTtSearch();
        renderQuickIfOpen();
    });
}

/* ============================================================
   시간표 강의 검색 (제목·연자·회사) — 하이라이트/필터 + 다른 룸·미배치 안내
   ============================================================ */
function ttQuery() {
    const el = document.getElementById('ttSearch');
    return el ? el.value.trim().toLowerCase() : '';
}

function lecSearchText(lec) {
    const pool = lec.lectureId ? POOL.find(p => p.id === lec.lectureId) : null;
    const parts = [lec.titleKo, lec.titleEn, lec.partnerKo, lec.partnerEn, lec.productKo, lec.productEn, lec.name,
        pool && pool.titleKo, pool && pool.titleEn, pool && pool.partnerKo, pool && pool.partnerEn];
    (lec.speakers || []).forEach(s => parts.push(s.nameKo, s.nameEn, s.affiliationKo, s.affiliationEn));
    if (pool) (pool.speakers || []).forEach(s => parts.push(s.nameKo, s.nameEn));
    if (lec.moderator) parts.push(lec.moderator.nameKo, lec.moderator.nameEn);
    return parts.filter(Boolean).join(' ').toLowerCase();
}
function poolSearchText(p) {
    const parts = [p.titleKo, p.titleEn, p.partnerKo, p.partnerEn, p.productKo, p.productEn];
    (p.speakers || []).forEach(s => parts.push(s.nameKo, s.nameEn, s.affiliationKo, s.affiliationEn));
    return parts.filter(Boolean).join(' ').toLowerCase();
}

// 좌장/사회자(세션 단위)에서 이름이 일치하는 세션 수집
function collectModeratorMatches(q) {
    const out = [];
    (orderedRooms() || []).forEach(room => {
        Object.entries((CONF.rooms[room.id] || {}).sessions || {}).forEach(([sid, sess]) => {
            const mods = sessionModArr(sess);
            if (!mods.length) return;
            const hay = mods.map(m => `${m.nameKo || ''} ${m.nameEn || ''} ${m.affiliationKo || ''}`).join(' ').toLowerCase();
            if (!hay.includes(q)) return;
            out.push({
                roomId: room.id, roomName: room.name || '룸', date: room.date || '',
                sessionId: sid, sessionName: sess.name || '(세션)',
                mods: mods.map(m => m.nameKo || m.nameEn).filter(Boolean)
            });
        });
    });
    return out;
}

// 배치된 강의(모든 룸) 목록 수집
function collectPlacedLectures() {
    const out = [];
    (orderedRooms() || []).forEach(room => {
        Object.entries((CONF.rooms[room.id] || {}).sessions || {}).forEach(([sid, sess]) => {
            Object.entries(sess.lectures || {}).forEach(([lid, lec]) => {
                if (lec.isBreak) return;
                out.push({
                    roomId: room.id, roomName: room.name || '룸', date: room.date || '',
                    sessionId: sid, sessionName: sess.name || '', lecId: lid,
                    title: lec.titleKo || lec.titleEn || (lec.isPanel ? 'Q&A & Panel' : '(제목 없음)'),
                    text: lecSearchText(lec)
                });
            });
        });
    });
    return out;
}

function runTtSearch() {
    const q = ttQuery();
    const infoEl = document.getElementById('ttSearchInfo');
    const resEl = document.getElementById('ttSearchResults');
    const clearBtn = document.getElementById('ttSearchClear');
    if (clearBtn) clearBtn.style.display = q ? '' : 'none';

    if (!q || !CONF) { infoEl.textContent = ''; resEl.innerHTML = ''; applyTtHighlight(''); return; }

    const placed = collectPlacedLectures().filter(x => x.text.includes(q));
    const placedPoolIds = new Set();
    Object.values(CONF.rooms || {}).forEach(room =>
        Object.values(room.sessions || {}).forEach(sess =>
            Object.values(sess.lectures || {}).forEach(lec => { if (lec.lectureId) placedPoolIds.add(lec.lectureId); })));
    const unplaced = POOL.filter(p => !placedPoolIds.has(p.id) && poolSearchText(p).includes(q));

    const modMatches = collectModeratorMatches(q);

    const here = placed.filter(x => x.roomId === CURRENT_ROOM).length;
    infoEl.innerHTML = `총 <b>${placed.length}</b>건 매칭 · 이 룸 ${here}`
        + (modMatches.length ? ` · 좌장/사회 <b>${modMatches.length}</b>` : '')
        + ` · 미배치 <b>${unplaced.length}</b>건`;

    let html = '';
    if (modMatches.length) {
        html += `<div class="ttsr-group"><span class="ttsr-label mod">좌장/사회</span>${modMatches.map(m =>
            `<button class="ttsr-chip ${m.roomId === CURRENT_ROOM ? 'here' : ''}" onclick="ttGotoSession('${m.roomId}','${m.sessionId}')" title="${escapeHtml(m.roomName)}${m.date ? ' · ' + escapeHtml(m.date) : ''} · ${escapeHtml(m.sessionName)}">
                ${escapeHtml(m.sessionName)} · 좌장 ${escapeHtml(m.mods.join(', '))} <span class="ttsr-loc">${escapeHtml(m.roomName)}${m.date ? '·' + escapeHtml(m.date) : ''}</span>
            </button>`).join('')}</div>`;
    }
    if (placed.length) {
        html += `<div class="ttsr-group"><span class="ttsr-label">배치됨</span>${placed.map(x =>
            `<button class="ttsr-chip ${x.roomId === CURRENT_ROOM ? 'here' : ''}" onclick="ttGoto('${x.roomId}','${x.lecId}')" title="${escapeHtml(x.roomName)}${x.date ? ' · ' + escapeHtml(x.date) : ''} · ${escapeHtml(x.sessionName)}">
                ${escapeHtml(x.title)} <span class="ttsr-loc">${escapeHtml(x.roomName)}${x.date ? '·' + escapeHtml(x.date) : ''}</span>
            </button>`).join('')}</div>`;
    }
    if (unplaced.length) {
        html += `<div class="ttsr-group"><span class="ttsr-label warn">미배치</span>${unplaced.map(p =>
            `<span class="ttsr-chip unplaced" title="아직 시간표에 배치되지 않은 강의">${escapeHtml(p.titleKo || p.titleEn || '(제목 없음)')}${p.partnerKo ? ` <span class="ttsr-loc">${escapeHtml(p.partnerKo)}</span>` : ''}</span>`).join('')}</div>`;
    }
    if (!placed.length && !unplaced.length && !modMatches.length) html = `<div class="ttsr-empty">일치하는 강의·좌장/사회가 없습니다.</div>`;
    resEl.innerHTML = html;

    applyTtHighlight(q);
}

// 현재 보이는 룸의 강의 행에 하이라이트/흐리게 적용
function applyTtHighlight(q) {
    const rows = document.querySelectorAll('#sessions .lecture-row');
    rows.forEach(row => {
        row.classList.remove('lec-hit', 'lec-dim');
        if (!q) return;
        const lid = row.getAttribute('data-lec');
        const room = getRoom(CURRENT_ROOM);
        let lec = null;
        (room ? Object.values(room.sessions || {}) : []).some(s => {
            if (s.lectures && s.lectures[lid]) { lec = s.lectures[lid]; return true; }
            return false;
        });
        if (!lec) return;
        if (lecSearchText(lec).includes(q)) row.classList.add('lec-hit');
        else row.classList.add('lec-dim');
    });
}

window.ttGoto = function (roomId, lecId) {
    if (roomId !== CURRENT_ROOM) selectRoom(roomId);
    setTimeout(() => {
        const row = document.querySelector(`#sessions .lecture-row[data-lec="${lecId}"]`);
        if (row) {
            row.scrollIntoView({ behavior: 'smooth', block: 'center' });
            row.classList.add('lec-flash');
            setTimeout(() => row.classList.remove('lec-flash'), 1600);
        }
    }, roomId !== CURRENT_ROOM ? 60 : 0);
};

// 좌장/사회 검색 결과 → 해당 룸·세션으로 이동(세션 블록 강조)
window.ttGotoSession = function (roomId, sessionId) {
    if (roomId !== CURRENT_ROOM) selectRoom(roomId);
    setTimeout(() => {
        const el = document.querySelector(`#sessions .session-block[data-session="${sessionId}"]`);
        if (el) {
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            el.classList.add('sess-flash');
            setTimeout(() => el.classList.remove('sess-flash'), 1600);
        }
    }, roomId !== CURRENT_ROOM ? 60 : 0);
};

window.clearTtSearch = function () {
    const el = document.getElementById('ttSearch');
    if (el) el.value = '';
    runTtSearch();
};

// 강의 관리 등 외부에서 ?room=&lec= 로 진입하면 해당 룸을 열고 강의를 강조 (최초 1회)
let _deepLinkDone = false;
function handleDeepLink() {
    if (_deepLinkDone) return;
    const params = new URLSearchParams(location.search);
    const roomId = params.get('room'), lecId = params.get('lec');
    if (!roomId || !(CONF && CONF.rooms && CONF.rooms[roomId])) return;
    _deepLinkDone = true;
    ttGoto(roomId, lecId || '');
}

// 같은 풀 강의(lectureId)가 시간표 여러 곳에 배치되었는지 계산 → 중복배치 집합
function computeDupPlaceIds() {
    const cnt = {};
    Object.values((CONF && CONF.rooms) || {}).forEach(room =>
        Object.values(room.sessions || {}).forEach(sess =>
            Object.values(sess.lectures || {}).forEach(lec => {
                if (lec.lectureId) cnt[lec.lectureId] = (cnt[lec.lectureId] || 0) + 1;
            })));
    const set = new Set();
    Object.keys(cnt).forEach(id => { if (cnt[id] >= 2) set.add(id); });
    return set;
}

/* ---------- 룸 정렬 헬퍼 ---------- */
function orderedRooms() { return toOrderedArray(CONF && CONF.rooms); }
function getRoom(id) { return (CONF && CONF.rooms && CONF.rooms[id]) ? { id, ...CONF.rooms[id] } : null; }

/* ============================================================
   렌더
   ============================================================ */
function renderAll() {

    const rooms = orderedRooms();
    if (!CURRENT_ROOM || !rooms.find(r => r.id === CURRENT_ROOM)) {
        CURRENT_ROOM = rooms.length ? rooms[0].id : null;
    }
    renderRoomTabs(rooms);
    renderRoomSettings();
    renderSessions();
}

/* ---------- 룸 탭 (날짜별 한 줄 · 룸이 많으면 가로 스크롤) ---------- */
function renderRoomTabs(rooms) {
    const box = document.getElementById('roomTabs');

    // 재렌더 전, 날짜별 줄의 가로 스크롤 위치 저장 (데이터 갱신 시 좌측으로 튀는 것 방지)
    const prevScroll = {};
    box.querySelectorAll('.room-tab-row[data-date]').forEach(row => {
        const sc = row.querySelector('.room-tab-scroll');
        if (sc) prevScroll[row.getAttribute('data-date')] = sc.scrollLeft;
    });

    // 날짜별 그룹화 (전역 order 유지) → 날짜 오름차순, 날짜미정은 마지막
    const groups = [], byDate = {};
    rooms.forEach(r => {
        const key = r.date || '';
        if (!byDate[key]) { byDate[key] = { date: key, rooms: [] }; groups.push(byDate[key]); }
        byDate[key].rooms.push(r);
    });
    groups.sort((a, b) => (!a.date ? 1 : !b.date ? -1 : a.date.localeCompare(b.date)));

    const tabBtn = r => {
        const alerts = r.id === CURRENT_ROOM ? 0 : roomAlertCount(r.id);
        return `
        <button class="room-tab ${r.id === CURRENT_ROOM ? 'active' : ''}" data-room="${r.id}"
            onclick="selectRoom('${r.id}')">
            <span class="grip" title="드래그하여 순서 변경">⋮⋮</span>${escapeHtml(r.name || '(이름 없음)')}
            ${r.memo ? `<span class="room-tab-memo" title="메모: ${escapeHtml(r.memo)}">📝</span>` : ''}
            ${r.publicOpen ? '<span class="room-tab-pub" title="홈페이지 공개 중">🌐</span>' : ''}
            ${r.kmaSubmit ? '<span class="room-tab-kma" title="의협제출 대상">의협</span>' : ''}
            ${alerts ? `<span class="room-tab-alert" title="이 룸에서 최근 이동/삭제된 강의 ${alerts}건">🔔${alerts}</span>` : ''}
        </button>`;
    };

    const rowsHtml = groups.map(g => {
        const label = g.date
            ? `<span class="room-tab-daterow">${escapeHtml(dayLabel(g.date))}</span>`
            : `<span class="room-tab-daterow nodate">날짜미정</span>`;
        return `<div class="room-tab-row" data-date="${escapeHtml(g.date || '')}">${label}<div class="room-tab-scroll">${g.rooms.map(tabBtn).join('')}</div></div>`;
    }).join('');

    const trashCount = (CONF && CONF.roomTrash) ? Object.keys(CONF.roomTrash).length : 0;
    const trashBtn = trashCount ? `<button class="room-tab trash-tab" onclick="openTrashModal()" title="삭제된 룸 복원">🗑 휴지통 ${trashCount}</button>` : '';
    const importBtn = `<button class="room-tab import-tab" onclick="openImportModal()" title="전체강의 엑셀 파일로 룸 가져오기/복원">📥 엑셀 가져오기</button>`;
    const restoreBtns = `<button class="room-tab" onclick="saveRestorePoint()" title="지금 시간표 배치를 되돌리기 지점으로 저장(테스트 전에 눌러두세요)">📌 되돌리기 지점</button><button class="room-tab" onclick="restoreTimetable()" title="저장해둔 되돌리기 지점으로 시간표 복원">♻️ 되돌리기</button>`;
    const dupCount = computeDupPlaceIds().size;
    const dupBtn = `<button class="room-tab${dupCount ? ' dup-tab' : ''}" onclick="openDupModal()" title="같은 강의가 2곳 이상 배치된 것들을 한 화면에서 보고 정리">⚠️ 중복배치${dupCount ? ' ' + dupCount : ''} 모아보기</button>`;
    box.innerHTML = rowsHtml + `<div class="room-tab-row addrow"><button class="room-tab add-tab" onclick="openRoomModal()">+ 룸 추가</button>${importBtn}${trashBtn}${restoreBtns}${dupBtn}</div>`;

    // 재렌더 전 가로 스크롤 위치 복원 (선택/데이터 갱신 시 좌측으로 튀지 않게)
    box.querySelectorAll('.room-tab-row[data-date]').forEach(row => {
        const sc = row.querySelector('.room-tab-scroll');
        const prev = prevScroll[row.getAttribute('data-date')];
        if (sc && prev != null) sc.scrollLeft = prev;
    });
    // 선택으로 렌더된 경우, 선택된 룸 탭을 가로 중앙으로 고정
    if (ROOM_TAB_CENTER) { ROOM_TAB_CENTER = false; centerActiveRoomTab(); }

    // 각 날짜(줄) 스크롤 컨테이너 안에서만 드래그 정렬 (줄 간 이동은 자연 차단) — 순서는 전역으로 저장
    box.querySelectorAll('.room-tab-scroll').forEach(sc => {
        enableSort(sc, '.room-tab[data-room]', 'data-room', () => persistRoomOrderFromDom(), 'room');
    });
}

// 선택된 룸 탭을 그 날짜줄 가로 스크롤 컨테이너의 중앙으로 이동
function centerActiveRoomTab() {
    const box = document.getElementById('roomTabs');
    const active = box && box.querySelector('.room-tab.active');
    if (!active) return;
    const scroller = active.parentElement;
    if (!scroller || !scroller.classList.contains('room-tab-scroll')) return;
    const a = active.getBoundingClientRect(), s = scroller.getBoundingClientRect();
    const delta = (a.left - s.left) - (s.width - a.width) / 2;
    scroller.scrollLeft += delta;
}

// 화면(날짜별 그룹) DOM 순서대로 전역 룸 order 저장
function persistRoomOrderFromDom() {
    const ids = [...document.querySelectorAll('#roomTabs .room-tab[data-room]')].map(el => el.getAttribute('data-room'));
    if (ids.length) persistRoomOrder(ids);
}

window.selectRoom = function (id) {
    setRoomSeen(id);   // 이 룸을 보면 변경 배지 해제 기준 갱신
    ROOM_TAB_CENTER = true;   // 선택한 룸 탭을 화면 중앙으로 고정
    CURRENT_ROOM = id; renderRoomTabs(orderedRooms()); renderRoomSettings(); renderSessions();
};

/* ============================================================
   강의 성격(요일·시간) 경고 + 룸 변경 알림(디렉터용)
   ============================================================ */
// 유형 문자열에서 요일 토큰 추출 (일반의 '일' 오탐 방지)
function lecDayTok(t) {
    if (/\(토|토\)|토,|토요일|\/토|토\//.test(t)) return '토';
    if (/\(일|일\)|일,|일요일|\/일|일\//.test(t)) return '일';
    return '';
}
function dayFullName(tok) { return tok === '토' ? '토요일' : tok === '일' ? '일요일' : ''; }
// 날짜 → 요일 토큰
function dateWeekdayTok(d) {
    if (!d) return '';
    const p = d.split('-').map(Number);
    if (!p[0]) return '';
    return ['일', '월', '화', '수', '목', '금', '토'][new Date(p[0], p[1] - 1, p[2]).getDay()];
}
// 강의 유형에서 지정 요일·시간(분) 파싱 (예: 정규강의(일,20) → {day:'일', min:20})
function lecTypeSpec(lec) {
    let day = '', min = null, label = '';
    ((lec && lec.types) || []).forEach(t => {
        if (!t) return;
        const d = lecDayTok(t);
        const mm = /(\d+)\s*분?\s*\)/.exec(t);
        const mn = mm ? parseInt(mm[1], 10) : null;
        if (d || mn != null) { if (!day) day = d; if (min == null) min = mn; if (!label) label = t; }
    });
    return { day, min, label };
}
// 배치/이동/시간변경이 지정 성격과 다르면 확인창 (true=진행)
async function confirmSpecChange(lec, targetRoom, newDur) {
    const spec = lecTypeSpec(lec);
    if (!spec.label) return true;
    const issues = [];
    const roomTok = targetRoom ? dateWeekdayTok(targetRoom.date) : '';
    if (spec.day && roomTok && roomTok !== spec.day) issues.push(`지정 요일 ${dayFullName(spec.day)} → ${dayFullName(roomTok)}`);
    const dur = (newDur != null) ? newDur : (Number(lec.duration) || 0);
    if (spec.min != null && dur && dur !== spec.min) issues.push(`지정 시간 ${spec.min}분 → ${dur}분`);
    if (!issues.length) return true;
    const title = normalizeLecture(lec).titleKo || '(제목 없음)';
    const msg = `이 강의는 '${spec.label}' 유형입니다.\n( ${issues.join(' · ')} )\n\n"${title}" 를 지정과 다르게 두시겠습니까?\n※ 변경 시 담당 디렉터에게 알려주세요.`;
    return await confirmDialog(msg, { okText: '계속' });
}
// 룸 변경 로그 기록 (누가·언제·무엇을)
function logRoomChange(entry) {
    try {
        const u = (window.AdminAuth && AdminAuth.user) || null;
        confRef().child('roomLog').push({
            action: entry.action || 'move',
            title: entry.title || '',
            fromRoomId: entry.fromRoomId || '', fromRoomName: entry.fromRoomName || '',
            toRoomId: entry.toRoomId || '', toRoomName: entry.toRoomName || '',
            byUid: u ? (u.uid || '') : '', byName: u ? (u.displayName || u.email || '') : '',
            at: firebase.database.ServerValue.TIMESTAMP
        });
    } catch (e) { }
}
// 강의 위치(룸·날짜·시간·세션) 한 줄 요약 — 변경이력에 "어디·언제" 를 남기기 위함.
// 세션 맨 뒤에 추가/이동되므로 세션의 현재 끝시각(_end)을 새 강의 시작으로 본다.
function lecLocLabel(roomId, sessionId, durMin) {
    const room = getRoom(roomId);
    if (!room) return '';
    const parts = [room.name || '룸'];
    if (room.date) parts.push(room.date);
    const sess = computeRoom(room).find(s => s.id === sessionId);
    if (sess) {
        const start = sess._end, end = start + (Number(durMin) || 0);
        parts.push(`${formatTime(start)}~${formatTime(end)}`);
        if (sess.name) parts.push(sess.name);
    }
    return parts.join(' · ');
}
// 이미 배치된 강의의 현재 위치(룸·날짜·시간·세션) 요약
function curLecLocLabel(roomId, sessionId, lecId) {
    const room = getRoom(roomId);
    if (!room) return '';
    const sess = computeRoom(room).find(s => s.id === sessionId);
    if (!sess) return room.name || '룸';
    const lec = (sess.lectures || []).find(l => l.id === lecId);
    const parts = [room.name || '룸'];
    if (room.date) parts.push(room.date);
    if (lec) { parts.push(`${formatTime(lec._start)}~${formatTime(lec._end)}`); if (sess.name) parts.push(sess.name); }
    else if (sess.name) parts.push(sess.name);
    return parts.join(' · ');
}
// 세션 위치(룸·날짜·시간) 요약 — 세션 변경이력용. 세션이 현재 CONF에 있을 때 사용.
function sessLocLabel(roomId, sessionId) {
    const room = getRoom(roomId);
    if (!room) return '';
    const parts = [room.name || '룸'];
    if (room.date) parts.push(room.date);
    const sess = computeRoom(room).find(s => s.id === sessionId);
    if (sess) parts.push(`${formatTime(sess._start)}~${formatTime(sess._end)}`);
    return parts.join(' · ');
}
// 룸 끝(새 세션이 시작될 지점) 요약 — 세션 '추가' 직전 위치 계산용
function roomTailLabel(roomId) {
    const room = getRoom(roomId);
    if (!room) return '';
    const parts = [room.name || '룸'];
    if (room.date) parts.push(room.date);
    const ss = computeRoom(room);
    // 고정 시작시간 세션이 있으면 마지막 세션이 가장 늦게 끝나지 않을 수 있음 → 가장 늦은 _end
    const end = ss.length ? Math.max(...ss.map(x => x._end)) : parseTime(room.startTime || '09:00');
    parts.push(`${formatTime(end)}~`);
    return parts.join(' · ');
}
function roomLogArr() {
    const arr = [];
    Object.entries((CONF && CONF.roomLog) || {}).forEach(([id, e]) => { if (e) arr.push({ id, ...e }); });
    arr.sort((a, b) => (b.at || 0) - (a.at || 0));
    return arr;
}
const ROOMLOG_WINDOW = 3 * 24 * 60 * 60 * 1000;   // 최근 3일
function recentRoomChanges(roomId) {
    const cutoff = Date.now() - ROOMLOG_WINDOW;
    return roomLogArr().filter(e => (e.at || 0) >= cutoff && (e.fromRoomId === roomId || e.toRoomId === roomId));
}
// 디렉터가 마지막으로 본 시점 (배지 계산용)
function getRoomSeen(roomId) { try { return Number(localStorage.getItem('asls_roomseen_' + roomId)) || 0; } catch (e) { return 0; } }
function setRoomSeen(roomId) { try { localStorage.setItem('asls_roomseen_' + roomId, String(Date.now())); } catch (e) { } }
// 이 룸에서 '빠져나간'(이동/삭제) 미확인 변경 수
function roomAlertCount(roomId) {
    const seen = getRoomSeen(roomId);
    return recentRoomChanges(roomId).filter(e => e.fromRoomId === roomId && (e.at || 0) > seen).length;
}
function rcTime(ts) {
    if (!ts) return '';
    const d = new Date(ts), p = n => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
// 룸 상단 얇은 변경 알림 바 (접이식)
function renderRoomChangeBar(roomId) {
    const list = recentRoomChanges(roomId);
    if (!list.length) return '';
    const out = list.filter(e => e.fromRoomId === roomId && e.at > getRoomSeen(roomId)).length;
    const rows = list.slice(0, 20).map(e => {
        const dir = e.action === 'delete'
            ? `<b>삭제</b>`
            : (e.fromRoomId === roomId
                ? `${escapeHtml(e.fromRoomName || '')} → <b>${escapeHtml(e.toRoomName || '')}</b> 이동`
                : `<b>${escapeHtml(e.fromRoomName || '')}</b> → ${escapeHtml(e.toRoomName || '')} 이동(들어옴)`);
        return `<div class="rc-row"><span class="rc-when">${rcTime(e.at)}</span> <span class="rc-who">${escapeHtml(e.byName || '누군가')}</span> · "${escapeHtml(e.title || '')}" · ${dir}</div>`;
    }).join('');
    return `<details class="room-change-bar"${out ? ' open' : ''}>
        <summary>🔔 이 룸 최근 변경 <b>${list.length}</b>${out ? ` <span class="rc-new">새 ${out}</span>` : ''}</summary>
        <div class="rc-list">${rows}</div>
    </details>`;
}

// 아젠다담당 선택용 — 등록된 연자 이름 목록(datalist)
function agendaOwnerOptions() {
    const list = (window.Masters && Masters.speakers) || [];
    return list.map(s => {
        const val = s.nameKo || s.nameEn || '';
        if (!val) return '';
        const hint = [s.nameEn && s.nameEn !== val ? s.nameEn : '', s.affiliationKo].filter(Boolean).join(' · ');
        return `<option value="${escapeHtml(val)}">${escapeHtml(hint)}</option>`;
    }).join('');
}

/* ---------- 룸 설정 (컴팩트: 핵심 1줄 + ⚙️ 상세 접기) ---------- */
let ROOM_DETAIL_OPEN = false;
window.toggleRoomDetail = function () { ROOM_DETAIL_OPEN = !ROOM_DETAIL_OPEN; renderRoomSettings(); };
function renderRoomSettings() {
    const el = document.getElementById('roomSettings');
    const addRow = document.getElementById('addSessionRow');
    const room = getRoom(CURRENT_ROOM);
    if (!room) { el.style.display = 'none'; addRow.style.display = 'none'; return; }
    el.style.display = 'block';
    el.classList.add('rs');
    addRow.style.display = room.sessionless ? 'none' : 'flex';   // 오픈렉처는 세션 추가 불가
    const open = ROOM_DETAIL_OPEN;

    const pub = (AdminAuth.canPublish && AdminAuth.canPublish())
        ? `<button type="button" class="pub-toggle ${room.publicOpen ? 'on' : ''}" onclick="updateRoom('publicOpen', ${room.publicOpen ? 'false' : 'true'})" title="켜면 홈페이지(공개 시간표)에 이 룸이 표시됩니다">${room.publicOpen ? '🌐 공개 중' : '⛔ 비공개'}</button>`
        : `<button type="button" class="pub-toggle locked ${room.publicOpen ? 'on' : ''}" disabled title="홈페이지 공개 권한이 있는 계정만 변경할 수 있습니다">${room.publicOpen ? '🌐 공개 중' : '⛔ 비공개'} 🔒</button>`;

    el.innerHTML = `
        <div class="rs-row">
            <div class="field grow" style="min-width:160px">
                <label>룸 이름 <span class="hint-i" title="홈페이지에 이 이름이 룸 제목(헤더)으로 표시됩니다. 예: A Room">ⓘ</span></label>
                <input type="text" value="${escapeHtml(room.name || '')}" onchange="updateRoom('name', this.value)" placeholder="예: A Room">
            </div>
            <div class="field" style="min-width:190px">
                <label>날짜 <span class="hint-i" title="연자 중복 체크 기준 날짜">ⓘ</span></label>
                <div class="day-btns">${renderDayButtons(room)}</div>
            </div>
            <div class="field" style="min-width:110px">
                <label>시작시간</label>
                <input type="time" value="${escapeHtml(room.startTime || '09:00')}" onchange="updateRoom('startTime', this.value)">
            </div>
            <div class="field" style="min-width:120px">
                <label>홈페이지 공개</label>${pub}
            </div>
            <label class="check-inline" style="align-self:flex-end;height:36px"><input type="checkbox" ${room.kmaSubmit ? 'checked' : ''} onchange="updateRoom('kmaSubmit', this.checked)"> 의협제출</label>
            <div class="rs-actions">
                <button class="btn btn-sm ${open ? 'btn-primary' : ''}" onclick="toggleRoomDetail()" title="영문·주제·표시언어·연자소속·아젠다담당·메모 등 상세 설정">⚙️ 상세 ${open ? '▴' : '▾'}</button>
                <button class="btn btn-sm" onclick="duplicateRoom()" title="이 룸을 다른 날짜로 복제">📑 복제</button>
                <button class="btn btn-danger-ghost btn-sm" onclick="deleteRoom('${room.id}')">🗑 삭제</button>
            </div>
        </div>
        <div class="rs-row rs-detail" style="${open ? '' : 'display:none'}">
            <div class="field grow" style="min-width:150px">
                <label>룸 이름(영문) <span class="hint-i" title="영어 버튼일 때 표시됩니다. 비우면 국문 이름이 그대로 표시됩니다.">ⓘ</span></label>
                <input type="text" value="${escapeHtml(room.nameEn || '')}" onchange="updateRoom('nameEn', this.value)" placeholder="비우면 국문 그대로">
            </div>
            <div class="field grow" style="min-width:160px">
                <label>주제 <span class="hint-i" title="홈페이지에서 룸 이름 아래에 부제(카테고리)로 표시됩니다. 예: K-trend. 비워두면 표시되지 않습니다.">ⓘ</span></label>
                <input type="text" value="${escapeHtml(room.topic || '')}" onchange="updateRoom('topic', this.value)" placeholder="예: K-trend (부제)">
            </div>
            <div class="field grow" style="min-width:150px">
                <label>주제(영문) <span class="hint-i" title="영어 버튼일 때 표시됩니다. 비우면 국문 주제가 그대로 표시됩니다.">ⓘ</span></label>
                <input type="text" value="${escapeHtml(room.topicEn || '')}" onchange="updateRoom('topicEn', this.value)" placeholder="비우면 국문 그대로">
            </div>
            <div class="field" style="min-width:150px">
                <label>표시 언어 (이 룸)</label>
                <div class="lang-btns">
                    <button type="button" class="lang-btn ${roomLang(room) === 'ko' ? 'active' : ''}" onclick="updateRoom('lang','ko')">한글</button>
                    <button type="button" class="lang-btn ${roomLang(room) === 'en' ? 'active' : ''}" onclick="updateRoom('lang','en')">영어(EN)</button>
                </div>
            </div>
            <div class="field" style="min-width:130px">
                <label>연자 소속 표시 <span class="hint-i" title="홈페이지에서 연자 옆에 병원명(소속) 대신 국적을 표시할지 선택합니다. 해외 연자 룸에 유용.">ⓘ</span></label>
                <div class="lang-btns">
                    <button type="button" class="lang-btn ${!room.showNationality ? 'active' : ''}" onclick="updateRoom('showNationality', false)">소속</button>
                    <button type="button" class="lang-btn ${room.showNationality ? 'active' : ''}" onclick="updateRoom('showNationality', true)">국적</button>
                </div>
            </div>
            <div class="field" style="min-width:140px">
                <label>아젠다담당</label>
                <input type="text" list="agendaOwnerList" value="${escapeHtml(room.agendaOwner || '')}" placeholder="연자 이름 선택/입력" onchange="updateRoom('agendaOwner', this.value.trim())">
                <datalist id="agendaOwnerList">${agendaOwnerOptions()}</datalist>
            </div>
            <div class="field grow" style="min-width:200px">
                <label>📝 메모 <span class="hint-i" title="내부용 메모입니다. 홈페이지·출력물에는 표시되지 않습니다.">ⓘ</span></label>
                <input type="text" value="${escapeHtml(room.memo || '')}" onchange="updateRoom('memo', this.value)" placeholder="내부용 메모 (예: GCP룸-업체 & 중국인허가)">
            </div>
            <div class="settings-hint" style="flex-basis:100%"><b>홈페이지 표시</b>: <b>룸 이름</b>은 룸 제목, <b>주제</b>는 그 아래 부제(예: A Room / K-trend). 영문칸을 비우면 국문이 그대로 표시됩니다. · <b>연자 소속 표시</b>를 ‘국적’으로 하면 해외 연자 룸에서 병원명 대신 국적이 나옵니다. · <b>홈페이지 공개</b>를 켠 룸만 홈페이지에 나옵니다. · <b>의협제출</b> 체크 시 의협 제출용 프린트에 이 룸 강의만 출력됩니다.</div>
        </div>
    `;
}

// 권한(홈페이지 공개 등) 로딩·변경 시 룸 설정을 다시 그려 공개 토글 활성/비활성 반영
document.addEventListener('admin-auth-change', () => { if (CURRENT_ROOM && CONF && CONF.rooms) renderRoomSettings(); });

// 이 룸을 독립된 새 룸으로 복제 (룸·세션·강의 모두 새 id → 서로 영향 없음). 날짜는 복제 후 지정.
window.duplicateRoom = function () {
    if (!AdminAuth.requireEdit()) return;
    const room = getRoom(CURRENT_ROOM);
    if (!room) return;
    const newId = uuid();
    const copy = {
        name: room.name || '',
        topic: room.topic || '',
        date: '',                         // 새 날짜는 복제 후 지정
        startTime: room.startTime || '09:00',
        visible: room.visible !== false,
        kmaSubmit: !!room.kmaSubmit,
        lang: room.lang || 'ko',
        agendaOwner: room.agendaOwner || '',
        memo: room.memo || '',
        order: orderedRooms().length,
        sessions: {}
    };
    if (room.sessionless) copy.sessionless = true;   // 오픈렉처 속성 유지
    toOrderedArray(room.sessions).forEach((s, si) => {
        const sc = { name: s.name || '', order: si };
        if (s.nameEn) sc.nameEn = s.nameEn;
        const scMods = sessionModArr(s);
        if (scMods.length) sc.moderators = scMods.map(m => ({ ...m }));
        if (s.lang) sc.lang = s.lang;
        if (s.langExcluded) sc.langExcluded = true;
        if (sessionFixedStart(s) != null) sc.startTime = s.startTime.trim();   // 📌 고정 시작시간 유지
        const lects = toOrderedArray(s.lectures);
        if (lects.length) {
            sc.lectures = {};
            lects.forEach((l, li) => {
                const { id, _start, _end, ...rest } = l;   // 계산값·id 제거
                sc.lectures[uuid()] = { ...rest, order: li };
            });
        }
        copy.sessions[uuid()] = sc;
    });
    confRef().child('rooms/' + newId).set(copy)
        .then(() => {
            CURRENT_ROOM = newId;
            logActivity('create', 'room', `룸 "${copy.name}" 복제(다른 날짜용)`, { confId: CONF_ID, confTitle: ctitle(), entityId: newId });
            Toast.success('룸을 복제했습니다. 아래 날짜 버튼에서 이 룸의 날짜를 지정하세요.');
        })
        .catch(e => Toast.error('복제 실패: ' + e.message));
};

// 룸 설정 변경 이력용 — 항목명/표시값
const ROOM_FIELD_LABEL = { name: '이름', nameEn: '이름(영문)', topic: '주제', topicEn: '주제(영문)', date: '날짜', startTime: '시작시간', lang: '표시언어', kmaSubmit: '의협제출', agendaOwner: '아젠다담당', memo: '메모', visible: '표시여부', publicOpen: '홈페이지 공개', showNationality: '연자 소속 표시' };
function roomFieldDisp(field, v) {
    if (field === 'date') return v ? dayLabel(v) : '날짜미정';
    if (field === 'lang') return v === 'en' ? '영어(EN)' : '한글';
    if (field === 'kmaSubmit') return v ? 'ON' : 'OFF';
    if (field === 'publicOpen') return v ? '공개' : '비공개';
    if (field === 'showNationality') return v ? '국적' : '소속';
    if (field === 'visible') return v === false ? '숨김' : '표시';
    const s = (v == null ? '' : String(v)).trim();
    return s === '' ? '(비어있음)' : s;
}

window.updateRoom = function (field, value) {
    if (!AdminAuth.requireEdit()) { renderRoomSettings(); return; }
    // 홈페이지 공개(publicOpen)는 지정 권한 계정만 조작 가능
    if (field === 'publicOpen' && !(AdminAuth.canPublish && AdminAuth.canPublish())) {
        Toast.info('홈페이지 공개 권한이 있는 계정만 변경할 수 있습니다. (관리자에게 요청하세요)');
        renderRoomSettings();
        return;
    }
    const room = getRoom(CURRENT_ROOM);
    const roomId = CURRENT_ROOM;
    const before = room ? room[field] : undefined;
    confRef().child('rooms/' + roomId + '/' + field).set(value)
        .then(() => {
            // 사람이 보는 값이 실제로 바뀐 경우에만 변경이력 기록 (이전값 → 새값)
            if (!room) return;
            const b = roomFieldDisp(field, before), a = roomFieldDisp(field, value);
            if (b === a) return;
            const rn = room.name || '룸';
            logActivity('update', 'room',
                `룸 "${rn}" ${ROOM_FIELD_LABEL[field] || field} 변경: ${b} → ${a}`,
                { confId: CONF_ID, confTitle: ctitle(), entityId: roomId });
        })
        .catch(e => Toast.error('저장 실패: ' + e.message));
};

/* ---------- 개회식 / 브레이크 / 행사 항목 ---------- */
const BREAK_PRESETS = [
    { ko: '개회식', en: 'Opening Ceremony', dur: 15 },
    { ko: '개회사', en: 'Opening Remarks', dur: 10 },
    { ko: 'Coffee Break', en: 'Coffee Break', dur: 20 },
    { ko: '점심식사', en: 'Lunch Break', dur: 60 },
    { ko: '폐회사', en: 'Closing Remarks', dur: 10 },
    { ko: 'Q&A & Panel Discussion', en: 'Q&A & Panel Discussion', dur: 15, panel: true }
];
let breakTarget = null;   // { roomId, sessionId }

window.openBreakModal = function (roomId, sessionId) {
    if (!AdminAuth.requireEdit()) return;
    breakTarget = { roomId, sessionId };
    document.getElementById('breakTitleKo').value = '';
    document.getElementById('breakTitleEn').value = '';
    document.getElementById('breakDur').value = 20;
    document.getElementById('breakIsPanel').checked = false;
    document.getElementById('breakPresets').innerHTML =
        BREAK_PRESETS.map((p, i) => `<span class="chip" style="cursor:pointer" onclick="applyBreakPreset(${i})">${escapeHtml(p.ko)}</span>`).join('');
    document.getElementById('breakModal').classList.add('open');
};
window.applyBreakPreset = function (i) {
    const p = BREAK_PRESETS[i]; if (!p) return;
    document.getElementById('breakTitleKo').value = p.ko;
    document.getElementById('breakTitleEn').value = p.en;
    document.getElementById('breakDur').value = p.dur;
    document.getElementById('breakIsPanel').checked = !!p.panel;
};
window.closeBreakModal = function () { document.getElementById('breakModal').classList.remove('open'); };
window.saveBreak = function () {
    if (!AdminAuth.requireEdit()) return;
    const t = breakTarget || {};
    if (!t.roomId || !t.sessionId) return;
    const titleKo = document.getElementById('breakTitleKo').value.trim();
    const titleEn = document.getElementById('breakTitleEn').value.trim();
    if (!titleKo && !titleEn) { Toast.warning('제목을 입력하세요.'); return; }
    const dur = Number(document.getElementById('breakDur').value) || 0;
    const isPanel = document.getElementById('breakIsPanel').checked;
    const order = toOrderedArray(CONF.rooms[t.roomId].sessions[t.sessionId].lectures).length;
    const data = isPanel
        ? { isPanel: true, titleKo, titleEn, duration: dur, order }
        : { isBreak: true, titleKo, titleEn, duration: dur, order };
    const bloc = lecLocLabel(t.roomId, t.sessionId, dur);   // 쓰기 전에 위치 계산
    armGapCheck(t.roomId);
    confRef().child(`rooms/${t.roomId}/sessions/${t.sessionId}/lectures/${uuid()}`).set(data)
        .then(() => {
            logActivity('create', 'lecture', `${bloc ? bloc + ' — ' : ''}${isPanel ? '패널' : '행사 항목'} "${titleKo || titleEn}" 추가`, { confId: CONF_ID, confTitle: ctitle(), entityId: t.sessionId });
            Toast.success('추가되었습니다.'); closeBreakModal();
        })
        .catch(e => Toast.error('추가 실패: ' + e.message));
};

/* ---------- ☕ 단독 브레이크 블록 (휴식 항목 1건뿐인 세션 → 화면·PDF에서 1줄) ----------
   저장 구조는 기존과 같은 "세션 + 행사 항목 1건"이다. 표시할 때만 합치므로 기존 데이터도 그대로 적용된다.
   강의·패널이 하나라도 있거나, 항목이 2건 이상이거나, 좌장이 지정된 세션은 합치지 않는다. */
const normTitle = v => String(v || '').toLowerCase().replace(/\s+/g, '');
function isBreakTitle(v) { return /coffee|커피|\btea\b|\bbreak\b|브레이크|lunch|점심|중식|휴식/i.test(v || ''); }
// 휴식을 뜻하는 말뿐인 제목인지 ("Coffee Break 2", "점심식사" → true / "Lunch with 학회장" → false)
function isPlainBreakTitle(v) {
    return isBreakTitle(v) && !String(v).toLowerCase()
        .replace(/coffee|커피|\btea\b|\bbreak\b|브레이크|\blunch\b|\btime\b|점심|중식|휴식|식사|시간/g, '')
        .replace(/[\s\d()\[\]·.,/&:~-]+/g, '');
}
// 단독 브레이크면 { lec, titleKo, titleEn }, 아니면 null. s = computeRoom() 결과의 세션
function soloBreakOf(room, s) {
    if (!s || (room && room.sessionless)) return null;
    const lecs = s.lectures || [];
    if (lecs.length !== 1 || sessionModArr(s).length) return null;
    const l = lecs[0];
    if (!l.isBreak || l.isPanel || l.lectureId || l.partnerId || (l.speakers || []).length) return null;
    const own = { lec: l, titleKo: l.titleKo || '', titleEn: l.titleEn || '' };
    const name = normTitle(s.name);
    if (!name || name === normTitle(l.titleKo) || name === normTitle(l.titleEn)) return own;
    const itemTitle = l.titleKo || l.titleEn;
    if (!isBreakTitle(s.name) || !isBreakTitle(`${l.titleKo || ''} ${l.titleEn || ''}`)) return null;
    if (isPlainBreakTitle(s.name)) return own;
    // 세션 이름에만 추가 정보가 있으면 그 이름을 살리고, 양쪽 다 고유 문구면 정보가 사라지지 않게 합치지 않는다
    return isPlainBreakTitle(itemTitle) ? { lec: l, titleKo: s.name, titleEn: s.nameEn || '' } : null;
}

const BLOCK_PRESETS = [
    { title: 'Coffee Break', dur: 20 },
    { title: 'Lunch', dur: 60 },
    { title: 'Break', dur: 10 },
    { title: '', dur: 10 }   // 직접 입력
];
let breakBlockEdit = null;   // { roomId, sessionId?, lecId?, titleKo, titleEn }
const bbEl = id => document.getElementById(id);
function fillBreakBlock(titleKo, titleEn, dur, start) {
    bbEl('bbTitleKo').value = titleKo; bbEl('bbTitleEn').value = titleEn;
    bbEl('bbDur').value = dur; bbEl('bbStart').value = start;
}
function markBreakBlockPreset(i) {
    bbEl('bbPresets').innerHTML = BLOCK_PRESETS.map((p, k) =>
        `<button type="button" class="btn btn-sm${k === i ? ' btn-primary' : ''}" onclick="applyBreakBlockPreset(${k})">${p.title || '직접 입력'}</button>`).join('');
}
window.applyBreakBlockPreset = function (i) {
    const p = BLOCK_PRESETS[i]; if (!p) return;
    fillBreakBlock(p.title, p.title, p.dur, bbEl('bbStart').value);
    markBreakBlockPreset(i);
    if (!p.title) bbEl('bbTitleKo').focus();
};
window.openBreakBlockModal = function () {
    if (!AdminAuth.requireEdit()) return;
    const room = getRoom(CURRENT_ROOM);
    if (!room || room.sessionless) return;
    breakBlockEdit = { roomId: room.id };
    bbEl('breakBlockTitle').textContent = '브레이크/휴식 추가';
    bbEl('bbSaveBtn').textContent = '추가';
    bbEl('bbDetailBtn').style.display = 'none';
    bbEl('bbPosField').style.display = '';
    const ss = computeRoom(room);
    bbEl('bbPos').innerHTML = `<option value="">맨 앞</option>` + ss.map((s, i) =>
        `<option value="${s.id}" ${i === ss.length - 1 ? 'selected' : ''}>${formatTime(s._end)} · 「${escapeHtml(s.name || '(세션)')}」 다음${i === ss.length - 1 ? ' (맨 끝)' : ''}</option>`).join('');
    bbEl('bbStart').value = '';
    applyBreakBlockPreset(0);
    bbEl('breakBlockModal').classList.add('open');
};
window.editBreakBlock = function (roomId, sessionId) {
    if (!AdminAuth.requireEdit()) return;
    const room = getRoom(roomId);
    const s = room && computeRoom(room).find(x => x.id === sessionId);
    const solo = soloBreakOf(room, s);
    if (!solo) return;
    breakBlockEdit = { roomId, sessionId, lecId: solo.lec.id, titleKo: solo.titleKo, titleEn: solo.titleEn };
    bbEl('breakBlockTitle').textContent = '브레이크/휴식 수정';
    bbEl('bbSaveBtn').textContent = '저장';
    bbEl('bbDetailBtn').style.display = '';
    bbEl('bbPosField').style.display = 'none';
    markBreakBlockPreset(BLOCK_PRESETS.findIndex(p => p.title && p.title === solo.titleKo));
    fillBreakBlock(solo.titleKo, solo.titleEn, Number(solo.lec.duration) || 0, s._fixed ? formatTime(s._start) : '');
    bbEl('breakBlockModal').classList.add('open');
};
window.closeBreakBlockModal = function () { bbEl('breakBlockModal').classList.remove('open'); };
// 좌장·컨셉 메모 등은 기존 세션 수정 모달에서
window.openBreakBlockDetail = function () {
    const e = breakBlockEdit;
    closeBreakBlockModal();
    if (e && e.sessionId) editSession(e.roomId, e.sessionId);
};
window.saveBreakBlock = function () {
    if (!AdminAuth.requireEdit()) return;
    const e = breakBlockEdit;
    const rooms = CONF.rooms || {};
    if (!e || !rooms[e.roomId]) return;
    const ko = bbEl('bbTitleKo').value.trim(), en = bbEl('bbTitleEn').value.trim();
    const titleKo = ko || en, titleEn = en;
    if (!titleKo) { Toast.warning('제목을 입력하세요.'); return; }
    const dur = Math.round(Number(bbEl('bbDur').value));
    if (!(dur > 0)) { Toast.warning('시간(분)을 1분 이상 입력하세요.'); return; }
    const startTime = bbEl('bbStart').value.trim();
    const updates = {};
    let sessionId = e.sessionId;
    if (sessionId) {
        const cur = (rooms[e.roomId].sessions || {})[sessionId];
        const curLec = cur && (cur.lectures || {})[e.lecId];
        if (!curLec) { Toast.warning('다른 곳에서 삭제된 항목입니다.'); closeBreakBlockModal(); return; }
        const base = `rooms/${e.roomId}/sessions/${sessionId}`;
        if (ko !== e.titleKo || en !== e.titleEn) {   // 제목을 바꿨을 때만 세션명·항목명을 함께 맞춘다
            updates[`${base}/name`] = titleKo;
            updates[`${base}/nameEn`] = titleEn || null;
            updates[`${base}/lectures/${e.lecId}/titleKo`] = titleKo;
            updates[`${base}/lectures/${e.lecId}/titleEn`] = titleEn;
        }
        updates[`${base}/startTime`] = startTime || null;
        updates[`${base}/lectures/${e.lecId}/duration`] = dur;
        updates[`${base}/lectures/${e.lecId}/updatedAt`] = firebase.database.ServerValue.TIMESTAMP;
        armGapCheck(e.roomId, startTime && startTime !== (cur.startTime || '') ? sessionId : null);
    } else {
        sessionId = uuid();
        const ids = toOrderedArray(rooms[e.roomId].sessions).map(s => s.id);
        const at = ids.indexOf(bbEl('bbPos').value) + 1;   // '' → 0 = 맨 앞
        ids.splice(at, 0, sessionId);
        ids.forEach((id, i) => { if (id !== sessionId) updates[`rooms/${e.roomId}/sessions/${id}/order`] = i; });
        const data = { name: titleKo, order: at, lectures: { [uuid()]: { isBreak: true, titleKo, titleEn, duration: dur, order: 0 } } };
        if (titleEn) data.nameEn = titleEn;
        if (startTime) data.startTime = startTime;
        updates[`rooms/${e.roomId}/sessions/${sessionId}`] = data;
        armGapCheck(e.roomId, startTime ? sessionId : null);
    }
    confRef().update(updates)
        .then(() => {
            const loc = sessLocLabel(e.roomId, sessionId);
            logActivity(e.sessionId ? 'update' : 'create', 'session', `${loc ? loc + ' — ' : ''}브레이크 "${titleKo}" ${dur}분 ${e.sessionId ? '수정' : '추가'}`, { confId: CONF_ID, confTitle: ctitle(), entityId: sessionId });
            Toast.success(e.sessionId ? '저장되었습니다.' : '브레이크가 추가되었습니다.'); closeBreakBlockModal();
        })
        .catch(err => Toast.error('저장 실패: ' + err.message));
};
// 터치 기기에서는 드래그가 되지 않으므로 버튼으로도 한 칸씩 이동
window.shiftBreakBlock = function (roomId, sessionId, step) {
    if (!AdminAuth.requireEdit()) return;
    const ids = toOrderedArray((CONF.rooms[roomId] || {}).sessions).map(s => s.id);
    const i = ids.indexOf(sessionId), j = i + step;
    if (i < 0 || j < 0 || j >= ids.length) return;
    ids.splice(j, 0, ids.splice(i, 1)[0]);
    persistSessionOrder(roomId, ids);
};
function renderSoloBreakBlock(roomId, s, solo, lang, langCtrl) {
    const l = solo.lec;
    const title = pickLang(lang, solo.titleKo, solo.titleEn) || '휴식';
    // .grip은 .lecture-row 밖에 둔다 → 드래그하면 항목이 아니라 블록(세션) 전체가 이동
    return `
    <div class="session-block solo-break" data-session="${s.id}">
        <span class="grip" title="드래그하여 순서 변경">⋮⋮</span>
        <div class="lecture-list" data-session="${s.id}">
            <div class="lecture-row break-row" data-lec="${l.id}">
                <div class="lec-main">
                    <div class="solo-break-line">
                        <span class="time-badge">${formatTime(l._start)} - ${formatTime(l._end)}</span>
                        <span class="lec-title break-title">${escapeHtml(title)}</span>
                        <span class="dur-badge">${l.duration || 0}분</span>
                        ${s._fixed ? `<span class="badge-fixed-start" title="지정 시각에 고정되어 있습니다">📌 고정</span>` : ''}${gapBadge(roomId, s.id)}
                    </div>
                    ${s.conceptMemo ? `<div class="session-concept">💡 ${escapeHtml(s.conceptMemo)}</div>` : ''}
                    ${s.langExcluded ? langCtrl : ''}
                </div>
                <div class="lec-actions">
                    <button class="txt-btn" onclick="shiftBreakBlock('${roomId}','${s.id}',-1)" title="한 칸 위로" aria-label="한 칸 위로">↑</button>
                    <button class="txt-btn" onclick="shiftBreakBlock('${roomId}','${s.id}',1)" title="한 칸 아래로" aria-label="한 칸 아래로">↓</button>
                    <button class="txt-btn" onclick="openPlaceModal('${roomId}','${s.id}')" title="이 시간대에 강의를 함께 배치 (런천 강의 등)">+ 강의</button>
                    <button class="txt-btn" onclick="editBreakBlock('${roomId}','${s.id}')">수정</button>
                    <button class="txt-btn danger" onclick="deleteSession('${roomId}','${s.id}')">삭제</button>
                </div>
            </div>
        </div>
    </div>`;
}

// 세션 언어: 룸 전체 적용에서 제외(개별설정) 토글
window.setSessionLangExcluded = function (roomId, sessionId, on) {
    if (!AdminAuth.requireEdit()) { renderSessions(); return; }
    confRef().child(`rooms/${roomId}/sessions/${sessionId}/langExcluded`).set(!!on)
        .catch(e => Toast.error('저장 실패: ' + e.message));
};
// 세션 개별 언어 지정 (개별설정일 때만 적용)
window.setSessionLang = function (roomId, sessionId, lang) {
    if (!AdminAuth.requireEdit()) return;
    confRef().child(`rooms/${roomId}/sessions/${sessionId}/lang`).set(lang === 'en' ? 'en' : 'ko')
        .catch(e => Toast.error('저장 실패: ' + e.message));
};

// 행사 기간(시작~종료)의 날짜들을 YYYY-MM-DD 배열로
function enumerateDates(start, end) {
    if (!start) return [];
    const [sy, sm, sd] = start.split('-').map(Number);
    const [ey, em, ed] = (end || start).split('-').map(Number);
    const cur = new Date(sy, sm - 1, sd);
    const last = new Date(ey, em - 1, ed);
    const out = [];
    let guard = 0;
    while (cur <= last && guard < 400) {
        out.push(`${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}-${String(cur.getDate()).padStart(2, '0')}`);
        cur.setDate(cur.getDate() + 1);
        guard++;
    }
    return out;
}
function dayLabel(dstr) {
    const [y, m, d] = dstr.split('-').map(Number);
    const wd = ['일', '월', '화', '수', '목', '금', '토'][new Date(y, m - 1, d).getDay()];
    return `${String(m).padStart(2, '0')}/${String(d).padStart(2, '0')} (${wd})`;
}
// 룸 설정의 날짜 선택 버튼 (행사 기간 자동 표시, 한 번 클릭으로 지정/해제)
function renderDayButtons(room) {
    const days = enumerateDates(CONF.startDate, CONF.endDate);
    if (!days.length) {
        return '<span style="color:var(--text-dim);font-size:0.8rem">행사 날짜가 설정되지 않았습니다. (행사설정에서 기간 입력)</span>';
    }
    return days.map(d =>
        `<button type="button" class="day-btn ${room.date === d ? 'active' : ''}" onclick="setRoomDate('${d}')">${dayLabel(d)}</button>`
    ).join('');
}
window.setRoomDate = function (d) {
    if (!AdminAuth.requireEdit()) return;
    const room = getRoom(CURRENT_ROOM);
    const newVal = (room && room.date === d) ? '' : d;   // 다시 클릭하면 해제
    updateRoom('date', newVal);
};

// 룸 추가 모달 — 날짜 필수
window.openRoomModal = function () {
    if (!AdminAuth.requireEdit()) return;
    const days = enumerateDates(CONF.startDate, CONF.endDate);
    if (!days.length) { Toast.warning('먼저 행사설정에서 행사 기간(시작일·종료일)을 입력하세요.'); return; }
    newRoomDate = days.length === 1 ? days[0] : '';   // 하루 행사면 자동 선택
    document.getElementById('newRoomName').value = `룸 ${orderedRooms().length + 1}`;
    const slChk = document.getElementById('newRoomSessionless'); if (slChk) slChk.checked = false;
    renderNewRoomDayButtons();
    document.getElementById('roomModal').classList.add('open');
    setTimeout(() => document.getElementById('newRoomName').focus(), 50);
};
window.closeRoomModal = function () { document.getElementById('roomModal').classList.remove('open'); };
function renderNewRoomDayButtons() {
    const days = enumerateDates(CONF.startDate, CONF.endDate);
    document.getElementById('newRoomDayBtns').innerHTML = days.map(d =>
        `<button type="button" class="day-btn ${newRoomDate === d ? 'active' : ''}" onclick="selectNewRoomDate('${d}')">${dayLabel(d)}</button>`
    ).join('');
}
window.selectNewRoomDate = function (d) { newRoomDate = d; renderNewRoomDayButtons(); };
window.saveNewRoom = function () {
    if (!AdminAuth.requireEdit()) return;
    if (!newRoomDate) { Toast.warning('날짜를 선택하세요. (필수)'); return; }
    const name = document.getElementById('newRoomName').value.trim() || `룸 ${orderedRooms().length + 1}`;
    const sessionless = !!(document.getElementById('newRoomSessionless') || {}).checked;
    const id = uuid();
    const roomData = {
        name, topic: '', date: newRoomDate, startTime: '09:00', visible: true, kmaSubmit: false, order: orderedRooms().length
    };
    // 오픈렉처: 세션 구분 없이 강의만 배치 — 내부적으로 숨김 세션 1개를 자동 생성해 강의를 담는다.
    if (sessionless) {
        roomData.sessionless = true;
        roomData.sessions = { [uuid()]: { name: '', order: 0, lectures: {} } };
    }
    confRef().child('rooms/' + id).set(roomData).then(() => {
        logActivity('create', 'room', `룸 "${name}" 추가${sessionless ? ' (오픈렉처·세션없음)' : ''}`, { confId: CONF_ID, confTitle: ctitle(), entityId: id });
        CURRENT_ROOM = id; closeRoomModal(); Toast.success('룸이 추가되었습니다.');
    })
        .catch(e => Toast.error(e.message));
};

window.deleteRoom = async function (id) {
    if (!AdminAuth.requireEdit()) return;
    const r = getRoom(id);
    const ok = await confirmDialog(`"${r ? r.name : ''}" 룸을 삭제할까요?\n포함된 세션·강의가 함께 삭제됩니다.\n(휴지통으로 이동되어 나중에 복원할 수 있습니다.)`, { danger: true, okText: '삭제' });
    if (!ok) return;
    CURRENT_ROOM = null;
    const roomData = (CONF.rooms && CONF.rooms[id]) || {};   // 원본 데이터(id 키 제외)
    const u = (window.AdminAuth && AdminAuth.user) || {};
    const updates = {};
    updates['roomTrash/' + id] = {
        room: roomData,
        roomName: (r && r.name) || '',
        date: (r && r.date) || '',
        deletedAt: firebase.database.ServerValue.TIMESTAMP,
        deletedByUid: u.uid || '',
        deletedByName: u.displayName || u.email || ''
    };
    updates['rooms/' + id] = null;
    confRef().update(updates).then(() => {
        logActivity('delete', 'room', `룸 "${r ? r.name : ''}" 삭제(휴지통 이동)`, { confId: CONF_ID, confTitle: ctitle(), entityId: id });
        Toast.success('휴지통으로 옮겼습니다. 휴지통에서 복원할 수 있습니다.');
    }).catch(e => Toast.error('삭제 실패: ' + e.message));
};

/* ---------- 룸 휴지통 (삭제 룸 복원/완전삭제) ---------- */
window.openTrashModal = function () {
    renderTrashList();
    document.getElementById('trashModal').classList.add('open');
};
window.closeTrashModal = function () { document.getElementById('trashModal').classList.remove('open'); };
function fmtTrashTime(ts) {
    if (!ts) return '';
    const d = new Date(ts); if (isNaN(d)) return '';
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function renderTrashList() {
    const box = document.getElementById('trashList');
    if (!box) return;
    const trash = (CONF && CONF.roomTrash) || {};
    const items = Object.entries(trash).map(([id, t]) => ({ id, ...t }))
        .sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
    if (!items.length) {
        box.innerHTML = '<div class="empty-state" style="padding:24px">휴지통이 비어 있습니다. 삭제한 룸이 여기로 옮겨집니다.</div>';
        return;
    }
    box.innerHTML = items.map(t => {
        const room = t.room || {};
        const sessCnt = room.sessions ? Object.keys(room.sessions).length : 0;
        let lecCnt = 0;
        if (room.sessions) Object.values(room.sessions).forEach(s => { if (s.lectures) lecCnt += Object.keys(s.lectures).length; });
        return `<div class="trash-row">
            <div class="trash-info">
                <div class="trash-name">${escapeHtml(t.roomName || room.name || '(이름 없음)')}${t.date ? ` <span class="dim">· ${escapeHtml(t.date)}</span>` : ''}</div>
                <div class="dim" style="font-size:0.8rem">세션 ${sessCnt} · 강의 ${lecCnt} · 삭제: ${escapeHtml(t.deletedByName || '알 수 없음')} · ${fmtTrashTime(t.deletedAt)}</div>
            </div>
            <div class="trash-actions">
                <button class="btn btn-sm btn-primary" onclick="restoreRoom('${t.id}')">복원</button>
                <button class="btn btn-sm btn-danger-ghost" onclick="purgeRoom('${t.id}')">완전삭제</button>
            </div>
        </div>`;
    }).join('');
}
window.restoreRoom = function (id) {
    if (!AdminAuth.requireEdit()) return;
    const t = ((CONF && CONF.roomTrash) || {})[id];
    if (!t) { Toast.error('휴지통 항목을 찾을 수 없습니다.'); return; }
    const room = Object.assign({}, t.room || {});
    room.order = orderedRooms().length;   // 맨 뒤에 복원
    delete room.publicOpen;   // 복원된 룸은 항상 비공개로 시작(재공개는 권한자가 다시 켬)
    const updates = {};
    updates['rooms/' + id] = room;
    updates['roomTrash/' + id] = null;
    confRef().update(updates).then(() => {
        logActivity('create', 'room', `룸 "${t.roomName || room.name || ''}" 휴지통에서 복원`, { confId: CONF_ID, confTitle: ctitle(), entityId: id });
        Toast.success('복원되었습니다.');
        CURRENT_ROOM = id;
        renderTrashList();
    }).catch(e => Toast.error('복원 실패: ' + e.message));
};
window.purgeRoom = async function (id) {
    if (!AdminAuth.requireEdit()) return;
    const t = ((CONF && CONF.roomTrash) || {})[id];
    const ok = await confirmDialog(`"${t ? (t.roomName || '') : ''}" 룸을 휴지통에서 완전히 삭제할까요?\n이 작업은 되돌릴 수 없습니다.`, { danger: true, okText: '완전 삭제' });
    if (!ok) return;
    confRef().child('roomTrash/' + id).remove().then(() => {
        logActivity('delete', 'room', `룸 "${t ? (t.roomName || '') : ''}" 휴지통에서 완전 삭제`, { confId: CONF_ID, confTitle: ctitle(), entityId: id });
        Toast.success('완전히 삭제되었습니다.');
        renderTrashList();
    }).catch(e => Toast.error('삭제 실패: ' + e.message));
};

/* ============================================================
   시간표 되돌리기 지점 (베타테스트 등 — 지금 배치를 저장해두고 한 번에 복원)
   저장 위치: /timetableRestore/<confId> = { rooms, at }  (행사 노드와 분리 → 시간표 로딩 안 무겁게)
   ============================================================ */
const restoreRef = () => database.ref('/timetableRestore/' + CONF_ID);
window.saveRestorePoint = async function () {
    if (!AdminAuth.requireEdit()) return;
    if (!CONF_ID) return;
    const ok = await confirmDialog('지금 시간표 배치를 "되돌리기 지점"으로 저장할까요?\n나중에 이 상태로 한 번에 되돌릴 수 있습니다.\n(이 행사의 기존 되돌리기 지점은 덮어씁니다)', { okText: '지점 저장' });
    if (!ok) return;
    restoreRef().set({ rooms: (CONF && CONF.rooms) || null, at: firebase.database.ServerValue.TIMESTAMP })
        .then(() => { logActivity('update', 'room', '시간표 되돌리기 지점 저장', { confId: CONF_ID, confTitle: ctitle() }); Toast.success('되돌리기 지점을 저장했습니다. 테스트 후 ♻️ 되돌리기로 원복할 수 있어요.'); })
        .catch(e => Toast.error('저장 실패 — DB 규칙에 timetableRestore 가 있는지 확인해 주세요. (' + (e.message || e) + ')'));
};
window.restoreTimetable = async function () {
    if (!AdminAuth.requireEdit()) return;
    if (!CONF_ID) return;
    const rp = (await restoreRef().once('value').catch(() => null))?.val();
    if (!rp) { Toast.info('저장된 되돌리기 지점이 없습니다. 먼저 📌 되돌리기 지점을 저장하세요.'); return; }
    const when = rp.at ? new Date(rp.at).toLocaleString('ko-KR') : '';
    const ok = await confirmDialog(`시간표를 저장된 지점${when ? `(${when})` : ''}으로 되돌릴까요?\n지금의 시간표 배치는 사라지고 그때 상태로 바뀝니다.`, { danger: true, okText: '되돌리기' });
    if (!ok) return;
    confRef().child('rooms').set(rp.rooms || null)
        .then(() => { logActivity('update', 'room', '시간표를 되돌리기 지점으로 복원', { confId: CONF_ID, confTitle: ctitle() }); Toast.success('되돌렸습니다.'); })
        .catch(e => Toast.error('되돌리기 실패: ' + (e.message || e)));
};

/* ============================================================
   엑셀로 룸 가져오기 (전체강의 엑셀 22열 형식 → 룸 생성/복원)
   하드코딩이 아니라 파일을 파싱해 데이터로 넣는다.
   ============================================================ */
let IMPORT_PARSED = null;
function impMatchSpeaker(nameKo) {
    const n = (nameKo || '').trim(); if (!n) return null;
    return (Masters.speakers || []).find(s => (s.nameKo || '').trim() === n) || null;
}
function impMatchPartner(nameKo) {
    const n = (nameKo || '').trim(); if (!n) return null;
    return (Masters.partners || []).find(p => (p.nameKo || '').trim() === n) || null;
}
function impClassify(titleKo, titleEn, hasSpeaker, partner) {
    const t = ((titleKo || '') + ' ' + (titleEn || '')).toLowerCase();
    if (/q&a|panel|패널/.test(t)) return 'panel';
    if (!hasSpeaker && !partner && /coffee break|\bbreak\b|휴식|점심|lunch|opening|closing|개회|폐회|registration|등록|welcome|networking|리셉션|reception/.test(t)) return 'break';
    return 'lecture';
}
function impParseMods(ko, en, affKo, affEn) {
    if (!ko) return [];
    const names = ko.split(/\s*,\s*/).filter(Boolean);
    const ens = (en || '').split(/\s*,\s*/);
    const affs = (affKo || '').split(/\s*\/\s*|\s*,\s*/);
    const affEns = (affEn || '').split(/\s*\/\s*|\s*,\s*/);
    return names.slice(0, 2).map((nm, i) => {
        const m = impMatchSpeaker(nm);
        return {
            id: m ? m.id : '', nameKo: nm.trim(),
            nameEn: (ens[i] || '').trim() || (m ? (m.nameEn || '') : ''),
            affiliationKo: (affs[i] || '').trim() || (m ? (m.affiliationKo || '') : ''),
            affiliationEn: (affEns[i] || '').trim() || (m ? (m.affiliationEn || '') : '')
        };
    });
}
function impParseSpeakers(ko, en, affKo, affEn) {
    const names = (ko || '').split(/\s*[;,]\s*/).map(x => x.trim()).filter(Boolean);
    const ens = (en || '').split(/\s*[;,]\s*/);
    const affs = (affKo || '').split(/\s*[;,]\s*/);
    const affEns = (affEn || '').split(/\s*[;,]\s*/);
    if (!names.length) { if ((en || '').trim()) names.push(''); else return []; }
    return names.map((nm, i) => {
        const m = impMatchSpeaker(nm);
        return {
            id: m ? m.id : '', nameKo: nm,
            nameEn: (ens[i] || '').trim() || (m ? (m.nameEn || '') : ''),
            affiliationKo: (affs[i] || '').trim() || (m ? (m.affiliationKo || '') : ''),
            affiliationEn: (affEns[i] || '').trim() || (m ? (m.affiliationEn || '') : '')
        };
    });
}
function parseImportRows(aoa) {
    const cell = (r, i) => String((r && r[i] != null) ? r[i] : '').trim();
    let start = 0;
    if (aoa.length && cell(aoa[0], 0) === '룸') start = 1;
    const rows = aoa.slice(start).filter(r => r && r.some(c => String(c || '').trim() !== ''));
    const rooms = []; let curRoom = null, curSession = null, lastRoomKey = null, lastSessName = null;
    rows.forEach(r => {
        const roomName = cell(r, 0), date = cell(r, 1);
        if (!roomName) return;
        const roomKey = roomName + '||' + date;
        const sessName = cell(r, 2), sessEn = cell(r, 3);
        const lang = (cell(r, 8) === '영어' || /^en/i.test(cell(r, 8))) ? 'en' : 'ko';
        const startT = cell(r, 9);
        const dur = parseInt(cell(r, 11), 10);
        const titleKo = cell(r, 12), titleEn = cell(r, 13);
        if (roomKey !== lastRoomKey) {
            curRoom = { name: roomName, date, startTime: startT || '09:00', lang, sessions: [] };
            rooms.push(curRoom); lastRoomKey = roomKey; lastSessName = null; curSession = null;
        }
        if (sessName !== lastSessName || !curSession) {
            curSession = { name: sessName, nameEn: sessEn, lang, moderators: impParseMods(cell(r, 4), cell(r, 5), cell(r, 6), cell(r, 7)), lectures: [] };
            curRoom.sessions.push(curSession); lastSessName = sessName;
        } else if ((!curSession.moderators || !curSession.moderators.length) && cell(r, 4)) {
            curSession.moderators = impParseMods(cell(r, 4), cell(r, 5), cell(r, 6), cell(r, 7));
        }
        if (titleKo === '(좌장만 지정된 세션)') return;
        if (!titleKo && !titleEn && (isNaN(dur) || !dur)) return;
        const hasSpk = !!cell(r, 14), partner = cell(r, 18);
        const kind = impClassify(titleKo, titleEn, hasSpk, partner);
        const lec = { duration: isNaN(dur) ? 0 : dur, titleKo, titleEn };
        if (kind === 'break') lec.isBreak = true;
        else if (kind === 'panel') lec.isPanel = true;
        else {
            lec.speakers = impParseSpeakers(cell(r, 14), cell(r, 15), cell(r, 16), cell(r, 17));
            const pm = impMatchPartner(partner);
            lec.partnerId = pm ? pm.id : '';
            lec.partnerKo = partner;
            lec.partnerEn = pm ? (pm.nameEn || '') : '';
            lec.productKo = cell(r, 19);
            lec.productCategory = cell(r, 20);
            lec.productDesc = cell(r, 21);
        }
        curSession.lectures.push(lec);
    });
    return rooms;
}
function buildImportRoom(pr, orderIndex) {
    const room = { name: pr.name, date: pr.date || '', startTime: pr.startTime || '09:00', order: orderIndex, sessions: {} };
    if (pr.lang === 'en') room.lang = 'en';
    pr.sessions.forEach((s, si) => {
        const sess = { name: s.name || '', order: si };
        if (s.nameEn) sess.nameEn = s.nameEn;
        if (s.moderators && s.moderators.length) sess.moderators = s.moderators;
        if ((s.lang || 'ko') !== (pr.lang || 'ko')) { sess.lang = s.lang; sess.langExcluded = true; }
        sess.lectures = {};
        s.lectures.forEach((l, li) => { sess.lectures[uuid()] = Object.assign({ order: li }, l); });
        room.sessions[uuid()] = sess;
    });
    return room;
}
window.openImportModal = function () {
    if (!AdminAuth.requireEdit()) return;
    IMPORT_PARSED = null;
    const inp = document.getElementById('importFile'); if (inp) inp.value = '';
    const box = document.getElementById('importPreview');
    if (box) box.innerHTML = '<div class="dim" style="padding:16px">‘전체강의 엑셀’로 받은 파일(.xlsx)을 선택하면 미리보기가 표시됩니다.</div>';
    const btn = document.getElementById('importDoBtn'); if (btn) btn.disabled = true;
    document.getElementById('importModal').classList.add('open');
};
window.closeImportModal = function () { document.getElementById('importModal').classList.remove('open'); };
window.handleImportFile = function (input) {
    const f = input.files && input.files[0]; if (!f) return;
    if (typeof XLSX === 'undefined') { Toast.error('엑셀 모듈을 불러오지 못했습니다.'); return; }
    const reader = new FileReader();
    reader.onload = e => {
        try {
            const wb = XLSX.read(new Uint8Array(e.target.result), { type: 'array' });
            const ws = wb.Sheets[wb.SheetNames[0]];
            const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, blankrows: false, defval: '' });
            IMPORT_PARSED = parseImportRows(aoa);
            renderImportPreview();
        } catch (x) { Toast.error('엑셀 파싱 실패: ' + x.message); }
    };
    reader.readAsArrayBuffer(f);
};
function roomExistsInConf(pr) {
    return orderedRooms().some(r => (r.name || '').trim() === (pr.name || '').trim() && (r.date || '') === (pr.date || ''));
}
function updateImportBtn() {
    const n = document.querySelectorAll('.imp-pick:checked').length;
    const btn = document.getElementById('importDoBtn');
    if (btn) { btn.disabled = n === 0; btn.textContent = n ? `가져오기 — ${n}개 룸 생성` : '가져오기(생성)'; }
}
function renderImportPreview() {
    const box = document.getElementById('importPreview');
    const btn = document.getElementById('importDoBtn');
    if (!IMPORT_PARSED || !IMPORT_PARSED.length) {
        box.innerHTML = '<div class="empty-state" style="padding:20px">인식된 데이터가 없습니다. ‘전체강의 엑셀’ 형식(룸·날짜·세션…제목…) 파일인지 확인하세요.</div>';
        if (btn) btn.disabled = true; return;
    }
    const unSpk = new Set(), unPtr = new Set();
    const html = IMPORT_PARSED.map((pr, idx) => {
        const exists = roomExistsInConf(pr);
        let lecCnt = 0;
        const sess = pr.sessions.map(s => {
            lecCnt += s.lectures.length;
            s.lectures.forEach(l => {
                (l.speakers || []).forEach(sp => { if (sp.nameKo && !sp.id) unSpk.add(sp.nameKo); });
                if (l.partnerKo && !l.partnerId) unPtr.add(l.partnerKo);
            });
            (s.moderators || []).forEach(m => { if (m.nameKo && !m.id) unSpk.add(m.nameKo); });
            const mod = (s.moderators || []).map(m => m.nameKo).filter(Boolean).join(', ');
            return `<li>${escapeHtml(s.name || '(세션)')} <span class="dim">— 강의 ${s.lectures.length}${mod ? ` · 좌장 ${escapeHtml(mod)}` : ''}</span></li>`;
        }).join('');
        return `<div class="import-room ${exists ? 'imp-dup' : ''}">
            <label class="import-room-head">
                <input type="checkbox" class="imp-pick" data-i="${idx}" ${exists ? '' : 'checked'}>
                <b>${escapeHtml(pr.name)}</b> <span class="dim">· ${escapeHtml(pr.date || '')} · 세션 ${pr.sessions.length} · 강의 ${lecCnt}</span>
                ${exists ? '<span class="imp-exists">이미 있음</span>' : '<span class="imp-new">복원 대상</span>'}
            </label>
            <ul class="import-sess">${sess}</ul></div>`;
    }).join('');
    const warn = (unSpk.size || unPtr.size)
        ? `<div class="import-warn">⚠️ 마스터에 없는 이름은 <b>텍스트로만</b> 저장됩니다(사진·최신 연동 없음). 미매칭 연자 ${unSpk.size}명, 파트너 ${unPtr.size}곳. 연자/파트너 관리에 먼저 등록하면 자동 연결됩니다.</div>` : '';
    box.innerHTML = `<div class="dim" style="font-size:0.82rem;margin-bottom:8px">가져올(복원할) 룸만 체크하세요. <b>이미 있음</b>으로 표시된 룸을 체크하면 같은 이름 룸이 하나 더 생깁니다(중복). 기본값은 <b>없는 룸만</b> 체크되어 있습니다.</div>` + warn + html;
    box.querySelectorAll('.imp-pick').forEach(c => c.addEventListener('change', updateImportBtn));
    updateImportBtn();
}
window.doImport = function () {
    if (!AdminAuth.requireEdit()) return;
    if (!CONF_ID) { Toast.error('행사를 먼저 선택하세요.'); return; }
    if (!IMPORT_PARSED || !IMPORT_PARSED.length) { Toast.warning('가져올 데이터가 없습니다.'); return; }
    const picks = [...document.querySelectorAll('.imp-pick:checked')].map(c => Number(c.dataset.i));
    if (!picks.length) { Toast.warning('가져올 룸을 선택하세요.'); return; }
    const base = orderedRooms().length;
    const updates = {};
    picks.forEach((i, k) => { updates['rooms/' + uuid()] = buildImportRoom(IMPORT_PARSED[i], base + k); });
    confRef().update(updates).then(() => {
        picks.forEach(i => logActivity('create', 'room', `룸 "${IMPORT_PARSED[i].name}" 엑셀 가져오기로 생성/복원`, { confId: CONF_ID, confTitle: ctitle() }));
        Toast.success(`가져오기 완료 — 룸 ${picks.length}개 생성`);
        closeImportModal();
    }).catch(e => Toast.error('가져오기 실패: ' + e.message));
};

function persistRoomOrder(ids) {
    if (!AdminAuth.requireEdit()) return;
    const updates = {};
    ids.forEach((id, i) => updates['rooms/' + id + '/order'] = i);
    confRef().update(updates);
}

/* ---------- 언어(표시) 헬퍼 ---------- */
function roomLang(room) { return room && room.lang === 'en' ? 'en' : 'ko'; }
// 세션 유효 언어: 개별설정(제외) 시 세션 언어, 아니면 룸 언어
function effectiveLang(room, session) {
    if (session && session.langExcluded) return session.lang === 'en' ? 'en' : 'ko';
    return roomLang(room);
}
// 언어에 맞는 값 선택 (영어 없으면 한글로 폴백, 반대도)
function pickLang(lang, ko, en) {
    ko = ko || ''; en = en || '';
    return lang === 'en' ? (en || ko) : (ko || en);
}

/* ---------- 세션 + 강의 ---------- */
function renderSessions() {
    const box = document.getElementById('sessions');
    const room = getRoom(CURRENT_ROOM);
    if (!room) { box.innerHTML = ''; return; }

    CONFLICT_IDS = computeConflictIds();   // 중복 강의 재계산 (자동 갱신)
    DUP_PLACE_IDS = computeDupPlaceIds();   // 중복배치(같은 강의 2곳 이상) 재계산
    if (document.getElementById('dupModal')) renderDupModalBody();   // 중복배치 모아보기 열려 있으면 실시간 갱신
    const changeBar = renderRoomChangeBar(room.id);   // 룸 변경 알림(디렉터용)
    setRoomSeen(room.id);   // 이 룸을 보고 있으므로 확인 처리
    const sessions = computeRoom(room);
    if (!sessions.length) {
        ROOM_WARN = { list: [], bySession: {} };
        box.innerHTML = changeBar + `<div class="card empty-state">아직 세션이 없습니다.<br><b>+ 세션 추가</b>로 오전/점심/오후 등을 만드세요.</div>`;
        return;
    }

    ROOM_WARN = computeRoomWarnings(room, sessions);   // 📌 공백·겹침 감지 (표시 전용)
    box.innerHTML = changeBar + renderGapBanner(room.id, ROOM_WARN) + sessions.map(s => renderSessionBlock(room.id, s)).join('');
    gapAfterRender(room.id);   // 방금 한 편집으로 새 공백·겹침이 생겼으면 해결 다이얼로그

    // 세션 순서 드래그
    enableSort(box, '.session-block', 'data-session', ids => persistSessionOrder(room.id, ids), 'session');
    // 강의 드래그 (세션 내 순서변경 + 세션 간 이동 모두 지원)
    enableLectureDrag(room.id);

    // 빠른 패널 드롭 대상 등록 + 패널 목록 갱신(배치됨 표시)
    enableQuickDrop();
    renderQuickIfOpen();

    // 검색 하이라이트 재적용 (재렌더 후에도 유지)
    if (typeof ttQuery === 'function' && ttQuery()) applyTtHighlight(ttQuery());
}

function renderSessionBlock(roomId, s) {
    const room = getRoom(roomId);
    const lang = effectiveLang(room, s);
    const range = `${formatTime(s._start)} - ${formatTime(s._end)}`;
    const lectures = s.lectures.map(lec => renderLectureRow(roomId, s.id, lec, lang)).join('');

    // 오픈렉처(세션없음) — 세션 껍데기(이름·사회자·언어·수정/삭제) 없이 강의 목록만
    if (room && room.sessionless) {
        return `
        <div class="session-block sessionless" data-session="${s.id}">
            <div class="session-head">
                <div>
                    <h3 class="session-title">📋 강의 목록</h3>
                    <div class="session-sub">${range} · ${s._count}건 · 총 ${s._total}분</div>
                </div>
                <div class="spacer"></div>
                <button class="btn btn-primary btn-sm" onclick="openPlaceModal('${roomId}','${s.id}')">+ 강의 배치</button>
                <button class="btn btn-sm" onclick="openBreakModal('${roomId}','${s.id}')">+ 개폐회/점심/브레이크</button>
            </div>
            <div class="lecture-list" data-session="${s.id}">
                ${lectures || '<div style="padding:16px 18px;color:var(--text-dim);font-size:0.84rem">강의가 없습니다. <b>+ 강의 배치</b>로 추가하세요.</div>'}
            </div>
        </div>`;
    }

    const mods = sessionModArr(s);
    let modHtml = '';
    if (mods.length) {
        const parts = mods.map((mod, i) => {
            const master = mod.id ? Masters.speaker(mod.id) : null;
            const m = master || mod;
            const nm = escapeHtml(pickLang(lang, (master && master.nameKo) || mod.nameKo, (master && master.nameEn) || mod.nameEn));
            const affv = pickLang(lang, (master && master.affiliationKo) || mod.affiliationKo, (master && master.affiliationEn) || mod.affiliationEn);
            const aff = affv ? ` <span class="mod-aff">(${escapeHtml(affv)})</span>` : '';
            const dup = CONFLICT_IDS.has('mod:' + s.id + ':' + i) ? conflictBadge('mod:' + s.id + ':' + i) : '';
            return `<span class="mod-inline">${speakerAvatar(m, 20)}${nm}${aff}</span>${dup}`;
        }).join('<span class="mod-sep"> · </span>');
        modHtml = `<div class="session-mod"><span class="mod-label">사회자:</span> ${parts}</div>`;
    }
    // 세션 언어 개별설정 (전체 적용에서 제외)
    const excluded = !!s.langExcluded;
    const slang = s.lang === 'en' ? 'en' : 'ko';
    const langCtrl = `
        <div class="session-lang">
            <label class="check-inline" title="이 세션을 룸 전체 언어 적용에서 제외">
                <input type="checkbox" ${excluded ? 'checked' : ''} onchange="setSessionLangExcluded('${roomId}','${s.id}',this.checked)"> 언어 개별설정
            </label>
            ${excluded ? `
                <button type="button" class="lang-btn sm ${slang === 'ko' ? 'active' : ''}" onclick="setSessionLang('${roomId}','${s.id}','ko')">한글</button>
                <button type="button" class="lang-btn sm ${slang === 'en' ? 'active' : ''}" onclick="setSessionLang('${roomId}','${s.id}','en')">영어</button>` : ''}
        </div>`;
    const solo = soloBreakOf(room, s);
    if (solo) return renderSoloBreakBlock(roomId, s, solo, lang, langCtrl);
    return `
    <div class="session-block" data-session="${s.id}">
        <div class="session-head">
            <span class="grip" title="드래그하여 순서 변경">⋮⋮</span>
            <div>
                <h3 class="session-title">${escapeHtml(s.name || '(세션)')}</h3>
                <div class="session-sub">${range} · ${s._count}건 · 총 ${s._total}분${s._fixed ? `
                    <span class="badge-fixed-start" title="이 세션은 지정 시각에 고정되어 있습니다 (앞 세션과 무관)">📌 고정 ${formatTime(s._start)}</span>
                    <button type="button" class="txt-btn" onclick="clearSessionStartTime('${roomId}','${s.id}')" title="고정 해제 — 앞 세션 끝에 자동 연결">고정 해제</button>` : ''}${gapBadge(roomId, s.id)}</div>
                ${s.conceptMemo ? `<div class="session-concept" title="세션 컨셉 메모 (✨ AI 추천에 반영)">💡 ${escapeHtml(s.conceptMemo)}</div>` : ''}
                ${modHtml}
                ${langCtrl}
            </div>
            <div class="spacer"></div>
            <button class="btn btn-primary btn-sm" onclick="openPlaceModal('${roomId}','${s.id}')">+ 강의 배치</button>
            <button class="btn btn-sm" onclick="openBreakModal('${roomId}','${s.id}')">+ 개폐회/점심/브레이크</button>
            <button class="txt-btn" onclick="editSession('${roomId}','${s.id}')">수정</button>
            <button class="txt-btn danger" onclick="deleteSession('${roomId}','${s.id}')">삭제</button>
        </div>
        <div class="lecture-list" data-session="${s.id}">
            ${lectures || '<div style="padding:16px 18px;color:var(--text-dim);font-size:0.84rem">강의가 없습니다.</div>'}
        </div>
    </div>`;
}

// 세션 강의 연자 목록 (패널 표시용) — 원본 데이터에서 중복 제거
function panelSpeakersOfSession(roomId, sessionId) {
    const sess = CONF.rooms[roomId] && CONF.rooms[roomId].sessions && CONF.rooms[roomId].sessions[sessionId];
    const map = new Map();
    if (sess) Object.values(sess.lectures || {}).forEach(l => {
        if (l.isBreak || l.isPanel) return;
        (l.speakers || []).forEach(s => {
            const key = (s.id || s.nameKo || '').trim();
            if (key && !map.has(key)) map.set(key, s);
        });
    });
    return [...map.values()];
}

function renderLectureRow(roomId, sessionId, lec, lang) {
    lang = lang || 'ko';
    const range = `${formatTime(lec._start)} - ${formatTime(lec._end)}`;
    // Q&A / 패널 토론 — 이 세션 강의 연자 전원이 참여 (해당 시간 중복 체크)
    if (lec.isPanel) {
        const t = pickLang(lang, lec.titleKo, lec.titleEn) || 'Q&A & Panel Discussion';
        const parts = panelSpeakersOfSession(roomId, sessionId);
        const names = parts.map(s => {
            const master = s.id ? Masters.speaker(s.id) : null;
            return escapeHtml(pickLang(lang, (master && master.nameKo) || s.nameKo, (master && master.nameEn) || s.nameEn));
        }).join(', ') || '<span style="color:var(--text-dim)">이 세션에 연자 강의가 없습니다</span>';
        const dup = CONFLICT_IDS.has(lec.id) ? conflictBadge(lec.id) : '';
        return `
        <div class="lecture-row panel-row" data-lec="${lec.id}">
            <span class="grip" title="드래그하여 순서 변경">⋮⋮</span>
            <div class="lec-main">
                <div class="lec-tags">
                    <span class="time-badge">${range}</span>
                    <span class="dur-badge">${lec.duration || 0}분</span>
                    <span class="chip panel-chip">패널 · 전체 연자</span>
                    ${dup}
                </div>
                <div class="lec-title panel-title">${escapeHtml(t)}</div>
                <div class="lec-speaker">패널 연자(${parts.length}): ${names}</div>
            </div>
            <div class="lec-actions">
                <button class="txt-btn" onclick="openMoveModal('${roomId}','${sessionId}','${lec.id}')">이동</button>
                <button class="txt-btn" onclick="openDurModal('${roomId}','${sessionId}','${lec.id}')">시간</button>
                <button class="txt-btn danger" onclick="deleteLecture('${roomId}','${sessionId}','${lec.id}')">삭제</button>
            </div>
        </div>`;
    }
    // 개회식/브레이크/점심 등 행사 항목 (연자·파트너 없음, 중복·혜택 계산 제외)
    if (lec.isBreak) {
        const t = pickLang(lang, lec.titleKo, lec.titleEn) || '행사 항목';
        return `
        <div class="lecture-row break-row" data-lec="${lec.id}">
            <span class="grip" title="드래그하여 순서 변경">⋮⋮</span>
            <div class="lec-main">
                <div class="lec-tags">
                    <span class="time-badge">${range}</span>
                    <span class="dur-badge">${lec.duration || 0}분</span>
                    <span class="chip break-chip">행사</span>
                </div>
                <div class="lec-title break-title">${escapeHtml(t)}</div>
            </div>
            <div class="lec-actions">
                <button class="txt-btn" onclick="openMoveModal('${roomId}','${sessionId}','${lec.id}')">이동</button>
                <button class="txt-btn" onclick="openDurModal('${roomId}','${sessionId}','${lec.id}')">시간</button>
                <button class="txt-btn danger" onclick="deleteLecture('${roomId}','${sessionId}','${lec.id}')">삭제</button>
            </div>
        </div>`;
    }
    const n = normalizeLecture(lec);
    // 파트너 영문/국문은 마스터(최신)에서 우선 조회 후 사본으로 폴백
    const pMaster = n.partnerId ? Masters.partner(n.partnerId) : null;
    const partnerDisp = pickLang(lang, (pMaster && pMaster.nameKo) || n.partnerKo, (pMaster && pMaster.nameEn) || n.partnerEn);
    const partner = (n.partnerKo || partnerDisp) ? `<span class="partner-badge">${escapeHtml(partnerDisp)}</span>` : '';
    const speakers = n.speakers.length
        ? n.speakers.map(s => {
            const master = s.id ? Masters.speaker(s.id) : null;   // 이름·소속·사진 최신값
            const m = master || s;
            const nm = escapeHtml(pickLang(lang, (master && master.nameKo) || s.nameKo, (master && master.nameEn) || s.nameEn));
            const affv = pickLang(lang, (master && master.affiliationKo) || s.affiliationKo, (master && master.affiliationEn) || s.affiliationEn);
            const aff = affv ? ` <span style="color:var(--text-dim)">(${escapeHtml(affv)})</span>` : '';
            return `<span class="spk-inline">${speakerAvatar(m, 22)}${nm}${aff}</span>`;
        }).join('')
        : '<span style="color:var(--text-dim)">미정</span>';
    let product = '';
    if (n.productKo || n.productEn) {
        const cat = n.productCategory ? ` · ${escapeHtml(n.productCategory)}` : '';
        product = `<div class="lec-product">제품: ${escapeHtml(pickLang(lang, n.productKo, n.productEn))}${cat}</div>`;
        if (n.productDesc) product += `<div class="lec-product" style="opacity:.85">└ ${escapeHtml(n.productDesc)}</div>`;
    }
    // 제목도 강의 풀(최신)에서 우선 조회 후 사본으로 폴백
    const pool = lec.lectureId ? POOL.find(p => p.id === lec.lectureId) : null;
    // 고아(orphan): 배치본인데 강의 풀(강의관리)에서 삭제되어 목록에 없는 강의
    const isOrphan = !!lec.lectureId && !pool;
    const memoVal = (pool && pool.memo) || lec.memo || '';
    const memoHtml = memoVal ? `<div class="lec-memo" title="메모">📝 ${escapeHtml(memoVal)}</div>` : '';
    const titleKo = (pool && pool.titleKo) || n.titleKo;
    const titleEn = (pool && pool.titleEn) || n.titleEn;
    const title = escapeHtml(pickLang(lang, titleKo, titleEn) || '(제목 없음)');
    const subtitle = lang === 'en' ? titleKo : titleEn;   // 보조로 반대 언어 표시
    return `
    <div class="lecture-row" data-lec="${lec.id}">
        <span class="grip" title="드래그하여 순서 변경">⋮⋮</span>
        <div class="lec-main">
            <div class="lec-tags">
                <span class="time-badge">${range}</span>
                <span class="dur-badge">${lec.duration || 0}분</span>
                ${partner}
                ${(n.types || []).map(t => `<span class="chip type">${escapeHtml(t)}</span>`).join('')}
                ${CONFLICT_IDS.has(lec.id) ? conflictBadge(lec.id) : ''}
                ${lec.lectureId && DUP_PLACE_IDS.has(lec.lectureId) ? `<span class="dup-badge dup-place" title="같은 강의가 다른 룸/세션에도 배치됨 — 클릭하면 모든 위치 보기/이동/삭제" onclick="showDupPlaces('${lec.lectureId}', event)">중복배치 ${placementsOf(lec.lectureId).length}곳</span>` : ''}
                ${pool ? titleEditBadge(CONF_ID, pool) : ''}
                ${isOrphan ? '<span class="dup-badge orphan-badge" title="강의 관리 목록에서 삭제된 강의입니다. ‘목록복원’을 누르면 강의관리에 다시 등록되어 수정할 수 있어요. (시간표 배치는 그대로 유지)">강의목록에 없음</span>' : ''}
            </div>
            <div class="lec-title">${title}</div>
            ${subtitle ? `<div class="lec-subtitle">${escapeHtml(subtitle)}</div>` : ''}
            <div class="lec-speaker">연자: ${speakers}</div>
            ${product}
            ${memoHtml}
        </div>
        <div class="lec-actions">
            ${isOrphan ? `<button class="txt-btn restore" title="강의관리 목록에 다시 등록(복원)합니다. 시간표 배치는 바뀌지 않습니다." onclick="restorePoolFromPlacement('${roomId}','${sessionId}','${lec.id}')">목록복원</button>` : ''}
            <button class="txt-btn" onclick="openMoveModal('${roomId}','${sessionId}','${lec.id}')">이동</button>
            <button class="txt-btn" onclick="openDurModal('${roomId}','${sessionId}','${lec.id}')">시간</button>
            <button class="txt-btn danger" onclick="deleteLecture('${roomId}','${sessionId}','${lec.id}')">삭제</button>
        </div>
    </div>`;
}

/**
 * 구/신 데이터 포맷 호환 정규화
 * 구: {title, subtitle, speakers:[문자열], partner}
 * 신: {titleKo, titleEn, speakers:[객체], partnerId, partnerKo, partnerEn, productKo, productEn}
 */
function normalizeLecture(lec) {
    lec = lec || {};
    let speakers = [];
    if (Array.isArray(lec.speakers)) {
        speakers = lec.speakers.map(s => typeof s === 'string'
            ? { id: '', nameKo: s, nameEn: '', affiliationKo: '', affiliationEn: '' }
            : {
                id: s.id || '', nameKo: s.nameKo || '', nameEn: s.nameEn || '',
                affiliationKo: s.affiliationKo || '', affiliationEn: s.affiliationEn || ''
            });
    }
    return {
        titleKo: lec.titleKo != null ? lec.titleKo : (lec.title || ''),
        titleEn: lec.titleEn != null ? lec.titleEn : (lec.subtitle || ''),
        duration: lec.duration,
        speakers,
        partnerId: lec.partnerId || '',
        partnerKo: lec.partnerKo != null ? lec.partnerKo : (lec.partner || ''),
        partnerEn: lec.partnerEn || '',
        productKo: lec.productKo || '',
        productEn: lec.productEn || '',
        productCategory: lec.productCategory || '',
        productDesc: lec.productDesc || '',
        types: Array.isArray(lec.types) ? lec.types : []
    };
}

/* ============================================================
   세션 모달 + 사회자(Moderator)
   ============================================================ */
let moderatorDrafts = [];   // [{ id, nameKo, nameEn, affiliationKo }] — 최대 2명

// 세션의 사회자(좌장) 목록 정규화 — 신형 moderators[] 우선, 구형 moderator{} 호환. (최대 2명)
function sessionModArr(sess) {
    if (!sess) return [];
    if (Array.isArray(sess.moderators)) return sess.moderators.filter(m => m && (m.id || m.nameKo || m.nameEn)).slice(0, 2);
    if (sess.moderator && (sess.moderator.id || sess.moderator.nameKo || sess.moderator.nameEn)) return [sess.moderator];
    return [];
}

// 연자를 이 행사 연자/사회자 목록(confSpeakers)에 없으면 추가
function ensureConfSpeaker(id, role) {
    if (!id) return;
    const ref = confRef().child('confSpeakers/' + id);
    ref.once('value').then(s => {
        if (!s.exists()) ref.set({ role: role || '연자', order: 999 }).catch(() => { });
    }).catch(() => { });
}

function addModerator(s) {
    if (moderatorDrafts.length >= 2) { Toast.info('사회자(좌장)는 최대 2명까지 지정할 수 있습니다.'); return; }
    if (s.id && moderatorDrafts.some(d => d.id === s.id)) { Toast.info('이미 추가된 사회자입니다.'); return; }
    moderatorDrafts.push({ id: s.id || '', nameKo: s.nameKo || '', nameEn: s.nameEn || '', affiliationKo: s.affiliationKo || '' });
    renderModChosen();
}
window.removeModerator = function (i) { moderatorDrafts.splice(i, 1); renderModChosen(); };
function renderModChosen() {
    const el = document.getElementById('modChosen');
    if (!el) return;
    el.innerHTML = moderatorDrafts.map((d, i) => {
        const m = (d.id && Masters.speaker(d.id)) || d;
        const aff = d.affiliationKo ? ` (${escapeHtml(d.affiliationKo)})` : '';
        return `<span class="chip">${speakerAvatar(m, 20)} ${escapeHtml(d.nameKo || d.nameEn)}${aff}<span class="x" onclick="removeModerator(${i})">×</span></span>`;
    }).join('');
    const input = document.getElementById('modInput');
    if (input) {
        const full = moderatorDrafts.length >= 2;
        input.disabled = full;
        input.placeholder = full ? '최대 2명까지 지정되었습니다' : '🔍 연자 이름·소속 검색 후 선택… (최대 2명)';
    }
}

// ASLS 관계자(임원·고문·엠베서더) 또는 좌장 지정된 연자
function isAslsStaff(s) { return !!(s && (s.roleExec || s.roleAdvisor || s.roleAmb || s.roleModerator)); }
function aslsRoleText(s) {
    const r = [];
    if (s.roleExec) r.push('ASLS 임원');
    if (s.roleAdvisor) r.push('ASLS 고문');
    if (s.roleAmb) r.push('엠베서더');
    if (s.roleModerator && !s.roleExec && !s.roleAdvisor && !s.roleAmb) r.push('좌장');
    return r.join('·');
}

/* ---------- 사회자 후보 필터 상태 ---------- */
let MOD_SCOPE = 'all';   // 'all'(전체 연자) | 'staff'(ASLS 임원만)
let MOD_AVAIL = false;   // 이 세션 시간에 가능한 연자만

// 편집 중인 세션의 시간창(신규 세션은 시간 미정 → null)
function modSessionWindow() {
    if (!editingSession || !editingSession.sessionId) return null;
    const room = getRoom(editingSession.roomId);
    if (!room) return null;
    const s = computeRoom(room).find(x => x.id === editingSession.sessionId);
    if (!s) return null;
    return { date: room.date || '', roomId: room.id, sessionId: s.id, start: s._start, end: s._end };
}
// 후보 연자(key)가 세션 시간창에 이미 다른 곳에서 배정돼 있으면 겹치는 항목 반환
function modSpeakerBusy(key, win) {
    if (!key || !win) return null;
    for (const o of collectOccupancy()) {
        if (o.roomId === win.roomId && o.sessionId === win.sessionId) continue;   // 이 세션 자체는 제외
        if ((o.date || '') !== (win.date || '')) continue;
        if (!o.keys.includes(key)) continue;
        const buffer = (o.roomId === win.roomId) ? 0 : SPEAKER_TRAVEL_MIN;
        if (win.start < o.end + buffer && o.start < win.end + buffer) return o;
    }
    return null;
}
// 연자별 좌장 지정 횟수 (이 행사 전체 세션 기준)
function modCountMap() {
    const m = {};
    orderedRooms().forEach(room => {
        Object.values((CONF.rooms[room.id] || {}).sessions || {}).forEach(sess => {
            sessionModArr(sess).forEach(mod => {
                const k = mod && (mod.id || mod.nameKo);
                if (k) m[String(k).trim()] = (m[String(k).trim()] || 0) + 1;
            });
        });
    });
    return m;
}
function syncModFilters() {
    const a = document.getElementById('modSegAll'), b = document.getElementById('modSegStaff');
    if (a) a.classList.toggle('on', MOD_SCOPE === 'all');
    if (b) b.classList.toggle('on', MOD_SCOPE === 'staff');
    const av = document.getElementById('modAvailBtn');
    if (av) av.classList.toggle('on', MOD_AVAIL);
}
function refreshModList() {
    // 버튼 클릭 시 input이 blur되며 닫히므로, 닫힘 이후 다시 열어 목록 갱신
    setTimeout(() => { const el = document.getElementById('modInput'); if (el) { el.focus(); el.dispatchEvent(new Event('input')); } }, 180);
}
window.setModScope = function (v) { MOD_SCOPE = v; syncModFilters(); refreshModList(); };
window.toggleModAvail = function () {
    if (!MOD_AVAIL && !modSessionWindow()) {
        Toast.info('신규 세션은 시간이 정해진 뒤(저장 후) 사용할 수 있습니다. 먼저 세션을 저장해 주세요.');
        return;
    }
    MOD_AVAIL = !MOD_AVAIL; syncModFilters(); refreshModList();
};

// 사회자 검색 자동완성 (전체 연자 / 임원 필터 · 시간가능 필터 · 좌장 지정 횟수 표시)
// 기존 연자를 재사용(관계자로 지정)하여 중복 등록을 방지한다.
setupAutocomplete(
    document.getElementById('modInput'),
    document.getElementById('modAc'),
    q => {
        const ql = q.trim().toLowerCase();
        const win = MOD_AVAIL ? modSessionWindow() : null;
        const cnt = modCountMap();
        let pool = (Masters.speakers || []).slice();
        if (MOD_SCOPE === 'staff') pool = pool.filter(isAslsStaff);
        pool = pool.filter(s => [s.nameKo, s.nameEn, s.affiliationKo, s.affiliationEn].join(' ').toLowerCase().includes(ql));
        if (win) pool = pool.filter(s => !modSpeakerBusy((s.id || s.nameKo || '').trim(), win));
        // 좌장 적게 맡은 연자 우선 → 이름순 (부담 분산)
        pool.sort((a, b) => (cnt[a.id || a.nameKo] || 0) - (cnt[b.id || b.nameKo] || 0) || (a.nameKo || '').localeCompare(b.nameKo || '', 'ko'));
        const items = pool.slice(0, 8).map(s => {
            const staff = isAslsStaff(s);
            const n = cnt[s.id || s.nameKo] || 0;
            const tags = [aslsRoleText(s) || '연자', s.affiliationKo || '', n ? `좌장 ${n}회` : ''].filter(Boolean).join(' · ');
            const promote = staff ? '' : ' <span class="mod-promote">＋관계자로 지정</span>';
            return { label: `${escapeHtml(s.nameKo || s.nameEn || '')} <span class="sub">${escapeHtml(tags)}</span>${promote}`, value: { type: 'existing', s } };
        });
        // 정확히 일치하는 기존 연자가 없을 때만 '새로 등록' 노출 (중복 방지 가드)
        const exactAll = (Masters.speakers || []).some(s => (s.nameKo || '').toLowerCase() === ql || (s.nameEn || '').toLowerCase() === ql);
        if (ql && !exactAll) items.push({ label: `➕ "<b>${escapeHtml(q.trim())}</b>" 새 연자로 등록 (좌장)`, value: { type: 'new', name: q.trim() } });
        if (!items.length) {
            items.push({
                label: win ? '이 시간대에 가능한 연자가 없습니다. (필터를 조정해 보세요)'
                    : (MOD_SCOPE === 'staff' ? 'ASLS 임원 목록에 없습니다. "전체 연자"로 전환하거나 이름을 입력해 등록하세요.' : '일치하는 연자가 없습니다.'),
                value: { type: 'none' }
            });
        }
        return items;
    },
    async val => {
        if (val.type === 'none') return;
        if (val.type === 'existing') {
            const s = val.s;
            if (!isAslsStaff(s)) {
                const ok = await confirmDialog(`"${s.nameKo || s.nameEn}" 님을 사회자(좌장)로 지정합니다.\n이 연자를 'ASLS 관계자(좌장)'로 표시합니다. (연자 관리에서 해제 가능) 계속할까요?`, { okText: '지정' });
                if (!ok) return;
                try { await database.ref('/adminSpeakers/' + s.id + '/roleModerator').set(true); }
                catch (e) { Toast.error('지정 실패: ' + e.message); return; }
            }
            addModerator(s);
            return;
        }
        // 새 연자로 등록 (좌장) — 기존에 같은 이름이 없을 때만 도달
        const name = (val.name || '').trim(); if (!name) return;
        const ok = await confirmDialog(`"${name}" 님이 연자 목록에 없습니다.\n새 연자로 등록하고 사회자(좌장)로 지정할까요? (연자 관리에도 추가됨)`, { okText: '등록' });
        if (!ok) return;
        const id = uuid();
        database.ref('/adminSpeakers/' + id).set({ nameKo: name, nameEn: '', affiliationKo: '', affiliationEn: '', roleModerator: true, order: Masters.speakers.length, createdAt: firebase.database.ServerValue.TIMESTAMP })
            .then(() => { addModerator({ id, nameKo: name }); Toast.success(`"${name}" 등록 · 좌장으로 지정했습니다.`); })
            .catch(e => Toast.error('등록 실패: ' + e.message));
    }
);

window.openSessionModal = function () {
    if (!AdminAuth.requireEdit()) return;
    editingSession = { roomId: CURRENT_ROOM };
    document.getElementById('sessionModalTitle').textContent = '세션 추가';
    document.getElementById('sessionName').value = '';
    document.getElementById('sessionStartTime').value = '';
    document.getElementById('sessionNameEn').value = '';
    document.getElementById('sessionConceptMemo').value = '';
    document.getElementById('modInput').value = '';
    moderatorDrafts = []; renderModChosen();
    MOD_SCOPE = 'all'; MOD_AVAIL = false; syncModFilters();
    document.getElementById('sessionModal').classList.add('open');
};
window.editSession = function (roomId, sessionId) {
    if (!AdminAuth.requireEdit()) return;
    const s = CONF.rooms[roomId].sessions[sessionId];
    editingSession = { roomId, sessionId };
    document.getElementById('sessionModalTitle').textContent = '세션 수정';
    document.getElementById('sessionName').value = s.name || '';
    document.getElementById('sessionNameEn').value = s.nameEn || '';
    document.getElementById('sessionConceptMemo').value = s.conceptMemo || '';
    document.getElementById('sessionStartTime').value = sessionFixedStart(s) != null ? formatTime(sessionFixedStart(s)) : '';
    document.getElementById('modInput').value = '';
    moderatorDrafts = sessionModArr(s).map(m => ({ id: m.id || '', nameKo: m.nameKo || '', nameEn: m.nameEn || '', affiliationKo: m.affiliationKo || '' }));
    renderModChosen();
    MOD_SCOPE = 'all'; MOD_AVAIL = false; syncModFilters();
    document.getElementById('sessionModal').classList.add('open');
};
// 세션 이름 퀵버튼 (개회/휴식/점심/폐회) — 표준 명칭으로 채움. PDF에서 색상·명칭 일관 출력.
window.setSessionName = function (v) {
    const el = document.getElementById('sessionName');
    if (el) { el.value = v; el.focus(); }
};
// 국문 세션명을 영문칸에 그대로 복사
window.copySessionNameToEn = function () {
    const ko = document.getElementById('sessionName');
    const en = document.getElementById('sessionNameEn');
    if (!ko || !en) return;
    en.value = ko.value;
    en.focus();
    if (window.Toast) Toast.info('세션 이름을 영문칸에 복사했습니다.');
};
window.closeSessionModal = function () { document.getElementById('sessionModal').classList.remove('open'); };
window.saveSession = function () {
    if (!AdminAuth.requireEdit()) return;
    const name = document.getElementById('sessionName').value.trim();
    if (!name) { Toast.warning('세션 이름을 입력하세요.'); return; }
    const nameEn = document.getElementById('sessionNameEn').value.trim();
    const conceptMemo = document.getElementById('sessionConceptMemo').value.trim();
    const stRaw = document.getElementById('sessionStartTime').value.trim();   // "HH:MM" 또는 '' (비우면 자동 연결)
    if (stRaw && !/^\d{1,2}:\d{2}$/.test(stRaw)) { Toast.warning('시작시간 형식이 올바르지 않습니다. (HH:MM)'); return; }
    const startTime = stRaw ? formatTime(parseTime(stRaw)) : '';
    const { roomId, sessionId } = editingSession;
    const prevSt = sessionId && CONF.rooms[roomId].sessions[sessionId] ? (CONF.rooms[roomId].sessions[sessionId].startTime || '') : '';
    armGapCheck(roomId, startTime && startTime !== prevSt ? sessionId : null);   // 📌 고정 시각 입력·수정 → 공백·겹침 확인
    const mods = (moderatorDrafts || []).filter(Boolean).slice(0, 2).map(d => ({
        id: d.id || '', nameKo: d.nameKo || '', nameEn: d.nameEn || '', affiliationKo: d.affiliationKo || ''
    }));
    const modSummary = (mods.length ? ` (사회자: ${mods.map(m => m.nameKo || m.nameEn).join(', ')})` : '') + (startTime ? ` (📌 ${startTime} 고정)` : '');
    if (sessionId) {
        const updates = {};
        updates[`rooms/${roomId}/sessions/${sessionId}/name`] = name;
        updates[`rooms/${roomId}/sessions/${sessionId}/nameEn`] = nameEn || null;
        updates[`rooms/${roomId}/sessions/${sessionId}/conceptMemo`] = conceptMemo || null;   // ✨ AI 추천 세션 컨셉 메모
        updates[`rooms/${roomId}/sessions/${sessionId}/startTime`] = startTime || null;       // 📌 고정 시작시간 (null=자동 연결)
        updates[`rooms/${roomId}/sessions/${sessionId}/moderators`] = mods.length ? mods : null;   // null이면 제거
        updates[`rooms/${roomId}/sessions/${sessionId}/moderator`] = null;   // 구 단일 필드 제거(호환)
        confRef().update(updates)
            .then(() => {
                mods.forEach(m => { if (m.id) ensureConfSpeaker(m.id, '사회자'); });
                const uloc = sessLocLabel(roomId, sessionId);
                logActivity('update', 'session', `${uloc ? uloc + ' — ' : ''}세션 "${name}" 수정${modSummary}`, { confId: CONF_ID, confTitle: ctitle(), entityId: sessionId });
                Toast.success('저장되었습니다.'); closeSessionModal();
            });
    } else {
        const sessions = toOrderedArray(CONF.rooms[roomId].sessions);
        const id = uuid();
        const data = { name, order: sessions.length };
        if (nameEn) data.nameEn = nameEn;
        if (conceptMemo) data.conceptMemo = conceptMemo;
        if (startTime) data.startTime = startTime;
        if (mods.length) data.moderators = mods;
        const cloc = roomTailLabel(roomId);   // 쓰기 전에 새 세션 시작 위치 계산
        confRef().child(`rooms/${roomId}/sessions/${id}`).set(data)
            .then(() => {
                mods.forEach(m => { if (m.id) ensureConfSpeaker(m.id, '사회자'); });
                logActivity('create', 'session', `${cloc ? cloc + ' — ' : ''}세션 "${name}" 추가${modSummary}`, { confId: CONF_ID, confTitle: ctitle(), entityId: id });
                Toast.success('세션이 추가되었습니다.'); closeSessionModal();
            });
    }
};
window.deleteSession = async function (roomId, sessionId) {
    if (!AdminAuth.requireEdit()) return;
    const s = CONF.rooms[roomId].sessions[sessionId];
    const solo = s && soloBreakOf(getRoom(roomId), { ...s, lectures: toOrderedArray(s.lectures) });
    const ok = await confirmDialog(solo ? `"${solo.titleKo || solo.titleEn}" 브레이크를 삭제할까요?` : `"${s ? s.name : ''}" 세션을 삭제할까요?\n포함된 강의가 모두 삭제됩니다.`, { danger: true, okText: '삭제' });
    if (!ok) return;
    const dloc = sessLocLabel(roomId, sessionId);   // 삭제 전에 위치 계산
    confRef().child(`rooms/${roomId}/sessions/${sessionId}`).remove().then(() => {
        logActivity('delete', 'session', `${dloc ? dloc + ' — ' : ''}세션 "${s ? s.name : ''}" 삭제`, { confId: CONF_ID, confTitle: ctitle(), entityId: sessionId });
        Toast.success('삭제되었습니다.');
    });
};
// 📌 세션 고정 시작시간 해제 → 앞 세션 끝에 자동 연결
window.clearSessionStartTime = function (roomId, sessionId) {
    if (!AdminAuth.requireEdit()) return;
    const s = CONF.rooms[roomId] && CONF.rooms[roomId].sessions && CONF.rooms[roomId].sessions[sessionId];
    if (!s) return;
    const prev = s.startTime || '';
    confRef().child(`rooms/${roomId}/sessions/${sessionId}/startTime`).remove()
        .then(() => {
            const loc = sessLocLabel(roomId, sessionId);
            logActivity('update', 'session', `${loc ? loc + ' — ' : ''}세션 "${s.name || ''}" 시작시간 고정 해제 (${prev} → 자동 연결)`, { confId: CONF_ID, confTitle: ctitle(), entityId: sessionId });
            Toast.success('고정을 해제했습니다. 앞 세션 끝에 자동 연결됩니다.');
        })
        .catch(e => Toast.error('해제 실패: ' + e.message));
};
/* ---------- 📌 세션 공백·겹침 경고 + 예방/해결 다이얼로그 (표시 전용 — 저장·배치를 막지 않음) ---------- */
var ROOM_WARN = { list: [], bySession: {} };
var GAP_ARM = null;            // 편집 직전 경고 스냅샷 { roomId, t, keys, force }
var GAP_DLG = null;            // 열린 다이얼로그 { roomId, sessionId }
const GAP_IGNORED = new Set(); // "그대로 유지" 선택(이 탭에서만, 저장 안 함)
function gapKey(roomId, w) { return `${roomId}:${w.sessionId}:${w.type}:${w.minutes}`; }
function gapBadge(roomId, sid) {
    const w = ROOM_WARN.bySession[sid];
    if (!w) return '';
    return ` <button type="button" class="badge-gap ${w.type}" onclick="openGapDialog('${roomId}','${sid}')" title="클릭하여 해결 방법 선택 (저장은 막지 않습니다)">⚠ ${w.message}</button>`;
}
function renderGapBanner(roomId, W) {
    if (!W || !W.list.length) return '';
    const nGap = W.list.filter(w => w.type === 'gap').length, nOv = W.list.length - nGap;
    const f = W.list[0];
    return `<div class="gap-banner" role="button" onclick="openGapDialog('${roomId}','${f.sessionId}')">
        ⚠ 세션 시간 경고 <b>${W.list.length}건</b> (공백 ${nGap} · 겹침 ${nOv}) — 「${escapeHtml(f.sessionName || '(세션)')}」 ${f.message}
        <span class="gap-banner-more">확인·해결 ›</span></div>`;
}
// 편집 직전에 호출: 쓰기 후 재렌더에서 새로 생긴 경고만 골라 다이얼로그를 띄운다
function armGapCheck(roomId, forceSessionId) {
    const room = getRoom(roomId);
    if (!room) return;
    const keys = new Set(computeRoomWarnings(room).list.filter(w => w.sessionId !== forceSessionId).map(w => gapKey(roomId, w)));
    GAP_ARM = { roomId, t: Date.now(), keys, force: forceSessionId || null };
}
function gapAfterRender(roomId) {
    if (GAP_DLG && GAP_DLG.roomId === roomId) refreshGapModal();
    const a = GAP_ARM;
    if (!a || a.roomId !== roomId) return;
    if (Date.now() - a.t > 8000) { GAP_ARM = null; return; }
    const fresh = ROOM_WARN.list.find(w => { const k = gapKey(roomId, w); return !a.keys.has(k) && (w.sessionId === a.force || !GAP_IGNORED.has(k)); });
    if (fresh && !GAP_DLG) { GAP_ARM = null; setTimeout(() => openGapDialog(roomId, fresh.sessionId), 0); }
}
window.openGapDialog = function (roomId, sessionId) {
    GAP_DLG = { roomId, sessionId };
    if (refreshGapModal()) document.getElementById('gapModal').classList.add('open');
};
// 다이얼로그 내용 갱신 — 경고가 사라졌으면 닫는다. 열려 있으면 true
function refreshGapModal() {
    const g = GAP_DLG, room = g && getRoom(g.roomId);
    const w = room && computeRoomWarnings(room).bySession[g.sessionId];
    if (!w) { if (g && document.getElementById('gapModal').classList.contains('open')) Toast.success('공백·겹침이 해소되었습니다.'); closeGapModal(); return false; }
    const gap = w.type === 'gap';
    const now = w.fixed ? `📌 <b>${formatTime(w.start)}</b> 고정` : `<b>${formatTime(w.start)}</b> 시작`;
    document.getElementById('gapModalTitle').textContent = gap ? '⚠ 세션 사이 공백' : '⚠ 세션 시간 겹침';
    document.getElementById('gapModalBody').innerHTML = `
        <div class="gap-sess">「${escapeHtml(w.sessionName || '(세션)')}」</div>
        <div>${now} → 직전 세션 「${escapeHtml(w.prevName || '(세션)')}」 끝 <b>${formatTime(w.prevEnd)}</b></div>
        <div class="gap-msg ${w.type}">${w.message}</div>
        <div class="gap-hint">경고는 표시만 합니다. 중간 세션부터 먼저 짜는 중이면 <b>그대로 유지</b>를 눌러도 됩니다.</div>`;
    document.getElementById('gapPullBtn').textContent = `앞 세션 끝으로 당기기 (${formatTime(w.start)} → ${formatTime(w.prevEnd)})`;
    const ub = document.getElementById('gapUnfixBtn');
    ub.disabled = !w.fixed;
    ub.title = w.fixed ? '시작시간 고정을 지우고 앞 세션 끝에 자동 연결' : '고정 시작시간이 없는 세션입니다';
    return true;
}
window.closeGapModal = function () {
    GAP_DLG = null;
    document.getElementById('gapModal').classList.remove('open');
};
// 그대로 유지(무시): 값 변경 없음 — 이 탭에서 같은 경고로 다시 띄우지 않음(배지·배너는 유지)
window.gapKeep = function () {
    const g = GAP_DLG, room = g && getRoom(g.roomId);
    const w = room && computeRoomWarnings(room).bySession[g.sessionId];
    if (w) GAP_IGNORED.add(gapKey(g.roomId, w));
    closeGapModal();
};
// 앞 세션 끝으로 당기기: 이 세션의 startTime만 prevEnd(HH:MM)로 (겹침이면 뒤로 맞춤)
window.gapPull = function () {
    if (!AdminAuth.requireEdit()) return;
    const g = GAP_DLG, room = g && getRoom(g.roomId);
    const w = room && computeRoomWarnings(room).bySession[g.sessionId];
    if (!w) { closeGapModal(); return; }
    const from = formatTime(w.start), to = formatTime(w.prevEnd), { roomId, sessionId } = g;
    GAP_DLG = null;   // 쓰기 후 재렌더에서 "해소" 토스트 중복 방지
    confRef().child(`rooms/${roomId}/sessions/${sessionId}/startTime`).set(to)
        .then(() => {
            const loc = sessLocLabel(roomId, sessionId);
            logActivity('update', 'session', `${loc ? loc + ' — ' : ''}세션 "${w.sessionName}" 시작시간 ${from} → ${to} (앞 세션 끝으로 당기기, ${w.message} 해소)`, { confId: CONF_ID, confTitle: ctitle(), entityId: sessionId });
            Toast.success(`시작시간을 ${to}로 옮겼습니다.`);
        })
        .catch(e => Toast.error('변경 실패: ' + e.message));
    document.getElementById('gapModal').classList.remove('open');
};
// 고정 해제(자동 연결 복귀): startTime 제거 (변경 로그는 clearSessionStartTime에서)
window.gapUnfix = function () {
    const g = GAP_DLG;
    if (!g) return;
    GAP_DLG = null;
    document.getElementById('gapModal').classList.remove('open');
    clearSessionStartTime(g.roomId, g.sessionId);
};
function persistSessionOrder(roomId, ids) {
    if (!AdminAuth.requireEdit()) return;
    armGapCheck(roomId);
    const updates = {};
    ids.forEach((id, i) => updates[`rooms/${roomId}/sessions/${id}/order`] = i);
    confRef().update(updates);
}

/* ============================================================
   강의 배치 (강의 관리 풀에서 검색·선택 → 세션에 배치)
   ============================================================ */
function placedLectureIdSet() {
    const ids = new Set();
    orderedRooms().forEach(r => {
        toOrderedArray(r.sessions).forEach(s => {
            toOrderedArray(s.lectures).forEach(l => { if (l.lectureId) ids.add(l.lectureId); });
        });
    });
    return ids;
}

/* ============================================================
   ✨ AI 추천 — 강의 배치 모달 필터
   · 연자 동시간대 겹침 체크 → ⚠️ 배지 + 하단 정렬 / 제외 옵션
   · /placementRules (전체 공통 + 행사별) 활성 배치 기준 반영
   · 세션 주제·컨셉 메모·룸 주제·기존 배치 강의 키워드 유사도
   ============================================================ */
let PLACE_AI_ON = false;
let PLACE_RULES_COMMON = {};   // /placementRules/common
let PLACE_RULES_CONF = {};     // /placementRules/conferences/<confId>
let PLACE_RULES_SUBSCRIBED = false;
let PLACE_RULES_ERR = false;

function subscribePlacementRules() {
    if (!CONF_ID || PLACE_RULES_SUBSCRIBED) return;
    if (!(window.AdminAuth && AdminAuth.canEdit && AdminAuth.canEdit())) return;
    PLACE_RULES_SUBSCRIBED = true;
    database.ref('/placementRules/common').on('value', snap => {
        PLACE_RULES_COMMON = snap.val() || {};
        onPlacementRulesChange();
    }, () => { PLACE_RULES_ERR = true; onPlacementRulesChange(); });
    database.ref('/placementRules/conferences/' + CONF_ID).on('value', snap => {
        PLACE_RULES_CONF = snap.val() || {};
        onPlacementRulesChange();
    }, () => { PLACE_RULES_ERR = true; onPlacementRulesChange(); });
}
function onPlacementRulesChange() {
    if (PLACE_AI_ON && document.getElementById('placeModal').classList.contains('open')) renderPlaceList();
}
if (window.AdminAuth && AdminAuth.onReady) AdminAuth.onReady(subscribePlacementRules);
document.addEventListener('admin-auth-change', subscribePlacementRules);

function activePlacementRules() {
    const out = [];
    Object.entries(PLACE_RULES_COMMON || {}).forEach(([id, r]) => { if (r && r.active !== false) out.push({ ...r, id, scope: 'common' }); });
    Object.entries(PLACE_RULES_CONF || {}).forEach(([id, r]) => { if (r && r.active !== false) out.push({ ...r, id, scope: 'conference' }); });
    return out;
}

/* ---------- 토큰 / 주제 유사도 ---------- */
const AI_STOPWORDS = new Set(['및', '그리고', '또는', '세션', '강의', '정규강의', '일반강의', '오픈렉처', '일', '토', '일요일', '토요일', '시간', '분', 'room', '룸', 'the', 'and', 'for', 'with', 'from', 'into', 'of', 'in', 'on', 'to', 'by', 'at', 'as', 'an', 'a', 'is', 'are', 'new', 'track', 'session', 'lecture', 'talk', 'panel']);
function aiTokens(text) {
    const out = [];
    String(text || '').toLowerCase().split(/[^0-9a-z\uac00-\ud7a3]+/).forEach(w => {
        if (!w || /^\d+$/.test(w) || /^\d+분$/.test(w)) return;
        if (AI_STOPWORDS.has(w)) return;
        if (w.length < 2) return;
        out.push(w);
    });
    return out;
}
function buildAiSessionContext(room, sess) {
    const parts = [sess.name, sess.nameEn, sess.conceptMemo, room.name, room.topic, room.topicEn, room.memo];
    const cats = new Set();
    let placedN = 0;
    (sess.lectures || []).forEach(l => {
        if (l.isBreak) return;
        placedN++;
        parts.push(l.titleKo, l.titleEn, ...(l.tags || []), ...(l.categories || []), ...(l.types || []), l.productCategory, l.productKo);
        (l.categories || []).forEach(c => cats.add(c));
    });
    const text = parts.filter(Boolean).join(' ').toLowerCase();
    const tokens = new Set();
    parts.filter(Boolean).forEach(p => aiTokens(p).forEach(t => tokens.add(t)));
    return { tokens, cats, text, placedN };
}
function aiTopicMatch(ctx, lec) {
    const candParts = [lec.titleKo, lec.titleEn, ...(lec.tags || []), ...(lec.categories || []), ...(lec.types || []), lec.productKo, lec.productCategory];
    const candText = candParts.filter(Boolean).join(' ').toLowerCase();
    const matched = new Set();
    ctx.tokens.forEach(t => { if (t.length >= 2 && candText.includes(t)) matched.add(t); });
    aiTokens(candText).forEach(t => { if (t.length >= 3 && !matched.has(t) && ctx.text.includes(t)) matched.add(t); });
    const catOverlap = (lec.categories || []).filter(c => ctx.cats.has(c));
    return { terms: [...matched].slice(0, 5), catOverlap };
}

/* ---------- 후원사·부스 등급 ---------- */
function aiGradeOf(lec) {
    const pid = (lec && lec.partnerId) || '';
    if (!pid) return '';
    const cp = (CONF && CONF.confPartners && CONF.confPartners[pid]) || null;
    return (cp && cp.grade) ? String(cp.grade) : '';
}
function aiGradeFamily(grade) {
    const g = String(grade || '');
    if (/메가\s*부스|mega/i.test(g)) return 'mega';
    if (/얼티밋|ultimate/i.test(g)) return 'ultimate';
    if (/엘리트|elite/i.test(g)) return 'elite';
    if (/다이아|diamond/i.test(g)) return 'diamond';
    if (/에메랄드|emerald/i.test(g)) return 'emerald';
    if (/플래티넘|platinum/i.test(g)) return 'platinum';
    if (/골드|gold/i.test(g)) return 'gold';
    if (/클래식|classic/i.test(g)) return 'classic';
    if (/베이직|basic/i.test(g)) return 'basic';
    return g ? 'other' : '';
}
function aiGradeRank(grade) {
    const g = String(grade || '');
    if (!g) return 99;
    const list = (CONF && CONF.boothBenefits && Array.isArray(CONF.boothBenefits.grades) && CONF.boothBenefits.grades.length)
        ? CONF.boothBenefits.grades : (window.DEFAULT_BOOTH_GRADES || []);
    let i = list.findIndex(x => x === g);
    if (i < 0) i = list.findIndex(x => x && (String(x).includes(g) || g.includes(String(x))));
    if (i >= 0) return i;
    const def = ['ultimate', 'mega', 'elite', 'diamond', 'emerald', 'platinum', 'gold', 'classic', 'basic'];
    const j = def.indexOf(aiGradeFamily(g));
    return j >= 0 ? j : 50;
}
function aiIsTopTier(lec) {
    const g = aiGradeOf(lec);
    if (!g) return false;
    const fam = aiGradeFamily(g);
    if (fam === 'mega' || fam === 'ultimate' || fam === 'elite') return true;
    return aiGradeRank(g) <= 1;
}
/* ---------- 배치 목록 분류·정렬: 부스 등급 / 강의배정 종류 ---------- */
// 배지에 쓸 짧은 등급명 (예: '골드PLUS*메인전시장배정' → '골드PLUS')
function gradeShort(grade) { return String(grade || '').split('*')[0].trim() || String(grade || ''); }
// 골드플러스 이상(=강조 배지) 경계 순위 — 골드PLUS 등급이 있으면 그 순위, 없으면 첫 골드 등급 바로 위
function gradeHiThreshold() {
    const list = (CONF && CONF.boothBenefits && Array.isArray(CONF.boothBenefits.grades) && CONF.boothBenefits.grades.length)
        ? CONF.boothBenefits.grades : (window.DEFAULT_BOOTH_GRADES || []);
    const gp = list.findIndex(x => /골드\s*(plus|플러스|\+)|gold\s*(plus|\+)/i.test(String(x || '')));
    if (gp >= 0) return gp;
    const g = list.findIndex(x => aiGradeFamily(x) === 'gold');
    return g >= 0 ? g - 1 : 1;
}
function gradeBadgeHtml(lec) {
    const g = aiGradeOf(lec);
    if (!g) return '';
    const hi = aiIsTopTier(lec) || aiGradeRank(g) <= gradeHiThreshold();
    return `<span class="ai-badge ${hi ? 'gold' : 'grade-lo'}" title="부스 등급: ${escapeHtml(g)}">${hi ? '🏅 ' : ''}${escapeHtml(gradeShort(g))}</span>`;
}
// 강의배정 종류 정렬 순위 (정규강의 → 일반강의 → 런천 → 오픈렉처 → 온부스 → 학회강의 → 기타)
function lecTypeRank(t) {
    const s = String(t || '');
    if (!s) return 99;
    if (/^정규강의/.test(s)) return 0;
    if (/^일반강의/.test(s)) return 1;
    if (/정규룸\s*런천/.test(s)) return 2;
    if (/런천/.test(s)) return 3;
    if (/오픈렉처/.test(s)) return 4;
    if (/온부스/.test(s)) return 5;
    if (/학회강의/.test(s)) return 6;
    return 50;
}
function lecMinTypeRank(l) { const ts = l.types || []; return ts.length ? Math.min(...ts.map(lecTypeRank)) : 99; }
function lecFirstTypeSorted(l) { return (l.types || []).slice().sort((a, b) => lecTypeRank(a) - lecTypeRank(b) || a.localeCompare(b, 'ko'))[0] || ''; }
// 셀렉트 옵션을 현재 데이터 기준으로 다시 채우되 선택값 유지
function fillSelectKeep(sel, allLabel, items, emptyLabel, hasEmpty) {
    if (!sel) return '';
    const cur = sel.value;
    const opts = [`<option value="">${allLabel}</option>`]
        .concat(items.map(([v, label]) => `<option value="${escapeHtml(v)}">${escapeHtml(label)}</option>`));
    if (hasEmpty) opts.push(`<option value="__none__">${emptyLabel}</option>`);
    const html = opts.join('');
    if (sel.dataset.optsHtml !== html) { sel.innerHTML = html; sel.dataset.optsHtml = html; }
    const valid = cur === '' || (cur === '__none__' && hasEmpty) || items.some(([v]) => v === cur);
    sel.value = valid ? cur : '';
    return sel.value;
}
function gradeOptionsFor(list) {
    const cnt = {}; let none = 0;
    list.forEach(l => { const g = aiGradeOf(l); if (g) cnt[g] = (cnt[g] || 0) + 1; else none++; });
    const items = Object.keys(cnt).sort((a, b) => aiGradeRank(a) - aiGradeRank(b) || a.localeCompare(b, 'ko'))
        .map(g => [g, `${gradeShort(g)} (${cnt[g]})`]);
    return { items, none };
}
function typeOptionsFor(list) {
    const cnt = {}; let none = 0;
    list.forEach(l => { const ts = l.types || []; if (!ts.length) none++; ts.forEach(t => { cnt[t] = (cnt[t] || 0) + 1; }); });
    const items = Object.keys(cnt).sort((a, b) => lecTypeRank(a) - lecTypeRank(b) || a.localeCompare(b, 'ko'))
        .map(t => [t, `${t} (${cnt[t]})`]);
    return { items, none };
}
// 등급·종류 필터 적용 (빈 값=전체, '__none__'=미지정)
function applyGradeTypeFilter(list, grade, type, useGrade) {
    if (grade && useGrade) list = list.filter(l => grade === '__none__' ? !aiGradeOf(l) : aiGradeOf(l) === grade);
    if (type) list = list.filter(l => type === '__none__' ? !(l.types || []).length : (l.types || []).includes(type));
    return list;
}
// 정렬 비교 함수 — 'grade' 높은 등급 우선, 'type' 배정 종류순 (동순위는 기존 순서 유지)
function gradeTypeComparator(mode, useGrade) {
    const gr = l => useGrade ? aiGradeRank(aiGradeOf(l)) : 99;
    const ty = l => lecMinTypeRank(l);
    const tyName = l => lecFirstTypeSorted(l);
    if (mode === 'grade') return (a, b) => gr(a) - gr(b) || ty(a) - ty(b) || tyName(a).localeCompare(tyName(b), 'ko');
    if (mode === 'type') return (a, b) => ty(a) - ty(b) || tyName(a).localeCompare(tyName(b), 'ko') || gr(a) - gr(b);
    return null;
}

function aiMainRoomSet() {
    const rooms = orderedRooms();
    const marked = new Set(rooms.filter(r => /메인|main|plenary|대강당/i.test(`${r.name || ''} ${r.topic || ''} ${r.topicEn || ''} ${r.memo || ''}`)).map(r => r.id));
    if (marked.size) return marked;
    const byDate = {};
    rooms.forEach(r => {
        if (r.sessionless || /오픈렉처|온부스/i.test(r.name || '')) return;
        const d = r.date || '';
        if (!byDate[d] || (r.order ?? 999) < (byDate[d].order ?? 999)) byDate[d] = r;
    });
    return new Set(Object.values(byDate).map(r => r.id));
}
function aiIsKeynote(lec) {
    const t = [lec.titleKo, lec.titleEn, ...(lec.tags || []), ...(lec.types || [])].filter(Boolean).join(' ').toLowerCase();
    if (/keynote|키노트|기조|초청|invited|특강|대표\s*강의/.test(t)) return true;
    return (Number(lec.duration) || 0) >= 40;
}
function aiSamePartnerNearby(partnerId, targetDate, candStart, candEnd) {
    let n = 0;
    orderedRooms().forEach(room => {
        if ((room.date || '') !== (targetDate || '')) return;
        computeRoom(room).forEach(s => {
            (s.lectures || []).forEach(l => {
                if (l.isBreak || l.partnerId !== partnerId) return;
                if (candStart < l._end + 60 && l._start < candEnd + 60) n++;
            });
        });
    });
    return n;
}
// 후보 강의(세션 끝에 새로 붙는 시각)가 다른 룸·세션의 강의·사회자와 연자 겹침인지
function findCandidateConflicts(targetRoomId, targetDate, candStart, candEnd, candSpeakers, targetSessionId) {
    const candKeys = speakerKeysOf(candSpeakers);
    if (!candKeys.length) return [];
    const out = [];
    collectOccupancy().forEach(o => {
        if ((o.date || '') !== (targetDate || '')) return;
        if (o.roomId === targetRoomId && o.sessionId === targetSessionId) return;   // 배치 대상 세션 자체는 제외
        const shared = o.keys.filter(k => candKeys.includes(k));
        if (!shared.length) return;
        const buffer = (o.roomId === targetRoomId) ? 0 : SPEAKER_TRAVEL_MIN;
        if (candStart < o.end + buffer && o.start < candEnd + buffer) {
            out.push(Object.assign({}, o, {
                buffer,
                via: shared.map(k => { const m = (window.Masters && Masters.speaker(k)); return (m && (m.nameKo || m.nameEn)) || k; }).join(', ')
            }));
        }
    });
    return out;
}

/* ---------- 저장된 배치 기준 해석 ---------- */
function aiAnalyzeRules(rules) {
    const info = {
        total: rules.length,
        megaSponsor: false, peak: [630, 960], peakExplicit: false,
        gradeTier: false, sponsorSpread: false,
        firstSession: false, discuss: false, discussMin: 15,
        speakerConflict: false
    };
    rules.forEach(r => {
        const t = [r.title, r.detail, r.target].filter(Boolean).join(' ');
        const cat = r.category || 'other';
        if (cat === 'sponsor') {
            if (/메가\s*부스|mega/i.test(t) || (/주요\s*시간|피크|메인\s*룸/.test(t) && /후원|부스/.test(t))) {
                info.megaSponsor = true;
                const m = t.match(/(\d{1,2}:\d{2})\s*[~\-–]\s*(\d{1,2}:\d{2})/);
                if (m) { info.peak = [parseTime(m[1]), parseTime(m[2])]; info.peakExplicit = true; }
            }
            if (/등급|부스/.test(t)) info.gradeTier = true;
            if (/동일\s*후원사|같은\s*후원사|후원사.*분산|분산/.test(t)) info.sponsorSpread = true;
        }
        if (cat === 'time' && /첫\s*세션|오전|키노트|핵심\s*강의|대표\s*강의/.test(t)) info.firstSession = true;
        if ((cat === 'room' || cat === 'time' || cat === 'other') && /토론|패널\s*세션|discussion/i.test(t)) {
            info.discuss = true;
            const m = t.match(/(\d{1,3})\s*분/);
            if (m) info.discussMin = parseInt(m[1], 10);
        }
        if (cat === 'speaker' && /동일\s*연자|중복|겹치|겹침/.test(t)) info.speakerConflict = true;
    });
    return info;
}
function buildAiEnv() {
    if (!CONF || !placingTarget) return null;
    const targetRoom = getRoom(placingTarget.roomId);
    if (!targetRoom) return null;
    const computed = computeRoom(targetRoom);
    const tSess = computed.find(x => x.id === placingTarget.sessionId);
    if (!tSess) return null;
    const rawSess = (targetRoom.sessions && targetRoom.sessions[placingTarget.sessionId]) || {};
    const rules = aiAnalyzeRules(activePlacementRules());
    const ctx = buildAiSessionContext(targetRoom, tSess);
    const idx = computed.findIndex(x => x.id === placingTarget.sessionId);
    const sessText = `${rawSess.name || ''} ${rawSess.nameEn || ''} ${rawSess.conceptMemo || ''} ${targetRoom.topic || ''} ${targetRoom.topicEn || ''} ${targetRoom.memo || ''}`.toLowerCase();
    return {
        rules, ctx,
        targetRoom, targetSession: tSess, targetSessionId: placingTarget.sessionId,
        targetDate: targetRoom.date || '',
        sessStart: tSess._end,
        isMainRoom: aiMainRoomSet().has(targetRoom.id),
        isFirstSession: idx === 0,
        isDiscussion: /토론|패널|panel|discussion|debate|symposium|라운드/.test(sessText)
    };
}

/* ---------- 후보 점수 ---------- */
function aiScoreCandidate(lec, env) {
    const { rules, ctx, targetRoom, targetDate, sessStart, targetSessionId } = env;
    const reasons = [];
    let score = 0;
    const dur = Number(lec.duration) || 0;
    const candStart = sessStart;
    const candEnd = sessStart + dur;

    // 1) 연자 동시간대 겹침 (다른 룸 포함 · 이동 10분 버퍼)
    const conflict = findCandidateConflicts(targetRoom.id, targetDate, candStart, candEnd, lec.speakers || [], targetSessionId);
    const hasConflict = conflict.length > 0;
    let conflictLine = '';
    if (hasConflict) {
        const c = conflict[0];
        conflictLine = `연자 ${c.via || ''} — ${c.roomName} ${formatTime(c.start)}~${formatTime(c.end)} 「${c.title}」${c.buffer ? ` (다른 룸 이동 ${c.buffer}분 필요)` : ''}${conflict.length > 1 ? ` 외 ${conflict.length - 1}건` : ''}`;
    }

    // 2) 세션 컨텍스트(주제/컨셉/키워드) 매칭
    const tm = aiTopicMatch(ctx, lec);
    if (tm.terms.length || tm.catOverlap.length) {
        score += 32 + Math.min(tm.terms.length, 4) * 8;
        if (tm.catOverlap.length) score += 12;
        const termTxt = [...tm.catOverlap, ...tm.terms].join(', ');
        reasons.push({ kind: 'topic', text: '주제 일치', title: termTxt ? `일치 키워드: ${termTxt}` : '' });
    }

    // 3) 후원사·부스 등급 + 피크 시간대 + 메인 룸
    const grade = aiGradeOf(lec);
    const topTier = aiIsTopTier(lec);
    const inPeak = candEnd > rules.peak[0] && candStart < rules.peak[1];
    if (rules.megaSponsor) {
        if (topTier && inPeak && env.isMainRoom) {
            score += 48;
            reasons.push({ kind: 'gold', text: `${grade || '메가부스'}·피크타임`, title: `주요 시간대(${formatTime(rules.peak[0])}~${formatTime(rules.peak[1])}) + 메인 룸 우선 배치 기준` });
        } else if (topTier && inPeak) {
            score += 30;
            reasons.push({ kind: 'gold', text: `${grade || '메가부스'}·피크타임`, title: '주요 시간대 우선 배치 기준' });
        } else if (topTier && env.isMainRoom) {
            score += 22;
            reasons.push({ kind: 'gold', text: `${grade || '메가부스'}·메인룸`, title: '메인 룸 우선 배치 기준' });
        } else if (topTier) {
            score += 12;
            reasons.push({ kind: 'gold', text: grade || '메가부스' });
        } else if (grade) {
            score += 2;
        }
    }
    if (rules.gradeTier && grade && !(rules.megaSponsor && topTier)) {
        const r = aiGradeRank(grade);
        if (r <= 1) score += 14;
        else if (r <= 3) score += 8;
        else if (r <= 5) score += 3;
    }

    // 4) 오전 첫 세션 핵심 강의
    if (rules.firstSession && env.isFirstSession) {
        if (aiIsKeynote(lec)) { score += 24; reasons.push({ kind: 'time', text: '오전 첫 세션', title: '첫 세션 핵심·키노트 강의 기준' }); }
        else if (topTier) score += 6;
    }

    // 5) 토론(패널) 세션 소요시간 기준 (예: 15분)
    if (rules.discuss && env.isDiscussion) {
        if (dur === rules.discussMin) { score += 30; reasons.push({ kind: 'rule', text: `${rules.discussMin}분 기준`, title: `토론 세션 ${rules.discussMin}분 기준` }); }
        else if (dur > 0) score -= 6;
    }

    // 6) 동일 후원사 분산 — 같은 세션/연속 시간대 같은 회사 중복 감점
    if (rules.sponsorSpread && lec.partnerId) {
        const dup = aiSamePartnerNearby(lec.partnerId, targetDate, candStart, candEnd);
        if (dup > 0) score -= Math.min(dup, 3) * 14;
    }

    // 7) 강의 유형(요일·분) 지정과 대상 룸/시간 일치
    const spec = lecTypeSpec(lec);
    if (spec.day && targetRoom.date) {
        const tok = dateWeekdayTok(targetRoom.date);
        if (tok && tok === spec.day) score += 6;
        else if (tok) { score -= 4; reasons.push({ kind: 'softwarn', text: `지정 요일 ${spec.day}`, title: `유형 ${spec.label} — 대상 룸은 ${tok}요일` }); }
    }
    if (spec.min != null && dur && dur === spec.min) score += 6;

    return { lec, score, reasons, conflict, hasConflict, conflictLine, isTop: false };
}
function scoreAndSortAiItems(list, env) {
    const items = list.map(l => aiScoreCandidate(l, env));
    items.sort((a, b) => (a.hasConflict ? 1 : 0) - (b.hasConflict ? 1 : 0) || b.score - a.score || (a.lec.titleKo || '').localeCompare(b.lec.titleKo || '', 'ko'));
    let topCount = 0;
    items.forEach(it => { if (!it.hasConflict && it.score > 0 && topCount < 5) { it.isTop = true; topCount++; } });
    if (topCount < 3) {
        for (const it of items) {
            if (topCount >= 3) break;
            if (it.hasConflict || it.isTop) continue;
            it.isTop = true; topCount++;
        }
    }
    return items;
}

function renderPlaceAiPanel(env, stats, excludeConf) {
    const panel = document.getElementById('placeAiPanel');
    if (!panel) return;
    panel.style.display = '';
    const sess = env.targetSession;
    const ruleNote = env.rules.total
        ? `📏 배치 기준 <b>${env.rules.total}</b>개 반영`
        : `📏 저장된 배치 기준 없음 <a href="placement-rules.html?id=${encodeURIComponent(CONF_ID || '')}" target="_blank">기준 만들기</a>`;
    const errNote = PLACE_RULES_ERR ? ' · ⚠️ 배치 기준을 불러오지 못해 기본 추천만 적용' : '';
    const curInput = document.getElementById('placeConceptMemo');
    const conceptVal = (curInput && curInput.value != null ? curInput.value : (sess.conceptMemo || ''));
    panel.innerHTML = `
        <div class="ai-panel-head">
            <span class="ai-title">✨ AI 추천</span>
            <span class="ai-summary">세션 「${escapeHtml(sess.name || '')}」 · 후보 <b>${stats.shown}</b>개${stats.excluded ? ` <span class="ai-excluded">(연자 겹침 ${stats.excluded}개 제외)</span>` : ''} · ${ruleNote}${errNote}</span>
        </div>
        <div class="ai-controls">
            <label class="check-inline ai-exclude"><input type="checkbox" id="placeExcludeConflict" ${excludeConf ? 'checked' : ''} onchange="renderPlaceList()"> ⚠️ 연자 겹침 제외${stats.conflicts ? ` (${stats.conflicts})` : ''}</label>
            <span class="ai-context-note" title="세션 이름·컨셉 메모·룸 주제·이미 배치된 강의 키워드를 추천에 반영합니다">주제 키워드 ${env.ctx.tokens.size}개 · 기존 배치 강의 ${env.ctx.placedN}개</span>
        </div>
        <div class="ai-concept-row">
            <span class="ai-concept-label">💡 컨셉 메모</span>
            <input type="text" id="placeConceptMemo" class="ai-concept-input" value="${escapeHtml(conceptVal)}" placeholder="세션 컨셉을 적으면 추천에 반영됩니다 (예: 재생의학·스킨부스터)" onchange="savePlaceConceptMemo(this.value)">
        </div>`;
}

function renderPlaceRowHtml(l, isPlaced, ai) {
    const cats = (l.categories || []).map(c => `<span class="chip cat">${escapeHtml(c)}</span>`).join('');
    const tags = (l.tags || []).map(t => `<span class="chip tag">${escapeHtml(t)}</span>`).join('');
    const types = (l.types || []).map(t => `<span class="chip type">${escapeHtml(t)}</span>`).join('');
    const spk = (l.speakers || []).map(s => escapeHtml(s.nameKo || s.nameEn)).join(', ') || '미정';
    let aiBadges = '', conflictHtml = '';
    const gradeBadge = gradeBadgeHtml(l);   // 부스 등급 배지 — AI 추천 ON/OFF 무관 항상 표시
    const gradeNow = aiGradeOf(l);
    if (ai) {
        const parts = [];
        if (ai.isTop) parts.push(`<span class="ai-badge top" title="AI 추천 상위 후보 (점수 ${Number(ai.score) || 0})">✨ 추천</span>`);
        if (gradeBadge) parts.push(gradeBadge);
        ai.reasons.forEach(r => {
            if (r.kind === 'gold' && r.text === gradeNow) return;   // 등급 배지와 중복 방지
            const ttl = r.title ? ` title="${escapeHtml(r.title)}"` : '';
            parts.push(`<span class="ai-badge ${escapeHtml(r.kind)}"${ttl}>${escapeHtml(r.text)}</span>`);
        });
        if (ai.hasConflict) {
            const line = ai.conflict.map(c => `• ${c.via ? c.via + ' · ' : ''}${c.roomName} ${formatTime(c.start)}~${formatTime(c.end)} 「${c.title}」${c.buffer ? ` (+이동 ${c.buffer}분)` : ''}`).join('\n');
            parts.push(`<span class="ai-badge warn" title="${escapeHtml(line)}">⚠️ 연자 시간 겹침${ai.conflict.length > 1 ? ' ' + ai.conflict.length : ''}</span>`);
            conflictHtml = `<div class="p-conflict">⛔ ${escapeHtml(ai.conflictLine)}</div>`;
        }
        if (parts.length) aiBadges = `<div class="ai-badges">${parts.join('')}</div>`;
    } else if (gradeBadge) aiBadges = `<div class="ai-badges">${gradeBadge}</div>`;
    return `
        <div class="place-row ${isPlaced ? 'is-placed' : ''}${ai ? ' ai-row' : ''}${ai && ai.hasConflict ? ' has-conflict' : ''}${ai && ai.isTop ? ' is-top' : ''}">
            <div class="p-main">
                ${aiBadges}
                <div class="p-title">${escapeHtml(l.titleKo || '(제목 없음)')} <span style="color:var(--text-dim);font-weight:400">· ${l.duration || 0}분</span></div>
                <div class="chips" style="margin:4px 0">${types}${cats}${tags}</div>
                <div class="p-meta">연자: ${spk}${l.partnerKo ? ' · ' + escapeHtml(l.partnerKo) : ''}${isPlaced ? ' · <b>이미 배치됨</b>' : ''}</div>
                ${conflictHtml}
            </div>
            <button class="btn btn-primary btn-sm" onclick="placeLecture('${l.id}')">배치</button>
        </div>`;
}

window.openPlaceModal = function (roomId, sessionId) {
    if (!AdminAuth.requireEdit()) return;
    placingTarget = { roomId, sessionId };
    PLACE_AI_ON = false;
    const room = getRoom(roomId);
    const sName = (room && room.sessions && room.sessions[sessionId]) ? room.sessions[sessionId].name : '';
    document.getElementById('placeModalTitle').textContent = `강의 배치 — ${room ? room.name : ''} › ${sName}`;
    document.getElementById('placeSearch').value = '';
    document.getElementById('placeCatFilter').value = '';
    ['placeGradeFilter', 'placeTypeFilter', 'placeSort'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
    document.getElementById('placeHidePlaced').checked = true;
    document.getElementById('placeManageLink').href = 'lectures.html?id=' + CONF_ID;
    renderPlaceList();
    document.getElementById('placeModal').classList.add('open');
};
window.closePlaceModal = function () { document.getElementById('placeModal').classList.remove('open'); };

window.togglePlaceAi = function () {
    PLACE_AI_ON = !PLACE_AI_ON;
    renderPlaceList();
};

window.savePlaceConceptMemo = function (val) {
    if (!AdminAuth.requireEdit()) return;
    if (!placingTarget || !CONF) return;
    const { roomId, sessionId } = placingTarget;
    const v = String(val || '').trim();
    const cur = (((CONF.rooms || {})[roomId] || {}).sessions || {})[sessionId];
    if (!cur) return;
    if (v === (cur.conceptMemo || '')) return;
    confRef().child(`rooms/${roomId}/sessions/${sessionId}/conceptMemo`).set(v || null)
        .then(() => { Toast.info(v ? '💡 세션 컨셉 메모를 저장했습니다.' : '💡 세션 컨셉 메모를 지웠습니다.'); })
        .catch(e => Toast.error('컨셉 메모 저장 실패: ' + e.message));
};

function renderPlaceList() {
    const q = document.getElementById('placeSearch').value.trim().toLowerCase();
    const cat = document.getElementById('placeCatFilter').value;
    const hidePlaced = document.getElementById('placeHidePlaced').checked;
    const placed = placedLectureIdSet();
    const box = document.getElementById('placeList');
    const aiBtn = document.getElementById('placeAiToggle');
    const aiPanel = document.getElementById('placeAiPanel');

    if (aiBtn) {
        aiBtn.classList.toggle('on', PLACE_AI_ON);
        aiBtn.setAttribute('aria-pressed', PLACE_AI_ON ? 'true' : 'false');
        aiBtn.textContent = PLACE_AI_ON ? '✨ AI 추천 ON' : '✨ AI 추천';
    }
    const hideAiPanel = () => { if (aiPanel) { aiPanel.style.display = 'none'; aiPanel.innerHTML = ''; } };

    let list = POOL.slice().sort((a, b) => (a.titleKo || '').localeCompare(b.titleKo || '', 'ko'));
    // 부스 등급·강의배정 종류 옵션은 행사 강의풀 전체 기준(등급 순서·종류 순서)
    const gOpt = gradeOptionsFor(list), tOpt = typeOptionsFor(list);
    const gradeSel = fillSelectKeep(document.getElementById('placeGradeFilter'), '전체 등급', gOpt.items, '등급 미지정', gOpt.none > 0);
    const typeSel = fillSelectKeep(document.getElementById('placeTypeFilter'), '전체 배정 종류', tOpt.items, '종류 미지정', tOpt.none > 0);
    const sortEl = document.getElementById('placeSort');
    const sortMode = sortEl ? sortEl.value : '';
    if (cat) list = list.filter(l => (l.categories || []).includes(cat));
    list = applyGradeTypeFilter(list, gradeSel, typeSel, true);
    if (hidePlaced) list = list.filter(l => !placed.has(l.id));
    if (q) list = list.filter(l => {
        const hay = [l.titleKo, l.titleEn, ...(l.tags || []), ...(l.categories || []), ...(l.types || []),
        ...((l.speakers || []).map(s => s.nameKo + ' ' + s.nameEn)), l.partnerKo, l.productKo].join(' ').toLowerCase();
        return hay.includes(q);
    });
    const sortCmp = gradeTypeComparator(sortMode, true);
    if (sortCmp) list.sort(sortCmp);   // 안정 정렬 — 같은 등급/종류 안에서는 제목순 유지

    if (!POOL.length) {
        hideAiPanel();
        box.innerHTML = `<div class="empty-state" style="padding:30px">이 행사에 등록된 강의가 없습니다.<br><a href="lectures.html" target="_blank">강의 관리</a>에서 먼저 강의를 등록하세요.</div>`;
        return;
    }

    // ✨ AI 추천 ON — 점수·이유 배지 계산 후 추천 순 정렬
    let aiEnv = null, aiItems = null;
    if (PLACE_AI_ON) {
        aiEnv = buildAiEnv();
        if (aiEnv) {
            const ex = document.getElementById('placeExcludeConflict');
            const excludeConf = !!(ex && ex.checked);
            const allItems = scoreAndSortAiItems(list, aiEnv);
            // 등급/종류 정렬을 고르면 AI 점수순을 그 안의 2차 순서로 유지
            if (sortCmp) allItems.sort((a, b) => (a.hasConflict ? 1 : 0) - (b.hasConflict ? 1 : 0) || sortCmp(a.lec, b.lec));
            const conflictCount = allItems.filter(it => it.hasConflict).length;
            aiItems = excludeConf ? allItems.filter(it => !it.hasConflict) : allItems;
            renderPlaceAiPanel(aiEnv, {
                shown: aiItems.length,
                conflicts: conflictCount,
                excluded: excludeConf ? conflictCount : 0
            }, excludeConf);
        } else hideAiPanel();
    } else hideAiPanel();

    if (!list.length) { box.innerHTML = `<div class="empty-state" style="padding:30px">조건에 맞는 강의가 없습니다.</div>`; return; }
    if (aiItems && !aiItems.length) { box.innerHTML = `<div class="empty-state" style="padding:30px">연자 겹침을 제외하면 조건에 맞는 강의가 없습니다.<br>위의 <b>⚠️ 연자 겹침 제외</b>를 풀면 겹침 강의도 볼 수 있습니다.</div>`; return; }

    box.innerHTML = (aiEnv && aiItems)
        ? aiItems.map(it => renderPlaceRowHtml(it.lec, placed.has(it.lec.id), it)).join('')
        : list.map(l => renderPlaceRowHtml(l, placed.has(l.id), null)).join('');
}

// 풀 강의(pool)를 특정 세션에 배치하는 공통 로직 — 배치 모달/빠른 패널 드래그 공용
async function doPlace(roomId, sessionId, pool) {
    if (!AdminAuth.requireEdit()) return false;
    if (!pool) { Toast.error('강의를 찾을 수 없습니다.'); return false; }
    if (!(CONF && CONF.rooms && CONF.rooms[roomId] && CONF.rooms[roomId].sessions && CONF.rooms[roomId].sessions[sessionId])) {
        Toast.error('세션을 찾을 수 없습니다.'); return false;
    }
    if (!(await confirmSpecChange(pool, getRoom(roomId)))) return false;   // 지정 요일·시간과 다르면 경고

    // 중복이어도 배치는 허용 — 중복은 시간표에서 빨간 '중복' 배지로 표시됨
    const data = {
        lectureId: pool.id,
        titleKo: pool.titleKo || '', titleEn: pool.titleEn || '',
        memo: pool.memo || '',
        duration: Number(pool.duration) || 0,
        categories: pool.categories || [], tags: pool.tags || [], types: pool.types || [],
        speakers: (pool.speakers || []).map(s => ({ ...s })),
        partnerId: pool.partnerId || '', partnerKo: pool.partnerKo || '', partnerEn: pool.partnerEn || '',
        productKo: pool.productKo || '', productEn: pool.productEn || '',
        productCategory: pool.productCategory || '', productDesc: pool.productDesc || '',
        order: toOrderedArray(CONF.rooms[roomId].sessions[sessionId].lectures).length,
        updatedAt: firebase.database.ServerValue.TIMESTAMP   // 변경 표시(엑셀 빨간색)용
    };
    // 위치(룸·날짜·시간) 요약은 쓰기 전에 계산 — 쓰기 후엔 로컬 캐시가 이미 새 강의를 포함해 시작시각이 틀어짐
    const placeLoc = lecLocLabel(roomId, sessionId, data.duration);
    armGapCheck(roomId);
    try {
        await confRef().child(`rooms/${roomId}/sessions/${sessionId}/lectures/${uuid()}`).set(data);
        (pool.speakers || []).forEach(s => { if (s && s.id) ensureConfSpeaker(s.id, '연자'); });
        logActivity('place', 'lecture', `${placeLoc ? placeLoc + ' — ' : ''}강의 "${data.titleKo}" 배치`, { confId: CONF_ID, confTitle: ctitle(), entityId: pool.id });
        Toast.success(`"${data.titleKo}" 배치됨`);
        return true;
    } catch (e) { Toast.error('배치 실패: ' + e.message); return false; }
}

window.placeLecture = async function (poolId) {
    const { roomId, sessionId } = placingTarget;
    const pool = POOL.find(l => l.id === poolId);
    if (await doPlace(roomId, sessionId, pool)) renderPlaceList();
};

// 빠른 패널에서 드래그 → 세션에 배치
window.placeFromQuick = async function (roomId, sessionId, poolId) {
    const pool = POOL.find(l => l.id === poolId);
    await doPlace(roomId, sessionId, pool);
};

/* ============================================================
   ⚡ 빠른 강의 패널 — 풀 전체를 띄워 검색 + 드래그로 세션에 배치
   ============================================================ */
let QUICK_CONF = CONF_ID;   // 패널에서 보는 행사(기본=현재)
let QUICK_POOL = [];        // 다른 행사 선택 시 그 행사의 풀(보기 전용)
let QUICK_DRAG = null;      // { poolId } 드래그 중

function quickPanelOpen() { const p = document.getElementById('quickPanel'); return p && p.style.display !== 'none'; }
function renderQuickIfOpen() { if (quickPanelOpen() && QUICK_CONF === CONF_ID) renderQuickList(); }

window.toggleQuickPanel = function () {
    const p = document.getElementById('quickPanel');
    if (!p) return;
    if (quickPanelOpen()) { p.style.display = 'none'; return; }
    const sel = document.getElementById('qpConf');
    if (sel && !sel.dataset.init) {
        sel.innerHTML = CONFS.map(c => `<option value="${c.id}" ${c.id === CONF_ID ? 'selected' : ''}>${escapeHtml(c.title || '(제목 없음)')}</option>`).join('');
        sel.dataset.init = '1'; QUICK_CONF = CONF_ID;
    }
    p.style.display = '';
    renderQuickList();
};

window.onQpConf = function (id) {
    QUICK_CONF = id;
    if (id === CONF_ID) { QUICK_POOL = []; renderQuickList(); return; }
    database.ref('/adminConferences/' + id + '/lecturePool').once('value')
        .then(s => { QUICK_POOL = toOrderedArray(s.val()); renderQuickList(); })
        .catch(() => { QUICK_POOL = []; renderQuickList(); });
};

window.qpScroll = function (dir) {
    const box = document.getElementById('qpList');
    if (!box) return;
    const row = box.querySelector('.qp-row');
    const h = row ? row.offsetHeight : 54;
    box.scrollBy({ top: dir * h * 5, behavior: 'smooth' });
};

function renderQuickList() {
    const box = document.getElementById('qpList');
    if (!box) return;
    const isCur = QUICK_CONF === CONF_ID;
    const q = (document.getElementById('qpSearch').value || '').trim().toLowerCase();
    const src = isCur ? (POOL || []) : (QUICK_POOL || []);
    let list = src.slice().sort((a, b) => (a.titleKo || '').localeCompare(b.titleKo || '', 'ko'));
    const placed = isCur ? placedLectureIdSet() : new Set();
    // 부스 등급(현재 행사만 — 등급은 행사별 참여사 데이터) · 강의배정 종류 분류/정렬
    const gOpt = isCur ? gradeOptionsFor(list) : { items: [], none: 0 };
    const tOpt = typeOptionsFor(list);
    const gEl = document.getElementById('qpGrade');
    if (gEl) gEl.style.display = isCur ? '' : 'none';
    const qpGradeSel = fillSelectKeep(gEl, '전체 등급', gOpt.items, '등급 미지정', gOpt.none > 0);
    const qpTypeSel = fillSelectKeep(document.getElementById('qpType'), '전체 종류', tOpt.items, '종류 미지정', tOpt.none > 0);
    const qpSortEl = document.getElementById('qpSort');
    list = applyGradeTypeFilter(list, qpGradeSel, qpTypeSel, isCur);
    if (q) list = list.filter(l => {
        const hay = [l.titleKo, l.titleEn, ...(l.tags || []), ...(l.categories || []), ...(l.types || []),
        ...((l.speakers || []).map(s => s.nameKo + ' ' + s.nameEn)), l.partnerKo, l.productKo].join(' ').toLowerCase();
        return hay.includes(q);
    });
    const qpCmp = gradeTypeComparator(qpSortEl ? qpSortEl.value : '', isCur);
    if (qpCmp) list.sort(qpCmp);
    const foot = document.getElementById('qpFoot');
    if (foot) foot.innerHTML = isCur
        ? `강의 <b>${list.length}</b>개 · <span class="dim">행을 세션으로 드래그해 배치</span>`
        : `강의 <b>${list.length}</b>개 · <span class="dim">보기 전용 — 현재 행사로 바꾸면 드래그 배치</span>`;
    if (!list.length) { box.innerHTML = `<div class="qp-empty">강의가 없습니다.</div>`; return; }
    box.innerHTML = list.map(l => {
        const spk = (l.speakers || []).map(s => escapeHtml(s.nameKo || s.nameEn)).join(', ') || '미정';
        const isPlaced = placed.has(l.id);
        return `<div class="qp-row${isPlaced ? ' placed' : ''}" ${isCur ? `draggable="true" data-pool="${escapeHtml(l.id)}"` : ''} title="${escapeHtml(l.titleKo || '')}">
            <div class="qp-row-main">
                <div class="qp-title">${escapeHtml(l.titleKo || '(제목 없음)')} <span class="qp-dur">${l.duration || 0}분</span>${isPlaced ? ' <span class="qp-badge">배치됨</span>' : ''}</div>
                ${(isCur && aiGradeOf(l)) || (l.types || []).length ? `<div class="qp-tags">${isCur ? gradeBadgeHtml(l) : ''}${(l.types || []).map(t => `<span class="chip type">${escapeHtml(t)}</span>`).join('')}</div>` : ''}
                <div class="qp-meta">${spk}${l.partnerKo ? ' · ' + escapeHtml(l.partnerKo) : ''}</div>
            </div>
            ${isCur ? '<span class="qp-grip" title="드래그해서 세션에 배치">⠿</span>' : ''}
        </div>`;
    }).join('');
    if (isCur) box.querySelectorAll('.qp-row[draggable]').forEach(row => {
        row.addEventListener('dragstart', e => {
            QUICK_DRAG = { poolId: row.getAttribute('data-pool') };
            row.classList.add('dragging');
            e.dataTransfer.effectAllowed = 'copy';
            try { e.dataTransfer.setData('text/plain', ''); } catch (x) { }
        });
        row.addEventListener('dragend', () => {
            QUICK_DRAG = null; row.classList.remove('dragging');
            document.querySelectorAll('.session-block.qp-drop-hi').forEach(x => x.classList.remove('qp-drop-hi'));
        });
    });
}

// 세션 블록을 빠른 패널 드롭 대상으로 — renderSessions 이후 호출
function enableQuickDrop() {
    document.querySelectorAll('#sessions .session-block[data-session]').forEach(block => {
        block.addEventListener('dragover', e => { if (!QUICK_DRAG) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; block.classList.add('qp-drop-hi'); });
        block.addEventListener('dragleave', e => { if (e.target === block) block.classList.remove('qp-drop-hi'); });
        block.addEventListener('drop', e => {
            if (!QUICK_DRAG) return;
            e.preventDefault(); e.stopPropagation();
            block.classList.remove('qp-drop-hi');
            const sid = block.getAttribute('data-session');
            const pid = QUICK_DRAG.poolId;
            QUICK_DRAG = null;
            if (sid && pid) placeFromQuick(CURRENT_ROOM, sid, pid);
        });
    });
}

// 고아(목록에서 삭제된) 배치 강의를 강의관리(풀)에 다시 등록 — 같은 lectureId 유지로 재연결.
// 시간표 배치는 전혀 바꾸지 않는다(lecturePool 에만 기록).
window.restorePoolFromPlacement = function (roomId, sessionId, lecId) {
    if (!AdminAuth.requireEdit()) return;
    const room = CONF && CONF.rooms && CONF.rooms[roomId];
    const sess = room && room.sessions && room.sessions[sessionId];
    const lec = sess && sess.lectures && sess.lectures[lecId];
    if (!lec || !lec.lectureId) { Toast.error('강의 정보를 찾을 수 없습니다.'); return; }
    const lectureId = lec.lectureId;
    if (POOL.find(p => p.id === lectureId)) { Toast.info('이미 강의관리 목록에 있는 강의입니다.'); return; }
    const n = normalizeLecture(lec);
    const data = {
        titleKo: n.titleKo || lec.titleKo || '', titleEn: n.titleEn || lec.titleEn || '',
        duration: Number(lec.duration) || 0,
        categories: lec.categories || n.categories || [], tags: lec.tags || n.tags || [], types: lec.types || n.types || [],
        speakers: (n.speakers || []).map(s => ({
            id: s.id || '', nameKo: s.nameKo || '', nameEn: s.nameEn || '',
            affiliationKo: s.affiliationKo || '', affiliationEn: s.affiliationEn || ''
        })),
        partnerId: n.partnerId || '', partnerKo: n.partnerKo || '', partnerEn: n.partnerEn || '',
        productKo: n.productKo || '', productEn: n.productEn || '',
        productCategory: n.productCategory || '', productDesc: n.productDesc || '',
        memo: lec.memo || '',
        order: POOL.length,
        restoredFromPlacement: true,
        createdAt: firebase.database.ServerValue.TIMESTAMP,
        updatedAt: firebase.database.ServerValue.TIMESTAMP
    };
    confRef().child('lecturePool/' + lectureId).set(data)
        .then(() => {
            (data.speakers || []).forEach(s => { if (s && s.id) ensureConfSpeaker(s.id, '연자'); });
            logActivity('create', 'lecture', `강의 "${data.titleKo}" 강의관리 목록 복원(시간표 배치본)`, { confId: CONF_ID, confTitle: ctitle(), entityId: lectureId });
            Toast.success('강의관리 목록에 복원되었습니다. 이제 강의관리에서 연자·내용을 수정할 수 있어요.');
        })
        .catch(e => Toast.error('복원 실패: ' + e.message));
};

/* ---------- 연자 중복(동선) 체크 ---------- */
function speakerKeysOf(speakers) {
    return (speakers || []).map(s => (typeof s === 'string' ? s : (s.id || s.nameKo || '')).trim()).filter(Boolean);
}
// 현재 배치된 모든 강의를 절대 시각으로 수집
function collectPlaced() {
    const out = [];
    orderedRooms().forEach(room => {
        computeRoom(room).forEach(session => {
            session.lectures.forEach(lec => {
                out.push({
                    roomId: room.id, roomName: room.name, date: room.date || '',
                    lecId: lec.id, titleKo: normalizeLecture(lec).titleKo,
                    start: lec._start, end: lec._end, speakerKeys: speakerKeysOf(lec.speakers)
                });
            });
        });
    });
    return out;
}

// 세션의 모든 강의 연자 key (패널 참여자 = 이 세션 강의 연자 전원)
function panelKeysOfSession(session) {
    const keys = new Set();
    (session.lectures || []).forEach(l => {
        if (l.isBreak || l.isPanel) return;
        speakerKeysOf(l.speakers).forEach(k => keys.add(k));
    });
    return [...keys];
}

// 강의 + 사회자 + 패널 점유를 함께 수집 (사회자는 세션 전체, 패널은 그 항목 시간 동안 세션 연자 전원)
function collectOccupancy() {
    const out = [];
    orderedRooms().forEach(room => {
        computeRoom(room).forEach(session => {
            session.lectures.forEach(lec => {
                if (lec.isBreak) return;                       // 브레이크는 점유 없음
                const keys = lec.isPanel ? panelKeysOfSession(session) : speakerKeysOf(lec.speakers);
                out.push({
                    kind: lec.isPanel ? 'panel' : 'lecture', roomId: room.id, sessionId: session.id, date: room.date || '',
                    refId: lec.id, lecId: lec.id, roomName: room.name || '(룸)', sessionName: session.name || '',
                    title: lec.isPanel ? 'Q&A & Panel' : (normalizeLecture(lec).titleKo || normalizeLecture(lec).titleEn || '(제목 없음)'),
                    start: lec._start, end: lec._end, keys
                });
            });
            sessionModArr(session).forEach((mod, i) => {
                const modKey = mod && (mod.id || mod.nameKo);
                if (!modKey) return;
                out.push({
                    kind: 'moderator', roomId: room.id, sessionId: session.id, date: room.date || '',
                    refId: 'mod:' + session.id + ':' + i, lecId: '', roomName: room.name || '(룸)', sessionName: session.name || '',
                    title: '사회자 ' + (mod.nameKo || mod.nameEn || ''),
                    start: session._start, end: session._end,
                    keys: [String(modKey).trim()].filter(Boolean)
                });
            });
        });
    });
    return out;
}

// 충돌하는 항목 id 집합 (강의 id + 'mod:세션id'). 렌더마다 재계산 → 자동 갱신
// 사회자는 세션 전체 동안 묶임. 단, 같은 세션 내부(사회자↔그 세션 연자)는 제외.
function computeConflictIds() {
    const occ = collectOccupancy();
    const ids = new Set();
    CONFLICT_MAP = {};
    const viaOf = (a, b) => a.keys.filter(k => b.keys.includes(k))
        .map(k => { const m = Masters.speaker(k); return (m && (m.nameKo || m.nameEn)) || k; }).join(', ');
    const link = (a, b) => { (CONFLICT_MAP[a.refId] = CONFLICT_MAP[a.refId] || []).push(Object.assign({}, b, { via: viaOf(a, b) })); };
    for (let i = 0; i < occ.length; i++) {
        for (let j = i + 1; j < occ.length; j++) {
            const a = occ[i], b = occ[j];
            if ((a.date || '') !== (b.date || '')) continue;                 // 다른 날짜면 충돌 아님
            if (a.roomId === b.roomId && a.sessionId === b.sessionId) continue; // 같은 세션 내부는 제외
            if (!a.keys.some(k => b.keys.includes(k))) continue;             // 같은 사람 아님
            const buffer = (a.roomId === b.roomId) ? 0 : SPEAKER_TRAVEL_MIN;  // 같은 룸은 이동 불필요
            if (a.start < b.end + buffer && b.start < a.end + buffer) {
                ids.add(a.refId); ids.add(b.refId);
                link(a, b); link(b, a);
            }
        }
    }
    return ids;
}

// 중복 배지 (호버=겹친 강의 정보, 클릭=이동/선택)
function conflictBadge(refId) {
    const list = CONFLICT_MAP[refId] || [];
    if (!list.length) return '<span class="dup-badge" title="연자 시간 겹침">중복</span>';
    const lines = list.map(c => `• ${c.via ? c.via + ' · ' : ''}${c.roomName} ${formatTime(c.start)}-${formatTime(c.end)} "${c.title}"`).join('\n');
    const title = `연자 시간 겹침 ${list.length}건 — 클릭하면 이동\n${lines}`;
    return `<span class="dup-badge conflict-badge" title="${escapeHtml(title)}" onclick="gotoConflict('${refId}', event)">중복${list.length > 1 ? ' ' + list.length : ''}</span>`;
}
function navConflict(c) {
    if (c && c.roomId && c.lecId) ttGoto(c.roomId, c.lecId);
    else if (c && c.roomId) selectRoom(c.roomId);
}
window.gotoConflict = function (refId, ev) {
    if (ev) ev.stopPropagation();
    const list = CONFLICT_MAP[refId] || [];
    if (!list.length) return;
    if (list.length === 1) { navConflict(list[0]); return; }
    showConflictMenu(list, ev);   // 여러 개면 선택
};
function closeConflictMenu() { const m = document.getElementById('conflictMenu'); if (m) m.remove(); }
function showConflictMenu(list, ev) {
    closeConflictMenu();
    const menu = document.createElement('div');
    menu.className = 'conflict-menu'; menu.id = 'conflictMenu';
    menu.innerHTML = `<div class="cm-head">이동할 겹친 강의 선택 (${list.length})</div>` + list.map((c, i) =>
        `<button class="cm-item" data-i="${i}"><span class="cm-meta">${escapeHtml((c.via ? c.via + ' · ' : '') + c.roomName + ' ' + formatTime(c.start) + '-' + formatTime(c.end))}</span><span class="cm-title">${escapeHtml(c.title)}</span></button>`
    ).join('');
    document.body.appendChild(menu);
    const x = ev ? ev.clientX : 120, y = ev ? ev.clientY : 120;
    menu.style.left = Math.min(x, window.innerWidth - 280) + 'px';
    menu.style.top = Math.min(y + 8, window.innerHeight - menu.offsetHeight - 8) + 'px';
    menu.querySelectorAll('.cm-item').forEach(btn => btn.addEventListener('click', e => {
        e.stopPropagation(); navConflict(list[Number(btn.dataset.i)]); closeConflictMenu();
    }));
    setTimeout(() => document.addEventListener('click', closeConflictMenu, { once: true }), 0);
}

/* ---------- 중복배치(같은 강의가 여러 룸/세션에 배치) 위치 보기/이동/삭제 ---------- */
// 이 강의(풀 id)가 배치된 모든 위치 수집
function placementsOf(poolId) {
    const out = [];
    orderedRooms().forEach(room => {
        computeRoom(room).forEach(session => {
            (session.lectures || []).forEach(lec => {
                if (lec.lectureId === poolId) out.push({
                    roomId: room.id, roomName: room.name || '룸', date: room.date || '',
                    sessionId: session.id, sessName: session.name || '', lecId: lec.id, start: lec._start, end: lec._end
                });
            });
        });
    });
    out.sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.start || 0) - (b.start || 0));
    return out;
}
// lecId가 있는 룸에서 위치 라벨(룸·날짜·시간) 계산
function locByLec(roomId, lecId) {
    const room = getRoom(roomId); if (!room) return '';
    const sess = computeRoom(room).find(s => (s.lectures || []).some(l => l.id === lecId));
    const parts = [room.name || '룸'];
    if (room.date) parts.push(room.date);
    if (sess) { const lec = sess.lectures.find(l => l.id === lecId); if (lec) parts.push(formatTime(lec._start) + '-' + formatTime(lec._end)); }
    return parts.join(' · ');
}
// 중복배치 목록의 '위치로 가기' — 해당 룸으로 이동 + 어디로 갔는지 안내(강의 강조 표시는 유지)
window.gotoDupPlace = function (roomId, lecId) {
    const loc = locByLec(roomId, lecId);
    ttGoto(roomId, lecId);
    if (window.Toast) Toast.info('📍 ' + (loc || '해당 위치') + ' 로 이동했어요 — 깜빡이며 강조된 강의가 그 자리입니다. (강의는 옮겨지지 않습니다)');
};
function closeDupMenu() { const m = document.getElementById('dupMenu'); if (m) m.remove(); }
window.showDupPlaces = function (poolId, ev) {
    if (ev) ev.stopPropagation();
    closeDupMenu();
    const list = placementsOf(poolId);
    if (list.length < 2) return;
    const p = POOL.find(x => x.id === poolId) || {};
    const title = escapeHtml(p.titleKo || p.titleEn || '이 강의');
    const menu = document.createElement('div');
    menu.className = 'conflict-menu'; menu.id = 'dupMenu';
    menu.innerHTML = `<div class="cm-head">「${title}」가 ${list.length}곳에 배치됨 — 📍위치로 가서 확인하거나 🗑필요없는 곳을 삭제</div>` + list.map((c, i) =>
        `<div class="cm-item dup-row">
            <span class="cm-meta">${escapeHtml(c.roomName + (c.date ? ' · ' + c.date : '') + ' · ' + formatTime(c.start) + '-' + formatTime(c.end) + (c.sessName ? ' · ' + c.sessName : ''))}</span>
            <span class="dup-row-btns"><button class="txt-btn" data-go="${i}">📍 위치로</button><button class="txt-btn danger" data-del="${i}">🗑 삭제</button></span>
        </div>`).join('');
    document.body.appendChild(menu);
    const x = ev ? ev.clientX : 120, y = ev ? ev.clientY : 120;
    menu.style.left = Math.min(x, window.innerWidth - 320) + 'px';
    menu.style.top = Math.min(y + 8, window.innerHeight - menu.offsetHeight - 8) + 'px';
    menu.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); const c = list[Number(b.dataset.go)]; closeDupMenu(); gotoDupPlace(c.roomId, c.lecId); }));
    menu.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); const c = list[Number(b.dataset.del)]; closeDupMenu(); deleteLecture(c.roomId, c.sessionId, c.lecId); }));
    setTimeout(() => document.addEventListener('click', closeDupMenu, { once: true }), 0);
};

/* ---------- 중복배치 모아보기 (행사 전체 한 화면) ---------- */
function renderDupModalBody() {
    const body = document.getElementById('dupModalBody');
    if (!body) return;
    const dupIds = [...computeDupPlaceIds()];
    const head = document.getElementById('dupModalHead');
    if (head) head.textContent = `중복배치 모아보기 (${dupIds.length}건)`;
    if (!dupIds.length) { body.innerHTML = '<div class="card empty-state">중복 배치된 강의가 없습니다. 👍</div>'; return; }
    body.innerHTML = dupIds.map(poolId => {
        const p = POOL.find(x => x.id === poolId) || {};
        const title = escapeHtml(p.titleKo || p.titleEn || '(제목 없음)');
        const list = placementsOf(poolId);
        const rows = list.map(c => `
            <div class="dupm-row">
                <span class="dupm-loc">${escapeHtml(c.roomName + (c.date ? ' · ' + c.date : '') + ' · ' + formatTime(c.start) + '-' + formatTime(c.end) + (c.sessName ? ' · ' + c.sessName : ''))}</span>
                <span class="dupm-btns"><button class="txt-btn" onclick="closeDupModal();gotoDupPlace('${c.roomId}','${c.lecId}')">📍 위치로 가기</button><button class="txt-btn danger" onclick="deleteLecture('${c.roomId}','${c.sessionId}','${c.lecId}')">🗑 삭제</button></span>
            </div>`).join('');
        return `<div class="dupm-lec"><div class="dupm-title">🎤 ${title} <span class="dim">· ${list.length}곳</span></div>${rows}</div>`;
    }).join('');
}
window.openDupModal = function () {
    closeDupModal();
    const ov = document.createElement('div');
    ov.className = 'modal-overlay open'; ov.id = 'dupModal';
    ov.innerHTML = `
        <div class="modal" style="max-width:580px">
            <h3 id="dupModalHead">중복배치 모아보기</h3>
            <p class="dim" style="margin:0 0 10px;font-size:0.85rem">같은 강의가 2곳 이상 배치된 목록입니다. 필요 없는 위치에서 <b>삭제</b>하세요. (삭제하면 실시간 갱신)</p>
            <div id="dupModalBody" style="max-height:60vh;overflow:auto"></div>
            <div class="modal-actions"><button class="btn btn-primary" onclick="closeDupModal()">닫기</button></div>
        </div>`;
    ov.onclick = e => { if (e.target === ov) closeDupModal(); };
    document.body.appendChild(ov);
    renderDupModalBody();
};
window.closeDupModal = function () { const m = document.getElementById('dupModal'); if (m) m.remove(); };

// 후보 강의가 기존 배치와 연자·시간 충돌하는지 (같은 날짜만, 다른 룸은 이동 10분 버퍼)
function findSpeakerConflict(targetRoomId, targetDate, candStart, candEnd, candSpeakers, ignoreLecId) {
    const candKeys = speakerKeysOf(candSpeakers);
    if (!candKeys.length) return null;
    for (const p of collectPlaced()) {
        if (p.lecId === ignoreLecId) continue;
        if ((p.date || '') !== (targetDate || '')) continue;         // 다른 날짜면 충돌 아님
        const shared = p.speakerKeys.find(k => candKeys.includes(k));
        if (!shared) continue;
        const buffer = (p.roomId === targetRoomId) ? 0 : SPEAKER_TRAVEL_MIN; // 같은 룸은 이동 불필요
        if (candStart < p.end + buffer && p.start < candEnd + buffer) {
            return { key: shared, other: p, buffer, candStart, candEnd };
        }
    }
    return null;
}
function speakerLabel(key) {
    const sp = (Masters.speakers || []).find(s => s.id === key || s.nameKo === key);
    return sp ? sp.nameKo : key;
}
function conflictMessage(c) {
    const travel = c.buffer ? `(다른 룸 이동 ${c.buffer}분 필요) ` : '';
    return `⛔ 연자 중복: "${speakerLabel(c.key)}" 님이 같은 날 ${c.other.roomName} ${formatTime(c.other.start)}~${formatTime(c.other.end)} "${c.other.titleKo}" 와 겹칩니다 ${travel}— 배치할 수 없습니다.`;
}

/* ---------- 강의 시간 수정 ---------- */
window.openDurModal = function (roomId, sessionId, lecId) {
    if (!AdminAuth.requireEdit()) return;
    editingDuration = { roomId, sessionId, lecId };
    const lec = CONF.rooms[roomId].sessions[sessionId].lectures[lecId];
    document.getElementById('durLecTitle').textContent = normalizeLecture(lec).titleKo || '';
    document.getElementById('durInput').value = lec.duration ?? 0;
    document.getElementById('durModal').classList.add('open');
};
window.closeDurModal = function () { document.getElementById('durModal').classList.remove('open'); };
window.saveDuration = async function () {
    if (!AdminAuth.requireEdit()) return;
    const { roomId, sessionId, lecId } = editingDuration;
    const dur = Number(document.getElementById('durInput').value) || 0;
    const cur = CONF.rooms[roomId] && CONF.rooms[roomId].sessions[sessionId] && CONF.rooms[roomId].sessions[sessionId].lectures[lecId];
    if (cur && !(await confirmSpecChange(cur, getRoom(roomId), dur))) return;   // 지정 시간과 다르면 경고
    const lectureId = cur && cur.lectureId;   // 강의 풀과 연결된 강의면 목록·다른 배치도 함께 반영

    armGapCheck(roomId);
    const NOW = firebase.database.ServerValue.TIMESTAMP;
    const updates = {};
    updates[`rooms/${roomId}/sessions/${sessionId}/lectures/${lecId}/duration`] = dur;
    updates[`rooms/${roomId}/sessions/${sessionId}/lectures/${lecId}/updatedAt`] = NOW;
    if (lectureId) {
        // 강의 관리(풀) 반영
        updates[`lecturePool/${lectureId}/duration`] = dur;
        updates[`lecturePool/${lectureId}/updatedAt`] = NOW;
        // 같은 풀 강의를 배치한 모든 사본도 동일 시간으로 반영
        Object.entries(CONF.rooms || {}).forEach(([rid, room]) => {
            Object.entries(room.sessions || {}).forEach(([sid, sess]) => {
                Object.entries(sess.lectures || {}).forEach(([lid, l]) => {
                    if (l.lectureId === lectureId) {
                        updates[`rooms/${rid}/sessions/${sid}/lectures/${lid}/duration`] = dur;
                        updates[`rooms/${rid}/sessions/${sid}/lectures/${lid}/updatedAt`] = NOW;
                    }
                });
            });
        });
    }
    confRef().update(updates)
        .then(() => { Toast.success('시간이 수정되었습니다.' + (lectureId ? ' (강의 목록·다른 배치에도 반영)' : '')); closeDurModal(); })
        .catch(e => Toast.error('저장 실패: ' + e.message));
};

window.deleteLecture = async function (roomId, sessionId, lecId) {
    if (!AdminAuth.requireEdit()) return;
    const lec = CONF.rooms[roomId].sessions[sessionId].lectures[lecId];
    const ok = await confirmDialog(`"${lec ? normalizeLecture(lec).titleKo : ''}" 강의를 삭제할까요?`, { danger: true, okText: '삭제' });
    if (!ok) return;
    const delLoc = curLecLocLabel(roomId, sessionId, lecId);   // 삭제 전에 위치 계산
    armGapCheck(roomId);
    confRef().child(`rooms/${roomId}/sessions/${sessionId}/lectures/${lecId}`).remove()
        .then(() => {
            logActivity('delete', 'lecture', `${delLoc ? delLoc + ' — ' : ''}시간표 강의 "${lec ? normalizeLecture(lec).titleKo : ''}" 삭제`, { confId: CONF_ID, confTitle: ctitle(), entityId: lec && lec.lectureId ? lec.lectureId : lecId });
            if (!(lec && lec.isBreak)) logRoomChange({
                action: 'delete', title: lec ? normalizeLecture(lec).titleKo : '',
                fromRoomId: roomId, fromRoomName: (getRoom(roomId) || {}).name || ''
            });
            Toast.success('삭제되었습니다.');
        });
};

function persistLectureOrder(roomId, sessionId, ids) {
    if (!AdminAuth.requireEdit()) return;
    armGapCheck(roomId);
    const updates = {};
    ids.forEach((id, i) => updates[`rooms/${roomId}/sessions/${sessionId}/lectures/${id}/order`] = i);
    confRef().update(updates);
}

/* ============================================================
   강의 이동 (다른 세션/룸으로)
   ============================================================ */
window.openMoveModal = function (roomId, sessionId, lecId) {
    if (!AdminAuth.requireEdit()) return;
    movingLecture = { roomId, sessionId, lecId };
    const sel = document.getElementById('moveTarget');
    const opts = [];
    orderedRooms().forEach(r => {
        toOrderedArray(r.sessions).forEach(s => {
            const isCurrent = r.id === roomId && s.id === sessionId;
            opts.push(`<option value="${r.id}|${s.id}" ${isCurrent ? 'disabled' : ''}>${escapeHtml(r.name)} › ${escapeHtml(s.name)}${isCurrent ? ' (현재)' : ''}</option>`);
        });
    });
    sel.innerHTML = opts.join('') || '<option disabled>이동 가능한 세션이 없습니다</option>';
    document.getElementById('moveModal').classList.add('open');
};
window.closeMoveModal = function () { document.getElementById('moveModal').classList.remove('open'); };
window.confirmMove = async function () {
    if (!AdminAuth.requireEdit()) return;
    const val = document.getElementById('moveTarget').value;
    if (!val || !val.includes('|')) return;
    const [toRoom, toSession] = val.split('|');
    const { roomId, sessionId, lecId } = movingLecture;
    const lec = CONF.rooms[roomId].sessions[sessionId].lectures[lecId];
    if (!lec) return;
    if (!(await confirmSpecChange(lec, getRoom(toRoom)))) return;   // 지정 요일·시간과 다르면 경고
    const targetLectures = toOrderedArray(CONF.rooms[toRoom].sessions[toSession].lectures);
    const moved = { ...lec, order: targetLectures.length, updatedAt: firebase.database.ServerValue.TIMESTAMP };
    // 이동 전/후 위치 요약(변경이력용) — 업데이트 전에 현재 위치를 계산해 둔다
    const lecTitle = normalizeLecture(lec).titleKo || '(제목 없음)';
    const fromLoc = curLecLocLabel(roomId, sessionId, lecId);
    const toLoc = lecLocLabel(toRoom, toSession, lec.duration);
    const updates = {};
    updates[`rooms/${roomId}/sessions/${sessionId}/lectures/${lecId}`] = null;
    updates[`rooms/${toRoom}/sessions/${toSession}/lectures/${lecId}`] = moved;
    armGapCheck(CURRENT_ROOM);
    confRef().update(updates).then(() => {
        if (roomId !== toRoom) logRoomChange({
            action: 'move', title: lecTitle,
            fromRoomId: roomId, fromRoomName: (getRoom(roomId) || {}).name || '',
            toRoomId: toRoom, toRoomName: (getRoom(toRoom) || {}).name || ''
        });
        logActivity('move', 'lecture', `${toLoc || '(위치확인 필요)'} — 강의 "${lecTitle}" 이동${fromLoc ? ' (이전: ' + fromLoc + ')' : ''}`,
            { confId: CONF_ID, confTitle: ctitle(), entityId: lec.lectureId || lecId });
        Toast.success('이동되었습니다.'); closeMoveModal();
    });
};

/* ============================================================
   드래그 정렬 (공통) — 종류(type)+컨테이너별로 격리
   강의를 드래그해도 상위 세션이 함께 이동하지 않도록 함
   ============================================================ */
let activeDrag = null;      // { type, el, container }
let pendingDragItem = null; // 그립을 잡은 아이템 (어느 것을 드래그하는지 확실히 구분)

function enableSort(container, itemSelector, idAttr, onReorder, type) {
    if (!container) return;
    container.querySelectorAll(itemSelector).forEach(item => {
        const grip = item.querySelector('.grip');
        if (grip) {
            const arm = () => { pendingDragItem = item; item.setAttribute('draggable', 'true'); };
            grip.addEventListener('mousedown', arm);
            grip.addEventListener('touchstart', arm, { passive: true });
        }
        item.addEventListener('dragstart', e => {
            // 이 아이템의 그립을 잡은 게 아니면 무시 (자식 강의 드래그가 세션을 끌지 않도록)
            if (pendingDragItem !== item) return;
            activeDrag = { type, el: item, container };
            item.classList.add('dragging');
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', '');  // Firefox 대응
        });
        item.addEventListener('dragend', () => {
            item.classList.remove('dragging'); item.removeAttribute('draggable');
            container.querySelectorAll('.dragover').forEach(x => x.classList.remove('dragover'));
            activeDrag = null;
            pendingDragItem = null;
        });
        const sameCtx = () => activeDrag && activeDrag.type === type && activeDrag.container === container;
        item.addEventListener('dragover', e => {
            if (!sameCtx()) return;          // 다른 종류/다른 세션의 드래그는 무시
            e.preventDefault();
            if (activeDrag.el !== item) item.classList.add('dragover');
        });
        item.addEventListener('dragleave', () => item.classList.remove('dragover'));
        item.addEventListener('drop', e => {
            if (!sameCtx()) return;
            e.preventDefault();
            item.classList.remove('dragover');
            const dragEl = activeDrag.el;
            if (!dragEl || dragEl === item) return;
            const items = [...container.querySelectorAll(itemSelector)];
            const from = items.indexOf(dragEl), to = items.indexOf(item);
            if (from < 0 || to < 0) return;
            if (from < to) item.after(dragEl); else item.before(dragEl);
            const ids = [...container.querySelectorAll(itemSelector)].map(el => el.getAttribute(idAttr));
            onReorder(ids);
        });
    });
}

/* ---------- 강의 드래그: 세션 내 순서변경 + 세션 간 이동 ---------- */
function enableLectureDrag(roomId) {
    const box = document.getElementById('sessions');
    const lists = [...box.querySelectorAll('.lecture-list[data-session]')];

    box.querySelectorAll('.lecture-row').forEach(row => {
        const grip = row.querySelector('.grip');
        if (grip) {
            const arm = () => { pendingDragItem = row; row.setAttribute('draggable', 'true'); };
            grip.addEventListener('mousedown', arm);
            grip.addEventListener('touchstart', arm, { passive: true });
        }
        row.addEventListener('dragstart', e => {
            if (pendingDragItem !== row) return;
            activeDrag = { type: 'lecture', el: row };
            row.classList.add('dragging');
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', '');
        });
        row.addEventListener('dragend', () => {
            row.classList.remove('dragging'); row.removeAttribute('draggable');
            box.querySelectorAll('.dragover').forEach(x => x.classList.remove('dragover'));
            activeDrag = null; pendingDragItem = null;
        });
        row.addEventListener('dragover', e => {
            if (!activeDrag || activeDrag.type !== 'lecture') return;
            e.preventDefault();
            if (activeDrag.el !== row) row.classList.add('dragover');
        });
        row.addEventListener('dragleave', () => row.classList.remove('dragover'));
        row.addEventListener('drop', e => {
            if (!activeDrag || activeDrag.type !== 'lecture') return;
            e.preventDefault();
            row.classList.remove('dragover');
            const dragEl = activeDrag.el;
            if (!dragEl || dragEl === row) return;
            const sameParent = dragEl.parentElement === row.parentElement;
            const rows = [...row.parentElement.querySelectorAll('.lecture-row')];
            const from = sameParent ? rows.indexOf(dragEl) : -1;
            const to = rows.indexOf(row);
            if (sameParent && from < to) row.after(dragEl); else row.before(dragEl);
            rebuildRoomLecturesFromDOM(roomId, dragEl.getAttribute('data-lec'));
        });
    });

    // 빈 영역/세션 끝에 드롭 → 그 세션 마지막에 배치
    lists.forEach(list => {
        list.addEventListener('dragover', e => {
            if (!activeDrag || activeDrag.type !== 'lecture') return;
            e.preventDefault();
        });
        list.addEventListener('drop', e => {
            if (!activeDrag || activeDrag.type !== 'lecture') return;
            if (e.target.closest('.lecture-row')) return;   // 행 위 드롭은 행 핸들러가 처리
            e.preventDefault();
            if (activeDrag.el) { const mid = activeDrag.el.getAttribute('data-lec'); list.appendChild(activeDrag.el); rebuildRoomLecturesFromDOM(roomId, mid); }
        });
    });
}

// DOM(각 세션 리스트의 강의 순서)을 기준으로 룸 전체 강의 배치를 재구성해 저장
// movedLecId: 드래그로 옮긴 강의(있으면 변경이력에 이동 위치를 기록)
function rebuildRoomLecturesFromDOM(roomId, movedLecId) {
    if (!AdminAuth.canEdit()) return;   // 뷰어면 무시(재렌더로 원복)
    const room = CONF.rooms[roomId];
    if (!room) return;
    armGapCheck(roomId);
    // 강의 id → 원본 데이터
    const lecById = {};
    Object.values(room.sessions || {}).forEach(sess => {
        Object.entries(sess.lectures || {}).forEach(([lid, l]) => { lecById[lid] = l; });
    });
    const updates = {};
    const domBySession = {};   // sid -> [lid,...] (변경이력 위치 계산용)
    document.querySelectorAll('#sessions .lecture-list[data-session]').forEach(listEl => {
        const sid = listEl.getAttribute('data-session');
        const ids = [...listEl.querySelectorAll('.lecture-row')].map(el => el.getAttribute('data-lec'));
        domBySession[sid] = ids;
        const newLectures = {};
        ids.forEach((lid, i) => { if (lecById[lid]) newLectures[lid] = { ...lecById[lid], order: i }; });
        updates[`rooms/${roomId}/sessions/${sid}/lectures`] = Object.keys(newLectures).length ? newLectures : null;
    });
    // 이동 위치는 쓰기 전에 DOM 기준으로 계산(로컬 캐시 반영 타이밍과 무관)
    let moveLoc = '', moveTitle = '', moveEntity = '';
    if (movedLecId && lecById[movedLecId]) {
        moveLoc = movedLecLocFromDOM(roomId, domBySession, lecById, movedLecId);
        moveTitle = normalizeLecture(lecById[movedLecId]).titleKo || '(제목 없음)';
        moveEntity = lecById[movedLecId].lectureId || movedLecId;
    }
    confRef().update(updates)
        .then(() => { if (moveLoc) logActivity('move', 'lecture', `${moveLoc} — 강의 "${moveTitle}" 이동(드래그)`, { confId: CONF_ID, confTitle: ctitle(), entityId: moveEntity }); })
        .catch(e => Toast.error('이동 저장 실패: ' + e.message));
}
// 드래그 후 DOM 순서를 기준으로 옮긴 강의의 위치(룸·날짜·시간·세션) 계산.
// computeRoom과 동일하게 room.startTime부터 세션·강의를 누적한다. (📌 고정 시작시간 세션은 그 시각부터, 커서는 뒤로 가지 않음)
function movedLecLocFromDOM(roomId, domBySession, lecById, lecId) {
    const room = getRoom(roomId);
    if (!room) return '';
    let cursor = parseTime(room.startTime || '09:00');
    let found = null, foundSess = '';
    toOrderedArray(room.sessions).forEach(s => {
        const ids = domBySession[s.id] || toOrderedArray(s.lectures).map(l => l.id);
        const fx = sessionFixedStart(s);
        let c = fx != null ? fx : cursor;
        ids.forEach(lid => {
            const dur = Number((lecById[lid] || {}).duration) || 0;
            const start = c; c += dur;
            if (lid === lecId) { found = { start, end: c }; foundSess = s.name || ''; }
        });
        cursor = Math.max(cursor, c);
    });
    if (!found) return '';
    const parts = [room.name || '룸'];
    if (room.date) parts.push(room.date);
    parts.push(`${formatTime(found.start)}~${formatTime(found.end)}`);
    if (foundSess) parts.push(foundSess);
    return parts.join(' · ');
}

/* ============================================================
   다운로드 (엑셀 / PDF 아젠다) — 해당룸 / 전체 / 의협
   ============================================================ */
window.toggleExportMenu = function (e) {
    if (e) e.stopPropagation();
    const m = document.getElementById('exportMenu');
    if (!m) return;
    m.style.display = m.style.display === 'none' ? 'block' : 'none';
};
document.addEventListener('click', e => {
    const m = document.getElementById('exportMenu');
    if (m && m.style.display !== 'none' && !e.target.closest('.export-dd')) m.style.display = 'none';
});
function closeExportMenu() { const m = document.getElementById('exportMenu'); if (m) m.style.display = 'none'; }
function safeName() { return ((CONF && CONF.title) || '시간표').replace(/[\\/:*?"<>|]/g, '_'); }
function kmaRooms() { return orderedRooms().filter(r => r.kmaSubmit); }

/* ---------- 엑셀 ---------- */
// mode: 'both'(국·영문) | 'ko'(국문만) | 'en'(영문만). 룸 이름과 별도로 '주제(topic)'도 출력.
function exportExcelRooms(rooms, suffix, mode) {
    mode = (mode === 'ko' || mode === 'en') ? mode : 'both';
    if (typeof XLSX === 'undefined') { Toast.error('엑셀 모듈을 불러오지 못했습니다.'); return; }
    if (!CONF) return;
    if (!rooms.length) { Toast.warning('내보낼 룸이 없습니다.'); return; }
    const redRows = [];   // 데이터 행별 '기준 시각 이후 변경' 여부(빨간색)
    const refTs = getChangeSinceTs();
    const join = arr => arr.filter(Boolean).join('; ');
    let changedCnt = 0;
    // 이름·소속 국문/영문 — 마스터(최신) 우선, 없으면 사본 값 폴백
    const nameKoOf = x => { const m = x.id && Masters.speaker(x.id); return (m && m.nameKo) || x.nameKo || ''; };
    const nameEnOf = x => { const m = x.id && Masters.speaker(x.id); return (m && m.nameEn) || x.nameEn || ''; };
    const affKoOf = x => { const m = x.id && Masters.speaker(x.id); return (m && m.affiliationKo) || x.affiliationKo || ''; };
    const affEnOf = x => { const m = x.id && Masters.speaker(x.id); return (m && m.affiliationEn) || x.affiliationEn || ''; };
    const modInfo = (s) => {
        const arr = sessionModArr(s);
        return {
            nameKo: arr.map(nameKoOf).filter(Boolean).join(', '),
            nameEn: arr.map(nameEnOf).filter(Boolean).join(', '),
            affKo: arr.map(affKoOf).filter(Boolean).join(' / '),
            affEn: arr.map(affEnOf).filter(Boolean).join(' / ')
        };
    };
    // 모드별 컬럼 정의: [헤더, 값(c) 함수]  — c = 한 행의 값 묶음
    const COLS = {
        both: [['룸', c => c.roomKo], ['룸(영문)', c => c.roomEn], ['주제', c => c.topicKo], ['주제(영문)', c => c.topicEn],
            ['날짜', c => c.date], ['세션', c => c.sessKo], ['세션(영문)', c => c.sessEn],
            ['좌장', c => c.modNameKo], ['좌장(영문)', c => c.modNameEn], ['좌장소속', c => c.modAffKo], ['좌장소속(영문)', c => c.modAffEn],
            ['표시언어', c => c.lang], ['시작', c => c.start], ['종료', c => c.end], ['시간(분)', c => c.dur],
            ['제목', c => c.titleKo], ['제목(영문)', c => c.titleEn], ['연자', c => c.spKo], ['연자(영문)', c => c.spEn], ['소속', c => c.affKo], ['소속(영문)', c => c.affEn],
            ['파트너사', c => c.partner], ['제품', c => c.product], ['제품분류', c => c.cat], ['제품설명', c => c.desc]],
        ko: [['룸', c => c.roomKo], ['주제', c => c.topicKo], ['날짜', c => c.date], ['세션', c => c.sessKo],
            ['좌장', c => c.modNameKo], ['좌장소속', c => c.modAffKo], ['시작', c => c.start], ['종료', c => c.end], ['시간(분)', c => c.dur],
            ['제목', c => c.titleKo], ['연자', c => c.spKo], ['소속', c => c.affKo],
            ['파트너사', c => c.partner], ['제품', c => c.product], ['제품분류', c => c.cat], ['제품설명', c => c.desc]],
        en: [['Room', c => c.roomEn || c.roomKo], ['Topic', c => c.topicEn || c.topicKo], ['Date', c => c.date], ['Session', c => c.sessEn || c.sessKo],
            ['Moderator', c => c.modNameEn || c.modNameKo], ['Affiliation', c => c.modAffEn || c.modAffKo], ['Start', c => c.start], ['End', c => c.end], ['Min', c => c.dur],
            ['Title', c => c.titleEn || c.titleKo], ['Speaker', c => c.spEn || c.spKo], ['Affiliation', c => c.affEn || c.affKo],
            ['Partner', c => c.partner], ['Product', c => c.product], ['Category', c => c.cat], ['Description', c => c.desc]]
    }[mode];
    const header = COLS.map(f => f[0]);
    const rows = [header];
    rooms.forEach(r => {
        computeRoom(r).forEach(s => {
            const lang = effectiveLang(r, s);
            const mod = modInfo(s);
            const base = {
                roomKo: r.name || '', roomEn: r.nameEn || '', topicKo: r.topic || '', topicEn: r.topicEn || '', date: r.date || '',
                sessKo: s.name || '', sessEn: s.nameEn || '',
                modNameKo: mod.nameKo, modNameEn: mod.nameEn, modAffKo: mod.affKo, modAffEn: mod.affEn,
                lang: lang === 'en' ? '영어' : '한글'
            };
            s.lectures.forEach(lec => {
                const n = normalizeLecture(lec);
                const c = Object.assign({}, base, {
                    start: formatTime(lec._start), end: formatTime(lec._end), dur: lec.duration || 0,
                    titleKo: n.titleKo || '', titleEn: n.titleEn || '',
                    spKo: join(n.speakers.map(nameKoOf)), spEn: join(n.speakers.map(nameEnOf)),
                    affKo: join(n.speakers.map(affKoOf)), affEn: join(n.speakers.map(affEnOf)),
                    partner: n.partnerKo || n.partnerEn || '', product: n.productKo || n.productEn || '', cat: n.productCategory || '', desc: n.productDesc || ''
                });
                rows.push(COLS.map(f => f[1](c)));
                const red = changedSince(lec, refTs); if (red) changedCnt++;
                redRows.push(red);
            });
            // 강의 없이 좌장만 지정된 세션도 좌장 정보 포함
            if (!s.lectures.length && mod.nameKo) {
                const c = Object.assign({}, base, {
                    start: formatTime(s._start), end: formatTime(s._end), dur: '',
                    titleKo: '(좌장만 지정된 세션)', titleEn: '', spKo: '', spEn: '', affKo: '', affEn: '',
                    partner: '', product: '', cat: '', desc: ''
                });
                rows.push(COLS.map(f => f[1](c)));
                redRows.push(false);
            }
        });
    });
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = header.map(h => ({ wch: /제목|Title|설명|Description|세션|Session/.test(h) ? 40 : (/룸|Room|주제|Topic|좌장|Moderator|연자|Speaker|소속|Affiliation/.test(h) ? 18 : 9) }));
    // 헤더 굵게 + (국·영문 모드에서) 영문 열은 노란색
    if (typeof XLSX.utils.encode_cell === 'function' && ws['!ref']) {
        const yellow = new Set();
        if (mode === 'both') header.forEach((h, i) => { if (/\(영문\)/.test(h)) yellow.add(i); });
        for (let c = 0; c < header.length; c++) {
            const ref = XLSX.utils.encode_cell({ r: 0, c });
            if (!ws[ref]) ws[ref] = { t: 's', v: '' };
            ws[ref].s = yellow.has(c) ? { font: { bold: true }, fill: { fgColor: { rgb: 'FFFF00' } } } : { font: { bold: true } };
        }
    }
    // 기준 시각 이후 변경된 강의 행은 빨간 글씨(+ 연한 빨강 바탕)
    if (typeof XLSX.utils.encode_cell === 'function' && ws['!ref']) {
        const range = XLSX.utils.decode_range(ws['!ref']);
        const redStyle = { font: { color: { rgb: 'DD0000' }, bold: true }, fill: { fgColor: { rgb: 'FDECEC' } } };
        redRows.forEach((isRed, i) => {
            if (!isRed) return;
            const rr = i + 1;   // 헤더가 0행
            for (let c = range.s.c; c <= range.e.c; c++) {
                const ref = XLSX.utils.encode_cell({ r: rr, c });
                if (!ws[ref]) ws[ref] = { t: 's', v: '' };
                ws[ref].s = redStyle;
            }
        });
    }
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, mode === 'en' ? 'Program' : '시간표');
    const langTag = mode === 'ko' ? '_국문' : (mode === 'en' ? '_영문' : '');
    XLSX.writeFile(wb, `${safeName()}${suffix}${langTag}.xlsx`);
    Toast.success(changedCnt ? `엑셀 다운로드 — 기준 시각 이후 변경 ${changedCnt}건 빨간색 표시` : '엑셀 파일을 내려받았습니다. (기준 시각 이후 변경 없음)');
}
// 기준 시각(refTs, ms) 이후 변경/생성된 강의인지 — 배치 사본 또는 풀 강의의 updatedAt/createdAt 기준
function changedSince(lec, refTs) {
    const pool = (lec && lec.lectureId) ? POOL.find(p => p.id === lec.lectureId) : null;
    const ts = Math.max(
        Number((lec && lec.updatedAt)) || 0, Number((lec && lec.createdAt)) || 0,
        Number(pool && pool.updatedAt) || 0, Number(pool && pool.createdAt) || 0
    );
    return ts > 0 && ts > refTs;
}

/* ---------- 변경 기준 시각 (사용자 지정, 행사별 저장) ---------- */
function changeSinceKey() { return 'asls_changeSince_' + (CONF_ID || ''); }
function fmtLocalInput(d) {
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
function getChangeSinceTs() {
    const el = document.getElementById('changeSince');
    const v = el && el.value;
    if (v) { const t = new Date(v).getTime(); if (!isNaN(t)) return t; }
    const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime();   // 미설정 시 오늘 0시
}
window.saveChangeSince = function () {
    const el = document.getElementById('changeSince');
    try { localStorage.setItem(changeSinceKey(), (el && el.value) || ''); } catch (e) { }
};
window.setChangeSinceNow = function () {
    const el = document.getElementById('changeSince');
    if (!el) return;
    el.value = fmtLocalInput(new Date());
    saveChangeSince();
    Toast.info('변경 기준 시각을 "지금"으로 설정했습니다. 이후 변경분이 엑셀에서 빨간색으로 표시됩니다.');
};
function initChangeSince() {
    const el = document.getElementById('changeSince');
    if (!el) return;
    let v = ''; try { v = localStorage.getItem(changeSinceKey()) || ''; } catch (e) { }
    if (!v) { const d = new Date(); d.setHours(0, 0, 0, 0); v = fmtLocalInput(d); }
    el.value = v;
}
initChangeSince();
let EXPORT_LANG = 'both';   // 엑셀 출력 언어: 'both'(국·영문) | 'ko'(국문만) | 'en'(영문만)
window.setExportLang = function (l) {
    EXPORT_LANG = (l === 'ko' || l === 'en') ? l : 'both';
    document.querySelectorAll('#exportLangSel .elang').forEach(b => b.classList.toggle('on', b.getAttribute('data-lang') === EXPORT_LANG));
};
window.exportRoomExcel = function () { closeExportMenu(); const r = getRoom(CURRENT_ROOM); exportExcelRooms(r ? [r] : [], `_${(r && r.name) || '룸'}`, EXPORT_LANG); };
window.exportAllExcel = function () { closeExportMenu(); exportExcelRooms(orderedRooms(), '_전체강의', EXPORT_LANG); };
window.exportKmaExcel = function () { closeExportMenu(); const rs = kmaRooms(); if (!rs.length) { Toast.warning('의협제출로 지정된 룸이 없습니다. (룸 설정에서 "의협제출" 체크)'); return; } exportExcelRooms(rs, '_의협아젠다', EXPORT_LANG); };

/* ---------- PDF 아젠다 (인쇄 → PDF로 저장) ---------- */
window.exportRoomPdf = function () { closeExportMenu(); const r = getRoom(CURRENT_ROOM); openAgendaPrint(r ? [r] : [], (r && r.name) || '룸'); };
window.exportAllPdf = function () { closeExportMenu(); openAgendaPrint(orderedRooms(), '전체 룸'); };
window.exportKmaPdf = function () { closeExportMenu(); const rs = kmaRooms(); if (!rs.length) { Toast.warning('의협제출로 지정된 룸이 없습니다. (룸 설정에서 "의협제출" 체크)'); return; } openAgendaPrint(rs, '의협 아젠다'); };

const PDF_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function fmtLongDate(d) {
    if (!d) return '';
    const [y, m, day] = d.split('-').map(Number);
    if (!y || !m || !day) return d;
    const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(y, m - 1, day).getDay()];
    return `${PDF_MONTHS[m - 1]} ${day}, ${y} (${wd})`;
}
function pdfEsc(s) { return (s == null ? '' : String(s)).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }
function sessionCategory(name) {
    const n = (name || '').toLowerCase();
    if (/open|개회/.test(n)) return 'opening';
    if (/clos|폐회/.test(n)) return 'closing';
    if (/lunch|luncheon|점심|런천/.test(n)) return 'lunch';
    if (/coffee|break|휴식|정리/.test(n)) return 'coffee';
    if (/regist|등록|受付|접수/.test(n)) return 'registration';
    return 'regular';
}
function lecCategory(lec) {
    if (lec.isPanel) return 'qna';
    if (lec.isBreak) {
        const n = ((lec.titleKo || '') + ' ' + (lec.titleEn || '')).toLowerCase();
        if (/lunch|luncheon|점심|런천/.test(n)) return 'lunch';
        if (/open|개회/.test(n)) return 'opening';
        if (/clos|폐회/.test(n)) return 'closing';
        if (/regist|등록|受付|접수/.test(n)) return 'registration';
        return 'coffee';
    }
    return 'lecture';
}
function timeCell(lec) { return `${formatTime(lec._start)}<br><span class="tw">~</span><br>${formatTime(lec._end)}`; }

function agendaRoomHtml(room) {
    const sessions = computeRoom(room);
    let html = `<table class="agenda"><colgroup><col class="c-time"><col class="c-title"><col class="c-spk"><col class="c-mod"></colgroup>`;
    html += `<tr class="date-band"><td colspan="4">${pdfEsc(fmtLongDate(room.date)) || '날짜 미정'}</td></tr>`;
    html += `<tr class="room-band"><td class="room-name">${pdfEsc(room.name || '')}</td><td colspan="3" class="room-topic">${pdfEsc(room.topic || '')}</td></tr>`;
    html += `<tr class="col-head"><td>Time</td><td>Title</td><td>Speaker</td><td>Moderator</td></tr>`;

    let sno = 0;
    sessions.forEach(s => {
        const lang = effectiveLang(room, s);   // 표시언어(룸/세션) — 한글이면 한글만, 영어면 영어만
        const modLabel = lang === 'en' ? 'Moderator' : '좌장/사회';
        const solo = soloBreakOf(room, s);
        if (solo) {   // 휴식 1건뿐인 세션: 세션 밴드 + 같은 항목 2줄 대신 1줄(휴식류는 노란색)
            const t = pickLang(lang, solo.titleKo, solo.titleEn);
            const sc = isBreakTitle(`${solo.titleKo} ${solo.titleEn}`) ? 'coffee' : lecCategory(solo.lec);
            html += `<tr class="cat-${sc}"><td class="time">${formatTime(solo.lec._start)} ~ ${formatTime(solo.lec._end)}</td><td class="title" colspan="3"><b>${pdfEsc(t)}</b></td></tr>`;
            return;
        }
        const cat = sessionCategory(s.name);
        if (cat === 'regular') {
            sno++;
            const mods = sessionModArr(s);
            const modName = mods.length ? `${modLabel}<br><b>${mods.map(mm => pdfEsc(pickLang(lang, mm.nameKo, mm.nameEn))).filter(Boolean).join(', ')}</b>` : '';
            html += `<tr class="ses-head"><td class="time"></td><td class="title"><span class="sno">Session #${sno}</span> <b>${pdfEsc(pickLang(lang, s.name, s.nameEn) || '')}</b></td><td></td><td class="mod">${modName}</td></tr>`;
        } else {
            // 개회/휴식/점심/폐회/등록 세션 자체를 색상 밴드로
            html += `<tr class="cat-${cat}"><td class="time">${s._start != null ? formatTime(s._start) + ' ~ ' + formatTime(s._end) : ''}</td><td class="title" colspan="3"><b>${pdfEsc(s.name || '')}</b></td></tr>`;
        }
        (s.lectures || []).forEach(lec => {
            const lc = lecCategory(lec);
            if (lc === 'lecture') {
                const n = normalizeLecture(lec);
                const titleMain = pdfEsc(pickLang(lang, n.titleKo, n.titleEn) || '(제목 없음)');
                const spk = n.speakers.map(x => pdfEsc(pickLang(lang, x.nameKo, x.nameEn) || ''))
                    .filter(Boolean).join('<div class="spk-gap"></div>');
                const aff = pdfEsc((n.speakers[0] && pickLang(lang, n.speakers[0].affiliationKo, n.speakers[0].affiliationEn)) || '');
                html += `<tr class="lec"><td class="time">${timeCell(lec)}</td><td class="title"><b>${titleMain}</b></td><td class="spk">${spk}</td><td class="mod aff">${aff}</td></tr>`;
            } else {
                const t = pdfEsc(pickLang(lang, lec.titleKo, lec.titleEn) || (lc === 'qna' ? 'Q&A & Panel Discussion' : ''));
                html += `<tr class="cat-${lc}"><td class="time">${timeCell(lec)}</td><td class="title" colspan="3"><b>${t}</b></td></tr>`;
            }
        });
    });
    html += `</table>`;
    return html;
}

const badNameChars = '/:*?"<>|' + String.fromCharCode(92);
function safeFileName(s) {
    return Array.from(String(s || '학술대회')).map(ch => badNameChars.indexOf(ch) >= 0 ? '_' : ch).join('').trim() || '학술대회';
}
function escJsStr(v) {
    return JSON.stringify(String(v == null ? '' : v)).split('<').join(String.fromCharCode(92) + 'u003c');
}

function agendaDocHtml(rooms, label, returnUrl, sameWindow) {
    const confTitle = (CONF && CONF.title) || '';
    const backUrl = String(returnUrl || '/conference-scheduler/scheduler/admin/timetable.html');
    const backUrlJson = escJsStr(backUrl);
    const pdfNameJson = escJsStr(safeFileName(confTitle) + '_' + safeFileName(label) + '.pdf');
    const body = rooms.map((r, i) => `<div class="page"${i < rooms.length - 1 ? ' style="page-break-after:always"' : ''}>${agendaRoomHtml(r)}</div>`).join('');
    return `<!DOCTYPE html><html lang="ko"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${pdfEsc(confTitle)} — ${pdfEsc(label)}</title>
<style>
  @page { size: A4 portrait; margin: 12mm 10mm; }
  * { box-sizing: border-box; }
  body { font-family: 'Malgun Gothic','Apple SD Gothic Neo','Noto Sans KR','Noto Sans JP',sans-serif; color: #1a1a1a; margin: 0; }
  .toolbar { position: sticky; top: 0; z-index: 10; background: #f5f6f8; padding: 10px 14px; border-bottom: 1px solid #ddd; display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
  .toolbar button { padding: 8px 16px; border: none; border-radius: 8px; background: #2f6fed; color: #fff; font-size: 0.9rem; font-weight: 700; cursor: pointer; }
  .toolbar button.back-btn { background: #fff; color: #1f3864; border: 1.5px solid #1f3864; }
  .toolbar .hint { font-size: 0.82rem; color: #555; }
  body.has-pdf-bar { padding-bottom: 112px; }
  .pdf-bar { position: fixed; left: 0; right: 0; bottom: 0; z-index: 50; background: #1f3864; color: #fff; padding: 10px 14px 14px; display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: center; box-shadow: 0 -2px 10px rgba(0,0,0,.25); }
  .pdf-bar .msg { flex: 1 1 100%; text-align: center; font-size: 0.85rem; }
  .pdf-bar button { padding: 11px 18px; border: none; border-radius: 8px; font-weight: 700; font-size: 0.95rem; cursor: pointer; }
  .pdf-bar button.share { background: #2f6fed; color: #fff; }
  .pdf-bar button.dl { background: #fff; color: #1f3864; }
  .page { padding: 6px 0 18px; }
  table.agenda { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 8.5pt; }
  .agenda col.c-time { width: 15%; } .agenda col.c-title { width: 52%; } .agenda col.c-spk { width: 17%; } .agenda col.c-mod { width: 16%; }
  .agenda td { border: 0.5pt solid #b9b9b9; padding: 3px 5px; vertical-align: middle; word-break: break-word; }
  .date-band td { background: #1f3864; color: #fff; font-weight: 700; text-align: center; font-size: 9pt; padding: 4px; }
  .room-band .room-name { background: #dbe5f1; color: #7a1f1f; font-weight: 800; font-size: 13pt; text-align: center; }
  .room-band .room-topic { background: #c0392b; color: #fff; font-weight: 700; text-align: center; font-size: 10pt; }
  .col-head td { background: #eef0f3; font-weight: 700; text-align: center; }
  .agenda .time { text-align: center; font-weight: 700; white-space: nowrap; font-size: 8pt; }
  .agenda .time .tw { color: #888; font-weight: 400; }
  .agenda .title b { font-weight: 700; }
  .agenda .title .sub { color: #555; font-size: 7.5pt; margin-top: 1px; }
  .agenda .sno { display: inline-block; font-weight: 800; color: #2f6fed; margin-right: 4px; }
  .agenda .spk { text-align: center; font-size: 8pt; } .agenda .spk .sub { color: #555; font-size: 7.2pt; }
  .agenda .spk-gap { height: 3px; }
  .agenda .mod { text-align: center; font-size: 8pt; } .agenda .aff { color: #333; }
  .ses-head td { background: #fbfcff; }
  .cat-opening td, .cat-closing td { background: #f2dcdb; font-style: italic; }
  .cat-lunch td { background: #e5dfec; font-style: italic; }
  .cat-coffee td { background: #ffe699; }
  .cat-qna td { background: #fff2cc; }
  .cat-registration td { background: #dce6f1; font-style: italic; }
  @media print { .toolbar, .no-print { display: none !important; } .page { padding: 0; } }
</style></head><body>
<div class="toolbar no-print"><button type="button" class="back-btn no-print" onclick="agendaGoBack()">← 돌아가기</button><button type="button" onclick="agendaPrintOrPdf()">🖨️ PDF로 저장 / 인쇄</button><span class="hint" id="agendaMsg">PC에서는 인쇄창에서 ‘PDF로 저장’을 선택하세요. 모바일에서는 버튼을 누르면 PDF를 만들어 공유·저장할 수 있습니다.</span></div>
<div id="pdfBar" class="pdf-bar no-print" style="display:none">
  <div class="msg" id="pdfBarMsg">PDF 준비 완료</div>
  <button type="button" class="share" id="pdfShareBtn">📤 공유 · 파일에 저장</button>
  <button type="button" class="dl" id="pdfDownloadBtn">⬇ PDF 저장</button>
</div>
${body}
<script>
var AGENDA_RETURN_URL = ${backUrlJson};
var AGENDA_SAME_WINDOW = ${sameWindow ? 'true' : 'false'};
var AGENDA_PDF_NAME = ${pdfNameJson};
var AGENDA_PDF_FILE = null;
var AGENDA_PDF_BUSY = false;
var AGENDA_PDF_PAGES = 0;

window.agendaSetMsg = function (text, isErr) {
  var el = document.getElementById('agendaMsg');
  if (!el) return;
  el.textContent = text || '';
  el.style.color = isErr ? '#c0392b' : '#1f3864';
  el.style.fontWeight = isErr ? '700' : '';
};

window.agendaGoBack = function () {
  // 같은 창에 document.write로 그려진 경우: 원래 앱 화면으로 되돌린다
  if (AGENDA_SAME_WINDOW) { try { location.replace(AGENDA_RETURN_URL); return; } catch (e) {} }
  // 1) 팝업/새 창으로 열렸으면 창 닫기 (데스크톱·일부 모바일)
  try { if (window.opener) { window.close(); } } catch (e) {}
  // 2) window.close()가 안 먹히는 환경(iOS PWA·같은 탭 이동·새 탭) 대비 폴백
  setTimeout(function () {
    try {
      if (history.length > 1) {
        history.back();
        // history.back()이 아무 일도 하지 않은 경우까지 대비
        setTimeout(function () { try { location.href = AGENDA_RETURN_URL; } catch (e) {} }, 500);
        return;
      }
    } catch (e) {}
    try { location.href = AGENDA_RETURN_URL; } catch (e) {}
  }, 250);
};

window.agendaPrintOrPdf = function () {
  if (AGENDA_PDF_BUSY) return;
  if (AGENDA_PDF_FILE) { window.agendaShowPdfBar(AGENDA_PDF_PAGES || 0); return; }
  var printed = false;
  var onBefore = function () { printed = true; };
  try { window.addEventListener('beforeprint', onBefore); } catch (e) {}
  try { window.print(); } catch (e) {}
  setTimeout(function () {
    try { window.removeEventListener('beforeprint', onBefore); } catch (e) {}
    if (printed) { window.agendaSetMsg(''); return; }
    // 네이티브 인쇄가 먹히지 않는 환경(iOS PWA standalone 등) → PDF 직접 생성
    agendaBuildPdf();
  }, 800);
};

function agendaLoadScript(src) {
  return new Promise(function (resolve, reject) {
    var s = document.createElement('script');
    s.src = src;
    s.onload = function () { resolve(); };
    s.onerror = function () { reject(new Error('PDF 모듈 로드 실패')); };
    document.head.appendChild(s);
  });
}

function agendaEnsureLibs() {
  var jobs = [];
  if (typeof window.html2canvas !== 'function') jobs.push(agendaLoadScript('https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js'));
  if (!(window.jspdf && window.jspdf.jsPDF) && typeof window.jsPDF !== 'function') jobs.push(agendaLoadScript('https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js'));
  return Promise.all(jobs);
}

async function agendaBuildPdf() {
  if (AGENDA_PDF_BUSY) return;
  AGENDA_PDF_BUSY = true;
  var bar = document.getElementById('pdfBar');
  if (bar) bar.style.display = 'none';
  document.body.classList.remove('has-pdf-bar');
  window.agendaSetMsg('PDF 생성 중… 잠시만 기다려 주세요.', false);
  try {
    await agendaEnsureLibs();
    var JsPDFCtor = (window.jspdf && window.jspdf.jsPDF) || window.jsPDF;
    if (typeof window.html2canvas !== 'function' || typeof JsPDFCtor !== 'function') throw new Error('PDF 모듈을 불러오지 못했습니다.');
    var pdf = new JsPDFCtor({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
    var pageW = 210, pageH = 297, marginX = 10, marginTop = 12, marginBottom = 12;
    var contentW = pageW - marginX * 2;
    var contentH = pageH - marginTop - marginBottom;
    var stage = document.getElementById('pdfStage');
    if (!stage) {
      stage = document.createElement('div');
      stage.id = 'pdfStage';
      stage.style.cssText = 'position:absolute;left:-99999px;top:0;width:' + contentW + 'mm;background:#fff;';
      document.body.appendChild(stage);
    }
    var srcPages = document.querySelectorAll('.page');
    var first = true, pageNo = 0;
    for (var pi = 0; pi < srcPages.length; pi++) {
      var holder = document.createElement('div');
      holder.className = 'page pdf-page';
      holder.style.margin = '0';
      holder.style.padding = '0';
      holder.style.pageBreakAfter = 'auto';
      holder.innerHTML = srcPages[pi].innerHTML;
      stage.innerHTML = '';
      stage.appendChild(holder);
      var rect = holder.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      var pxToMm = contentW / rect.width;
      var totalH = rect.height * pxToMm;
      // 페이지 경계에서 행(tr)이 잘리지 않도록 행 끝 위치(mm)를 수집
      var bounds = [];
      var trs = holder.querySelectorAll('tr');
      for (var ti = 0; ti < trs.length; ti++) {
        var tb = (trs[ti].getBoundingClientRect().bottom - rect.top) * pxToMm;
        if (tb > 0.5) bounds.push(tb);
      }
      // 캔버스 면적 제한(iOS Safari 메모리)을 고려해 배율 결정
      var area = rect.width * rect.height;
      var scale = Math.min(2, Math.sqrt(10000000 / Math.max(1, area)));
      if (scale < 1.25) scale = 1.25;
      var canvas;
      try {
        canvas = await window.html2canvas(holder, { backgroundColor: '#ffffff', scale: scale, useCORS: true, logging: false });
      } catch (e1) {
        canvas = await window.html2canvas(holder, { backgroundColor: '#ffffff', scale: 1.25, useCORS: true, logging: false });
      }
      if (!canvas || !canvas.width) throw new Error('렌더링 실패');
      var cpxToMm = contentW / canvas.width;
      var y = 0, guard = 0;
      while (y < totalH - 0.5 && guard < 500) {
        guard++;
        var limit = y + contentH;
        var cut = totalH;
        if (totalH > limit) {
          cut = limit;
          for (var bi = 0; bi < bounds.length; bi++) {
            var bb = bounds[bi];
            if (bb > y + 1 && bb <= limit + 0.01) cut = bb;
          }
          if (cut <= y + 0.5) cut = limit;
        }
        if (!first) pdf.addPage();
        first = false;
        pageNo++;
        var sy = Math.floor(y / cpxToMm);
        var sh = Math.min(canvas.height - sy, Math.ceil((cut - y) / cpxToMm));
        if (sh <= 0) break;
        var tmp = document.createElement('canvas');
        tmp.width = canvas.width;
        tmp.height = sh;
        var ctx = tmp.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, tmp.width, tmp.height);
        ctx.drawImage(canvas, 0, sy, canvas.width, sh, 0, 0, canvas.width, sh);
        var img = tmp.toDataURL('image/jpeg', 0.92);
        pdf.addImage(img, 'JPEG', marginX, marginTop, contentW, sh * cpxToMm, undefined, 'FAST');
        y = cut;
        if (y >= totalH - 0.5) break;
      }
      canvas.width = 0;
      canvas.height = 0;
    }
    stage.innerHTML = '';
    if (pageNo === 0) throw new Error('출력할 내용이 없습니다.');
    var blob = pdf.output('blob');
    var fname = AGENDA_PDF_NAME || 'agenda.pdf';
    try {
      AGENDA_PDF_FILE = new File([blob], fname, { type: 'application/pdf' });
    } catch (e2) {
      blob.name = fname;
      AGENDA_PDF_FILE = blob;
    }
    AGENDA_PDF_PAGES = pageNo;
    AGENDA_PDF_BUSY = false;
    window.agendaSetMsg('');
    window.agendaShowPdfBar(pageNo);
  } catch (err) {
    AGENDA_PDF_BUSY = false;
    window.agendaSetMsg('PDF 생성 실패: ' + ((err && err.message) || err) + ' — 잠시 뒤 다시 시도해 주세요.', true);
  }
}
window.agendaBuildPdf = agendaBuildPdf;

window.agendaShowPdfBar = function (pageNo) {
  var bar = document.getElementById('pdfBar');
  var msg = document.getElementById('pdfBarMsg');
  var shareBtn = document.getElementById('pdfShareBtn');
  var dlBtn = document.getElementById('pdfDownloadBtn');
  var canShareFile = false;
  try { canShareFile = !!(navigator.canShare && AGENDA_PDF_FILE && navigator.canShare({ files: [AGENDA_PDF_FILE] })); } catch (e) {}
  if (msg) msg.textContent = (pageNo ? 'PDF 준비 완료 (' + pageNo + '쪽)' : 'PDF 준비 완료') + ' — 공유 시트에서 ‘파일에 저장’ 또는 ‘프린트’를 고르세요.';
  if (shareBtn) {
    shareBtn.style.display = canShareFile ? '' : 'none';
    shareBtn.onclick = function () { window.agendaSharePdf(); };
  }
  if (dlBtn) {
    dlBtn.style.display = canShareFile ? 'none' : '';
    dlBtn.onclick = function () { window.agendaDownloadPdf(); };
  }
  if (bar) bar.style.display = '';
  document.body.classList.add('has-pdf-bar');
};

window.agendaSharePdf = function () {
  var file = AGENDA_PDF_FILE;
  if (!file) return;
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      var p = navigator.share({ files: [file], title: file.name || AGENDA_PDF_NAME });
      if (p && p.catch) p.catch(function (err) {
        if (err && err.name === 'AbortError') return;
        window.agendaDownloadPdf();
      });
      return;
    }
  } catch (e) {}
  window.agendaDownloadPdf();
};

window.agendaDownloadPdf = function () {
  var file = AGENDA_PDF_FILE;
  if (!file) return;
  var url = URL.createObjectURL(file);
  var isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isIOS) {
    var w2 = window.open(url, '_blank');
    if (!w2) location.href = url;
  } else {
    var a = document.createElement('a');
    a.href = url;
    a.download = file.name || AGENDA_PDF_NAME;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
};
</script>
</body></html>`;
}

function openAgendaPrint(rooms, label) {
    if (!CONF) return;
    if (!rooms || !rooms.length) { Toast.warning('내보낼 룸이 없습니다.'); return; }
    const returnUrl = location.href;
    const w = window.open('', '_blank');
    if (!w) { Toast.warning('팝업이 차단되었습니다. 팝업을 허용한 뒤 다시 시도하세요.'); return; }
    const sameWindow = (w === window);
    w.document.open();
    w.document.write(agendaDocHtml(rooms, label, returnUrl, sameWindow));
    w.document.close();
    const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (!isIOS) {
        // 데스크톱·안드로이드는 인쇄창 자동 호출 (iOS는 제스처 없는 자동 인쇄가 차단됨)
        const go = () => { try { w.focus(); w.print(); } catch (e) { } };
        w.onload = () => setTimeout(go, 400);
    }
    Toast.success('아젠다 창을 열었습니다. 인쇄 또는 PDF 저장 버튼을 눌러 주세요.');
}

/* 배경 클릭으로는 닫지 않음 — 닫기/취소 버튼으로만 닫힘 (입력 보호) */
