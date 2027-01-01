/**
 * lectures.js — 강의 관리 (행사별 강의 풀)
 * 데이터: /adminConferences/<confId>/lecturePool/<id>
 * 필드: titleKo, titleEn, duration, categories[], tags[], speakers[{...}],
 *       partnerId, partnerKo, partnerEn, productKo, productEn, productCategory, productDesc
 */

let CONFS = [];
let CONF_ID = new URLSearchParams(location.search).get('id') || '';

/* 임베드 모드: 참여사 관리에서 iframe으로 이 폼만 띄울 때(embed=1).
   페이지 크롬(사이드바·목록)은 CSS(.embed-mode)로 숨기고, 저장/닫기를 부모에 알린다. */
const EMBED_MODE = new URLSearchParams(location.search).get('embed') === '1';
if (EMBED_MODE) { try { document.body.classList.add('embed-mode'); } catch (e) { } }
function embedNotify(msg) {
    if (!EMBED_MODE) return;
    try { (window.parent || window).postMessage(Object.assign({ source: 'asls-lec' }, msg), location.origin); } catch (e) { }
}
let CONF_ROOMS = null;      // 배치 여부 판단용
let POOL = [];
let LEC_SORT = 'nameAsc';
let LEC_DUP_ONLY = false;   // 중복배치(같은 강의 2곳 이상)만 보기
let LEC_UNPLACED_ONLY = false;  // 미배치만 보기
let LEC_DATE = '';          // 일정별 필터(선택한 행사 일자, 그 날짜에 배치된 강의만)
let LEC_EDIT_ID = null;
let catDraft = [], tagDraft = [], spkDraft = [];

const adminConfRef = () => database.ref('/adminConferences/' + CONF_ID);

document.getElementById('sidebarMount').innerHTML = renderSidebar('lectures');
Masters.init();

// 분류 필터 옵션
document.getElementById('catFilter').innerHTML =
    '<option value="">전체 분류</option>' + PRODUCT_CATEGORIES.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');

document.getElementById('lecSearch').addEventListener('input', renderPool);

// 헤더 필터(엑셀식 다중선택) — lecture-filters.js
let CONF_GRADES = {};        // 참여사 id → { grade } (이 행사 등급)
let CONF_GRADE_ORDER = null; // 이 행사 부스 등급 순서
function lfMasterSpeaker(s) {
    if (s.id) { const m = Masters.speaker(s.id); if (m) return m; }
    const same = Masters.speakers.filter(m => s.nameKo && m.nameKo === s.nameKo);   // 연결이 끊긴 연자: 동명이인이 없을 때만 이름으로 찾는다
    return same.length === 1 ? same[0] : null;
}
function lfContext(placed) {
    return {
        placed, speaker: lfMasterSpeaker, grades: CONF_GRADE_ORDER || DEFAULT_BOOTH_GRADES,
        grade: l => (CONF_GRADES[l.partnerId] || {}).grade || ''
    };
}
LectureFilters.init({ list: () => searchedPool(), ctx: () => lfContext(placedRoomsMap()), onChange: () => renderPool() });
document.addEventListener('masters-change', () => renderPool());   // 연자 구분이 늦게 도착하거나 바뀌면 다시 적용

// 정렬 드롭다운 (제목순/등록순)
(function initLecSort() {
    const sel = document.getElementById('lecSort');
    if (!sel) return;
    sel.innerHTML = sortOptionsHtml(LEC_SORT, '제목')
        + `<option value="speakerAsc" ${LEC_SORT === 'speakerAsc' ? 'selected' : ''}>연자순 (가나다)</option>`
        + `<option value="speakerDesc" ${LEC_SORT === 'speakerDesc' ? 'selected' : ''}>연자순 (역순)</option>`;
    sel.addEventListener('change', () => { LEC_SORT = sel.value; renderPool(); });
})();

// 강의 유형 체크박스 — 행사별 부스 등급 혜택 열 + 학회강의(비스폰) 요일 구분
const EXTRA_LECTURE_TYPES = ['학회강의(비스폰)요일미정', '학회강의(비스폰)/토요일', '학회강의(비스폰)/일요일'];
let CONF_BOOTH_COLS = null;      // 현재 행사 부스 혜택 열
let BOOTH_TEMPLATE_COLS = null;  // 전역 템플릿 열 (fallback)
function currentTypeList() {
    const cols = (CONF_BOOTH_COLS && CONF_BOOTH_COLS.length) ? CONF_BOOTH_COLS
        : (BOOTH_TEMPLATE_COLS && BOOTH_TEMPLATE_COLS.length) ? BOOTH_TEMPLATE_COLS
            : LECTURE_TYPES;
    return cols.concat(EXTRA_LECTURE_TYPES);
}
// 강의 유형: 단일 선택 드롭다운 (저장은 기존 호환 위해 types[] 배열 0~1개)
function selectedTypes() {
    const sel = document.getElementById('lecTypeSelect');
    const v = sel ? sel.value : '';
    return v ? [v] : [];
}
function renderTypeChecks(includeTypes) {
    const sel = document.getElementById('lecTypeSelect');
    if (!sel) return;
    const cur = sel.value || ((includeTypes && includeTypes[0]) || '');
    const list = currentTypeList().slice();
    (includeTypes || []).forEach(t => { if (t && !list.includes(t)) list.push(t); });
    if (cur && !list.includes(cur)) list.push(cur);
    sel.innerHTML = '<option value="">(유형 없음)</option>' + list.map(t =>
        `<option value="${escapeHtml(t)}" ${t === cur ? 'selected' : ''}>${escapeHtml(t)}</option>`
    ).join('');
    sel.value = cur;
}
function setTypes(arr) {
    const first = (arr && arr[0]) || '';
    renderTypeChecks(first ? [first] : []);
    const sel = document.getElementById('lecTypeSelect');
    if (sel) sel.value = first;
}
// 전역 템플릿 열 로드(fallback) + 초기 렌더
database.ref('/adminBoothBenefits').once('value').then(s => {
    const v = s.val();
    if (v && Array.isArray(v.columns)) BOOTH_TEMPLATE_COLS = v.columns;
    renderTypeChecks();
}).catch(() => renderTypeChecks());
renderTypeChecks();

// 행사 목록 로드 → 셀렉트 (1회 로드; 풀은 별도 구독)
// 행사 선택 목록: 제목/정렬값만 가볍게 조회(각 행사 포스터·시간표·강의풀 등 대용량 제외).
// 선택한 행사의 강의풀/룸/부스는 subscribeConf()에서 그 행사만 구독. shallow 실패 시 전체 로드로 폴백.
(function loadLectureConfs() {
    const DB = (window.AppConfig && AppConfig.firebase && AppConfig.firebase.databaseURL) || '';
    const sel = document.getElementById('confSelect');
    const done = () => {
        if (!CONFS.length) {
            sel.innerHTML = '<option value="">등록된 행사가 없습니다</option>';
            document.getElementById('poolArea').style.display = 'none';
            return;
        }
        if (!CONF_ID) { try { CONF_ID = localStorage.getItem('asls_lastConfId') || ''; } catch (e) { } }  // 마지막 보던 행사
        if (!CONF_ID || !CONFS.find(c => c.id === CONF_ID)) CONF_ID = CONFS[0].id;
        sel.innerHTML = CONFS.map(c => `<option value="${c.id}" ${c.id === CONF_ID ? 'selected' : ''}>${escapeHtml(c.title || '(제목 없음)')}</option>`).join('');
        subscribeConf();
    };
    fetch(DB + '/adminConferences.json?shallow=true&_=' + Date.now(), { cache: 'no-store' })
        .then(r => r.ok ? r.json() : null)
        .then(keymap => {
            if (!keymap) throw new Error('shallow unavailable');
            const ids = Object.keys(keymap);
            return Promise.all(ids.map(id => Promise.all([
                database.ref('/adminConferences/' + id + '/title').once('value').then(s => s.val()).catch(() => ''),
                database.ref('/adminConferences/' + id + '/order').once('value').then(s => s.val()).catch(() => null)
            ]).then(([title, order]) => ({ id, title: title || '', order: order == null ? 9999 : order }))));
        })
        .then(arr => { CONFS = arr.sort((a, b) => a.order - b.order || (a.title || '').localeCompare(b.title || '', 'ko')); done(); })
        .catch(() => { database.ref('/adminConferences').once('value').then(s => { CONFS = toOrderedArray(s.val() || {}); done(); }).catch(() => { }); });
})();

// 승인 대기 제출 안내: 제출함(이사회 앱·해외 연자)에 들어온 강의는 승인해야 이 목록에 들어온다
let SUB_PENDING = {};   // confId → 건수
function renderSubHint() {
    const el = document.getElementById('subHint'); if (!el) return;
    const here = SUB_PENDING[CONF_ID] || 0;
    const others = Object.entries(SUB_PENDING).filter(([c, n]) => c !== CONF_ID && n);
    if (!here && !others.length) { el.style.display = 'none'; return; }
    const title = id => escapeHtml((CONFS.find(c => c.id === id) || {}).title || '다른 행사');
    el.innerHTML = (here ? `📨 이 행사에 <b>승인 대기 강의 제출 ${here}건</b>이 있습니다. 제출함에서 승인하면 아래 목록에 들어옵니다. ` : '')
        + (others.length ? `<span class="dim">${here ? '· ' : '📨 '}다른 행사 대기: ${others.map(([c, n]) => `<a href="#" data-goto-conf="${escapeHtml(c)}">${title(c)} ${n}건</a>`).join(', ')}</span> ` : '')
        + `<a class="btn btn-sm" href="trip-inbox.html" style="margin-left:6px">제출함 열기</a>`;
    el.style.display = '';
}
document.addEventListener('click', e => {
    const a = e.target.closest && e.target.closest('#subHint [data-goto-conf]'); if (!a) return;
    e.preventDefault();
    if (!CONFS.some(c => c.id === a.dataset.gotoConf)) return;   // 목록에 있는 행사로만 이동
    document.getElementById('confSelect').value = a.dataset.gotoConf; onConfChange();
});
AdminAuth.onReady(() => {
    if (!AdminAuth.user) return;
    database.ref('/tripSubmissions').on('value', snap => {
        SUB_PENDING = {};
        Object.values(snap.val() || {}).forEach(s => { if (s && s.confId && s.status !== 'approved' && s.status !== 'rejected') SUB_PENDING[s.confId] = (SUB_PENDING[s.confId] || 0) + 1; });
        renderSubHint();
    }, () => { });
});

