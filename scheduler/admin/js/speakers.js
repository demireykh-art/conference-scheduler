/**
 * speakers.js — 연자 관리 (마스터)
 * 데이터: /adminSpeakers/<id> = { nameKo, nameEn, affiliationKo, affiliationEn, order, manualHistory:[{title,year}] }
 *         /adminConferences/<cid>/speakerAttendance/<id> = { status: yes|no|tbd, updatedAt }  (참석 여부)
 * 점수·참석 계산 규칙은 speaker-participation.js
 */

const SPK_ROOT = database.ref('/adminSpeakers');
let SPEAKERS = [];
let SPK_EDIT_ID = null;
let SPK_SEARCH = '';
let SPK_SORT = 'nameAsc';
let spkPhotoData = '';   // 업로드한 사진 data URL
let CONFS = [];          // 참여 점수·참석 여부 계산용 행사 [{id,title,startDate,endDate,lecturePool,rooms,confSpeakers,speakerAttendance,_m}]
let CONFS_STATE = 'loading';   // loading | ready | error
let ATT_CONF_ID = '';    // 참석 여부를 보는 행사
let ATT_FILTER = '';     // '' | yes | no | tbd
let ATT_REF = null;
let spkHistory = [];     // 수정 모달의 이전 행사 참여 이력(수동) 초안

document.getElementById('sidebarMount').innerHTML = renderSidebar('speakers');

let SPK_LOADED = false, SPK_SYNCED = false, LEGACY_CONTACTS = false;
// 공개 레코드에 연락처가 남아 있고 관리자일 때만 [🔒 연락처 비공개 전환] 버튼 표시
function updateContactsBtn() {
    const b = document.getElementById('btnMigrateContacts'); if (!b) return;
    b.style.display = (LEGACY_CONTACTS && window.AdminAuth && AdminAuth.isAdmin()) ? '' : 'none';
    b.title = Contacts.ready ? '공개 레코드의 이메일·전화를 관리자 전용 칸으로 옮김' : 'DB 규칙 추가가 먼저 필요합니다';
}
document.addEventListener('contacts-change', () => { Contacts.merge(SPEAKERS); updateContactsBtn(); if (SPK_LOADED) renderSpeakers(); });
document.addEventListener('admin-auth-change', updateContactsBtn);

SPK_ROOT.on('value', snap => {
    const raw = snap.val() || {};
    LEGACY_CONTACTS = Object.values(raw).some(s => s && (s.email || s.phone));
    SPEAKERS = Contacts.merge(toOrderedArray(raw)
        .sort((a, b) => (a.nameKo || '').localeCompare(b.nameKo || '', 'ko')));
    SPK_LOADED = true;
    indexConfs();
    updateContactsBtn();
    renderSpeakers();
    maybeSyncFromLectures();
});
if (window.AdminAuth && AdminAuth.onReady) AdminAuth.onReady(maybeSyncFromLectures);

/* ------------------------------------------------------------
   행사 데이터 경량 로드 — 포스터·지도 등 대용량을 빼고 참여 판정에 필요한 칸만 읽는다.
   아래 자동 반영(syncSpeakersFromLectures)도 같은 결과를 쓴다. shallow 실패 시 전체 로드로 폴백.
   ------------------------------------------------------------ */
const CONF_FIELDS = ['title', 'startDate', 'endDate', 'lecturePool', 'rooms', 'confSpeakers', 'speakerAttendance'];
function fetchConfs() {
    const DB = (window.AppConfig && AppConfig.firebase && AppConfig.firebase.databaseURL) || '';
    return fetch(DB + '/adminConferences.json?shallow=true&_=' + Date.now(), { cache: 'no-store' })
        .then(r => { if (!r.ok) throw new Error('shallow'); return r.json(); })
        .then(keymap => Promise.all(Object.keys(keymap || {}).map(id =>
            Promise.all(CONF_FIELDS.map(f => database.ref('/adminConferences/' + id + '/' + f).once('value').then(s => s.val())))
                .then(v => { const o = { id }; CONF_FIELDS.forEach((f, i) => o[f] = v[i]); return o; }))))
        .catch(() => database.ref('/adminConferences').once('value')
            .then(s => Object.entries(s.val() || {}).map(([id, c]) => ({ ...c, id }))));
}
const CONFS_READY = fetchConfs();
CONFS_READY.then(list => {
    CONFS = list; CONFS_STATE = 'ready';
    indexConfs(); initAttConf(); renderSpeakers();
}).catch(e => {
    CONFS_STATE = 'error'; renderSpeakers();
    Toast.error('행사 참여 정보를 불러오지 못했습니다: ' + (e && e.message || e));
});
function indexConfs() {
    const resolve = Participation.makeResolver(SPEAKERS);
    CONFS.forEach(c => { c._m = Participation.confMembers(c, resolve); });
}
const attConf = () => CONFS.find(c => c.id === ATT_CONF_ID) || null;

