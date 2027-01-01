/**
 * trip-inbox.js — 해외 연자 여행·강의 제출함 (검토·승인)
 *   + ASLS 이사회 앱(국내 연자) 강의 제출: source:'board', travel.status:'domestic' — 여행 일정 저장 없이 강의풀만 생성
 * 데이터: /tripSubmissions/<id> = { confId, speakerId, nameEn, nameKo, affiliationEn, nationality, email, phone,
 *           travel{...}, lectures[], note, lang, status, submittedAt }
 * 승인 시:
 *   - /adminSpeakerTrips/<confId>/<speakerId> = { ...travel, nameEn, email, phone, cvFileUrl, updatedAt }  (비공개)
 *   - 강의 제목 → /adminConferences/<confId>/lecturePool/<newId> (연자 연결)
 *   - /adminConferences/<confId>/confSpeakers/<speakerId> = { role:'연자', order }
 */
document.getElementById('sidebarMount').innerHTML = renderSidebar('tripinbox');

const TI_REF = database.ref('/tripSubmissions');
let SUBS = [];
const CONF_TITLES = {};
let tiSub = null;

function setNotice(html) { const n = document.getElementById('tiNotice'); if (n) { n.innerHTML = html || ''; n.style.display = html ? '' : 'none'; } }

function gate() {
    const stop = () => { if (tiSub) { tiSub.off(); tiSub = null; } };
    if (!AdminAuth.user) {
        setNotice('이 페이지는 로그인이 필요합니다. <button class="btn btn-sm btn-primary" style="margin-left:8px" onclick="openLoginGate && openLoginGate()">로그인</button>');
        document.getElementById('tiList').innerHTML = ''; stop(); return;
    }
    if (AdminAuth.role && !AdminAuth.canEdit()) {
        setNotice('편집 권한이 있는 사용자만 볼 수 있습니다.'); document.getElementById('tiList').innerHTML = ''; stop(); return;
    }
    if (!AdminAuth.role) { setNotice('권한 확인 중…'); return; }
    setNotice('');
    if (!tiSub) {
        // 주의: orderByChild('submittedAt') 는 submittedAt 키가 없는 제출(관리자 SDK로 쓰인 국내/이사회 앱 제출 등)을
        //       결과에서 통째로 제외한다 → "대기 N건인데 제출함엔 일부만 보임" 문제. 전체를 읽고 클라이언트에서 정렬한다.
        tiSub = TI_REF;
        tiSub.on('value', snap => {
            const arr = []; snap.forEach(ch => arr.push({ ...ch.val(), id: ch.key }));   // 키가 항상 id (값 안의 id 필드에 덮이지 않게)
            arr.sort((a, b) => (b.submittedAt || 0) - (a.submittedAt || 0));   // 최신 먼저(submittedAt 없으면 뒤로)
            SUBS = arr;
            [...new Set(arr.map(s => s.confId).filter(Boolean))].forEach(cid => {
                if (CONF_TITLES[cid] == null) database.ref('/adminConferences/' + cid + '/title').once('value').then(s => { CONF_TITLES[cid] = s.val() || cid; render(); }).catch(() => { });
            });
            render();
        }, err => { setNotice('불러올 수 없습니다: ' + err.message); });
    }
}
document.addEventListener('admin-auth-change', gate);