window.onConfChange = function () {
    CONF_ID = document.getElementById('confSelect').value;
    const url = new URL(location);
    url.searchParams.set('id', CONF_ID);
    history.replaceState(null, '', url);
    subscribeConf();
    renderSubHint();
};

let _poolSub = null, _roomsSub = null, _boothSub = null, _gradeSub = null;
function subscribeConf() {
    try { if (CONF_ID) localStorage.setItem('asls_lastConfId', CONF_ID); } catch (e) { }
    document.getElementById('poolArea').style.display = '';
    if (_poolSub) _poolSub.off();
    if (_roomsSub) _roomsSub.off();
    if (_boothSub) _boothSub.off();
    if (_gradeSub) _gradeSub.off();
    LectureFilters.clear();   // 룸·연자·등급 값은 행사마다 달라 행사를 바꾸면 헤더 필터를 비운다
    CONF_GRADES = {}; CONF_GRADE_ORDER = null;
    _gradeSub = adminConfRef().child('confPartners');
    _gradeSub.on('value', snap => { CONF_GRADES = snap.val() || {}; renderPool(); });
    _poolSub = adminConfRef().child('lecturePool');
    _poolSub.on('value', snap => { POOL = toOrderedArray(snap.val()); renderPool(); document.dispatchEvent(new CustomEvent('pool-change')); });
    _roomsSub = adminConfRef().child('rooms');
    _roomsSub.on('value', snap => { CONF_ROOMS = snap.val() || {}; renderPool(); });
    // 이 행사 부스 등급 혜택 열 → 강의 유형 체크박스에 반영
    _boothSub = adminConfRef().child('boothBenefits');
    _boothSub.on('value', snap => {
        const v = snap.val();
        CONF_BOOTH_COLS = (v && Array.isArray(v.columns)) ? v.columns : null;
        CONF_GRADE_ORDER = (v && Array.isArray(v.grades)) ? v.grades : null;
        renderTypeChecks();
        LectureFilters.refresh();
    });
}

// 시간표에 배치된 풀 강의 id 집합
function placedLectureIds() {
    const ids = new Set();
    if (!CONF_ROOMS) return ids;
    Object.values(CONF_ROOMS).forEach(room => {
        Object.values(room.sessions || {}).forEach(session => {
            Object.values(session.lectures || {}).forEach(lec => {
                if (lec.lectureId) ids.add(lec.lectureId);
            });
        });
    });
    return ids;
}

// 강의 id → 배치된 룸 목록 [{ roomId, lecId, room, session, date }]
function placedRoomsMap() {
    const map = {};
    if (!CONF_ROOMS) return map;
    Object.entries(CONF_ROOMS).forEach(([rid, room]) => {
        Object.entries(room.sessions || {}).forEach(([sid, session]) => {
            Object.entries(session.lectures || {}).forEach(([lid, lec]) => {
                if (!lec.lectureId) return;
                const list = (map[lec.lectureId] = map[lec.lectureId] || []);
                list.push({ roomId: rid, lecId: lid, room: room.name || '(룸)', session: session.name || '', date: room.date || '' });
            });
        });
    });
    return map;
}

// 강의 관리에서 배치 위치 클릭 → 시간표의 해당 룸/강의로 이동
window.gotoTimetable = function (roomId, lecId) {
    const url = `timetable.html?id=${encodeURIComponent(CONF_ID)}&room=${encodeURIComponent(roomId)}${lecId ? '&lec=' + encodeURIComponent(lecId) : ''}`;
    location.href = url;
};