/* ---------- 다가오는 행사 참석 여부 ---------- */
function initAttConf() {
    const sel = document.getElementById('attConfSelect');
    const { up, past } = Participation.orderConfs(CONFS, Participation.localToday());
    const opt = c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.title || '(제목 없음)')}${c.startDate ? ' · ' + escapeHtml(c.startDate) : ''}</option>`;
    sel.innerHTML = (up.length ? `<optgroup label="다가오는 행사">${up.map(opt).join('')}</optgroup>` : '')
        + (past.length ? `<optgroup label="지난 행사">${past.map(opt).join('')}</optgroup>` : '')
        || '<option value="">(행사 없음)</option>';
    selectAttConf((up[0] || past[0] || {}).id || '');
}
function selectAttConf(id) {
    if (ATT_REF) ATT_REF.off();
    ATT_REF = null; ATT_CONF_ID = id;
    document.getElementById('attConfSelect').value = id;
    if (!id) return;
    // 다른 담당자가 바꾼 참석 여부도 바로 보이도록 선택한 행사만 구독
    ATT_REF = database.ref('/adminConferences/' + id + '/speakerAttendance');
    ATT_REF.on('value', snap => {
        const c = CONFS.find(x => x.id === id); if (!c) return;
        c.speakerAttendance = snap.val() || {};
        renderSpeakers();
    }, () => { });
}
window.onAttConfChange = function () { selectAttConf(document.getElementById('attConfSelect').value); renderSpeakers(); };
window.onAttFilter = function () { ATT_FILTER = document.getElementById('attFilter').value; renderSpeakers(); };
window.setAttendance = function (id, status) {
    const c = attConf(), s = SPEAKERS.find(x => x.id === id);
    if (!c || !s || !Participation.STATUS[status] || !AdminAuth.requireEdit()) { renderSpeakers(); return; }
    const before = Participation.attendance(c, id).status;
    return database.ref('/adminConferences/' + c.id + '/speakerAttendance/' + id)
        .set({ status, updatedAt: firebase.database.ServerValue.TIMESTAMP })
        .then(() => {
            const L = Participation.STATUS, name = s.nameKo || s.nameEn || '';
            logActivity('participate', 'speaker', `연자 "${name}" 참석 여부 ${L[before]} → ${L[status]}`, { confId: c.id, confTitle: c.title || '', entityId: id });
            Toast.success(`${name}: ${L[status]} 저장`);
        })
        .catch(e => { Toast.error('참석 여부 저장 실패: ' + e.message); renderSpeakers(); });
};

/* ------------------------------------------------------------
   강의목록/사회자에 있는 사람을 연자 마스터에 자동 반영
   (id 없이 이름만 들어온 사람 중 마스터에 같은 이름이 없는 사람만 1회 추가)
   ★ id가 있는데 마스터에 없으면 '삭제한 연자'다(id는 마스터 등록 때만 생김).
     예전엔 이들도 새 id로 다시 만들어, 삭제한 중복 연자가 페이지를 열 때마다 살아났다.
   ------------------------------------------------------------ */
function normSpkName(s) { return (s || '').trim().toLowerCase(); }

function maybeSyncFromLectures() {
    if (SPK_SYNCED || !SPK_LOADED) return;
    if (!(window.AdminAuth && AdminAuth.canEdit && AdminAuth.canEdit())) return;  // 편집 권한자만
    SPK_SYNCED = true;
    syncSpeakersFromLectures();
}

function syncSpeakersFromLectures() {
    CONFS_READY.then(confs => {
        const byName = new Set();
        SPEAKERS.forEach(s => { [s.nameKo, s.nameEn].forEach(n => { const v = normSpkName(n); if (v) byName.add(v); }); });

        const seen = new Set();
        const toAdd = [];
        const consider = sp => {
            if (!sp) return;
            const nk = normSpkName(sp.nameKo), ne = normSpkName(sp.nameEn);
            if (!nk && !ne) return;
            if (sp.id) return;   // 이미 등록돼 있거나, 등록 후 삭제된 연자 → 되살리지 않음
            if ((nk && byName.has(nk)) || (ne && byName.has(ne))) return;
            const key = nk || ne;
            if (seen.has(key)) return;
            seen.add(key);
            toAdd.push({
                nameKo: sp.nameKo || '', nameEn: sp.nameEn || '',
                affiliationKo: sp.affiliationKo || '', affiliationEn: sp.affiliationEn || ''
            });
        };

        confs.forEach(conf => {
            // 강의 풀 연자
            Object.values(conf.lecturePool || {}).forEach(lec =>
                (lec.speakers || []).forEach(consider));
            // 세션 사회자
            Object.values(conf.rooms || {}).forEach(room =>
                Object.values(room.sessions || {}).forEach(sess => consider(sess.moderator)));
        });

        if (!toAdd.length) return;
        const updates = {};
        let order = SPEAKERS.length;
        toAdd.forEach(s => {
            updates[uuid()] = {
                ...s, order: order++, fromLecture: true,
                createdAt: firebase.database.ServerValue.TIMESTAMP
            };
        });
        SPK_ROOT.update(updates).then(() => {
            logActivity('create', 'speaker', `강의목록/사회자에서 연자 ${toAdd.length}명 자동 반영`, {});
            Toast.success(`강의목록에서 연자 ${toAdd.length}명을 자동으로 추가했습니다.`);
        }).catch(() => { SPK_SYNCED = false; /* 실패 시 다음 기회에 재시도 */ });
    }).catch(() => { SPK_SYNCED = false; });
}

document.getElementById('spkSearch').addEventListener('input', e => {
    SPK_SEARCH = e.target.value.trim().toLowerCase();
    renderSpeakers();
});

(function initSort() {
    const sel = document.getElementById('spkSort');
    if (!sel) return;
    sel.innerHTML = sortOptionsHtml(SPK_SORT, '이름');
    sel.addEventListener('change', () => { SPK_SORT = sel.value; renderSpeakers(); });
})();

// ASLS 관계자 구분 필터 (엠베서더/임원/고문/좌장/초청연자/관계자전체) — 초청연자는 '관계자 전체'에 넣지 않는다
// 여러 개 고르면 하나라도 해당하는 연자를 표시(OR), 아무것도 안 고르면 전체 연자
const SPK_ROLE_OPTIONS = [['asls', '⭐ ASLS 관계자 전체'], ['amb', '엠베서더'], ['exec', 'ASLS 임원'], ['advisor', 'ASLS 고문'], ['moderator', '좌장(사회 가능)'], ['invited', '초청연자']];
const SPK_ROLES = new Set();
// 선택 요약: 0개 = '', 1개 = 라벨, 2개 이상 = '첫 라벨 외 N건' (선택 순서와 무관하게 목록 순서 기준)
function roleSummary(labels) {
    const on = SPK_ROLE_OPTIONS.filter(([k]) => SPK_ROLES.has(k)).map(([k, l]) => labels ? labels[k] : l);
    return on.length > 1 ? `${on[0]} 외 ${on.length - 1}건` : on[0] || '';
}
function syncRoleFilter() {
    document.getElementById('spkRoleText').textContent = roleSummary() || '전체 연자';
    document.getElementById('spkRoleReset').hidden = !SPK_ROLES.size;
    document.querySelectorAll('#spkRoleList input').forEach(i => { i.checked = i.value ? SPK_ROLES.has(i.value) : !SPK_ROLES.size; });
}
window.onSpkRoleFilter = function (role, on) {
    if (!role) SPK_ROLES.clear();   // '전체 연자' = 선택 모두 해제
    else if (on) SPK_ROLES.add(role);
    else SPK_ROLES.delete(role);
    syncRoleFilter();
    renderSpeakers();
};
window.clearSpkRoles = function () {
    onSpkRoleFilter('');
    document.getElementById('spkRoleFilter').focus();   // [초기화] 버튼이 숨겨지므로 포커스를 돌려준다
};
(function initRoleFilter() {
    const box = document.getElementById('spkRoleBox'), btn = document.getElementById('spkRoleFilter'), list = document.getElementById('spkRoleList');
    list.innerHTML = [['', '전체 연자'], ...SPK_ROLE_OPTIONS].map(([k, l]) =>
        `<label><input type="checkbox" value="${k}" autocomplete="off" onchange="onSpkRoleFilter(this.value, this.checked)"> ${l}</label>`).join('');
    syncRoleFilter();
    const toggle = open => { list.hidden = !open; btn.setAttribute('aria-expanded', String(open)); };
    btn.addEventListener('click', () => toggle(list.hidden));
    document.addEventListener('pointerdown', e => { if (!list.hidden && !box.contains(e.target)) toggle(false); }, true);
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !list.hidden) { toggle(false); btn.focus(); } });
    // Tab 으로 목록을 벗어나도 닫는다
    box.addEventListener('focusout', e => { if (!list.hidden && e.relatedTarget && !box.contains(e.relatedTarget)) toggle(false); });
})();
function matchRole(s, role) {
    switch (role) {
        case 'asls': return isAslsStaff(s) || !!s.roleModerator;
        case 'amb': return !!s.roleAmb;
        case 'exec': return !!s.roleExec;
        case 'advisor': return !!s.roleAdvisor;
        case 'moderator': return !!s.roleModerator;
        case 'invited': return !!s.roleInvited;
        default: return true;
    }
}
const SPK_ROLE_LABEL = { asls: 'ASLS관계자', amb: '엠베서더', exec: 'ASLS임원', advisor: 'ASLS고문', moderator: '좌장', invited: '초청연자' };

// 현재 검색어 + 구분 필터가 적용된 연자 목록 (렌더·엑셀 공용)
function filteredSpeakers() {
    const q = SPK_SEARCH;
    let list = q
        ? SPEAKERS.filter(s => [s.nameKo, s.nameEn, s.affiliationKo, s.affiliationEn]
            .some(v => (v || '').toLowerCase().includes(q)))
        : SPEAKERS.slice();
    if (SPK_ROLES.size) list = list.filter(s => [...SPK_ROLES].some(r => matchRole(s, r)));
    const c = attConf();
    if (ATT_FILTER && c) list = list.filter(s => Participation.attendance(c, s.id).status === ATT_FILTER);
    return sortList(list, SPK_SORT, 'nameKo');
}

// 현재 필터(검색+구분) 명단을 엑셀로 내려받기
window.exportSpeakersExcel = function () {
    if (typeof XLSX === 'undefined') { Toast.error('엑셀 모듈을 불러오지 못했습니다. 새로고침 후 다시 시도하세요.'); return; }
    if (CONFS_STATE === 'loading') { Toast.info('행사 참여 정보를 불러오는 중입니다. 잠시 후 다시 시도하세요.'); return; }
    const list = filteredSpeakers();
    if (!list.length) { Toast.warning('내려받을 연자가 없습니다. (검색/구분/참석 필터 확인)'); return; }
    const roleText = s => [s.roleExec && 'ASLS 임원', s.roleAdvisor && 'ASLS 고문', s.roleAmb && '엠베서더', s.roleModerator && '좌장', s.roleInvited && '초청연자'].filter(Boolean).join(', ');
    const head = ['이름(국문)', '이름(영문)', '소속(국문)', '소속(영문)', '국적', 'ASLS 구분', '이메일', '휴대폰'];
    // 기존 8열은 그대로 두고 뒤에만 추가 (기존 양식 호환). 행사 정보를 못 읽었으면 0점·미정으로 잘못 적지 않고 뺀다
    const c = attConf(), today = Participation.localToday(), withScore = CONFS_STATE === 'ready';
    if (withScore) head.push('참여 점수', '자동', '수동', '참여 행사');
    if (c) head.push(`참석 여부 (${c.title || ''})`);
    const extra = s => {
        const out = [];
        if (withScore) {
            const p = Participation.score(s, CONFS, today);
            out.push(p.total, p.auto.length, p.manual.length, [...p.auto, ...p.manual.map(historyLabel)].join(', '));
        }
        if (c) out.push(Participation.STATUS[Participation.attendance(c, s.id).status]);
        return out;
    };
    const rows = list.map(s => [
        s.nameKo || '', s.nameEn || '', s.affiliationKo || '', s.affiliationEn || '',
        s.nationalityKo || s.nationalityEn || '', roleText(s), s.email || '', s.phone || '', ...extra(s)
    ]);
    const ws = XLSX.utils.aoa_to_sheet([head, ...rows]);
    ws['!cols'] = [{ wch: 14 }, { wch: 20 }, { wch: 18 }, { wch: 22 }, { wch: 12 }, { wch: 18 }, { wch: 24 }, { wch: 16 },
        ...(withScore ? [{ wch: 9 }, { wch: 6 }, { wch: 6 }, { wch: 40 }] : []), ...(c ? [{ wch: 24 }] : [])];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '연자');
    const roleTag = roleSummary(SPK_ROLE_LABEL), tag = roleTag ? '_' + roleTag.replace(/\s+/g, '') : '';
    const d = new Date(), p = n => String(n).padStart(2, '0');
    XLSX.writeFile(wb, `연자리스트${tag}_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}.xlsx`);
    Toast.success(`엑셀 ${list.length}명 다운로드${roleTag ? ` (${roleTag})` : ''}`);
};

// ASLS 관계자 여부 및 배지
window.isAslsStaff = function (s) { return !!(s && (s.roleExec || s.roleAdvisor || s.roleAmb)); };
function aslsBadges(s) {
    let h = '';
    if (s.roleExec) h += '<span class="asls-badge asls-exec">ASLS 임원</span>';
    if (s.roleAdvisor) h += '<span class="asls-badge asls-advisor">ASLS 고문</span>';
    if (s.roleAmb) h += '<span class="asls-badge asls-amb">엠베서더</span>';
    if (s.roleModerator) h += '<span class="asls-badge asls-mod">좌장</span>';
    if (s.roleInvited) h += '<span class="asls-badge asls-invited">초청연자</span>';
    return h;
}

const historyLabel = h => h.year && !h.title.includes(h.year) ? `${h.title} (${h.year})` : h.title;

// 참여 점수 — 1점 = 벽돌 1칸
function scoreCell(s, today) {
    if (CONFS_STATE !== 'ready') return `<span class="spk-dim">${CONFS_STATE === 'error' ? '불러오기 실패' : '…'}</span>`;
    const p = Participation.score(s, CONFS, today);
    const tip = [`총 ${p.total}점 (자동 ${p.auto.length} + 수동 ${p.manual.length})`,
        ...p.auto.map(x => '· ' + x), ...p.manual.map(h => '· ' + historyLabel(h) + ' [수동]'),
        ...(p.upcoming.length ? [`예정(점수 미포함): ${p.upcoming.join(', ')}`] : [])].join('\n');
    return `<div class="brick-row" title="${escapeHtml(tip)}">
        <div class="brick-bar" aria-hidden="true">${'<i></i>'.repeat(p.total)}</div><b class="${p.total ? '' : 'spk-dim'}">${p.total}</b></div>`;
}
function attCell(s, c) {
    if (!c) return `<span class="spk-dim">${CONFS_STATE === 'loading' ? '…' : '-'}</span>`;
    const a = Participation.attendance(c, s.id);
    const note = a.status === 'no' && a.assigned ? '<span class="att-note warn">강의·좌장 배정 있음</span>'
        : a.auto ? '<span class="att-note" title="강의·좌장·행사 연자 목록에 있어 참여로 표시 (직접 고르면 그 값으로 저장)">자동</span>' : '';
    return `<select class="att-select att-${a.status}" aria-label="${escapeHtml((s.nameKo || s.nameEn || '') + ' 참석 여부')}" onchange="setAttendance('${s.id}', this.value)">
        ${Object.entries(Participation.STATUS).map(([k, l]) => `<option value="${k}" ${k === a.status ? 'selected' : ''}>${l}</option>`).join('')}
    </select>${note}`;
}

// 국문·영문 한 줄 표시 — 같은 값(대소문자·공백 차이 무시)이거나 한쪽만 있으면 1개만. 표시 전용(저장값·엑셀은 그대로)
function pair(ko, en) {
    const norm = v => String(v || '').normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
    const k = norm(ko), e = norm(en);
    if (!k || !e || k === e) return `<span>${escapeHtml(k ? ko : e ? en : '-')}</span>`;
    return `<span>${escapeHtml(ko)}</span><span class="en">${escapeHtml(en)}</span>`;
}

function renderSpeakers() {
    document.getElementById('spkCount').textContent = SPEAKERS.length;
    const list = filteredSpeakers();
    const shown = document.getElementById('spkShownCount');
    if (shown) shown.textContent = list.length;

    const c = attConf(), today = Participation.localToday();
    document.getElementById('attHeadConf').textContent = c ? (c.title || '(제목 없음)') : '';
    const n = { yes: 0, no: 0, tbd: 0 };
    if (c) SPEAKERS.forEach(s => { n[Participation.attendance(c, s.id).status]++; });
    document.getElementById('attSummary').textContent = c ? `참여 ${n.yes} · 불참 ${n.no} · 미정 ${n.tbd}` : '';

    const body = document.getElementById('spkBody');
    if (!list.length) {
        body.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--text-dim);padding:40px">
            ${SPEAKERS.length ? '검색/구분/참석 필터 결과가 없습니다.' : '등록된 연자가 없습니다. <b>+ 연자 등록</b>으로 추가하세요.'}</td></tr>`;
        return;
    }
    body.innerHTML = list.map(s => `
        <tr>
            <td data-label="연자"><div class="spk-cell">${speakerAvatar(s, 36)}
                <div class="spk-lines"><div class="spk-l1">${pair(s.nameKo, s.nameEn)}</div><div class="spk-l2">${pair(s.affiliationKo, s.affiliationEn)}</div></div></div></td>
            <td data-label="국적">${escapeHtml(s.nationalityKo || s.nationalityEn || '-')}</td>
            <td data-label="구분">${aslsBadges(s) || '<span class="spk-dim">-</span>'}</td>
            <td data-label="참여 점수">${scoreCell(s, today)}</td>
            <td data-label="참석 여부">${attCell(s, c)}</td>
            <td data-label="관리">
                <div class="row-actions">
                    <button class="btn btn-sm" onclick="editSpeaker('${s.id}')">수정</button>
                    <button class="btn btn-sm btn-danger-ghost" onclick="deleteSpeaker('${s.id}')">삭제</button>
                </div>
            </td>
        </tr>`).join('');
}

