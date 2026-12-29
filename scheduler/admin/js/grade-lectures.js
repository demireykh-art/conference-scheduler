/**
 * grade-lectures.js — 등급별 강의 구성표 (읽기 전용 자동표 + 엑셀 내보내기)
 * 데이터는 기존 것을 모아 보여주기만 한다(새 구조 없음):
 *   - 등급        : /adminConferences/<id>/confPartners/<pid>/grade
 *   - 슬롯 종류·수 : /adminConferences/<id>/boothBenefits (열 + 등급별 숫자)  (없으면 전역 템플릿/기본값)
 *   - 강의 내용   : /adminConferences/<id>/lecturePool  (types 로 슬롯 종류 판정)
 * 각 칸의 ➕/✏️ 는 강의 관리의 실제 등록/수정 폼을 iframe 임베드로 그 자리에서 띄운다.
 */

let GL_CONF_ID = new URLSearchParams(location.search).get('id') || '';
if (!GL_CONF_ID) { try { GL_CONF_ID = localStorage.getItem('asls_lastConfId') || ''; } catch (e) { } }
let GL_CONF_LIST = [];
let GL_CONF_NAME = '';
let GL_BOOTH = { columns: [], grades: [], cells: {} };
let GL_BOOTH_TEMPLATE = null;
let GL_PARTNER_MAP = {};   // confPartners
let GL_POOL = [];          // lecturePool
let GL_ROOMS = {};         // rooms (시간표 배치)
let GL_PLACE = {};         // lectureId -> [{date, room, start, end}] (배정 위치)

document.getElementById('sidebarMount').innerHTML = renderSidebar('gradelectures');
Masters.init();
document.addEventListener('masters-change', () => renderGrade());
document.addEventListener('admin-auth-change', () => renderGrade());

// 부스 전역 템플릿(행사에 표 없을 때 fallback)
database.ref('/adminBoothBenefits').once('value').then(s => {
    const v = s.val();
    if (v && Array.isArray(v.columns) && Array.isArray(v.grades)) GL_BOOTH_TEMPLATE = v;
    applyGlBooth(null); renderGrade();
}).catch(() => { });

function applyGlBooth(conf) {
    const cb = conf && conf.boothBenefits;
    const hasGrades = s => s && Array.isArray(s.grades) && s.grades.length;
    const src = (cb && Array.isArray(cb.columns) && hasGrades(cb)) ? cb
        : hasGrades(GL_BOOTH_TEMPLATE) ? GL_BOOTH_TEMPLATE : null;
    if (src) GL_BOOTH = {
        columns: (Array.isArray(src.columns) && src.columns.length) ? src.columns : DEFAULT_BOOTH_COLUMNS.slice(),
        grades: src.grades, cells: src.cells || {}
    };
    else GL_BOOTH = { columns: DEFAULT_BOOTH_COLUMNS.slice(), grades: DEFAULT_BOOTH_GRADES.slice(), cells: JSON.parse(JSON.stringify(DEFAULT_BOOTH_CELLS)) };
}

/* ---------- 행사 목록 (가벼운 shallow 로드) ---------- */
(function loadGlConfs() {
    const DB = (window.AppConfig && AppConfig.firebase && AppConfig.firebase.databaseURL) || '';
    const apply = () => {
        if (!GL_CONF_ID || !GL_CONF_LIST.find(c => c.id === GL_CONF_ID)) GL_CONF_ID = GL_CONF_LIST.length ? GL_CONF_LIST[0].id : '';
        populateGlConfSelect(); subscribeGlConf();
    };
    fetch(DB + '/adminConferences.json?shallow=true&_=' + Date.now(), { cache: 'no-store' })
        .then(r => r.ok ? r.json() : null)
        .then(keymap => {
            if (!keymap) throw new Error('no shallow');
            const ids = Object.keys(keymap);
            return Promise.all(ids.map(id => Promise.all([
                database.ref('/adminConferences/' + id + '/title').once('value').then(s => s.val()).catch(() => ''),
                database.ref('/adminConferences/' + id + '/order').once('value').then(s => s.val()).catch(() => null)
            ]).then(([title, order]) => ({ id, title: title || '', order: order == null ? 9999 : order }))));
        })
        .then(arr => { GL_CONF_LIST = arr.sort((a, b) => a.order - b.order || (a.title || '').localeCompare(b.title || '', 'ko')); apply(); })
        .catch(() => { database.ref('/adminConferences').once('value').then(s => { GL_CONF_LIST = toOrderedArray(s.val() || {}); apply(); }).catch(() => { }); });
})();