/* ---------- 일정별(날짜) 필터 ---------- */
function confDates() {
    const set = new Set();
    Object.values(CONF_ROOMS || {}).forEach(r => { if (r && r.date) set.add(r.date); });
    return [...set].sort();
}
function lecDayLabel(d) {
    const p = (d || '').split('-').map(Number);
    if (p.length < 3 || !p[0]) return d;
    const wd = ['일', '월', '화', '수', '목', '금', '토'][new Date(p[0], p[1] - 1, p[2]).getDay()];
    return `${String(p[1]).padStart(2, '0')}/${String(p[2]).padStart(2, '0')} (${wd})`;
}
// 날짜 → 요일 문자('토'/'일' 등)
function dateDayToken(d) {
    const p = (d || '').split('-').map(Number);
    if (p.length < 3 || !p[0]) return '';
    return ['일', '월', '화', '수', '목', '금', '토'][new Date(p[0], p[1] - 1, p[2]).getDay()];
}
// 강의 유형/분류/태그에서 요일 표기 감지 → Set('토','일')
// 예: 정규강의(일,15분), 정규강의(토,20분), 일반강의(토), 학회강의(비스폰)/토요일
// 주의: '일반'의 '일'은 매칭되지 않도록 괄호·쉼표·슬래시·'요일' 경계로만 감지
function lecDayTokens(l) {
    const hay = [...(l.types || []), ...(l.categories || []), ...(l.tags || [])].join(' | ');
    const days = new Set();
    if (/\(토|토\)|토,|토요일|\/토|토\//.test(hay)) days.add('토');
    if (/\(일|일\)|일,|일요일|\/일|일\//.test(hay)) days.add('일');
    return days;
}
// 강의 l 이 날짜 d 에 해당하는가 (그 날짜 배치 OR 유형/분류/태그의 요일 표기)
function dateMatch(l, d, placedMap) {
    if ((placedMap[l.id] || []).some(s => s.date === d)) return true;
    const dtok = dateDayToken(d);
    return !!(dtok && lecDayTokens(l).has(dtok));
}
// 날짜 버튼 — 검색으로 좁힌 기준집합(baseList) 기준 개수 표시
function renderDateFilter(baseList, placedMap) {
    const box = document.getElementById('lecDateFilter');
    if (!box) return;
    const dates = confDates();
    if (LEC_DATE && !dates.includes(LEC_DATE)) LEC_DATE = '';   // 사라진 날짜 방어
    if (!dates.length) { box.innerHTML = ''; return; }
    box.innerHTML = `<span class="lec-date-cap">일정별</span>`
        + `<button class="lec-date-btn ${LEC_DATE === '' ? 'active' : ''}" onclick="setLecDate('')">전체 ${baseList.length}</button>`
        + dates.map(d => {
            const n = baseList.filter(l => dateMatch(l, d, placedMap)).length;
            return `<button class="lec-date-btn ${LEC_DATE === d ? 'active' : ''}" onclick="setLecDate('${d}')">${escapeHtml(lecDayLabel(d))} ${n}</button>`;
        }).join('');
}
window.setLecDate = function (d) { LEC_DATE = d; renderPool(); };

/* ---------- 목록 렌더 ---------- */
// 강의의 대표 연자 이름(정렬 키) — 첫 연자, 마스터(최신) 이름 우선. 연자 없으면 맨 뒤로.
function lecSpeakerKey(l) {
    const s = (l.speakers || [])[0];
    if (!s) return '￿';
    const m = s.id && window.Masters && Masters.speaker && Masters.speaker(s.id);
    return (m && m.nameKo) || s.nameKo || (m && m.nameEn) || s.nameEn || '￿';
}
// 정렬: 연자순(speakerAsc/Desc)은 자체 처리, 그 외(제목/등록순)는 공용 sortList
function sortPool(list, mode) {
    if (mode === 'speakerAsc' || mode === 'speakerDesc') {
        const a = list.slice();
        a.sort((x, y) => {
            let c = lecSpeakerKey(x).localeCompare(lecSpeakerKey(y), 'ko');
            if (c === 0) c = (x.titleKo || '').localeCompare(y.titleKo || '', 'ko');   // 동점은 제목순
            return mode === 'speakerDesc' ? -c : c;
        });
        return a;
    }
    return sortList(list, mode, 'titleKo');
}

// 상단 검색어·분류까지 적용한 강의 (헤더 필터 선택지의 기준)
function searchedPool() {
    const q = document.getElementById('lecSearch').value.trim().toLowerCase();
    const cat = document.getElementById('catFilter').value;

    let baseList = sortPool(POOL, LEC_SORT);
    if (cat) baseList = baseList.filter(l => (l.categories || []).includes(cat));
    if (q) baseList = baseList.filter(l => {
        const hay = [l.titleKo, l.titleEn, ...(l.tags || []), ...(l.categories || []), ...(l.types || []),
        ...((l.speakers || []).map(s => s.nameKo + ' ' + s.nameEn)), l.partnerKo, l.productKo]
            .join(' ').toLowerCase();
        return hay.includes(q);
    });
    return baseList;
}

function renderPool() {
    const placedMap = placedRoomsMap();
    // 기준집합(baseList): 검색·분류·헤더 필터만 반영 (일정/미배치/중복 토글과 무관) → 모든 개수의 기준
    const baseList = LectureFilters.filter(searchedPool(), lfContext(placedMap));
    LectureFilters.refresh();

    renderDateFilter(baseList, placedMap);
    renderOrphanBanner();   // 풀에 없는 배치 강의(고아) 안내 — 목록이 비어도 항상 표시

    // 실제 표시 목록: 기준집합 + 일정/미배치/중복 토글
    let list = baseList.slice();
    if (LEC_DATE) list = list.filter(l => dateMatch(l, LEC_DATE, placedMap));
    if (LEC_DUP_ONLY) list = list.filter(l => (placedMap[l.id] || []).length >= 2);
    if (LEC_UNPLACED_ONLY) list = list.filter(l => !placedMap[l.id]);

    // 개수는 검색 반영 기준집합에서 (일정/토글과 무관)
    const dupCount = baseList.filter(l => (placedMap[l.id] || []).length >= 2).length;
    const unplacedCount = baseList.filter(l => !placedMap[l.id]).length;
    document.getElementById('lecCount').textContent = baseList.length;
    const unpBtn = document.getElementById('unplacedFilterBtn');
    if (unpBtn) {
        unpBtn.textContent = `⬜ 미배치 ${unplacedCount}`;
        unpBtn.classList.toggle('active', LEC_UNPLACED_ONLY);
        unpBtn.style.display = (unplacedCount || LEC_UNPLACED_ONLY) ? '' : 'none';
    }
    const dupBtn = document.getElementById('dupFilterBtn');
    if (dupBtn) {
        dupBtn.textContent = `🔴 중복배치 ${dupCount}`;
        dupBtn.classList.toggle('active', LEC_DUP_ONLY);
        dupBtn.style.display = (dupCount || LEC_DUP_ONLY) ? '' : 'none';
    }

    const body = document.getElementById('poolBody');
    if (!list.length) {
        body.innerHTML = `<tr><td colspan="7" style="text-align:center;color:var(--text-dim);padding:40px">
            ${POOL.length ? '검색/필터 결과가 없습니다.' : '등록된 강의가 없습니다. <b>+ 강의 등록</b>으로 추가하세요.'}</td></tr>`;
        return;
    }
    body.innerHTML = list.map(l => {
        const cats = (l.categories || []).map(c => `<span class="chip cat">${escapeHtml(c)}</span>`).join('');
        const tags = (l.tags || []).map(t => `<span class="chip tag">${escapeHtml(t)}</span>`).join('');
        const types = (l.types || []).map(t => `<span class="chip type">${escapeHtml(t)}</span>`).join('');
        const memoHtml = l.memo ? `<div class="lec-memo" title="메모">📝 ${escapeHtml(l.memo)}</div>` : '';
        const spk = (l.speakers || []).map(s => `<span class="spk-name">${escapeHtml(s.nameKo || s.nameEn)}</span>`).join(', ') || '<span class="dim">-</span>';
        const pp = [l.partnerKo, l.productKo].filter(Boolean).map(escapeHtml).join(' · ') || '<span class="dim">-</span>';
        const spots = placedMap[l.id] || [];
        const isDup = spots.length >= 2;
        const placeCell = spots.length
            ? `<div class="place-rooms">${spots.map(s => `<span class="room-chip clickable" title="시간표에서 보기 · ${escapeHtml(s.session)}${s.date ? ' · ' + escapeHtml(s.date) : ''}" onclick="gotoTimetable('${s.roomId}','${s.lecId}')">📍 ${escapeHtml(s.room)}</span>`).join('')}</div>
               <span class="badge ${isDup ? 'badge-dup' : 'badge-ended'}" style="margin-top:4px" title="${isDup ? '같은 강의가 여러 곳에 배치됨' : ''}">${isDup ? '배치/중복' : '배치됨'}</span>`
            : '<span class="badge badge-upcoming">미배치</span>';
        return `
        <tr class="${isDup ? 'lec-dup-row' : ''}" data-lec="${escapeHtml(l.id)}">
            <td data-label="제목"><b>${escapeHtml(l.titleKo || '(제목 없음)')}</b> ${titleEditBadge(CONF_ID, l)}${l.titleEn ? `<div class="dim" style="font-size:0.8rem">${escapeHtml(l.titleEn)}</div>` : ''}</td>
            <td data-label="분류·태그"><div class="chips" style="margin:0">${types || ''}${cats || ''}${tags || ''}</div>${memoHtml}</td>
            <td data-label="연자">${spk}</td>
            <td data-label="파트너·제품" class="dim" style="font-size:0.82rem">${pp}</td>
            <td data-label="시간" style="text-align:center">${l.duration || 0}분</td>
            <td data-label="배치" style="text-align:center">${placeCell}</td>
            <td data-label="관리">
                <div class="row-actions">
                    <button class="btn btn-sm" onclick="editLecture('${l.id}')">수정</button>
                    <button class="btn btn-sm" onclick="openMoveLecModal('${l.id}')">다른 행사로</button>
                    <button class="btn btn-sm btn-danger-ghost" onclick="deleteLecture('${l.id}')">삭제</button>
                </div>
            </td>
        </tr>`;
    }).join('');
}

/* ---------- 고아(orphan) 배치 강의 ----------
   강의 풀에서 삭제됐지만 시간표 배치(사본)가 남아 있는 강의.
   → 시간표엔 보이는데 강의관리 목록엔 없어 수정이 안 되는 상황을 복구한다.
   lectureId 를 그대로 유지해 '풀로 복원'하면 배치본과 다시 연결된다.           */
function orphanPlacements() {
    const poolIds = new Set(POOL.map(l => l.id));
    const byId = new Map();   // lectureId -> { lectureId, snap, spots:[{room,session}] }
    Object.values(CONF_ROOMS || {}).forEach(room => {
        Object.values(room.sessions || {}).forEach(session => {
            Object.values(session.lectures || {}).forEach(lec => {
                const lid = lec && lec.lectureId;
                if (!lid || lec.isBreak || lec.isPanel) return;   // 휴식/패널은 풀 강의가 아님
                if (poolIds.has(lid)) return;                      // 풀에 있으면 정상
                if (!byId.has(lid)) byId.set(lid, { lectureId: lid, snap: lec, spots: [] });
                byId.get(lid).spots.push({ room: room.name || '룸', session: session.name || '' });
            });
        });
    });
    return [...byId.values()];
}

function renderOrphanBanner() {
    const el = document.getElementById('orphanBanner');
    if (!el) return;
    const orphans = orphanPlacements();
    if (!orphans.length) { el.style.display = 'none'; el.innerHTML = ''; return; }
    el.style.display = '';
    const rows = orphans.map(o => {
        const s = o.snap;
        const title = escapeHtml(s.titleKo || s.titleEn || '(제목 없음)');
        const spk = (s.speakers || []).map(x => escapeHtml(x.nameKo || x.nameEn)).join(', ') || '<span class="dim">연자 미지정</span>';
        const where = o.spots.map(w => escapeHtml(w.room + (w.session ? ' · ' + w.session : ''))).join(' / ');
        return `<div class="orphan-row">
            <div class="orphan-info"><b>${title}</b><div class="dim" style="font-size:0.8rem">연자: ${spk} · 📍 ${where}</div></div>
            <button class="btn btn-sm btn-primary" onclick="restoreOrphan('${o.lectureId}')">풀로 복원</button>
        </div>`;
    }).join('');
    el.innerHTML = `
        <div class="orphan-head">
            <div>⚠ 시간표엔 있으나 강의관리 목록엔 없는 강의 <b>${orphans.length}</b>건</div>
            <button class="btn btn-sm" onclick="restoreAllOrphans()">전체 복원</button>
        </div>
        <div class="orphan-desc">강의 풀에서 삭제됐지만 시간표 배치가 남은 강의입니다. <b>풀로 복원</b>하면 여기 목록에 나타나 연자·내용을 수정할 수 있고, 시간표 배치본과도 다시 연결됩니다.</div>
        <div class="orphan-list">${rows}</div>`;
}

// 배치 사본(snapshot)으로 풀 강의 데이터를 복원 구성 (같은 lectureId 유지)
function orphanToPoolData(snap, order) {
    return {
        titleKo: snap.titleKo || '', titleEn: snap.titleEn || '',
        duration: Number(snap.duration) || 0,
        categories: snap.categories || [], tags: snap.tags || [], types: snap.types || [],
        speakers: (snap.speakers || []).map(x => ({
            id: x.id || '', nameKo: x.nameKo || '', nameEn: x.nameEn || '',
            affiliationKo: x.affiliationKo || '', affiliationEn: x.affiliationEn || ''
        })),
        partnerId: snap.partnerId || '', partnerKo: snap.partnerKo || '', partnerEn: snap.partnerEn || '',
        productKo: snap.productKo || '', productEn: snap.productEn || '',
        productCategory: snap.productCategory || '', productDesc: snap.productDesc || '',
        memo: snap.memo || '',
        order: order,
        restoredFromPlacement: true,
        createdAt: firebase.database.ServerValue.TIMESTAMP,
        updatedAt: firebase.database.ServerValue.TIMESTAMP
    };
}

window.restoreOrphan = function (lectureId) {
    if (!AdminAuth.requireEdit()) return;
    const o = orphanPlacements().find(x => x.lectureId === lectureId);
    if (!o) { renderPool(); return; }
    const data = orphanToPoolData(o.snap, POOL.length);
    const confTitle = (CONFS.find(c => c.id === CONF_ID) || {}).title || '';
    adminConfRef().child('lecturePool/' + lectureId).set(data)
        .then(() => {
            logActivity('create', 'lecture', `강의 "${data.titleKo}" 풀로 복원(시간표 배치본)`, { confId: CONF_ID, confTitle, entityId: lectureId });
            Toast.success('강의 풀로 복원되었습니다. 이제 목록에서 수정할 수 있어요.');
        })
        .catch(e => Toast.error('복원 실패: ' + e.message));
};

window.restoreAllOrphans = async function () {
    if (!AdminAuth.requireEdit()) return;
    const orphans = orphanPlacements();
    if (!orphans.length) return;
    const ok = await confirmDialog(`시간표에만 있는 강의 ${orphans.length}건을 모두 강의 풀로 복원할까요?`, { okText: '복원' });
    if (!ok) return;
    const updates = {};
    orphans.forEach((o, i) => { updates['lecturePool/' + o.lectureId] = orphanToPoolData(o.snap, POOL.length + i); });
    const confTitle = (CONFS.find(c => c.id === CONF_ID) || {}).title || '';
    adminConfRef().update(updates)
        .then(() => {
            logActivity('create', 'lecture', `시간표에만 있던 강의 ${orphans.length}건 풀로 복원`, { confId: CONF_ID, confTitle });
            Toast.success(`${orphans.length}건을 강의 풀로 복원했습니다.`);
        })
        .catch(e => Toast.error('복원 실패: ' + e.message));
};

/* ---------- 분류 셀렉트 + 힌트 ---------- */
let partnerDraft = null;  // 선택된 파트너사 {id,nameKo,nameEn}

function populateMasterSelects() {
    document.getElementById('lecCatSelect').innerHTML = productCategoryOptions('').replace('제품분류 선택', '분류 선택');
    document.getElementById('lecSpeakerHint').innerHTML = Masters.speakers.length ? '' :
        `<div class="master-empty-hint">등록된 연자가 없습니다. <a href="speakers.html" target="_blank">연자 관리</a>에서 먼저 등록하세요.</div>`;
    document.getElementById('lecPartnerHint').innerHTML = Masters.partners.length ? '' :
        `<div class="master-empty-hint">등록된 파트너사가 없습니다. <a href="partners.html" target="_blank">파트너사 관리</a>에서 먼저 등록하세요.</div>`;
}
document.addEventListener('masters-change', () => {
    if (document.getElementById('lectureModal').classList.contains('open')) populateMasterSelects();
});

/* ---------- 타이핑 검색 자동완성 ---------- */
function setupAutocomplete(input, listEl, getItems, onPick) {
    let items = [], active = -1;
    const close = () => { listEl.classList.remove('open'); listEl.innerHTML = ''; active = -1; items = []; };
    const highlight = () => [...listEl.children].forEach((c, i) => c.classList.toggle('active', i === active));
    const render = () => {
        items = getItems(input.value.trim()).slice(0, 8);
        if (!items.length) { listEl.innerHTML = '<div class="ac-empty">일치하는 항목이 없습니다.</div>'; listEl.classList.add('open'); active = -1; return; }
        active = 0;
        listEl.innerHTML = items.map((it, i) => `<div class="ac-item ${i === 0 ? 'active' : ''}" data-i="${i}">${it.label}</div>`).join('');
        listEl.classList.add('open');
    };
    const pick = i => { if (items[i]) { onPick(items[i].value); input.value = ''; close(); } };
    input.addEventListener('focus', render);
    input.addEventListener('input', render);
    input.addEventListener('keydown', e => {
        if (!listEl.classList.contains('open')) return;
        if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(active + 1, items.length - 1); highlight(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(active - 1, 0); highlight(); }
        else if (e.key === 'Enter') { e.preventDefault(); if (active >= 0) pick(active); }
        else if (e.key === 'Escape') { close(); }
    });
    listEl.addEventListener('mousedown', e => {
        const it = e.target.closest('.ac-item'); if (!it) return;
        e.preventDefault(); pick(Number(it.dataset.i));
    });
    input.addEventListener('blur', () => setTimeout(close, 150));
}

function addSpeakerToDraft(s) {
    if (spkDraft.find(x => x.id === s.id && s.id)) { Toast.info('이미 추가된 연자입니다.'); return; }
    if (spkDraft.find(x => (x.nameKo || '') === (s.nameKo || '') && x.nameKo)) { Toast.info('이미 추가된 연자입니다.'); return; }
    spkDraft.push({ id: s.id || '', nameKo: s.nameKo || '', nameEn: s.nameEn || '', affiliationKo: s.affiliationKo || '', affiliationEn: s.affiliationEn || '' });
    renderSpeakerChips();
}

setupAutocomplete(
    document.getElementById('lecSpeakerInput'),
    document.getElementById('lecSpeakerAc'),
    q => {
        const ql = q.toLowerCase();
        const items = Masters.speakers
            .filter(s => [s.nameKo, s.nameEn, s.affiliationKo, s.affiliationEn].join(' ').toLowerCase().includes(ql))
            .map(s => ({ label: `${escapeHtml(s.nameKo || '')} <span class="sub">${escapeHtml(s.nameEn || '')}${s.affiliationKo ? ' · ' + escapeHtml(s.affiliationKo) : ''}</span>`, value: { type: 'existing', s } }));
        const exact = Masters.speakers.some(s => (s.nameKo || '').toLowerCase() === ql || (s.nameEn || '').toLowerCase() === ql);
        if (q && !exact) items.push({ label: `➕ "<b>${escapeHtml(q)}</b>" 새 연자로 등록`, value: { type: 'new', name: q } });
        return items;
    },
    async val => {
        if (val.type === 'existing') { addSpeakerToDraft(val.s); return; }
        const name = (val.name || '').trim();
        if (!name) return;
        const ok = await confirmDialog(`"${name}" 연자가 목록에 없습니다.\n새 연자로 등록할까요? (연자 관리 목록에도 추가됩니다)`, { okText: '등록' });
        if (!ok) return;
        const id = uuid();
        const sdata = { nameKo: name, nameEn: '', affiliationKo: '', affiliationEn: '', order: Masters.speakers.length, createdAt: firebase.database.ServerValue.TIMESTAMP };
        database.ref('/adminSpeakers/' + id).set(sdata)
            .then(() => { addSpeakerToDraft({ id, ...sdata }); Toast.success(`"${name}" 연자를 등록했습니다. (연자 관리에서 소속·영문명 보완 가능)`); })
            .catch(e => Toast.error('연자 등록 실패: ' + e.message));
    }
);
function setPartner(p) {
    partnerDraft = { id: p.id, nameKo: p.nameKo || '', nameEn: p.nameEn || '' };
    renderPartnerChosen();
    loadProducts(Masters.partner(p.id));
}
setupAutocomplete(
    document.getElementById('lecPartnerInput'),
    document.getElementById('lecPartnerAc'),
    q => {
        const ql = q.toLowerCase();
        const items = Masters.partners
            .filter(p => [p.nameKo, p.nameEn].join(' ').toLowerCase().includes(ql))
            .map(p => ({ label: `${escapeHtml(p.nameKo || '')} <span class="sub">${escapeHtml(p.nameEn || '')}</span>`, value: { type: 'existing', p } }));
        const exact = Masters.partners.some(p => (p.nameKo || '').toLowerCase() === ql || (p.nameEn || '').toLowerCase() === ql);
        if (q && !exact) items.push({ label: `➕ "<b>${escapeHtml(q)}</b>" 새 파트너사로 등록`, value: { type: 'new', name: q } });
        return items;
    },
    async val => {
        if (val.type === 'existing') { setPartner(val.p); return; }
        const name = (val.name || '').trim();
        if (!name) return;
        const ok = await confirmDialog(`"${name}" 파트너사가 목록에 없습니다.\n새 파트너사로 등록할까요? (파트너사 관리 목록에도 추가되며, 제품은 거기서 추가)`, { okText: '등록' });
        if (!ok) return;
        const id = uuid();
        const pdata = { nameKo: name, nameEn: '', products: [], order: Masters.partners.length, createdAt: firebase.database.ServerValue.TIMESTAMP };
        database.ref('/adminPartners/' + id).set(pdata)
            .then(() => { setPartner({ id, ...pdata }); Toast.success(`"${name}" 파트너사를 등록했습니다. (파트너사 관리에서 제품 추가 가능)`); })
            .catch(e => Toast.error('파트너사 등록 실패: ' + e.message));
    }
);

let LEC_PRODUCTS = [];   // 현재 파트너사 제품 배열 (선택 인덱스 기준)
function loadProducts(partner) {
    const products = (partner && Array.isArray(partner.products)) ? partner.products : [];
    LEC_PRODUCTS = products;
    const sel = document.getElementById('lecProductSelect');
    sel.innerHTML = '<option value="">-- 제품 선택 --</option>' +
        products.map((pr, i) => `<option value="${i}">${escapeHtml(pr.nameKo || pr.nameEn || '')}</option>`).join('');
    sel.disabled = !products.length;
}

/* ---------- 새 제품 등록 (파트너사 관리 제품 입력과 동일 양식 → /adminPartners 연동) ---------- */
window.openNewProductModal = function () {
    if (!AdminAuth.requireEdit()) return;
    if (!partnerDraft || !partnerDraft.id) { Toast.warning('먼저 파트너사를 선택하세요. 제품은 파트너사에 소속됩니다.'); return; }
    document.getElementById('lecProdPartnerName').textContent = `파트너사: ${partnerDraft.nameKo || partnerDraft.nameEn || ''}`;
    document.getElementById('lpNameKo').value = '';
    document.getElementById('lpNameEn').value = '';
    document.getElementById('lpCat').innerHTML = productCategoryOptions('');
    document.getElementById('lpDesc').value = '';
    document.getElementById('lecProdModal').classList.add('open');
    setTimeout(() => document.getElementById('lpNameKo').focus(), 50);
};
window.closeNewProductModal = function () { document.getElementById('lecProdModal').classList.remove('open'); };
window.saveNewProduct = function () {
    if (!AdminAuth.requireEdit()) return;
    const pid = partnerDraft && partnerDraft.id;
    if (!pid) { Toast.warning('파트너사를 먼저 선택하세요.'); return; }
    const nameKo = document.getElementById('lpNameKo').value.trim();
    const nameEn = document.getElementById('lpNameEn').value.trim();
    if (!nameKo && !nameEn) { Toast.warning('제품명을 입력하세요.'); return; }
    const prod = {
        nameKo, nameEn,
        category: document.getElementById('lpCat').value || '',
        description: document.getElementById('lpDesc').value.trim()
    };
    const ref = database.ref('/adminPartners/' + pid + '/products');
    ref.once('value').then(s => {
        const cur = s.val();
        const arr = Array.isArray(cur) ? cur.slice() : (cur ? Object.values(cur) : []);
        arr.push(prod);
        const newIdx = arr.length - 1;
        return ref.set(arr).then(() => newIdx);
    }).then(newIdx => {
        logActivity('update', 'partner', `파트너사 제품 "${nameKo || nameEn}" 추가`, { entityId: pid });
        // 방금 저장한 배열 기준으로 제품 목록 즉시 갱신 + 새 제품 선택 (Masters 갱신 지연 무관)
        return database.ref('/adminPartners/' + pid).once('value').then(ps => {
            loadProducts(ps.val() || {});
            const sel = document.getElementById('lecProductSelect');
            sel.value = String(newIdx);
        });
    }).then(() => {
        closeNewProductModal();
        Toast.success(`제품 "${nameKo || nameEn}" 추가 후 선택했습니다. (파트너사 관리에도 반영)`);
    }).catch(e => Toast.error('제품 추가 실패: ' + e.message));
};
function renderPartnerChosen() {
    document.getElementById('lecPartnerChosen').innerHTML = partnerDraft
        ? `<span class="chip">${escapeHtml(partnerDraft.nameKo || partnerDraft.nameEn)}<span class="x" onclick="clearPartner()">×</span></span>` : '';
}
window.clearPartner = function () { partnerDraft = null; renderPartnerChosen(); loadProducts(null); };

/* ---------- 분류/태그/연자 칩 ---------- */
window.addCategory = function () {
    const v = document.getElementById('lecCatSelect').value;
    if (!v) return;
    if (!catDraft.includes(v)) { catDraft.push(v); renderCatChips(); }
    document.getElementById('lecCatSelect').value = '';
};
function renderCatChips() {
    document.getElementById('lecCatChips').innerHTML = catDraft.map((c, i) =>
        `<span class="chip cat">${escapeHtml(c)}<span class="x" onclick="removeCategory(${i})">×</span></span>`).join('');
}
window.removeCategory = function (i) { catDraft.splice(i, 1); renderCatChips(); };

document.getElementById('lecTagInput').addEventListener('keydown', e => {
    if (e.key === 'Enter') {
        e.preventDefault();
        const v = e.target.value.trim();
        if (v && !tagDraft.includes(v)) { tagDraft.push(v); renderTagChips(); }
        e.target.value = '';
    }
});
function renderTagChips() {
    document.getElementById('lecTagChips').innerHTML = tagDraft.map((t, i) =>
        `<span class="chip tag">${escapeHtml(t)}<span class="x" onclick="removeTag(${i})">×</span></span>`).join('');
}
window.removeTag = function (i) { tagDraft.splice(i, 1); renderTagChips(); };

function renderSpeakerChips() {
    document.getElementById('lecSpeakerChips').innerHTML = spkDraft.map((s, i) =>
        `<span class="chip">${escapeHtml(s.nameKo || s.nameEn)}<span class="x" onclick="removeSpeaker(${i})">×</span></span>`).join('');
}
window.removeSpeaker = function (i) { spkDraft.splice(i, 1); renderSpeakerChips(); };

/* ---------- 등록/수정 모달 ---------- */
window.openLectureModal = function () {
    if (!AdminAuth.requireEdit()) return;
    if (!CONF_ID) { Toast.warning('먼저 행사를 선택하세요.'); return; }
    LEC_EDIT_ID = null;
    document.getElementById('lecModalTitle').textContent = '강의 등록';
    populateMasterSelects();
    document.getElementById('lecTitleKo').value = '';
    document.getElementById('lecTitleEn').value = '';
    document.getElementById('lecMemo').value = '';
    document.getElementById('lecMemoPublic').checked = false;
    document.getElementById('lecDuration').value = 20;
    catDraft = []; tagDraft = []; spkDraft = []; partnerDraft = null;
    setTypes([]);
    renderCatChips(); renderTagChips(); renderSpeakerChips(); renderPartnerChosen();
    loadProducts(null);
    document.getElementById('lecTagInput').value = '';
    document.getElementById('lecSpeakerInput').value = '';
    document.getElementById('lecPartnerInput').value = '';
    document.getElementById('lectureModal').classList.add('open');
    setTimeout(() => document.getElementById('lecTitleKo').focus(), 50);
};

window.editLecture = function (id) {
    if (!AdminAuth.requireEdit()) return;
    const l = POOL.find(x => x.id === id);
    if (!l) return;
    LEC_EDIT_ID = id;
    document.getElementById('lecModalTitle').textContent = '강의 수정';
    populateMasterSelects();
    document.getElementById('lecTitleKo').value = l.titleKo || '';
    document.getElementById('lecTitleEn').value = l.titleEn || '';
    document.getElementById('lecMemo').value = l.memo || '';
    document.getElementById('lecMemoPublic').checked = !!l.memoPublic;
    document.getElementById('lecDuration').value = l.duration ?? 20;
    catDraft = [...(l.categories || [])];
    tagDraft = [...(l.tags || [])];
    setTypes(l.types || []);
    spkDraft = (l.speakers || []).map(s => ({ ...s }));
    partnerDraft = l.partnerId ? { id: l.partnerId, nameKo: l.partnerKo || '', nameEn: l.partnerEn || '' } : null;
    renderCatChips(); renderTagChips(); renderSpeakerChips(); renderPartnerChosen();
    const p = l.partnerId ? Masters.partner(l.partnerId) : null;
    loadProducts(p);
    if (p && Array.isArray(p.products) && (l.productKo || l.productEn)) {
        const idx = p.products.findIndex(pr => (pr.nameKo || '') === (l.productKo || '') && (pr.nameEn || '') === (l.productEn || ''));
        if (idx >= 0) document.getElementById('lecProductSelect').value = String(idx);
    }
    document.getElementById('lecTagInput').value = '';
    document.getElementById('lecSpeakerInput').value = '';
    document.getElementById('lecPartnerInput').value = '';
    document.getElementById('lectureModal').classList.add('open');
};

window.closeLectureModal = function () { document.getElementById('lectureModal').classList.remove('open'); embedNotify({ type: 'close' }); };

function buildLectureData() {
    const pid = partnerDraft ? partnerDraft.id : '';
    const partner = pid ? Masters.partner(pid) : null;
    let productKo = '', productEn = '', productCategory = '', productDesc = '';
    if (partner) {
        const idx = document.getElementById('lecProductSelect').value;
        // 화면에 표시된 제품 목록(LEC_PRODUCTS) 기준 — 방금 추가한 제품도 즉시 반영됨
        const products = (LEC_PRODUCTS && LEC_PRODUCTS.length) ? LEC_PRODUCTS : (Array.isArray(partner.products) ? partner.products : []);
        if (idx !== '' && products[Number(idx)]) {
            const pr = products[Number(idx)];
            productKo = pr.nameKo || ''; productEn = pr.nameEn || '';
            productCategory = pr.category || ''; productDesc = pr.description || '';
        }
    }
    // 입력 중이던 태그 반영
    const pendingTag = document.getElementById('lecTagInput').value.trim();
    if (pendingTag && !tagDraft.includes(pendingTag)) tagDraft.push(pendingTag);

    return {
        titleKo: document.getElementById('lecTitleKo').value.trim(),
        titleEn: document.getElementById('lecTitleEn').value.trim(),
        memo: document.getElementById('lecMemo').value.trim(),
        memoPublic: document.getElementById('lecMemoPublic').checked,   // 메모 홈페이지 공개 여부(기본 false)
        duration: Number(document.getElementById('lecDuration').value) || 0,
        categories: [...catDraft],
        tags: [...tagDraft],
        types: selectedTypes(),
        speakers: spkDraft.map(s => ({ id: s.id || '', nameKo: s.nameKo || '', nameEn: s.nameEn || '', affiliationKo: s.affiliationKo || '', affiliationEn: s.affiliationEn || '' })),
        partnerId: pid || '',
        partnerKo: partner ? (partner.nameKo || '') : (partnerDraft ? partnerDraft.nameKo : ''),
        partnerEn: partner ? (partner.nameEn || '') : (partnerDraft ? partnerDraft.nameEn : ''),
        productKo, productEn, productCategory, productDesc
    };
}

window.saveLecture = function () {
    if (!AdminAuth.requireEdit()) return;
    const data = buildLectureData();
    if (!data.titleKo) { Toast.warning('강의 제목(국문)을 입력하세요.'); return; }
    data.updatedAt = firebase.database.ServerValue.TIMESTAMP;

    const confTitle = (CONFS.find(c => c.id === CONF_ID) || {}).title || '';
    if (LEC_EDIT_ID) {
        adminConfRef().child('lecturePool/' + LEC_EDIT_ID).update(data)
            .then(() => {
                propagateToPlacements(LEC_EDIT_ID, data);
                logActivity('update', 'lecture', `강의 "${data.titleKo}" 수정`, { confId: CONF_ID, confTitle, entityId: LEC_EDIT_ID });
                Toast.success('저장되었습니다.'); closeLectureModal();
            })
            .catch(e => Toast.error('저장 실패: ' + e.message));
    } else {
        data.order = POOL.length;
        data.createdAt = firebase.database.ServerValue.TIMESTAMP;
        const id = uuid();
        adminConfRef().child('lecturePool/' + id).set(data)
            .then(() => {
                logActivity('create', 'lecture', `강의 "${data.titleKo}" 등록`, { confId: CONF_ID, confTitle, entityId: id });
                embedNotify({ type: 'saved', partnerId: data.partnerId || '', titleKo: data.titleKo || '' });
                Toast.success('강의가 등록되었습니다.'); closeLectureModal();
            })
            .catch(e => Toast.error('등록 실패: ' + e.message));
    }
};

/* ============================================================
   📋 붙여넣기로 강의 일괄 등록 — 텍스트/캡처를 AI가 읽어 자동 인식 (실패 시 간이 파서 폴백)
   (이사 등 비전문 사용자용: 붙여넣기/캡처 → 분석 → 미리보기 확인 → 등록)
   ============================================================ */
let PASTE_FILES = [];   // { name, mediaType, data(base64), previewUrl }

window.openPasteModal = function () {
    if (!AdminAuth.requireEdit()) return;
    if (!CONF_ID) { Toast.warning('먼저 행사를 선택하세요.'); return; }
    document.getElementById('pasteBox').value = '';
    document.getElementById('pastePreview').innerHTML = '';
    document.getElementById('pasteCommitBtn').style.display = 'none';
    PASTE_FILES = []; renderPasteFiles();
    buildPastePartnerDatalist();   // 기존 참여사 자동완성 목록
    document.getElementById('pasteModal').classList.add('open');
    setupPastePaste();
    setTimeout(() => document.getElementById('pasteBox').focus(), 50);
};
window.closePasteModal = function () { document.getElementById('pasteModal').classList.remove('open'); };

/* ---------- 캡처/PDF 첨부 ---------- */
const PASTE_MAX_FILES = 10, PASTE_MAX_EDGE = 1568;
function pasteReadDataUrl(file) { return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); }); }
function pasteShrink(dataUrl) {
    return new Promise(res => {
        const img = new Image();
        img.onload = () => { const sc = Math.min(1, PASTE_MAX_EDGE / Math.max(img.width, img.height)); const c = document.createElement('canvas'); c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); res(c.toDataURL('image/jpeg', 0.9)); };
        img.onerror = () => res(dataUrl); img.src = dataUrl;
    });
}
window.handlePasteFiles = async function (fileList) {
    for (const file of Array.from(fileList || [])) {
        if (PASTE_FILES.length >= PASTE_MAX_FILES) { Toast.warning(`파일은 ${PASTE_MAX_FILES}개까지`); break; }
        const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
        const isImg = /^image\//.test(file.type);
        if (!isPdf && !isImg) { Toast.warning(`${file.name}: 이미지·PDF만 가능`); continue; }
        let dataUrl = await pasteReadDataUrl(file); let mt = isPdf ? 'application/pdf' : file.type;
        if (isImg) { dataUrl = await pasteShrink(dataUrl); mt = 'image/jpeg'; }
        PASTE_FILES.push({ name: file.name || '캡처', mediaType: mt, data: dataUrl.split(',')[1], previewUrl: isImg ? dataUrl : '' });
    }
    renderPasteFiles();
};
window.removePasteFile = function (i) { PASTE_FILES.splice(i, 1); renderPasteFiles(); };
window.renderPasteFiles = function () {
    const box = document.getElementById('pasteFiles'); if (!box) return;
    box.innerHTML = PASTE_FILES.map((f, i) => `<span style="display:inline-flex;align-items:center;gap:4px;background:#fff;border:1px solid var(--border);border-radius:8px;padding:2px 6px;font-size:0.75rem">${f.previewUrl ? `<img src="${f.previewUrl}" style="width:22px;height:22px;object-fit:cover;border-radius:4px">` : '📄'}${escapeHtml(f.name.length > 16 ? f.name.slice(0, 16) + '…' : f.name)}<button type="button" onclick="removePasteFile(${i})" style="border:none;background:none;cursor:pointer;color:#999">×</button></span>`).join('');
};
let _pastePasteBound = false;
function setupPastePaste() {
    if (_pastePasteBound) return; _pastePasteBound = true;
    const ta = document.getElementById('pasteBox'); if (!ta) return;
    ta.addEventListener('paste', e => {
        const imgs = Array.from((e.clipboardData && e.clipboardData.items) || []).filter(it => it.kind === 'file').map(it => it.getAsFile()).filter(Boolean);
        if (imgs.length) { e.preventDefault(); handlePasteFiles(imgs); }
    });
}