/* ---------- 이전 행사 참여 이력 (수동) — 모달 초안, [저장]을 눌러야 반영 ---------- */
function setHistoryDraft(h) {
    spkHistory = Participation.cleanHistory(h);
    document.getElementById('spkHistTitle').value = '';
    document.getElementById('spkHistYear').value = '';
    renderHistory();
}
function renderHistory() {
    document.getElementById('spkHistList').innerHTML = spkHistory.map((h, i) =>
        `<span class="hist-chip">${escapeHtml(historyLabel(h))}<button type="button" aria-label="삭제" onclick="removeSpkHistory(${i})">✕</button></span>`).join('')
        || '<span class="spk-dim" style="font-size:0.78rem">추가한 이력이 없습니다.</span>';
    const s = { id: SPK_EDIT_ID || '', manualHistory: spkHistory };
    const info = document.getElementById('spkHistInfo');
    if (CONFS_STATE !== 'ready') { info.textContent = ''; return; }
    const p = Participation.score(s, CONFS, Participation.localToday());
    const dup = spkHistory.length - p.manual.length;
    info.textContent = `총 ${p.total}점 (자동 ${p.auto.length} + 수동 ${p.manual.length})`
        + (p.auto.length ? ` · 자동 감지: ${p.auto.join(', ')}` : '')
        + (dup ? ` · 자동 감지와 겹치는 ${dup}건은 한 번만 계산` : '');
}
// 입력칸 내용을 초안에 추가. 비어 있으면 그대로 통과(true), 잘못된 값이면 false
function takeHistoryInput() {
    const tEl = document.getElementById('spkHistTitle'), yEl = document.getElementById('spkHistYear');
    const title = tEl.value.trim(), year = yEl.value.trim();
    if (!title) {
        if (year) { Toast.warning('이전 행사명을 입력하세요.'); return false; }
        return true;
    }
    if (year && !/^(19|20)\d{2}$/.test(year)) { Toast.warning('연도는 4자리로 입력하세요. (예: 2024)'); return false; }
    const next = Participation.cleanHistory([...spkHistory, { title, year }]);
    if (next.length === spkHistory.length) Toast.info('이미 추가한 행사입니다.');
    spkHistory = next; tEl.value = ''; yEl.value = '';
    renderHistory();
    return true;
}
window.addSpkHistory = function () {
    if (!document.getElementById('spkHistTitle').value.trim()) { Toast.warning('이전 행사명을 입력하세요.'); return; }
    if (takeHistoryInput()) document.getElementById('spkHistTitle').focus();
};
window.removeSpkHistory = function (i) { spkHistory.splice(i, 1); renderHistory(); };