// 최신 제출을 서버에서 직접 다시 읽어 표시 — 실시간 구독이 어떤 이유로든(탭 멈춤·구독 끊김)
// 반영 안 되는 경우를 대비한 안전장치. silent=true 면 버튼 상태를 건드리지 않음(주기 폴링용).
function refreshInboxData(silent) {
    if (!(AdminAuth.user && AdminAuth.canEdit && AdminAuth.canEdit())) return;
    const btn = document.getElementById('tiRefreshBtn'); if (btn && !silent) btn.disabled = true;
    TI_REF.once('value')
        .then(snap => {
            const arr = []; snap.forEach(ch => arr.push({ ...ch.val(), id: ch.key }));
            arr.sort((a, b) => (b.submittedAt || 0) - (a.submittedAt || 0));
            SUBS = arr;
            [...new Set(arr.map(s => s.confId).filter(Boolean))].forEach(cid => {
                if (CONF_TITLES[cid] == null) database.ref('/adminConferences/' + cid + '/title').once('value').then(s => { CONF_TITLES[cid] = s.val() || cid; render(); }).catch(() => { });
            });
            render();
        })
        .catch(e => { if (!silent) Toast && Toast.error && Toast.error('새로고침 실패: ' + (e.message || e)); })
        .finally(() => { if (btn && !silent) btn.disabled = false; });
}
window.forceRefreshInbox = function () { refreshInboxData(false); };
// 탭이 다시 보일 때(모바일 복귀 등)·창 포커스 시 자동 새로고침
document.addEventListener('visibilitychange', () => { if (!document.hidden && tiSub) refreshInboxData(true); });
window.addEventListener('focus', () => { if (tiSub) refreshInboxData(true); });
// 탭을 열어둔 동안에도 주기적으로(20초) 최신 상태 확인 — 실시간 구독 누락 대비
setInterval(() => { if (!document.hidden && tiSub) refreshInboxData(true); }, 20000);

function fmtTs(ts) { if (!ts) return '-'; const d = new Date(ts), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; }
const lecsOf = s => { const l = s && s.lectures; return Array.isArray(l) ? l.filter(Boolean) : (l && typeof l === 'object' ? Object.values(l).filter(Boolean) : []); };
const isBoard = s => !!s && (s.source === 'board' || (s.travel && s.travel.status === 'domestic') || /^\[ASLS 이사회 앱\]/.test(s.note || ''));
// 제출값은 비로그인 연자가 보낸 외부 입력 → 화면에 넣기 전에 숫자·날짜·시간·링크 형식을 확인한다(형식이 다르면 표시하지 않음)
const numOf = v => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
const dateOf = v => /^\d{4,6}-\d{2}-\d{2}$/.test(v) ? String(v) : '';
const timeOf = v => /^\d{2}:\d{2}(:\d{2})?$/.test(v) ? String(v) : '';
function httpsUrl(v) { try { const u = new URL(String(v)); return u.protocol === 'https:' ? u.href : ''; } catch (e) { return ''; } }
function fileLink(url, label) {
    if (!url) return '';
    const u = httpsUrl(url);
    return u ? `<a href="${escapeHtml(u)}" target="_blank" rel="noopener noreferrer">${label}</a>` : `<span class="dim">${label} (잘못된 링크)</span>`;
}
function travelLine(t, s) {
    if (s && s.source === 'link') return '🏠 <b>국내 연자</b> · 연자 개인 링크로 제출 (여행 일정 없음)';
    if (isBoard(s)) return '🏠 <b>국내 연자</b> · ASLS 이사회 앱에서 제출 (여행 일정 없음)';
    if (!t) return '-';
    const nights = numOf(t.nights), companions = numOf(t.companions), arrive = dateOf(t.arriveDate), depart = dateOf(t.departDate);
    if (t.status !== 'confirmed') return '✈️ <b>미정</b>' + (nights ? ` · ${nights}박 예정` : '') + (companions ? ` · 동반 ${companions}` : '');
    const seg = [];
    if (arrive) seg.push(`도착 ${arrive} ${timeOf(t.arriveTime)}`.trim());
    if (depart) seg.push(`출발 ${depart} ${timeOf(t.departTime)}`.trim());
    if (nights) seg.push(`<b>${nights}박</b>`);
    if (companions) seg.push(`동반 ${companions}`);
    if (t.flight) seg.push(escapeHtml(t.flight));
    return '✈️ ' + (seg.join(' · ') || '확정');
}