// 줄이 '국문/영문' 구분 표시인지 판별 (+ 같은 줄 뒤에 붙은 내용 반환)
function pasteMarkType(line) {
    const t = (line || '').trim();
    let m;
    if ((m = t.match(/^(?:국문|한글)\s*[:：]?\s*(.*)$/))) return { type: 'ko', inline: (m[1] || '').trim() };
    if ((m = t.match(/^(?:영문|영어)\s*[:：]?\s*(.*)$/))) return { type: 'en', inline: (m[1] || '').trim() };
    if ((m = t.match(/^(?:ko|korean)\s*[:：]\s*(.*)$/i))) return { type: 'ko', inline: (m[1] || '').trim() };
    if ((m = t.match(/^(?:en|eng|english)\s*[:：]\s*(.*)$/i))) return { type: 'en', inline: (m[1] || '').trim() };
    return null;
}
function pasteClean(arr) {
    let a = (arr || []).map(x => (x || '').replace(/\s+$/, ''));
    while (a.length && a[0].trim() === '') a.shift();
    while (a.length && a[a.length - 1].trim() === '') a.pop();
    a = a.map(x => { const t = x.replace(/^\s+/, ''); return t.replace(/^[\-•·▪●*]\s*/, '- '); });   // 글머리 기호 정규화
    const out = []; let prevBlank = false;
    a.forEach(x => { const b = x.trim() === ''; if (b && prevBlank) return; out.push(b ? '' : x); prevBlank = b; });
    return out.join('\n').trim();
}
const PASTE_SPK_MARK = /^(?:연자|발표자|강연자|speaker)\s*[:：]\s*(.+)$/i;
function pasteStripCompany(s) {
    // "솔타 메디칼 - 2부스 참여" → "솔타 메디칼" (뒤 꼬리·괄호 제거)
    let t = String(s || '').split(/\s[-–—]\s/)[0];
    t = t.replace(/\s*[\-–—]?\s*\d+\s*부스.*$/, '').replace(/\s*\(.*?\)\s*$/, '');
    return t.trim();
}
function parsePasted(text) {
    const lines = (text || '').replace(/\r/g, '').split('\n').map(l => l.replace(/\s+$/, ''));
    const marks = [];
    lines.forEach((l, i) => { const mk = pasteMarkType(l); if (mk) marks.push({ i, ...mk }); });
    const koMarks = marks.filter(m => m.type === 'ko');
    if (!koMarks.length) return [];
    // ko 마커 위의 '머리 블록'(회사·연자) 시작 인덱스 + 회사/연자 추출
    const header = (koI, regionStart) => {
        let i = koI - 1;
        while (i >= regionStart && lines[i].trim() === '') i--;
        let top = koI; const block = [];
        while (i >= regionStart && lines[i].trim() !== '') { block.unshift(lines[i]); top = i; i--; }
        let company = '', speaker = '', booth = 0;
        block.forEach(l => {
            const sm = l.match(PASTE_SPK_MARK);
            if (sm) { if (!speaker) speaker = sm[1].trim(); }
            else if (!pasteMarkType(l) && !company) {
                const bm = l.match(/(\d+)\s*부스/); if (bm) booth = Number(bm[1]);
                company = pasteStripCompany(l);
            }
        });
        return { top, company, speaker, booth };
    };
    const result = [];
    koMarks.forEach((ko, idx) => {
        const prevKo = koMarks[idx - 1], nextKo = koMarks[idx + 1];
        const h = header(ko.i, prevKo ? prevKo.i + 1 : 0);
        const enMark = marks.find(m => m.type === 'en' && m.i > ko.i && (!nextKo || m.i < nextKo.i));
        const nextTop = nextKo ? header(nextKo.i, ko.i + 1).top : lines.length;   // 다음 강의 머리블록 시작 = 이 강의 끝
        const koEnd = enMark ? enMark.i : nextTop;
        const koLines = []; if (ko.inline) koLines.push(ko.inline);
        for (let i = ko.i + 1; i < koEnd; i++) koLines.push(lines[i]);
        const enLines = [];
        if (enMark) { if (enMark.inline) enLines.push(enMark.inline); for (let i = enMark.i + 1; i < nextTop; i++) enLines.push(lines[i]); }
        const titleKo = pasteClean(koLines), titleEn = pasteClean(enLines);
        if (h.company || h.speaker || titleKo || titleEn) result.push({ company: h.company, speaker: h.speaker, titleKo, titleEn, duration: 0, booth: h.booth || 0 });
    });
    return result;
}
// 원문에서 회사 근처의 'N부스' 숫자 찾기 (AI가 부스수를 안 줄 때 폴백)
function boothFromText(text, company) {
    if (!text) return 0;
    const norm = s => String(s || '').replace(/\s/g, '');
    const cn = norm(company);
    if (cn) { for (const l of text.split('\n')) { if (norm(l).includes(cn)) { const m = l.match(/(\d+)\s*부스/); if (m) return Number(m[1]); } } }
    const m = text.match(/(\d+)\s*부스/); return m ? Number(m[1]) : 0;
}
// 회사명 정규화 — 띄어쓰기·법인표기 제거 + 흔한 한글 표기 변이 통일(메디컬=메디칼 등)
function pasteNorm(s) {
    let t = String(s || '').toLowerCase();
    t = t.replace(/㈜|주식회사|\(주\)/g, '');
    t = t.replace(/[\s()\[\]{}.,·\-–—/]|co\.?|ltd\.?|inc\.?|corp\.?|company/g, '');
    t = t.replace(/메디컬/g, '메디칼').replace(/센타/g, '센터').replace(/파머/g, '파마')
        .replace(/테크놀로지|테크놀러지/g, '테크').replace(/글로발/g, '글로벌').replace(/코리아/g, 'korea');
    return t;
}
function pasteLev(a, b) {
    a = a || ''; b = b || ''; const m = a.length, n = b.length;
    if (!m) return n; if (!n) return m;
    const d = Array.from({ length: m + 1 }, (_, i) => { const row = new Array(n + 1).fill(0); row[0] = i; return row; });
    for (let j = 1; j <= n; j++) d[0][j] = j;
    for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++)
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[m][n];
}
// 정규화 후 완전일치하는 기존 참여사(띄어쓰기·메디컬/메디칼 무관)
function pasteMatchPartner(company) {
    const n = pasteNorm(company); if (!n) return null;
    return (Masters.partners || []).find(p => pasteNorm(p.nameKo) === n || (p.nameEn && pasteNorm(p.nameEn) === n)) || null;
}
// 완전일치는 아니지만 오타 수준으로 비슷한 기존 참여사 후보(최대 3개)
function pasteSuggest(company) {
    const n = pasteNorm(company); if (!n || n.length < 2) return [];
    const tol = Math.max(1, Math.floor(n.length * 0.25));   // 길이의 25% 이내 편집거리
    const scored = [];
    (Masters.partners || []).forEach(p => {
        const dk = pasteLev(n, pasteNorm(p.nameKo));
        const de = p.nameEn ? pasteLev(n, pasteNorm(p.nameEn)) : 99;
        const d = Math.min(dk, de);
        if (d > 0 && d <= tol) scored.push({ p, d });
    });
    return scored.sort((a, b) => a.d - b.d).slice(0, 3).map(x => x.p);
}
function buildPastePartnerDatalist() {
    let dl = document.getElementById('pastePartnerList');
    if (!dl) { dl = document.createElement('datalist'); dl.id = 'pastePartnerList'; document.body.appendChild(dl); }
    const names = []; const seen = new Set();
    (Masters.partners || []).forEach(p => { const n = (p.nameKo || '').trim(); if (n && !seen.has(n)) { seen.add(n); names.push(n); } });
    dl.innerHTML = names.map(n => `<option value="${escapeHtml(n)}">`).join('');
}
// 미리보기 각 행의 '참여사' 상태(기존/신규/비슷한 후보) 갱신
window.updatePasteRowStatus = function (card) {
    if (!card) return;
    const i = card.getAttribute('data-pi');
    const name = (card.querySelector('.paste-company').value || '').trim();
    const el = card.querySelector('.paste-status'); if (!el) return;
    if (!name) { el.innerHTML = '<span class="dim">참여사 없음</span>'; return; }
    const p = pasteMatchPartner(name);
    if (p) { el.innerHTML = `<span style="color:var(--primary)">✓ 기존 참여사로 연결: <b>${escapeHtml(p.nameKo || p.nameEn)}</b></span>`; return; }
    const sugg = pasteSuggest(name);
    if (sugg.length) {
        el.innerHTML = `<span style="color:#c2630a">＋ 신규</span> <span class="dim">· 혹시 기존 회사인가요?</span> `
            + sugg.map(s => `<button type="button" class="btn btn-sm" style="padding:2px 9px;font-size:0.78rem;margin:2px 2px 0 0" onclick="pastePickPartner('${i}','${s.id}')">${escapeHtml(s.nameKo || s.nameEn)} 로 연결</button>`).join('');
    } else { el.innerHTML = '<span style="color:#c2630a">＋ 신규 참여사로 등록</span>'; }
};
window.pastePickPartner = function (i, pid) {
    const p = (Masters.partners || []).find(x => x.id === pid); if (!p) return;
    const card = document.querySelector(`#pastePreview [data-pi="${i}"]`); if (!card) return;
    card.querySelector('.paste-company').value = p.nameKo || p.nameEn || '';
    updatePasteRowStatus(card);
};
window.parsePasteBox = async function () {
    const text = (document.getElementById('pasteBox').value || '').trim();
    if (!text && !PASTE_FILES.length) { Toast.warning('텍스트를 붙여넣거나 캡처를 첨부하세요.'); return; }
    const btn = document.getElementById('pasteAnalyzeBtn'); const orig = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = '⏳ 분석 중…'; }
    let items = null, usedAi = false;
    try {
        if (window.firebase && firebase.functions) {
            if (btn) btn.textContent = '🤖 AI가 읽는 중… (10~30초)';
            const call = firebase.app().functions('asia-northeast3').httpsCallable('aiExtractLectures', { timeout: 130000 });
            const ctx = {
                categories: [],
                speakers: (Masters.speakers || []).map(s => s && (s.affiliationKo ? `${s.nameKo}(${s.affiliationKo})` : s.nameKo)).filter(Boolean),
                companies: (Masters.partners || []).map(p => p && p.nameKo).filter(Boolean)
            };
            const res = await call({ text, files: PASTE_FILES.map(f => ({ mediaType: f.mediaType, data: f.data })), context: ctx });
            const lecs = (res.data && res.data.lectures) || [];
            items = lecs.map(l => {
                const company = (l.companyName || '').trim();
                return { company, speaker: (l.speakerKo || '').trim(), titleKo: (l.titleKo || '').trim(), titleEn: (l.titleEn || '').trim(), duration: Number(l.duration) || 0, booth: Number(l.boothCount) || boothFromText(text, company), note: (l.note || '').trim() };
            });
            usedAi = true;
        }
    } catch (e) {
        console.warn('AI 분석 실패 → 간이 파서로 대체:', e && (e.message || e));
        usedAi = false;
    }
    if ((!items || !items.length) && text) { items = parsePasted(text); usedAi = false; }   // AI 미사용/실패 → 텍스트 간이 파서
    if (btn) { btn.disabled = false; btn.textContent = orig; }
    const host = document.getElementById('pastePreview');
    if (!items || !items.length) {
        host.innerHTML = (PASTE_FILES.length && !text)
            ? '<div class="dim" style="padding:12px;background:#fff6f6;border:1px solid #f3c2c2;border-radius:8px;color:#b42318">캡처에서 강의를 찾지 못했습니다. (AI 기능이 꺼져 있으면 캡처 분석이 안 됩니다 — 텍스트로 붙여넣어 주세요)</div>'
            : '<div class="dim" style="padding:12px;background:#fff6f6;border:1px solid #f3c2c2;border-radius:8px;color:#b42318">인식된 강의가 없습니다. 회사·연자·국문/영문 제목이 보이게 넣어주세요.</div>';
        document.getElementById('pasteCommitBtn').style.display = 'none';
        return;
    }
    renderPastePreview(items, usedAi);
};
function renderPastePreview(items, usedAi) {
    const host = document.getElementById('pastePreview');
    host.innerHTML = `<div style="font-size:0.84rem;margin:4px 0 8px;color:var(--text-dim)"><b>${items.length}건</b> 인식됨${usedAi ? ' · 🤖 AI' : ''} — 확인·수정 후 ‘선택한 강의 등록’.</div>`
        + items.map((it, i) => {
            return `<div class="card" data-pi="${i}" style="padding:12px;margin-bottom:10px">
                <label style="display:flex;align-items:center;gap:8px;font-weight:700;margin-bottom:8px"><input type="checkbox" class="paste-inc" checked> 강의 ${i + 1}</label>
                ${it.note ? `<div class="dim" style="font-size:0.78rem;margin-bottom:6px">⚠ ${escapeHtml(it.note)}</div>` : ''}
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
                    <div class="modal-field" style="margin-bottom:2px"><label>참여사(회사)</label><input class="paste-company" list="pastePartnerList" value="${escapeHtml(it.company || '')}" oninput="updatePasteRowStatus(this.closest('[data-pi]'))" placeholder="기존 회사명 입력 시 자동완성"></div>
                    <div class="modal-field" style="margin-bottom:6px"><label>연자</label><input class="paste-speaker" value="${escapeHtml(it.speaker || '')}"></div>
                </div>
                <div class="paste-status" style="font-size:0.78rem;margin:0 0 8px"></div>
                <div class="modal-field" style="margin-bottom:6px"><label>제목(국문) *</label><textarea class="paste-ko" rows="2">${escapeHtml(it.titleKo || '')}</textarea></div>
                <div class="modal-field" style="margin:0 0 6px"><label>제목(영문)</label><textarea class="paste-en" rows="2">${escapeHtml(it.titleEn || '')}</textarea></div>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;align-items:end">
                    <div class="modal-field" style="margin:0"><label>시간(분)</label><input class="paste-dur" type="number" min="0" value="${Number(it.duration) || 0}" style="max-width:120px"></div>
                    <div class="modal-field" style="margin:0"><label>부스수 (이 행사 참가)</label>
                        <div style="display:flex;align-items:center;gap:8px">
                            <input class="paste-booth" type="number" min="0" value="${Number(it.booth) || 0}" style="max-width:90px">
                            <label class="check-inline" style="font-size:0.82rem;white-space:nowrap"><input type="checkbox" class="paste-join" ${it.company ? 'checked' : ''}> 참가로 등록</label>
                        </div>
                    </div>
                </div>
            </div>`;
        }).join('');
    document.querySelectorAll('#pastePreview [data-pi]').forEach(c => updatePasteRowStatus(c));   // 기존/신규/유사 후보 표시
    document.getElementById('pasteCommitBtn').style.display = '';
}
window.commitPaste = async function () {
    if (!AdminAuth.requireEdit() || !CONF_ID) return;
    const chosen = [...document.querySelectorAll('#pastePreview [data-pi]')]
        .filter(c => c.querySelector('.paste-inc').checked)
        .map(c => ({
            company: c.querySelector('.paste-company').value.trim(),
            speaker: c.querySelector('.paste-speaker').value.trim(),
            titleKo: c.querySelector('.paste-ko').value.trim(),
            titleEn: c.querySelector('.paste-en').value.trim(),
            duration: Number(c.querySelector('.paste-dur').value) || 0,
            booth: Number(c.querySelector('.paste-booth').value) || 0,
            join: !!c.querySelector('.paste-join').checked
        }))
        .filter(x => x.titleKo || x.titleEn);
    if (!chosen.length) { Toast.warning('등록할 강의를 선택하세요.'); return; }
    if (chosen.some(x => !x.titleKo)) { Toast.warning('국문 제목이 비어 있는 강의가 있습니다. 확인해 주세요.'); return; }
    const confTitle = (CONFS.find(c => c.id === CONF_ID) || {}).title || '이 행사';
    const newCos = [...new Set(chosen.map(x => x.company).filter(c => c && !pasteMatchPartner(c)))];
    const ok = await confirmDialog(`${chosen.length}건을 "${confTitle}"에 등록할까요?${newCos.length ? `\n\n신규 참여사로 등록: ${newCos.join(', ')}` : ''}`, { okText: '등록' });
    if (!ok) return;
    const btn = document.getElementById('pasteCommitBtn'); btn.disabled = true;
    try {
        // 신규 참여사 생성 + 회사→참여사 매핑
        const partnerUpdates = {}, resolve = {};
        let pOrder = (Masters.partners || []).length;
        chosen.forEach(it => {
            if (!it.company || resolve[it.company] !== undefined) return;
            const p = pasteMatchPartner(it.company);
            if (p) resolve[it.company] = { id: p.id, nameKo: p.nameKo || '', nameEn: p.nameEn || '' };
            else { const pid = uuid(); partnerUpdates[pid] = { nameKo: it.company, nameEn: '', products: [], order: pOrder++, createdAt: firebase.database.ServerValue.TIMESTAMP }; resolve[it.company] = { id: pid, nameKo: it.company, nameEn: '' }; }
        });
        if (Object.keys(partnerUpdates).length) await database.ref('/adminPartners').update(partnerUpdates);
        // 연자 이름 → 기존 연자 매칭(호칭 제거), 없으면 마스터 연자 신규 생성 → 항상 id 부여(강의 관리↔연자 목록 연동)
        const normN = s => String(s || '').replace(/\s|원장님|교수님|선생님|원장|교수|선생|님/g, '').toLowerCase();
        const matchSpk = name => { const n = normN(name); if (!n) return null; return (Masters.speakers || []).find(s => normN(s.nameKo) === n || normN(s.nameEn) === n) || null; };
        const spkUpdates = {}, spkResolve = {};
        let sOrder = (Masters.speakers || []).length;
        chosen.forEach(it => {
            if (!it.speaker || spkResolve[it.speaker] !== undefined) return;
            const m = matchSpk(it.speaker);
            if (m) spkResolve[it.speaker] = { id: m.id, nameKo: m.nameKo || '', nameEn: m.nameEn || '', affiliationKo: m.affiliationKo || '', affiliationEn: m.affiliationEn || '' };
            else { const sid = uuid(); spkUpdates[sid] = { nameKo: it.speaker, nameEn: '', affiliationKo: '', affiliationEn: '', order: sOrder++, createdAt: firebase.database.ServerValue.TIMESTAMP }; spkResolve[it.speaker] = { id: sid, nameKo: it.speaker, nameEn: '', affiliationKo: '', affiliationEn: '' }; }
        });
        if (Object.keys(spkUpdates).length) await database.ref('/adminSpeakers').update(spkUpdates);
        // 강의풀 생성
        const lecUpdates = {}; let order = POOL.length;
        chosen.forEach(it => {
            const r = it.company ? resolve[it.company] : null;
            const s = it.speaker ? spkResolve[it.speaker] : null;
            const speakers = s ? [{ id: s.id, nameKo: s.nameKo || '', nameEn: s.nameEn || '', affiliationKo: s.affiliationKo || '', affiliationEn: s.affiliationEn || '' }] : [];
            lecUpdates['lecturePool/' + uuid()] = {
                titleKo: it.titleKo, titleEn: it.titleEn, memo: '', memoPublic: false,
                duration: it.duration || 20, categories: [], tags: [], types: [], speakers,
                partnerId: r ? r.id : '', partnerKo: r ? r.nameKo : '', partnerEn: r ? r.nameEn : '',
                productKo: '', productEn: '', productCategory: '', productDesc: '',
                order: order++, createdAt: firebase.database.ServerValue.TIMESTAMP, updatedAt: firebase.database.ServerValue.TIMESTAMP
            };
        });
        // 이 행사 '참가' 등록 + 부스수 저장 (참가로 등록 체크된 회사). 기존 등급/순서는 유지, 신청전이면 참가로 전환.
        const curCP = (await adminConfRef().child('confPartners').once('value')).val() || {};
        let cpOrder = Object.keys(curCP).length;
        const seenJoin = new Set();
        let joinCount = 0;
        chosen.forEach(it => {
            const r = it.company ? resolve[it.company] : null;
            if (!it.join || !r || seenJoin.has(r.id)) return;
            seenJoin.add(r.id);
            const ex = curCP[r.id] || null;
            lecUpdates['confPartners/' + r.id] = {
                order: ex && ex.order != null ? ex.order : cpOrder++,
                grade: (ex && ex.grade) || '',
                booth: it.booth ? String(it.booth) : (ex && ex.booth) || ''
            };
            lecUpdates['prePartners/' + r.id] = null;   // 신청전 → 참가 전환
            joinCount++;
        });
        // 연자를 이 행사 '연자/사회자 관리' 목록(confSpeakers)에도 추가 → 강의 관리와 연동
        const curCS = (await adminConfRef().child('confSpeakers').once('value')).val() || {};
        let csOrder = Object.keys(curCS).length;
        const seenCS = new Set();
        chosen.forEach(it => {
            const s = it.speaker ? spkResolve[it.speaker] : null;
            if (!s || curCS[s.id] || seenCS.has(s.id)) return;
            seenCS.add(s.id);
            lecUpdates['confSpeakers/' + s.id] = { role: '연자', order: csOrder++ };
        });
        await adminConfRef().update(lecUpdates);
        logActivity('create', 'lecture', `붙여넣기로 강의 ${chosen.length}건 등록${newCos.length ? ` (신규 참여사 ${newCos.length})` : ''}${joinCount ? ` · 참가 ${joinCount}곳` : ''}`, { confId: CONF_ID, confTitle });
        Toast.success(`강의 ${chosen.length}건 등록 완료.${joinCount ? ` 참가 ${joinCount}곳(부스 포함) 반영.` : ''}${newCos.length ? ` 신규 참여사 ${newCos.length}곳.` : ''}`);
        closePasteModal();
    } catch (e) { Toast.error('등록 실패: ' + (e.message || e)); }
    finally { btn.disabled = false; }
};