window.openSpeakerModal = function () {
    if (!AdminAuth.requireEdit()) return;
    SPK_EDIT_ID = null;
    document.getElementById('spkModalTitle').textContent = '연자 등록';
    ['spkNameKo', 'spkNameEn', 'spkAffKo', 'spkAffEn', 'spkNatKo', 'spkNatEn', 'spkCv', 'spkEmail', 'spkPhone'].forEach(id => document.getElementById(id).value = '');
    document.getElementById('spkRoleExec').checked = false;
    document.getElementById('spkRoleAdvisor').checked = false;
    document.getElementById('spkRoleAmb').checked = false;
    document.getElementById('spkRoleModerator').checked = false;
    document.getElementById('spkRoleInvited').checked = false;
    setHistoryDraft([]);
    spkPhotoData = '';
    document.getElementById('spkPhotoFile').value = '';
    refreshSpkPhotoPreview();
    document.getElementById('spkModal').classList.add('open');
    setTimeout(() => document.getElementById('spkNameKo').focus(), 50);
};

window.editSpeaker = function (id) {
    if (!AdminAuth.requireEdit()) return;
    const s = SPEAKERS.find(x => x.id === id);
    if (!s) return;
    SPK_EDIT_ID = id;
    document.getElementById('spkModalTitle').textContent = '연자 수정';
    document.getElementById('spkNameKo').value = s.nameKo || '';
    document.getElementById('spkNameEn').value = s.nameEn || '';
    document.getElementById('spkAffKo').value = s.affiliationKo || '';
    document.getElementById('spkAffEn').value = s.affiliationEn || '';
    document.getElementById('spkNatKo').value = s.nationalityKo || '';
    document.getElementById('spkNatEn').value = s.nationalityEn || '';
    document.getElementById('spkCv').value = s.cv || '';
    document.getElementById('spkEmail').value = s.email || '';
    document.getElementById('spkPhone').value = s.phone || '';
    document.getElementById('spkRoleExec').checked = !!s.roleExec;
    document.getElementById('spkRoleAdvisor').checked = !!s.roleAdvisor;
    document.getElementById('spkRoleAmb').checked = !!s.roleAmb;
    document.getElementById('spkRoleModerator').checked = !!s.roleModerator;
    document.getElementById('spkRoleInvited').checked = !!s.roleInvited;
    setHistoryDraft(s.manualHistory);
    spkPhotoData = s.photoURL || s.photo || '';
    document.getElementById('spkPhotoFile').value = '';
    refreshSpkPhotoPreview();
    document.getElementById('spkModal').classList.add('open');
};