function populateGlConfSelect() {
    const sel = document.getElementById('glConfSelect');
    if (!sel) return;
    sel.innerHTML = GL_CONF_LIST.length
        ? GL_CONF_LIST.map(c => `<option value="${c.id}">${escapeHtml(c.title || '(제목 없음)')}</option>`).join('')
        : '<option value="">(행사 없음)</option>';
    sel.value = GL_CONF_ID;
}
window.changeGlConf = function (id) {
    GL_CONF_ID = id;
    try { localStorage.setItem('asls_lastConfId', id); } catch (e) { }
    subscribeGlConf();
};

let _glPartnerSub = null, _glBoothSub = null, _glPoolSub = null, _glTitleSub = null, _glRoomsSub = null;
function subscribeGlConf() {
    [_glPartnerSub, _glBoothSub, _glPoolSub, _glTitleSub, _glRoomsSub].forEach(r => { if (r) r.off(); });
    _glPartnerSub = _glBoothSub = _glPoolSub = _glTitleSub = _glRoomsSub = null;
    if (!GL_CONF_ID) { GL_PARTNER_MAP = {}; GL_POOL = []; GL_ROOMS = {}; GL_PLACE = {}; GL_CONF_NAME = ''; renderGrade(); return; }
    const base = database.ref('/adminConferences/' + GL_CONF_ID);
    _glTitleSub = base.child('title');
    _glTitleSub.on('value', s => { GL_CONF_NAME = s.val() || ''; renderGrade(); });
    _glBoothSub = base.child('boothBenefits');
    _glBoothSub.on('value', s => { applyGlBooth({ boothBenefits: s.val() }); renderGrade(); });
    _glPartnerSub = base.child('confPartners');
    _glPartnerSub.on('value', s => { GL_PARTNER_MAP = s.val() || {}; renderGrade(); });
    _glPoolSub = base.child('lecturePool');
    _glPoolSub.on('value', s => { GL_POOL = toOrderedArray(s.val()); renderGrade(); });
    _glRoomsSub = base.child('rooms');
    _glRoomsSub.on('value', s => { GL_ROOMS = s.val() || {}; buildPlaceMap(); renderGrade(); });
}

/* ---------- 시간표 배치 위치 맵 (lectureId -> [{date,room,start,end}]) ---------- */
const GL_DOW = ['일', '월', '화', '수', '목', '금', '토'];
function glDateShort(d) {
    if (!d) return '';
    const dt = new Date(d + 'T00:00:00');
    if (isNaN(dt.getTime())) return d;
    return `${dt.getMonth() + 1}/${dt.getDate()}(${GL_DOW[dt.getDay()]})`;
}
function buildPlaceMap() {
    GL_PLACE = {};
    try {
        toOrderedArray(GL_ROOMS).forEach(room => {
            (computeRoom(room) || []).forEach(sess => {
                (sess.lectures || []).forEach(lec => {
                    if (!lec || lec.isBreak || !lec.lectureId) return;
                    (GL_PLACE[lec.lectureId] = GL_PLACE[lec.lectureId] || []).push({
                        date: room.date || '', room: room.name || '룸', start: lec._start, end: lec._end
                    });
                });
            });
        });
    } catch (e) { GL_PLACE = {}; }
}
// 배정 표시 텍스트(HTML). 미배정이면 '미배정'.
function glPlaceHtml(lectureId) {
    const arr = lectureId ? GL_PLACE[lectureId] : null;
    if (!arr || !arr.length) return '<span class="gl-unassigned">미배정</span>';
    return arr.map(p => {
        const t = (p.start != null) ? `${formatTime(p.start)}–${formatTime(p.end)}` : '';
        return `<span class="gl-place">${escapeHtml(glDateShort(p.date))}${p.date ? ' · ' : ''}${escapeHtml(p.room)}${t ? ' · ' + t : ''}</span>`;
    }).join('<br>');
}
function glPlaceText(lectureId) {
    const arr = lectureId ? GL_PLACE[lectureId] : null;
    if (!arr || !arr.length) return '미배정';
    return arr.map(p => {
        const t = (p.start != null) ? `${formatTime(p.start)}-${formatTime(p.end)}` : '';
        return `${glDateShort(p.date)}${p.date ? ' ' : ''}${p.room}${t ? ' ' + t : ''}`.trim();
    }).join(' / ');
}