// 풀 강의 수정 시, 시간표에 배치된 사본도 갱신 (order/lectureId 유지)
function propagateToPlacements(lectureId, data) {
    if (!CONF_ROOMS) return;
    const updates = {};
    Object.entries(CONF_ROOMS).forEach(([rid, room]) => {
        Object.entries(room.sessions || {}).forEach(([sid, session]) => {
            Object.entries(session.lectures || {}).forEach(([lid, lec]) => {
                if (lec.lectureId === lectureId) {
                    Object.entries(data).forEach(([k, v]) => {
                        if (k === 'createdAt' || k === 'order') return;
                        updates[`rooms/${rid}/sessions/${sid}/lectures/${lid}/${k}`] = v;
                    });
                }
            });
        });
    });
    if (Object.keys(updates).length) adminConfRef().update(updates);
}

window.deleteLecture = async function (id) {
    if (!AdminAuth.requireEdit()) return;
    const l = POOL.find(x => x.id === id);
    const placed = placedLectureIds().has(id);
    const spots = placedRoomsMap()[id] || [];
    const where = spots.map(s => s.room + (s.session ? ' · ' + s.session : '')).join(' / ');
    const msg = placed
        ? `⚠️ 이 강의는 시간표에 배치되어 있습니다.\n( 📍 ${where} )\n\n"${l ? l.titleKo : ''}" 강의를 풀에서 삭제할까요?\n\n※ 풀에서만 지워지고 시간표 배치본은 그대로 남습니다.\n   → 시간표엔 보이지만 강의관리 목록에선 사라져 연자 수정이 안 됩니다(고아 강의).\n   꼭 삭제하려면, 먼저 시간표에서도 해당 강의를 삭제하는 것을 권장합니다.`
        : `"${l ? l.titleKo : ''}" 강의를 삭제할까요?`;
    const ok = await confirmDialog(msg, { danger: true, okText: '삭제' });
    if (!ok) return;
    const confTitle = (CONFS.find(c => c.id === CONF_ID) || {}).title || '';
    adminConfRef().child('lecturePool/' + id).remove()
        .then(() => {
            logActivity('delete', 'lecture', `강의 "${l ? l.titleKo : ''}" 삭제`, { confId: CONF_ID, confTitle, entityId: id });
            Toast.success('삭제되었습니다.');
        })
        .catch(e => Toast.error('삭제 실패: ' + e.message));
};