window.closeSpeakerModal = function () { document.getElementById('spkModal').classList.remove('open'); };

// 저장 처리 → 저장된 연자 id를 resolve. closeAfter=false면 모달 유지(CV 요청 발송용).
async function doSaveSpeaker(closeAfter) {
    if (!AdminAuth.requireEdit()) return Promise.reject(new Error('권한 없음'));
    const nameKo = document.getElementById('spkNameKo').value.trim();
    if (!nameKo) { Toast.warning('연자 이름(국문)을 입력하세요.'); return Promise.reject(new Error('이름 없음')); }

    // 중복 체크 (국문 이름 + 소속국문 조합)
    const affKo = document.getElementById('spkAffKo').value.trim();
    const dup = SPEAKERS.find(s => s.id !== SPK_EDIT_ID
        && (s.nameKo || '').trim() === nameKo && (s.affiliationKo || '').trim() === affKo);
    if (dup) { Toast.warning('이미 같은 이름·소속의 연자가 등록되어 있습니다.'); return Promise.reject(new Error('중복')); }

    if (!takeHistoryInput()) return Promise.reject(new Error('이전 행사 입력 오류'));   // [추가]를 안 누른 입력도 함께 저장

    const sid = SPK_EDIT_ID || uuid();

    // 사진: 새로 올린 base64면 Storage 업로드 → photoURL, 이미 URL이면 그대로, 비었으면 제거.
    //  - Storage 미설정/업로드 실패 시 base64로 폴백(기존 동작 유지).
    let photoURL = '', photoLegacy = null;
    if (spkPhotoData) {
        if (/^https?:/.test(spkPhotoData)) {
            photoURL = spkPhotoData;
        } else if (/^data:/.test(spkPhotoData)) {
            try {
                const url = await uploadSpeakerPhoto(sid, spkPhotoData);
                if (url) photoURL = url; else photoLegacy = spkPhotoData;
            } catch (e) { photoLegacy = spkPhotoData; }
        }
    }

    let data = {
        nameKo,
        nameEn: document.getElementById('spkNameEn').value.trim(),
        affiliationKo: affKo,
        affiliationEn: document.getElementById('spkAffEn').value.trim(),
        nationalityKo: document.getElementById('spkNatKo').value.trim(),
        nationalityEn: document.getElementById('spkNatEn').value.trim(),
        cv: document.getElementById('spkCv').value.trim(),
        email: document.getElementById('spkEmail').value.trim(),
        phone: document.getElementById('spkPhone').value.trim(),
        roleExec: document.getElementById('spkRoleExec').checked,
        roleAdvisor: document.getElementById('spkRoleAdvisor').checked,
        roleAmb: document.getElementById('spkRoleAmb').checked,
        roleModerator: document.getElementById('spkRoleModerator').checked,
        roleInvited: document.getElementById('spkRoleInvited').checked,   // 초청연자 (없으면 false 취급)
        photoURL: photoURL,       // Storage 다운로드 URL(공개 사진)
        manualHistory: spkHistory.length ? spkHistory.slice() : null,   // 이전 행사 참여 이력(수동)
        photo: photoLegacy,       // null이면 레거시 base64 제거(용량 절감)
        updatedAt: firebase.database.ServerValue.TIMESTAMP
    };

    try { data = await Contacts.splitSpeaker(sid, data); }
    catch (e) { Toast.error('연락처 저장 실패: ' + e.message); throw e; }
    if (SPK_EDIT_ID) {
        return SPK_ROOT.child(sid).update(data)
            .then(() => {
                logActivity('update', 'speaker', `연자 "${nameKo}" 수정`, { entityId: sid });
                if (closeAfter) { Toast.success('저장되었습니다.'); closeSpeakerModal(); }
                return sid;
            })
            .catch(e => { Toast.error('저장 실패: ' + e.message); throw e; });
    } else {
        data.order = SPEAKERS.length;
        data.createdAt = firebase.database.ServerValue.TIMESTAMP;
        return SPK_ROOT.child(sid).set(data)
            .then(() => {
                logActivity('create', 'speaker', `연자 "${nameKo}" 등록`, { entityId: sid });
                SPK_EDIT_ID = sid;   // 이후 편집/재발송이 같은 연자에 반영되도록
                document.getElementById('spkModalTitle').textContent = '연자 수정';
                if (closeAfter) { Toast.success('연자가 등록되었습니다.'); closeSpeakerModal(); }
                return sid;
            })
            .catch(e => { Toast.error('등록 실패: ' + e.message); throw e; });
    }
}
window.saveSpeaker = function () { doSaveSpeaker(true).catch(() => { }); };