/* ---------- 집계 helpers ---------- */
function glNumeric(val) { const n = parseInt(val, 10); return (!isNaN(n) && String(n) === String(val == null ? '' : val).trim()) ? n : 0; }
function glPartnerName(pid) {
    const m = Masters.partner(pid);
    if (m) return { ko: m.nameKo || '', en: m.nameEn || '' };
    const l = GL_POOL.find(x => x.partnerId === pid);
    return { ko: (l && l.partnerKo) || '(알 수 없음)', en: (l && l.partnerEn) || '' };
}
function glProduct(l) { return l ? (l.productKo || l.productEn || '') : ''; }
function glSpeaker(l) {
    if (!l || !Array.isArray(l.speakers) || !l.speakers.length) return '';
    return l.speakers.map(s => {
        const nm = s.nameKo || s.nameEn || '';
        const af = s.affiliationKo || '';
        return nm ? (af ? `${nm} (${af})` : nm) : '';
    }).filter(Boolean).join(', ');
}
function glSlotLabel(C, i, n) { return n > 1 ? `${C}${i + 1}` : C; }

// 등급 이름에 맞는 이모지 (행사마다 등급명이 달라 키워드 매칭 + 미매칭은 색상 팔레트로 구분)
function glGradeEmoji(key, idx) {
    if (key === '__none__') return '⚪';
    const s = String(key).toUpperCase().replace(/\s/g, '');
    const map = [
        [/(MEGA|메가)/, '👑'],
        [/(DIAMOND|다이아)/, '💎'],
        [/(PLATINUM|플래티|플레티)/, '🏆'],
        [/(GOLD|골드)/, '🥇'],
        [/(SILVER|실버)/, '🥈'],
        [/(BRONZE|브론즈|브론|동)/, '🥉'],
        [/(VIP|프리미엄|PREMIUM)/, '⭐'],
        [/(PARTNER|파트너|스폰서|SPONSOR)/, '🤝']
    ];
    for (const [re, em] of map) if (re.test(s)) return em;
    const palette = ['🔶', '🔷', '🟣', '🟢', '🟡', '🔴', '🟠', '🟤'];
    return palette[idx % palette.length];
}

// 등급 판정: 행사별(confPartners) 등급만 사용. 지정 전엔 미지정('').
// (등급은 행사마다 다르므로 전역 마스터 등급은 쓰지 않는다 — 참여사 관리 confGradeOf와 동일)
function glGradeOf(pid) {
    const cp = GL_PARTNER_MAP[pid];
    return (cp && cp.grade) || '';
}

function glBuildGroups() {
    const cols = GL_BOOTH.columns.slice();
    const ids = new Set(Object.keys(GL_PARTNER_MAP));
    GL_POOL.forEach(l => { if (l.partnerId) ids.add(l.partnerId); });
    const groups = new Map();   // gradeKey -> [pid]
    ids.forEach(pid => {
        const grade = glGradeOf(pid);
        const key = grade || '__none__';
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(pid);
    });
    const order = [];
    GL_BOOTH.grades.forEach(g => { if (groups.has(g)) order.push(g); });
    [...groups.keys()].forEach(k => { if (k !== '__none__' && !order.includes(k)) order.push(k); });
    if (groups.has('__none__')) order.push('__none__');
    order.forEach(k => {
        groups.get(k).sort((a, b) => {
            const oa = (GL_PARTNER_MAP[a] && GL_PARTNER_MAP[a].order != null) ? GL_PARTNER_MAP[a].order : 9999;
            const ob = (GL_PARTNER_MAP[b] && GL_PARTNER_MAP[b].order != null) ? GL_PARTNER_MAP[b].order : 9999;
            if (oa !== ob) return oa - ob;
            return glPartnerName(a).ko.localeCompare(glPartnerName(b).ko, 'ko');
        });
    });
    return { cols, order, groups };
}