function render() {
    const host = document.getElementById('tiList');
    const pending = SUBS.filter(s => s.status !== 'approved' && s.status !== 'rejected');
    const done = SUBS.filter(s => s.status === 'approved' || s.status === 'rejected');
    let html = `<div class="ss-summary" style="margin-bottom:10px">검토 대기 <b>${pending.length}</b>건 · 처리됨 ${done.length}건</div>`;
    if (!pending.length) html += `<div class="card empty-state">검토할 제출이 없습니다.</div>`;
    const safeCard = s => { try { return card(s); } catch (e) { console.error('trip-inbox card', s && s.id, e); return `<div class="card ti-card"><b>${escapeHtml((s && (s.nameKo || s.nameEn)) || s.id)}</b> — 표시 오류(${escapeHtml(e.message)}) <button class="btn btn-sm btn-danger-ghost" data-act="rejectTrip" data-id="${escapeHtml(s.id)}">반려</button></div>`; } };
    html += pending.map(safeCard).join('');
    if (done.length) html += `<details style="margin-top:16px"><summary style="cursor:pointer;color:var(--text-dim)">처리된 제출 ${done.length}건 보기</summary>${done.slice(0, 60).map(safeCard).join('')}</details>`;
    host.innerHTML = html;
}

function card(s) {
    const name = escapeHtml(s.nameEn || s.nameKo || '(이름 없음)') + (s.nameKo && s.nameEn ? ` <span class="dim">${escapeHtml(s.nameKo)}</span>` : '');
    const aff = [s.affiliationEn, s.nationality].filter(Boolean).map(escapeHtml).join(' · ');
    const contact = [s.email, s.phone].filter(Boolean).map(escapeHtml).join(' · ');
    const lecLine = l => {
        const t = escapeHtml(l.title || (l.type ? '[' + l.type + ']' : '(제목 미정)'));
        const bits = [];
        if (l.type && l.title) bits.push('종류: ' + escapeHtml(l.type));
        if (l.sponsor) bits.push('스폰서: ' + escapeHtml(l.sponsor));
        if (numOf(l.duration)) bits.push(numOf(l.duration) + '분');
        if (l.lang) bits.push(escapeHtml(l.lang));
        const abs = l.abstractUrl ? ' ' + fileLink(l.abstractUrl, '📎 초록') : '';
        return `<li>🎤 <b>${t}</b>${bits.length ? ' · ' + bits.join(' · ') : ''}${l.note ? ` <span class="dim">(${escapeHtml(l.note)})</span>` : ''}${abs}</li>`;
    };
    const lecs = lecsOf(s).length
        ? `<ul class="ti-lecs">${lecsOf(s).map(lecLine).join('')}</ul>`
        : '<div class="dim" style="margin:6px 0">강의 없음</div>';
    const docs = [];
    if (s.travel && s.travel.ticketUrl) docs.push(fileLink(s.travel.ticketUrl, '✈️ 항공권'));
    if (s.cvFileUrl) docs.push(fileLink(s.cvFileUrl, '📄 CV'));
    const docsLine = docs.length ? `<div class="ti-docs" style="font-size:0.84rem;margin-top:4px">첨부: ${docs.join(' · ')}</div>` : '';
    const badge = s.status === 'approved' ? '<span class="badge badge-ongoing">반영됨</span>' : (s.status === 'rejected' ? '<span class="badge badge-ended">반려</span>' : '');
    const actions = (s.status === 'approved' || s.status === 'rejected')
        ? `<div class="ti-actions"><button class="btn btn-sm" title="이 제출을 다시 '검토 대기'로 되돌려 재검토/재승인할 수 있게 합니다" data-act="reopenTrip" data-id="${escapeHtml(s.id)}">↩ 검토 대기로</button>
           <button class="btn btn-sm btn-danger-ghost" title="제출 기록만 지웁니다 (강의 관리에 들어간 강의는 그대로 — 강의는 강의 관리에서 삭제)" data-act="deleteTripSub" data-id="${escapeHtml(s.id)}">🗑 기록 삭제</button></div>`
        : `<div class="ti-actions"><button class="btn btn-sm btn-success" data-act="approveTrip" data-id="${escapeHtml(s.id)}">✔ 승인·반영</button>
           <button class="btn btn-sm btn-danger-ghost" data-act="rejectTrip" data-id="${escapeHtml(s.id)}">반려</button>
           <button class="btn btn-sm btn-danger-ghost" title="이 제출 기록을 바로 삭제 (오래된·중복 제출 정리용)" data-act="deleteTripSub" data-id="${escapeHtml(s.id)}">🗑 삭제</button></div>`;
    return `<div class="card ti-card">
        <div class="ti-head"><div><b style="font-size:1rem">${name}</b> ${badge}<div class="dim" style="font-size:0.82rem">${aff}${contact ? ' · ' + contact : ''}</div></div>
            <div class="dim" style="font-size:0.78rem;text-align:right">${escapeHtml(CONF_TITLES[s.confId] || s.confId || '')}<br>${fmtTs(s.submittedAt)} · ${s.lang === 'ko' ? '국문' : 'EN'}</div></div>
        <div class="ti-travel">${travelLine(s.travel, s)}</div>
        ${(isBoard(s) && !s.speakerId) ? `<div class="dim" style="font-size:0.84rem;margin-top:4px">⚠ 연자 연결 없음 — 승인 시 연자 리스트에서 같은 이름(${escapeHtml(s.nameKo || '')})을 찾아 연결합니다.</div>` : ''}
        ${(s.travel && s.travel.requests) ? `<div class="dim" style="font-size:0.84rem;margin-top:4px">요청: ${escapeHtml(s.travel.requests)}</div>` : ''}
        ${docsLine}
        ${lecs}
        ${s.note ? `<div class="dim" style="font-size:0.84rem">메모: ${escapeHtml(s.note)}</div>` : ''}
        ${actions}
    </div>`;
}