/* ---------- 사진 Storage 일괄 이전 (레거시 base64 → Firebase Storage URL) ----------
   DB에 base64로 저장된 연자 사진을 Storage로 옮기고 photoURL 저장 + base64 제거.
   홈페이지/임베드가 사진을 CDN에서 받아 다운로드 사용량을 크게 줄인다. (1회 실행) */
window.migratePhotosToStorage = async function () {
    if (!AdminAuth.requireEdit()) return;
    if (!storageReady()) {
        Toast.error('Firebase Storage가 아직 설정되지 않았습니다. 콘솔에서 Storage 사용 설정 후 다시 시도하세요.');
        return;
    }
    const targets = SPEAKERS.filter(s => /^data:/.test(s.photo || '') && !/^https?:/.test(s.photoURL || ''));
    if (!targets.length) { Toast.info('이전할 base64 사진이 없습니다. (이미 모두 Storage로 이전됨)'); return; }
    const ok = await confirmDialog(`연자 사진 ${targets.length}명을 Firebase Storage로 이전할까요?\n(기존 base64는 제거되고 Storage URL로 교체됩니다. 안전을 위해 먼저 "💾 연자 백업"을 권장)`, { okText: '이전 시작' });
    if (!ok) return;
    const btn = document.getElementById('spkMigrateBtn'); if (btn) btn.disabled = true;
    let done = 0, fail = 0;
    for (const s of targets) {
        try {
            const url = await uploadSpeakerPhoto(s.id, s.photo);
            if (!url) { fail++; continue; }
            await SPK_ROOT.child(s.id).update({ photoURL: url, photo: null, updatedAt: firebase.database.ServerValue.TIMESTAMP });
            done++;
            if (done % 5 === 0 || done === targets.length) Toast.info(`이전 중… ${done}/${targets.length}`);
        } catch (e) { fail++; }
    }
    if (btn) btn.disabled = false;
    logActivity('update', 'speaker', `연자 사진 Storage 이전 ${done}건${fail ? ` (실패 ${fail})` : ''}`, {});
    Toast.success(`사진 이전 완료: ${done}건${fail ? ` · 실패 ${fail}건(다시 시도 가능)` : ''}`);
};