// 회사 1곳의 슬롯 행 목록: [{slot, type, lec|null}]
function glCompanyRows(pid, gradeKey) {
    const grade = gradeKey === '__none__' ? '' : gradeKey;
    const cols = GL_BOOTH.columns;
    const cp = GL_PARTNER_MAP[pid] || {};
    const noLecture = !!cp.noLecture;   // '강의 없음(불참)' — 배정 슬롯 면제
    const paid = (cp.paidLectures && typeof cp.paidLectures === 'object') ? cp.paidLectures : {};
    const mine = GL_POOL.filter(l => l.partnerId === pid);
    const used = new Set();
    const rows = [];
    cols.forEach(C => {
        // 불참이면 예약 슬롯은 안 만든다(ent=0). 단, 실제 등록된 강의는 그대로 표시.
        const ent = noLecture ? 0 : (glNumeric((GL_BOOTH.cells[grade] || {})[C]) + (parseInt(paid[C], 10) || 0));
        const lecs = mine.filter(l => Array.isArray(l.types) && l.types.includes(C)).sort((a, b) => (a.order || 0) - (b.order || 0));
        lecs.forEach(l => used.add(l.id));
        const n = Math.max(ent, lecs.length);
        for (let i = 0; i < n; i++) rows.push({ slot: glSlotLabel(C, i, n), type: C, lec: lecs[i] || null });
    });
    // 미분류: 열(강의종류)에 안 들어간 강의 → 누락되지 않게 '기타'로
    mine.filter(l => !used.has(l.id)).forEach(l => rows.push({ slot: '기타', type: '', lec: l }));
    if (!rows.length) rows.push({ slot: '', type: '', lec: null, noLec: noLecture });   // 불참(또는 강의·혜택 없음)도 한 줄 표시
    return rows;
}