window.deleteTripSub = async function (id) {
    if (!AdminAuth.requireEdit()) return;
    const s = SUBS.find(x => x.id === id); if (!s) return;
    const ok = await confirmDialog(`"${s.nameKo || s.nameEn || ''}" 제출 기록을 삭제할까요?\n(강의 관리에 들어간 강의는 지워지지 않습니다 — 필요하면 강의 관리에서 삭제)\n이사회 앱의 해당 제출 표시도 사라집니다.`, { okText: '기록 삭제' });
    if (!ok) return;
    try {
        await TI_REF.child(id).remove();
        const still = (await TI_REF.child(id).once('value')).exists();   // 실제로 지워졌는지 서버에서 다시 확인
        if (still) { Toast.error('삭제가 서버에 반영되지 않았습니다. 잠시 후 다시 시도하거나 새로고침해 주세요.'); return; }
        SUBS = SUBS.filter(x => x.id !== id); render();
        logActivity('delete', 'lecture', `제출 기록 삭제 "${s.nameKo || s.nameEn || ''}"`, { confId: s.confId || '' });
        Toast.success('제출 기록을 삭제했습니다.');
    } catch (e) {
        const msg = (e && (e.code || e.message)) || '';
        if (/permission|denied/i.test(msg)) {
            Toast.error('삭제 권한이 거부되었습니다(PERMISSION_DENIED). 관리자/편집자 계정으로 로그인했는지 확인해 주세요. 계속되면 DB 보안규칙 점검이 필요합니다.');
        } else {
            Toast.error('삭제 실패: ' + msg);
        }
    }
};

window.rejectTrip = function (id) {
    if (!AdminAuth.requireEdit()) return;
    TI_REF.child(id + '/status').set('rejected').then(() => Toast.info('반려 처리했습니다.'));
};