/* ---------- 강의 이동/복제 (다른 행사로) ---------- */
let MOVE_LEC_ID = null;

window.openMoveLecModal = function (id) {
    if (!AdminAuth.requireEdit()) return;
    const l = POOL.find(x => x.id === id);
    if (!l) return;
    MOVE_LEC_ID = id;
    document.getElementById('moveLecTitle').textContent = l.titleKo || l.titleEn || '(제목 없음)';
    const others = CONFS.filter(c => c.id !== CONF_ID);
    const sel = document.getElementById('moveLecTarget');
    sel.innerHTML = others.length
        ? others.map(c => `<option value="${c.id}">${escapeHtml(c.title || '(제목 없음)')}</option>`).join('')
        : '<option value="">(이동/복제할 다른 행사가 없습니다)</option>';
    document.getElementById('moveLecBtns').style.display = others.length ? '' : 'none';
    document.getElementById('moveLecModal').classList.add('open');
};
window.closeMoveLecModal = function () { document.getElementById('moveLecModal').classList.remove('open'); };

window.doMoveLecture = async function (mode) {
    if (!AdminAuth.requireEdit()) return;
    const target = document.getElementById('moveLecTarget').value;
    if (!target) { Toast.warning('대상 행사를 선택하세요.'); return; }
    const l = POOL.find(x => x.id === MOVE_LEC_ID);
    if (!l) { Toast.error('강의를 찾을 수 없습니다.'); return; }
    // '이동'은 이 행사 풀에서 강의를 제거한다 → 시간표에 배치돼 있으면 고아(orphan)가 된다
    if (mode === 'move') {
        const spots = placedRoomsMap()[MOVE_LEC_ID] || [];
        if (spots.length) {
            const where = spots.map(s => s.room + (s.session ? ' · ' + s.session : '')).join(' / ');
            const ok = await confirmDialog(
                `⚠️ 이 강의는 현재 행사 시간표에 배치되어 있습니다.\n( 📍 ${where} )\n\n"${l.titleKo || l.titleEn || ''}" 를 다른 행사로 "이동"하면 이 행사 풀에서는 삭제되지만, 시간표 배치본은 그대로 남습니다.\n→ 시간표엔 보이지만 강의관리 목록에선 사라져 수정이 안 됩니다(고아 강의).\n\n현재 행사에도 남겨두려면 "이동" 대신 "복제"를 사용하세요. 계속 이동할까요?`,
                { danger: true, okText: '이동' });
            if (!ok) return;
        }
    }
    const { id, ...rest } = l;   // 원본 id 제거
    const tconf = CONFS.find(c => c.id === target) || {};
    const targetRef = database.ref('/adminConferences/' + target + '/lecturePool');
    targetRef.once('value').then(snap => {
        const cnt = snap.numChildren();
        const newId = uuid();
        const data = { ...rest, order: cnt, createdAt: firebase.database.ServerValue.TIMESTAMP, updatedAt: firebase.database.ServerValue.TIMESTAMP };
        return targetRef.child(newId).set(data).then(() => {
            if (mode === 'move') {
                adminConfRef().child('lecturePool/' + MOVE_LEC_ID).remove().catch(() => { });
                logActivity('update', 'lecture', `강의 "${l.titleKo}" → "${tconf.title || ''}" 이동`, { confId: target, confTitle: tconf.title || '', entityId: newId });
                Toast.success(`"${tconf.title || ''}"(으)로 이동했습니다.`);
            } else {
                logActivity('create', 'lecture', `강의 "${l.titleKo}" → "${tconf.title || ''}" 복제`, { confId: target, confTitle: tconf.title || '', entityId: newId });
                Toast.success(`"${tconf.title || ''}"(으)로 복제했습니다.`);
            }
            closeMoveLecModal();
        });
    }).catch(e => Toast.error('실패: ' + e.message));
};