/* ---------- 렌더 ---------- */
function renderGrade() {
    const body = document.getElementById('glBody');
    if (!body) return;
    const sumEl = document.getElementById('glSummary');
    if (!GL_CONF_ID) { body.innerHTML = '<div class="card" style="padding:30px;text-align:center;color:var(--text-dim)">행사를 선택하세요.</div>'; if (sumEl) sumEl.textContent = ''; return; }
    const { order, groups } = glBuildGroups();
    const canEdit = !!(window.AdminAuth && AdminAuth.canEdit && AdminAuth.canEdit());
    const gradeName = k => k === '__none__' ? '(등급 미지정)' : k;

    if (!order.length) {
        body.innerHTML = '<div class="card" style="padding:30px;text-align:center;color:var(--text-dim)">표시할 참여사·강의가 없습니다. 참여사 관리에서 등급을 지정하거나 강의를 등록하세요.</div>';
        if (sumEl) sumEl.textContent = '';
        return;
    }

    let totalCompanies = 0, totalLectures = 0;
    let html = `<div class="card table-card gl-table-wrap"><table class="data-table gl-table"><thead><tr>
        <th style="width:36px">#</th><th style="width:150px">업체명</th><th style="width:160px">제품명</th>
        <th style="width:110px">강의</th>
        <th style="width:150px">배정 (날짜·룸·시간)</th>
        <th style="width:130px">연자</th>
        <th>강의제목 (국문)</th><th>강의제목 (영문)</th></tr></thead><tbody>`;
    order.forEach((k, gi) => {
        const comps = groups.get(k);
        html += `<tr class="gl-grade-row"><td colspan="8">${glGradeEmoji(k, gi)} ${escapeHtml(gradeName(k))} <span class="dim" style="font-weight:400">· ${comps.length}개사</span></td></tr>`;
        comps.forEach((pid, ci) => {
            totalCompanies++;
            const nm = glPartnerName(pid);
            // orphan = 참가 목록엔 있으나 마스터에 없고 강의도 없는 '삭제된 참여사'(마스터 로드 완료 시에만 판정)
            const isOrphan = !!(Masters.partners && Masters.partners.length) && !Masters.partner(pid) && !GL_POOL.find(x => x.partnerId === pid);
            const rows = glCompanyRows(pid, k);
            const span = rows.length;
            rows.forEach((r, ri) => {
                const l = r.lec;
                if (l) totalLectures++;
                const firstCell = ri === 0
                    ? `<td rowspan="${span}" class="gl-num">${ci + 1}</td><td rowspan="${span}" class="gl-comp"><b>${escapeHtml(nm.ko || '')}</b>${nm.en ? `<div class="en dim">${escapeHtml(nm.en)}</div>` : ''}${isOrphan ? `<div class="gl-orphan">삭제된 참여사${canEdit ? ` <button class="gl-mini" title="이 행사 참가 목록에서 제거(정리)" onclick="glRemoveOrphan('${pid}')">🧹 제거</button>` : ''}</div>` : ''}</td>`
                    : '';
                const titleKoCell = l
                    ? `<div class="gl-title">${escapeHtml(l.titleKo || '').replace(/\n/g, '<br>')}</div>${canEdit ? `<button class="gl-mini" title="이 강의 수정" onclick="glEditLecture('${l.id}')">✏️ 수정</button>` : ''}`
                    : (r.noLec
                        ? '<span class="gl-nolec">🚫 강의 없음 (불참)</span>'
                        : (canEdit ? `<button class="gl-add" title="이 슬롯에 강의 추가" onclick="glAddLecture('${pid}','${encodeURIComponent(r.type)}')">➕ 강의 추가</button>` : '<span class="dim">—</span>'));
                html += `<tr class="${l ? '' : 'gl-empty'}"${l ? ` data-lec="${escapeHtml(l.id)}"` : ''}>
                    ${firstCell}
                    <td class="gl-prod">${escapeHtml(glProduct(l))}</td>
                    <td class="gl-slot">${escapeHtml(r.slot)}</td>
                    <td class="gl-place-cell">${l ? glPlaceHtml(l.id) : ''}</td>
                    <td class="gl-spk">${escapeHtml(glSpeaker(l))}</td>
                    <td>${titleKoCell}</td>
                    <td class="en gl-titleen">${escapeHtml((l && l.titleEn) || '').replace(/\n/g, '<br>')}</td>
                </tr>`;
            });
        });
    });
    html += '</tbody></table></div>';
    body.innerHTML = html;
    if (sumEl) sumEl.textContent = `${GL_CONF_NAME ? GL_CONF_NAME + ' · ' : ''}${totalCompanies}개사 · 강의 ${totalLectures}건`;
}

/* ---------- 삭제된(orphan) 참여사 정리 ---------- */
window.glRemoveOrphan = function (pid) {
    if (!AdminAuth.requireEdit()) return;
    if (!GL_CONF_ID) return;
    confirmDialog('마스터(전체 참여사 리스트)에 없는 \'삭제된 참여사\'입니다.\n이 행사 참가 목록에서 제거(정리)할까요?\n(등록된 강의가 없는 잔여 데이터만 제거됩니다)', { okText: '제거', danger: true }).then(ok => {
        if (!ok) return;
        database.ref('/adminConferences/' + GL_CONF_ID + '/confPartners/' + pid).remove()
            .then(() => { if (window.logActivity) logActivity('update', 'partner', '삭제된 참여사(잔여) 참가 정리', { confId: GL_CONF_ID, confTitle: GL_CONF_NAME, entityId: pid }); Toast.success('참가 목록에서 제거했습니다.'); })
            .catch(e => Toast.error('제거 실패: ' + (e.message || e)));
    });
};