/* ---------- CV 요청 (메일 / 링크복사) — 저장 후 발송 ---------- */
const ORG_NAME = '대한미용성형레이저의학회(ASLS)';

// 전역(행사무관) CV 토큰 → /cvTokens/<t> = {c:'', s:id}
function shortToken(id) {
    const key = 'g|' + id;
    let h = 0x811c9dc5;
    for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(36);
}
function cvLink(id) {
    const t = shortToken(id);
    database.ref('/cvTokens/' + t).set({ c: '', s: id }).catch(() => { });
    const base = new URL('../../cv.html', location.href);   // 저장소 루트 cv.html?t=<t>
    base.searchParams.set('t', t);
    return base.href;
}
function cvContact(id) {
    if (id === SPK_EDIT_ID) {
        return {
            email: document.getElementById('spkEmail').value.trim(),
            name: document.getElementById('spkNameKo').value.trim() || document.getElementById('spkNameEn').value.trim()
        };
    }
    const s = SPEAKERS.find(x => x.id === id) || {};
    return { email: s.email || '', name: s.nameKo || s.nameEn || '' };
}
function requestCV(id) {
    const { email, name } = cvContact(id);
    const subject = 'ASLS 연자 정보(CV) 및 사진 등록 안내';
    const body =
`안녕하세요, ${name ? name + ' 선생님' : '선생님'}.

${ORG_NAME} 사무국입니다.
연자로 모시게 되어 진심으로 감사드립니다.

행사 준비를 위해 성함과 소속, 약력(CV), 프로필 사진을 아래 페이지에서 등록해 주시면 감사하겠습니다. 등록해 주신 내용은 학회에 자동 반영됩니다.

등록 페이지
${cvLink(id)}

궁금하신 점은 본 메일로 회신 주시면 안내드리겠습니다.
늘 감사드립니다.

${ORG_NAME} 사무국 드림`;
    const gmail = 'https://mail.google.com/mail/?view=cm&fs=1'
        + '&to=' + encodeURIComponent(email || '')
        + '&su=' + encodeURIComponent(subject)
        + '&body=' + encodeURIComponent(body);
    window.open(gmail, '_blank');
    if (!email) Toast.info('이메일이 없습니다. Gmail 작성창에서 수신인을 직접 입력하세요.');
}
function copyCVLink(id) {
    const url = 'ASLS 연자 정보 · CV 제출\n' + cvLink(id);
    const done = () => Toast.success('제출 링크를 복사했습니다. 문자·카톡 등에 붙여넣으세요.');
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done).catch(() => fallbackCopy(url, done));
    else fallbackCopy(url, done);
}
function fallbackCopy(text, done) {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { Toast.info('복사 실패 — 링크: ' + text); }
    ta.remove();
}
// 모달 버튼 — 입력값 저장 후 발송/복사
window.sendCvMail = function () { doSaveSpeaker(false).then(id => requestCV(id)).catch(() => { }); };
window.copyCvLinkBtn = function () { doSaveSpeaker(false).then(id => copyCVLink(id)).catch(() => { }); };

window.deleteSpeaker = async function (id) {
    if (!AdminAuth.requireEdit()) return;
    const s = SPEAKERS.find(x => x.id === id);
    const name = s ? (s.nameKo || s.nameEn || '') : '';
    const used = CONFS.filter(c => c._m && c._m.assigned.has(id)).map(c => c.title || '(제목 없음)');
    const note = used.length ? ` 강의·좌장에 배정된 연자입니다(${used.join(', ')}). 삭제해도 강의에 적힌 이름은 그대로 남고, 이 목록에서만 빠집니다.` : '';
    const ok = await confirmDialog(`"${name}" 연자를 삭제할까요?${note}`, { danger: true, okText: '삭제' });
    if (!ok) return;
    SPK_ROOT.child(id).remove()
        .then(() => {
            logActivity('delete', 'speaker', `연자 "${name}" 삭제`, { entityId: id });
            Toast.success('삭제되었습니다.');
        })
        .catch(e => Toast.error('삭제 실패: ' + e.message));
};

/* ---------- 사진 업로드/미리보기 ---------- */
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

// 배경 클릭으로는 닫지 않음 — 닫기/취소 버튼으로만 닫힘 (입력 보호)