window.toggleDupFilter = function () { LEC_DUP_ONLY = !LEC_DUP_ONLY; if (LEC_DUP_ONLY) LEC_UNPLACED_ONLY = false; renderPool(); };
window.toggleUnplacedFilter = function () { LEC_UNPLACED_ONLY = !LEC_UNPLACED_ONLY; if (LEC_UNPLACED_ONLY) LEC_DUP_ONLY = false; renderPool(); };

/* ---------- 딥링크: 참여사 관리/구성표에서 넘어오면 강의 폼 자동 열기 ----------
   신규: lectures.html?id=<confId>&newLecture=1&partner=<partnerId>&type=<강의종류>
   수정: lectures.html?id=<confId>&editLecture=<lectureId>
   (embed=1 이면 iframe 임베드 모드)                                               */
(function () {
    const sp = new URLSearchParams(location.search);
    const NEWL = sp.get('newLecture') === '1';
    const EDIT_ID = sp.get('editLecture') || '';
    if (!NEWL && !EDIT_ID) return;
    const AUTO_PARTNER = sp.get('partner') || '';
    const AUTO_TYPE = sp.get('type') || '';
    let done = false, mastersLoaded = false, poolLoaded = false;
    function cleanUrl() {
        try { const u = new URL(location);['newLecture', 'partner', 'type', 'editLecture'].forEach(k => u.searchParams.delete(k)); history.replaceState(null, '', u); } catch (e) { }
    }
    function tryOpen() {
        if (done) return;
        if (!mastersLoaded) return;                 // 마스터(파트너/제품) 로드 대기
        if (!(window.AdminAuth && AdminAuth.user)) return;   // 편집 권한 로그인 대기
        if (EDIT_ID) {
            if (!poolLoaded) return;                // 강의풀 로드 대기(수정 대상 조회)
            const l = (typeof POOL !== 'undefined') ? POOL.find(x => x.id === EDIT_ID) : null;
            done = true;
            if (l) { editLecture(EDIT_ID); }
            else { Toast.warning('수정할 강의를 찾지 못했습니다.'); embedNotify({ type: 'close' }); }
            cleanUrl();
            return;
        }
        done = true;
        openLectureModal();
        const p = AUTO_PARTNER ? Masters.partner(AUTO_PARTNER) : null;
        if (p) setPartner(p);
        else if (AUTO_PARTNER) Toast.info('선택한 참여사를 찾지 못해 파트너사는 직접 선택해 주세요.');
        if (AUTO_TYPE) { try { setTypes([AUTO_TYPE]); } catch (e) { } }   // 강의종류 미리 지정 → 해당 슬롯에 들어감
        cleanUrl();
    }
    document.addEventListener('masters-change', () => { mastersLoaded = true; tryOpen(); });
    document.addEventListener('pool-change', () => { poolLoaded = true; tryOpen(); });
    if (window.AdminAuth && AdminAuth.onReady) AdminAuth.onReady(tryOpen); else document.addEventListener('DOMContentLoaded', tryOpen);
})();

// 배경 클릭으로는 닫지 않음 — 닫기/취소 버튼으로만 닫힘 (입력 보호)