// 처리된(승인/반려) 제출을 다시 '검토 대기'로 되돌림 — 재검토·재승인용
window.reopenTrip = function (id) {
    if (!AdminAuth.requireEdit()) return;
    TI_REF.child(id + '/status').set('pending')
        .then(() => Toast.success('검토 대기로 되돌렸습니다. 위 목록에서 다시 승인·반영할 수 있습니다.'))
        .catch(e => Toast.error('되돌리기 실패: ' + (e.message || e)));
};

window.approveTrip = async function (id) {
    if (!AdminAuth.requireEdit()) return;
    const s = SUBS.find(x => x.id === id); if (!s) return;
    const board = isBoard(s);
    // 이사회 앱 제출인데 연자 연결이 없으면 연자 리스트에서 같은 한글 이름 1명을 찾아 연결
    if (board && !s.speakerId && s.nameKo) {
        const all = (await database.ref('/adminSpeakers').once('value')).val() || {};
        const hit = Object.entries(all).filter(([, v]) => v && (v.nameKo || '').trim() === s.nameKo.trim());
        if (hit.length === 1) { s.speakerId = hit[0][0]; await TI_REF.child(id + '/speakerId').set(s.speakerId); }
        else { Toast.error(hit.length ? `연자 리스트에 "${s.nameKo}"가 ${hit.length}명 있어 자동 연결할 수 없습니다.` : `연자 리스트에 "${s.nameKo}"가 없습니다. 연자 리스트에 먼저 등록해 주세요.`); return; }
    }
    if (!s.confId || !s.speakerId) { Toast.error('행사/연자 정보가 없어 반영할 수 없습니다. (제출 링크 확인)'); return; }
    const lecList = lecsOf(s).filter(l => l.title || l.type);
    const ok = await confirmDialog(`"${s.nameEn || s.nameKo}" 제출을 승인·반영할까요?\n${board ? '' : '- 여행 일정·항공권·CV 저장\n'}- 강의 ${lecList.length}건 강의풀 생성\n- 이 행사 연자로 등록`, { okText: '승인·반영' });
    if (!ok) return;
    const base = '/adminConferences/' + s.confId;
    const updates = {};
    // 여행 일정(+ 항공권·CV·연락처) → 비공개 칸 /adminSpeakerTrips/<confId>/<speakerId> (관리자·편집자만 읽음)
    // 이사회 앱(국내 연자) 제출은 여행 일정이 없으므로 건너뜀
    const trip = board ? null : Object.assign({}, s.travel || {}, {
        nameEn: s.nameEn || '', nameKo: s.nameKo || '', email: s.email || '', phone: s.phone || '',
        cvFileUrl: s.cvFileUrl || '',
        updatedAt: firebase.database.ServerValue.TIMESTAMP
    });
    // 연자 참여 등록 — 이미 이 행사 연자면 기존 역할·순서 유지, 아니면 맨 뒤에 추가(해외·국내 공통)
    const curCS = (await database.ref(base + '/confSpeakers/' + s.speakerId).once('value')).val();
    if (!curCS) updates['confSpeakers/' + s.speakerId] = { role: '연자', order: 999 };
    // 재승인(연자가 수정 후 다시 제출) 대비 — 이 제출이 이전에 만든 강의(lectureIds)가 있으면 먼저 제거해 중복 생성을 막는다.
    //  (시간표에 배치된 사본도 함께 제거 → "다시 제출하면 최신 내용으로 교체" 의미. 배치는 다시 해야 함)
    // ★ 연자가 링크로 다시 제출하면 .set() 으로 제출 레코드가 통째로 덮어써져 lectureIds 가 지워진다.
    //   그래서 승인 때 만든 강의 id 를 '사무국 전용' 영속 인덱스(/tripApprovals/<conf>__<speaker>)에도 저장해 두고,
    //   재승인 시 그 인덱스를 우선 사용해 이전 강의를 확실히 제거한다(= 강의 중복 방지).
    const APPROVAL_KEY = s.confId + '__' + s.speakerId;
    let durableIds = [];
    try { const d = (await database.ref('/tripApprovals/' + APPROVAL_KEY).once('value')).val(); if (d && Array.isArray(d.lectureIds)) durableIds = d.lectureIds; } catch (e) { }
    const priorIds = (durableIds.length ? durableIds : (Array.isArray(s.lectureIds) ? s.lectureIds : [])).filter(Boolean);
    if (priorIds.length) {
        priorIds.forEach(lid => { updates['lecturePool/' + lid] = null; });
        const rooms = (await database.ref(base + '/rooms').once('value')).val() || {};
        Object.entries(rooms).forEach(([rid, room]) => Object.entries((room && room.sessions) || {}).forEach(([sid, sess]) =>
            Object.entries((sess && sess.lectures) || {}).forEach(([plid, pl]) => {
                if (pl && priorIds.includes(pl.lectureId)) updates[`rooms/${rid}/sessions/${sid}/lectures/${plid}`] = null;
            })));
    }
    // ★ 중복 방지 안전장치 — 이 제출의 강의와 '같은 제목·같은 연자'의 강의가 이미 강의풀에 있으면
    //   (이 제출이 과거에 만든 것[priorIds] 제외) 손으로 따로 넣은 중복일 수 있으므로 경고하고 건너뛴다.
    const poolNow = (await database.ref(base + '/lecturePool').once('value')).val() || {};
    const priorSet = new Set(priorIds);
    const _normT = v => String(v == null ? '' : v).toLowerCase().replace(/[\s\-:·.,()[\]]/g, '');
    const _spkMatch = (lec) => (Array.isArray(lec.speakers) ? lec.speakers : []).some(sp =>
        (sp.id && sp.id === s.speakerId)
        || (s.nameKo && sp.nameKo && sp.nameKo.trim() === s.nameKo.trim())
        || (s.nameEn && sp.nameEn && sp.nameEn.trim().toLowerCase() === s.nameEn.trim().toLowerCase()));
    const findDup = (title) => {
        const nt = _normT(title); if (nt.length < 4) return null;
        for (const [lid, lec] of Object.entries(poolNow)) {
            if (!lec || priorSet.has(lid)) continue;
            if (!_spkMatch(lec)) continue;
            const et = _normT(lec.titleKo || lec.titleEn || '');
            if (et && (et === nt || (et.length >= 6 && nt.length >= 6 && (et.includes(nt) || nt.includes(et))))) return { lid, lec };
        }
        return null;
    };
    const dupInfo = lecList.map(l => ({ l, dup: findDup(l.title || l.type || '') }));
    const dups = dupInfo.filter(x => x.dup);
    let createList = lecList;
    if (dups.length) {
        const names = dups.map(x => '· ' + (x.l.title || x.l.type || '(제목 미정)')).join('\n');
        const keepN = lecList.length - dups.length;
        const okDup = await confirmDialog(
            `이미 등록된 것으로 보이는 강의 ${dups.length}건이 있습니다(같은 제목·연자):\n${names}\n\n중복을 건너뛰고 ${keepN}건만 새로 반영할까요?\n연자 연결·승인 처리는 그대로 진행됩니다. (중복을 또 만들고 싶으면 승인 후 강의 관리에서 직접 추가하세요.)\n'취소'하면 아무것도 반영하지 않습니다.`,
            { okText: dups.length === lecList.length ? '중복이니 승인만(강의 생성 안 함)' : `중복 제외하고 ${keepN}건 반영`, cancelText: '취소' });
        if (!okDup) return;
        createList = dupInfo.filter(x => !x.dup).map(x => x.l);
    }
    // 강의풀 생성 (제목 없으면 종류를 제목 대신 사용, 종류→카테고리, 스폰서→파트너명, 초록 URL 보관)
    const spk = { id: s.speakerId, nameKo: s.nameKo || '', nameEn: s.nameEn || '', affiliationKo: '', affiliationEn: s.affiliationEn || '' };
    const newLids = [];
    createList.forEach((l, i) => {
        const lid = database.ref(base + '/lecturePool').push().key;
        newLids.push(lid);
        updates['lecturePool/' + lid] = {
            titleKo: l.title || l.type || '(제목 미정)', titleEn: '', duration: Number(l.duration) || 0,
            categories: l.type ? [l.type] : [], tags: [], types: [], speakers: [spk],
            partnerId: '', partnerKo: l.sponsor || '', partnerEn: '', productKo: '', productEn: '', productCategory: '', productDesc: '',
            abstractUrl: l.abstractUrl || '',
            memo: l.note || '', order: 9000 + i,
            createdAt: firebase.database.ServerValue.TIMESTAMP, updatedAt: firebase.database.ServerValue.TIMESTAMP
        };
    });
    try {
        // ① 핵심: 강의풀·연자 등록을 먼저 반영 — 여행일정(비공개 칸) 저장이 막혀도 강의는 반드시 등록되게 한다
        await database.ref(base).update(updates);
        // 재승인 시 교체가 가능하도록 이번에 만든 강의 id 들을 제출 기록 + 영속 인덱스에 남긴다
        //  (제출 레코드의 lectureIds 는 연자 재제출 시 지워질 수 있으므로, /tripApprovals 가 진짜 기준)
        await TI_REF.child(id).update({ status: 'approved', lectureIds: newLids });
        await database.ref('/tripApprovals/' + APPROVAL_KEY).set({ lectureIds: newLids, updatedAt: firebase.database.ServerValue.TIMESTAMP }).catch(() => { });
        // ② 여행 일정(+항공권·CV·연락처) → 비공개 칸. 실패해도 강의 등록은 유지하고 경고만 띄운다
        let tripWarn = '';
        if (trip) {
            try {
                await database.ref(`/adminSpeakerTrips/${s.confId}/${s.speakerId}`).set(trip);
                // 연락처는 연자 비공개 연락처에도 채움 (기존 값이 있으면 유지)
                const cur = (window.Contacts && Contacts.spk[s.speakerId]) || {};
                const c = { email: cur.email || s.email || '', phone: cur.phone || s.phone || '' };
                if ((c.email || c.phone) && window.Contacts && Contacts.ready) await database.ref('/adminSpeakerContacts/' + s.speakerId).set(c).catch(() => { });
            } catch (e) {
                tripWarn = ' (단, 여행 일정 저장은 실패 — DB 규칙에 adminSpeakerTrips 확인: ' + (e.message || e) + ')';
            }
        }
        logActivity('update', 'speaker', board ? `이사회 앱 강의 제출 "${s.nameKo || s.nameEn}" 승인·반영` : `해외 연자 "${s.nameEn || s.nameKo}" 일정·강의 제출 승인·반영`, { confId: s.confId, confTitle: CONF_TITLES[s.confId] || '', entityId: s.speakerId });
        const skipped = lecList.length - createList.length;
        const madeTxt = `강의 ${newLids.length}건 생성${skipped ? ` · 중복 ${skipped}건 건너뜀` : ''}`;
        if (tripWarn) Toast.error(madeTxt + '·연자는 등록됐습니다.' + tripWarn);
        else Toast.success(`승인·반영 완료. ${madeTxt} · 연자 연결 완료.`);
    } catch (e) { Toast.error('반영 실패: ' + (e.message || e)); }
};

// 카드 버튼: 제출 ID 를 코드 문자열에 넣지 않고 data-id 로만 전달 (목록 전체에 클릭 1개 위임)
const TI_ACTIONS = { approveTrip, rejectTrip, reopenTrip, deleteTripSub };
document.getElementById('tiList').addEventListener('click', e => {
    const b = e.target.closest('button[data-act]');
    if (b && Object.hasOwn(TI_ACTIONS, b.dataset.act)) TI_ACTIONS[b.dataset.act](b.dataset.id);
});

AdminAuth.onReady(gate);