/* ---------- 강의 추가/수정 (강의 관리 폼 임베드) ---------- */
window.glAddLecture = function (pid, typeEnc) {
    if (!AdminAuth.requireEdit()) return;
    if (!GL_CONF_ID) { Toast.warning('먼저 행사를 선택하세요.'); return; }
    const type = decodeURIComponent(typeEnc || '');
    const f = document.getElementById('lecFrame');
    f.src = 'lectures.html?id=' + encodeURIComponent(GL_CONF_ID) + '&newLecture=1&embed=1&partner=' + encodeURIComponent(pid) + (type ? '&type=' + encodeURIComponent(type) : '');
    document.getElementById('lecFrameOverlay').style.display = '';
};
window.glEditLecture = function (lid) {
    if (!AdminAuth.requireEdit()) return;
    if (!GL_CONF_ID) return;
    const f = document.getElementById('lecFrame');
    f.src = 'lectures.html?id=' + encodeURIComponent(GL_CONF_ID) + '&embed=1&editLecture=' + encodeURIComponent(lid);
    document.getElementById('lecFrameOverlay').style.display = '';
};
function glCloseFrame() { const o = document.getElementById('lecFrameOverlay'); if (o) o.style.display = 'none'; const f = document.getElementById('lecFrame'); if (f) f.src = 'about:blank'; }
window.glCloseFrame = glCloseFrame;

window.addEventListener('message', function (e) {
    if (e.origin !== location.origin) return;
    const d = e.data; if (!d || d.source !== 'asls-lec') return;
    if (d.type === 'saved') {
        const pid = d.partnerId;
        // 강의만 있고 참여사(confPartners)에 없던 회사면 참가로 추가(등급 미지정 그룹에 표시됨)
        if (pid && GL_CONF_ID && !GL_PARTNER_MAP[pid]) {
            database.ref('/adminConferences/' + GL_CONF_ID + '/confPartners/' + pid)
                .set({ order: Object.keys(GL_PARTNER_MAP).length, grade: '' }).catch(function () { });
        }
        Toast.success(`강의${d.titleKo ? ` "${d.titleKo}"` : ''} 저장됨`);
        // GL_POOL/confPartners 구독이 자동으로 renderGrade 재호출
    } else if (d.type === 'close') {
        glCloseFrame();
    }
});

/* ---------- 엑셀 내보내기 ---------- */
window.exportGradeLectures = function () {
    if (typeof XLSX === 'undefined') { Toast.error('엑셀 모듈을 불러오지 못했습니다. 새로고침 후 다시 시도하세요.'); return; }
    if (!GL_CONF_ID) { Toast.warning('행사를 선택하세요.'); return; }
    const { order, groups } = glBuildGroups();
    const aoa = [];
    aoa.push([GL_CONF_NAME || '등급별 강의 구성표']);
    aoa.push([]);
    order.forEach(k => {
        const comps = groups.get(k);
        aoa.push([k === '__none__' ? '(등급 미지정)' : k]);
        aoa.push(['#', '업체명', '제품명', '강의', '배정(날짜·룸·시간)', '연자', '강의제목(국문)', '강의제목(영문)']);
        comps.forEach((pid, ci) => {
            const nm = glPartnerName(pid);
            const rows = glCompanyRows(pid, k);
            rows.forEach((r, ri) => {
                const l = r.lec;
                aoa.push([
                    ri === 0 ? (ci + 1) : '',
                    ri === 0 ? (nm.ko || '') : '',
                    glProduct(l),
                    r.slot,
                    l ? glPlaceText(l.id) : '',
                    glSpeaker(l),
                    (l && l.titleKo) || '',
                    (l && l.titleEn) || ''
                ]);
            });
        });
        aoa.push([]);
    });
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = [{ wch: 4 }, { wch: 18 }, { wch: 22 }, { wch: 12 }, { wch: 22 }, { wch: 18 }, { wch: 52 }, { wch: 52 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '등급별 강의');
    const safe = (GL_CONF_NAME || '행사').replace(/[\\/:*?"<>|]/g, '');
    XLSX.writeFile(wb, `등급별_강의_구성표_${safe}.xlsx`);
};
