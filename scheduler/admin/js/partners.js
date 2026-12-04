/**
 * partners.js — 파트너사 관리 (마스터)
 * 데이터: /adminPartners/<id> = { nameKo, nameEn, products:[{nameKo,nameEn}], order }
 */

const PTN_ROOT = database.ref('/adminPartners');
let PARTNERS = [];
let PTN_EDIT_ID = null;
let PTN_SEARCH = '';
let BOOTH = { columns: DEFAULT_BOOTH_COLUMNS.slice(), grades: DEFAULT_BOOTH_GRADES.slice(), cells: JSON.parse(JSON.stringify(DEFAULT_BOOTH_CELLS)) };
let BOOTH_TEMPLATE = null;   // 전역 템플릿(행사에 표가 없을 때 fallback)
let CONF_BOOTH = null;       // 선택한 행사의 부스 혜택 표
let PLACED = {};              // { partnerId: { type: 배치수 } } — 선택한 행사 기준
let PLACED_CONF_NAME = '';
let CONF_PARTNERS = new Set(); // 선택한 행사에 참가하는 파트너사 id
let PRE_PARTNERS = new Set();  // 선택한 행사에 '신청전(참가 망설임)' 파트너사 id
let CONF_PARTNER_MAP = {};     // { partnerId: { order, grade } } — 행사별 등급
let CONF_CONTACTS = {};        // { partnerId: [{name,phone,email}] } — 행사별 담당자
let LAST_PLACED_CONF = null;
document.addEventListener('contacts-change', () => { if (!LAST_PLACED_CONF) return; CONF_CONTACTS = Contacts.partnerOf(PLACED_CONF_ID, LAST_PLACED_CONF); renderPartners(); });
let PTN_SORT = 'nameAsc';

document.getElementById('sidebarMount').innerHTML = renderSidebar('partners');

PTN_ROOT.on('value', snap => {
    PARTNERS = toOrderedArray(snap.val())
        .sort((a, b) => (a.nameKo || '').localeCompare(b.nameKo || '', 'ko'));
    renderPartners();
});

// 부스 혜택 표는 행사별(/adminConferences/<id>/boothBenefits) — 아래 subscribePlacedConf에서 반영.
// 행사에 표가 없을 때를 위한 전역 템플릿 1회 로드.
database.ref('/adminBoothBenefits').once('value').then(s => {
    const v = s.val();
    if (v && Array.isArray(v.columns) && Array.isArray(v.grades)) BOOTH_TEMPLATE = v;
    applyBooth(); populateGradeSelect(); renderPartners();
}).catch(() => { populateGradeSelect(); renderPartners(); });

// 현재 선택 행사의 부스 표 → BOOTH 반영 (없으면 템플릿 → 기본값)
// 등급(grades)이 비어 있으면 등급 드롭다운이 텅 비게 되므로, 비어 있으면 다음 소스로 폴백한다.
function applyBooth() {
    const hasGrades = s => s && Array.isArray(s.grades) && s.grades.length > 0;
    const src = hasGrades(CONF_BOOTH) ? CONF_BOOTH
        : hasGrades(BOOTH_TEMPLATE) ? BOOTH_TEMPLATE
            : null;
    if (src) {
        BOOTH = {
            columns: (Array.isArray(src.columns) && src.columns.length) ? src.columns : DEFAULT_BOOTH_COLUMNS.slice(),
            grades: src.grades,
            cells: src.cells || {}
        };
    } else {
        BOOTH = { columns: DEFAULT_BOOTH_COLUMNS.slice(), grades: DEFAULT_BOOTH_GRADES.slice(), cells: JSON.parse(JSON.stringify(DEFAULT_BOOTH_CELLS)) };
    }
}

// 선택한 행사 기준으로 배치된 강의 수 집계 (파트너 + 강의유형)
let CONF_LIST = [];
let PLACED_CONF_ID = '';
try { PLACED_CONF_ID = localStorage.getItem('asls_lastConfId') || ''; } catch (e) { }
let placedRef = null;

// 행사 목록: 제목/정렬값만 가볍게 조회(각 행사 포스터·시간표·강의풀 등 대용량 제외).
// 선택한 행사만 subscribePlacedConf()에서 구독. shallow 실패 시 전체 로드로 폴백.
(function loadPtnConfs() {
    const DB = (window.AppConfig && AppConfig.firebase && AppConfig.firebase.databaseURL) || '';
    const apply = () => {
        if (!PLACED_CONF_ID || !CONF_LIST.find(c => c.id === PLACED_CONF_ID)) PLACED_CONF_ID = CONF_LIST.length ? CONF_LIST[0].id : '';
        populateConfSelect();
        subscribePlacedConf();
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
        .then(arr => { CONF_LIST = arr.sort((a, b) => a.order - b.order || (a.title || '').localeCompare(b.title || '', 'ko')); apply(); })
        .catch(() => { database.ref('/adminConferences').once('value').then(s => { CONF_LIST = toOrderedArray(s.val() || {}); apply(); }).catch(() => { }); });
})();

function populateConfSelect() {
    const sel = document.getElementById('placedConfSelect');
    if (!sel) return;
    sel.innerHTML = CONF_LIST.length
        ? CONF_LIST.map(c => `<option value="${c.id}">${escapeHtml(c.title || '(제목 없음)')}</option>`).join('')
        : '<option value="">(행사 없음)</option>';
    sel.value = PLACED_CONF_ID;
}

function subscribePlacedConf() {
    if (placedRef) { placedRef.off(); placedRef = null; }
    PLACED = {};
    PLACED_CONF_NAME = '';
    if (!PLACED_CONF_ID) { renderPartners(); return; }
    placedRef = database.ref('/adminConferences/' + PLACED_CONF_ID);
    placedRef.on('value', snap => {
        const conf = snap.val() || {};
        PLACED_CONF_NAME = conf.title || '';
        CONF_PARTNER_MAP = conf.confPartners || {};
        CONF_PARTNERS = new Set(Object.keys(CONF_PARTNER_MAP));
        PRE_PARTNERS = new Set(Object.keys(conf.prePartners || {}));
        LAST_PLACED_CONF = conf;
        CONF_CONTACTS = Contacts.partnerOf(PLACED_CONF_ID, conf);   // 행사별 담당자 연락처 (비공개 칸 우선)
        CONF_BOOTH = (conf.boothBenefits && Array.isArray(conf.boothBenefits.columns) && Array.isArray(conf.boothBenefits.grades)) ? conf.boothBenefits : null;
        applyBooth();
        populateGradeSelect();
        PLACED = {};
        Object.values(conf.rooms || {}).forEach(room =>
            Object.values(room.sessions || {}).forEach(sess =>
                Object.values(sess.lectures || {}).forEach(lec => {
                    if (!lec.partnerId) return;
                    (Array.isArray(lec.types) ? lec.types : []).forEach(t => {
                        PLACED[lec.partnerId] = PLACED[lec.partnerId] || {};
                        PLACED[lec.partnerId][t] = (PLACED[lec.partnerId][t] || 0) + 1;
                    });
                })));
        renderPartners();
    });
}

window.changePlacedConf = function (id) {
    PLACED_CONF_ID = id;
    try { localStorage.setItem('asls_lastConfId', id); } catch (e) { }
    subscribePlacedConf();
};

function populateGradeSelect() {
    const sel = document.getElementById('ptnGrade');
    if (!sel) return;
    const cur = sel.value;
    sel.innerHTML = '<option value="">(등급 없음)</option>' +
        BOOTH.grades.map(g => `<option value="${escapeHtml(g)}">${escapeHtml(g)}</option>`).join('');
    sel.value = cur;
}

// 선택 행사 기준 파트너 등급 (없으면 예전 마스터 등급으로 폴백)
function confGradeOf(p) {
    const cp = CONF_PARTNER_MAP[p.id];
    return (cp && cp.grade) || p.grade || '';
}

// 숫자 혜택인지 판별 (셀 값이 순수 숫자)
function numericBenefit(val) {
    const n = parseInt(val, 10);
    return (!isNaN(n) && String(n) === String(val == null ? '' : val).trim()) ? n : 0;
}
// 이 셀이 "신청가능(유료)" 대상인지
function isPaidEligibleCell(val) { return String(val == null ? '' : val).includes('신청가능'); }
// 파트너의 이 행사 추가 유료강의 신청 { col: count }
function paidOf(p) {
    const cp = CONF_PARTNER_MAP[p.id];
    return (cp && cp.paidLectures && typeof cp.paidLectures === 'object') ? cp.paidLectures : {};
}

// 파트너 등급 → 혜택(숫자) + 추가 유료강의 신청 태그: "정규강의(일) 미배치 X · 배치 Y"
function benefitTags(p) {
    const grade = confGradeOf(p);
    const cells = (grade && BOOTH.cells[grade]) || {};
    const placed = PLACED[p.id] || {};
    const paid = paidOf(p);
    const cols = [];
    BOOTH.columns.forEach(col => { if (numericBenefit(cells[col]) > 0 || (parseInt(paid[col], 10) || 0) > 0) cols.push(col); });
    const tags = cols.map(col => {
        const paidN = parseInt(paid[col], 10) || 0;
        const entitled = numericBenefit(cells[col]) + paidN;
        if (entitled <= 0) return '';
        const done = placed[col] || 0;
        const un = Math.max(0, entitled - done);
        const paidMark = paidN > 0 ? ` <span class="paid-mark">유료 ${paidN}</span>` : '';
        return `<span class="benefit-tag">${escapeHtml(col)}${paidMark} <span class="un">미배치 ${un}</span>${done ? ` · <b>배치 ${done}</b>` : ''}</span>`;
    }).filter(Boolean);
    return tags.join('');
}

document.getElementById('ptnSearch').addEventListener('input', e => {
    PTN_SEARCH = e.target.value.trim().toLowerCase();
    renderPartners();
});

// 정렬 드롭다운
(function initSort() {
    const sel = document.getElementById('ptnSort');
    if (!sel) return;
    sel.innerHTML = sortOptionsHtml(PTN_SORT, '이름');
    sel.addEventListener('change', () => { PTN_SORT = sel.value; renderPartners(); });
})();

// 참가 현황별 보기 필터 — 마지막 선택 유지 (localStorage)
(function initStatusFilter() {
    const sel = document.getElementById('ptnStatusFilter');
    if (!sel) return;
    try { sel.value = localStorage.getItem('asls_ptnStatusFilter') || ''; } catch (e) { }
})();
window.onPtnStatusChange = function () {
    const sel = document.getElementById('ptnStatusFilter');
    try { localStorage.setItem('asls_ptnStatusFilter', sel ? sel.value : ''); } catch (e) { }
    renderPartners();
};

// 선택 행사 참가여부 토글 (참가 체크 시 '신청전'은 자동 해제)
window.toggleParticipation = function (id, on) {
    if (!AdminAuth.requireEdit()) { renderPartners(); return; }
    if (!PLACED_CONF_ID) { Toast.warning('먼저 행사를 선택하세요.'); renderPartners(); return; }
    const base = '/adminConferences/' + PLACED_CONF_ID;
    const updates = {};
    if (on) {
        updates['confPartners/' + id] = { order: CONF_PARTNERS.size, grade: (CONF_PARTNER_MAP[id] && CONF_PARTNER_MAP[id].grade) || '' };
        updates['prePartners/' + id] = null;   // 참가 → 신청전 해제
    } else {
        updates['confPartners/' + id] = null;
    }
    const p = PARTNERS.find(x => x.id === id);
    database.ref(base).update(updates)
        .then(() => logActivity('participate', 'partner',
            `파트너사 "${p ? p.nameKo : ''}" ${on ? '참가 추가' : '참가 해제'}`,
            { confId: PLACED_CONF_ID, confTitle: PLACED_CONF_NAME, entityId: id }))
        .catch(e => Toast.error('참가 설정 실패: ' + e.message));
};

// 선택 행사 '신청전' 토글 (신청전 지정 시 참가는 자동 해제, 다시 누르면 미참가)
window.togglePreApply = function (id) {
    if (!AdminAuth.requireEdit()) { renderPartners(); return; }
    if (!PLACED_CONF_ID) { Toast.warning('먼저 행사를 선택하세요.'); renderPartners(); return; }
    const base = '/adminConferences/' + PLACED_CONF_ID;
    const on = !PRE_PARTNERS.has(id);   // 현재 신청전이 아니면 → 신청전으로
    const updates = {};
    if (on) {
        updates['prePartners/' + id] = true;
        updates['confPartners/' + id] = null;   // 신청전 → 참가 해제
    } else {
        updates['prePartners/' + id] = null;     // 신청전 해제 → 미참가
    }
    const p = PARTNERS.find(x => x.id === id);
    database.ref(base).update(updates)
        .then(() => logActivity('participate', 'partner',
            `파트너사 "${p ? p.nameKo : ''}" ${on ? '신청전 지정' : '신청전 해제'}`,
            { confId: PLACED_CONF_ID, confTitle: PLACED_CONF_NAME, entityId: id }))
        .catch(e => Toast.error('신청전 설정 실패: ' + e.message));
};

// 선택 행사 기준 파트너 등급 저장 (행사별)
window.setPartnerGrade = function (id, grade) {
    if (!AdminAuth.requireEdit()) { renderPartners(); return; }
    if (!PLACED_CONF_ID) { Toast.warning('먼저 행사를 선택하세요.'); renderPartners(); return; }
    const p = PARTNERS.find(x => x.id === id);
    database.ref('/adminConferences/' + PLACED_CONF_ID + '/confPartners/' + id).update({ grade: grade || '' })
        .then(() => logActivity('update', 'partner', `파트너사 "${p ? p.nameKo : ''}" 등급 → ${grade || '(없음)'}`,
            { confId: PLACED_CONF_ID, confTitle: PLACED_CONF_NAME, entityId: id }))
        .catch(e => Toast.error('등급 저장 실패: ' + e.message));
};

// 이 행사 부스 수 저장 (confPartners/<id>/booth)
window.setPartnerBooth = function (id, val) {
    if (!AdminAuth.requireEdit()) { renderPartners(); return; }
    if (!PLACED_CONF_ID) { Toast.warning('먼저 행사를 선택하세요.'); renderPartners(); return; }
    const booth = String(val == null ? '' : val).trim();
    database.ref('/adminConferences/' + PLACED_CONF_ID + '/confPartners/' + id + '/booth').set(booth || null)
        .then(() => { const p = PARTNERS.find(x => x.id === id); logActivity('update', 'partner', `참여사 "${p ? p.nameKo : ''}" 부스수 → ${booth || '(없음)'}`, { confId: PLACED_CONF_ID, confTitle: PLACED_CONF_NAME, entityId: id }); })
        .catch(e => Toast.error('부스수 저장 실패: ' + e.message));
};

function partnerProducts(p) { return Array.isArray(p.products) ? p.products : []; }

/* ---------- 행사별 담당자 연락처 ---------- */
function contactsOf(pid) { const c = CONF_CONTACTS[pid]; return Array.isArray(c) ? c : []; }
let CONTACT_PID = null;

window.openContactModal = function (pid) {
    if (!AdminAuth.requireEdit()) return;
    if (!PLACED_CONF_ID) { Toast.warning('먼저 행사를 선택하세요.'); return; }
    CONTACT_PID = pid;
    const p = PARTNERS.find(x => x.id === pid);
    document.getElementById('contactModalTitle').textContent = `담당자 — ${p ? (p.nameKo || p.nameEn) : ''}`;
    document.getElementById('contactConfLabel').textContent = `행사: ${PLACED_CONF_NAME} (행사별로 담당자가 다르게 저장됩니다)`;
    const rows = contactsOf(pid);
    document.getElementById('contactRows').innerHTML = '';
    if (rows.length) rows.forEach(c => addContactRow(c)); else addContactRow();
    document.getElementById('contactModal').classList.add('open');
};
window.addContactRow = function (c) {
    c = (c && typeof c === 'object') ? c : {};
    document.getElementById('contactRows').insertAdjacentHTML('beforeend', `
        <div class="contact-item">
            <input class="ct-name" placeholder="담당자 이름" value="${escapeHtml(c.name || '')}">
            <input class="ct-phone" placeholder="전화번호" value="${escapeHtml(c.phone || '')}">
            <input class="ct-email" placeholder="이메일" value="${escapeHtml(c.email || '')}">
            <button type="button" class="btn btn-sm btn-danger-ghost" title="삭제" onclick="this.closest('.contact-item').remove()">✕</button>
        </div>`);
};
window.closeContactModal = function () { document.getElementById('contactModal').classList.remove('open'); };
window.saveContacts = function () {
    if (!AdminAuth.requireEdit()) return;
    const list = [...document.querySelectorAll('#contactRows .contact-item')].map(r => ({
        name: r.querySelector('.ct-name').value.trim(),
        phone: r.querySelector('.ct-phone').value.trim(),
        email: r.querySelector('.ct-email').value.trim()
    })).filter(c => c.name || c.phone || c.email);
    const p = PARTNERS.find(x => x.id === CONTACT_PID);
    Contacts.savePartner(PLACED_CONF_ID, CONTACT_PID, list)
        .then(() => {
            logActivity('update', 'partner', `파트너사 "${p ? p.nameKo : ''}" 담당자 ${list.length}명 저장`, { confId: PLACED_CONF_ID, confTitle: PLACED_CONF_NAME, entityId: CONTACT_PID });
            Toast.success('담당자 정보를 저장했습니다.'); closeContactModal();
        })
        .catch(e => Toast.error('저장 실패: ' + e.message));
};

/* ---------- 강의 바로 등록 (참여사 → 이 행사 강의풀) ---------- */
let PTN_LEC_PID = null;
let PTN_SPK_CACHE = null;   // /adminSpeakers 1회 로드 캐시 (강의 등록 시에만)

window.openPtnLecModal = function (pid) {
    if (!AdminAuth.requireEdit()) return;
    if (!PLACED_CONF_ID) { Toast.warning('먼저 행사를 선택하세요.'); return; }
    const p = PARTNERS.find(x => x.id === pid);
    if (!p) return;
    PTN_LEC_PID = pid;
    document.getElementById('ptnLecTitle').textContent = `강의 등록 — ${p.nameKo || p.nameEn || ''}`;
    document.getElementById('ptnLecSub').textContent = `행사: ${PLACED_CONF_NAME} · 스폰서: ${p.nameKo || ''}${p.nameEn ? ' (' + p.nameEn + ')' : ''}`;
    ['ptnLecTitleKo', 'ptnLecTitleEn', 'ptnLecSpeakerKo', 'ptnLecSpeakerEn', 'ptnLecAffil'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
    document.getElementById('ptnLecDur').value = 20;
    document.getElementById('ptnLecModal').classList.add('open');
    setTimeout(() => document.getElementById('ptnLecTitleKo').focus(), 50);
};
window.closePtnLecModal = function () { document.getElementById('ptnLecModal').classList.remove('open'); };

function ptnSpkNorm(s) { return String(s == null ? '' : s).replace(/\s|원장님|교수님|선생님|원장|교수|선생|박사|님/g, '').toLowerCase(); }

window.savePtnLec = async function () {
    if (!AdminAuth.requireEdit()) return;
    if (!PLACED_CONF_ID) { Toast.warning('먼저 행사를 선택하세요.'); return; }
    const p = PARTNERS.find(x => x.id === PTN_LEC_PID);
    const titleKo = document.getElementById('ptnLecTitleKo').value.trim();
    const titleEn = document.getElementById('ptnLecTitleEn').value.trim();
    const spkKo = document.getElementById('ptnLecSpeakerKo').value.trim();
    const spkEn = document.getElementById('ptnLecSpeakerEn').value.trim();
    const affil = document.getElementById('ptnLecAffil').value.trim();
    const duration = Math.max(1, parseInt(document.getElementById('ptnLecDur').value, 10) || 20);
    if (!titleKo) { Toast.warning('강의 제목(국문)을 입력하세요.'); return; }

    const base = database.ref('/adminConferences/' + PLACED_CONF_ID);
    const btn = document.querySelector('#ptnLecModal .modal-actions .btn-primary'); if (btn) btn.disabled = true;
    try {
        // 1) 연자 매칭/생성 (마스터 /adminSpeakers)
        let speakers = [];
        if (spkKo || spkEn) {
            if (!PTN_SPK_CACHE) PTN_SPK_CACHE = (await database.ref('/adminSpeakers').once('value')).val() || {};
            const all = PTN_SPK_CACHE;
            const nKo = ptnSpkNorm(spkKo), nEn = ptnSpkNorm(spkEn);
            let sid = '', sdata = null;
            for (const [id, v] of Object.entries(all)) {
                if (!v) continue;
                const vko = ptnSpkNorm(v.nameKo), ven = ptnSpkNorm(v.nameEn);
                if ((nKo && (vko === nKo || ven === nKo)) || (nEn && (ven === nEn || vko === nEn))) { sid = id; sdata = v; break; }
            }
            if (!sid) {
                sid = uuid();
                sdata = { nameKo: spkKo || spkEn, nameEn: spkEn || '', affiliationKo: affil || '', affiliationEn: '', order: Object.keys(all).length, createdAt: firebase.database.ServerValue.TIMESTAMP };
                await database.ref('/adminSpeakers/' + sid).set(sdata);
                PTN_SPK_CACHE[sid] = sdata;   // 캐시에 반영 (중복 생성 방지)
            }
            speakers = [{ id: sid, nameKo: sdata.nameKo || spkKo, nameEn: sdata.nameEn || spkEn || '', affiliationKo: sdata.affiliationKo || affil || '', affiliationEn: sdata.affiliationEn || '' }];
            // 행사별 연자/사회자(confSpeakers)에 연결
            const curCS = (await base.child('confSpeakers/' + sid).once('value')).val();
            if (!curCS) {
                const csAll = (await base.child('confSpeakers').once('value')).val() || {};
                await base.child('confSpeakers/' + sid).set({ role: '연자', order: Object.keys(csAll).length });
            }
        }
        // 2) 강의풀 생성
        const lid = uuid();
        await base.child('lecturePool/' + lid).set({
            titleKo, titleEn, memo: '', memoPublic: false, duration,
            categories: [], tags: [], types: [], speakers,
            partnerId: PTN_LEC_PID, partnerKo: p ? (p.nameKo || '') : '', partnerEn: p ? (p.nameEn || '') : '',
            productKo: '', productEn: '', productCategory: '', productDesc: '',
            order: Date.now(), createdAt: firebase.database.ServerValue.TIMESTAMP, updatedAt: firebase.database.ServerValue.TIMESTAMP
        });
        // 3) 이 회사가 아직 '참가'가 아니면 참가로 표시 (강의 = 참여 전제)
        if (!CONF_PARTNERS.has(PTN_LEC_PID)) {
            await base.update({
                ['confPartners/' + PTN_LEC_PID]: { order: CONF_PARTNERS.size, grade: (CONF_PARTNER_MAP[PTN_LEC_PID] && CONF_PARTNER_MAP[PTN_LEC_PID].grade) || '' },
                ['prePartners/' + PTN_LEC_PID]: null
            });
        }
        logActivity('create', 'lecture', `참여사 "${p ? p.nameKo : ''}" 강의 "${titleKo}" 등록${speakers.length ? ' (연자 ' + speakers[0].nameKo + ')' : ''}`, { confId: PLACED_CONF_ID, confTitle: PLACED_CONF_NAME, entityId: lid });
        Toast.success('강의를 등록했습니다. 강의 관리·시간표에서 확인하세요.');
        closePtnLecModal();
    } catch (e) {
        Toast.error('강의 등록 실패: ' + (e.message || e));
    } finally { if (btn) btn.disabled = false; }
};

function renderPartners() {
    document.getElementById('ptnCount').textContent = PARTNERS.length;
    const partCountEl = document.getElementById('ptnPartCount');
    if (partCountEl) partCountEl.textContent = CONF_PARTNERS.size;
    const preCountEl = document.getElementById('ptnPreCount');
    if (preCountEl) preCountEl.textContent = PRE_PARTNERS.size;

    const q = PTN_SEARCH;
    const statusSel = document.getElementById('ptnStatusFilter');
    const statusMode = statusSel ? statusSel.value : '';
    const hasConf = !!PLACED_CONF_ID;

    let list = q
        ? PARTNERS.filter(p => [p.nameKo, p.nameEn].some(v => (v || '').toLowerCase().includes(q))
            || partnerProducts(p).some(pr => [pr.nameKo, pr.nameEn].some(v => (v || '').toLowerCase().includes(q))))
        : PARTNERS.slice();
    // 참가 현황별 보기: 전체 / 본행사 참가 / 신청전 / 미참가
    // ★ 검색 중에는 '참가 현황' 필터를 적용하지 않는다 — 이름으로 찾을 땐 참가 여부와 무관하게 전부 보여야
    //   (안 그러면 "이미 등록됐다는데 검색엔 안 보임" 같은 혼란이 생김)
    const noteEl = document.getElementById('ptnFilterNote');
    if (q) {
        if (noteEl) noteEl.textContent = statusMode ? '🔎 검색 중에는 ‘참가 현황’ 필터를 무시합니다' : '';
    } else {
        if (noteEl) noteEl.textContent = '';
        if (statusMode === 'joined') list = list.filter(p => CONF_PARTNERS.has(p.id));
        else if (statusMode === 'pre') list = list.filter(p => PRE_PARTNERS.has(p.id));
        else if (statusMode === 'none') list = list.filter(p => !CONF_PARTNERS.has(p.id) && !PRE_PARTNERS.has(p.id));
    }
    list = sortList(list, PTN_SORT, 'nameKo');

    const body = document.getElementById('ptnBody');
    if (!list.length) {
        body.innerHTML = `<tr><td colspan="8" style="text-align:center;color:var(--text-dim);padding:40px">
            ${PARTNERS.length ? '검색/필터 결과가 없습니다.' : '등록된 파트너사가 없습니다. <b>+ 파트너사 등록</b>으로 추가하세요.'}</td></tr>`;
        return;
    }
    body.innerHTML = list.map(p => {
        const prods = partnerProducts(p);
        const prodText = prods.length
            ? prods.map(pr => escapeHtml(pr.nameKo || pr.nameEn || '')).join(', ')
            : '<span class="dim">-</span>';
        const tags = benefitTags(p);
        const joined = CONF_PARTNERS.has(p.id);
        const isPre = PRE_PARTNERS.has(p.id);
        const grade = confGradeOf(p);
        const contacts = contactsOf(p.id);
        const contactCell = hasConf
            ? `<button class="btn btn-sm" onclick="openContactModal('${p.id}')">👤 ${contacts.length ? contacts.length + '명' : '추가'}</button>${contacts.length ? `<div class="dim" style="font-size:0.75rem;margin-top:3px">${escapeHtml(contacts.map(c => c.name || c.phone || c.email).filter(Boolean).join(', '))}</div>` : ''}`
            : '<span class="dim">-</span>';
        // '등급 (이 행사)'는 이 행사에 참가한 회사만 표시. 미참가/신청전은 타 행사·마스터 등급을 표시하지 않고 '-'.
        const gradeCell = joined
            ? `<select class="row-grade" onchange="setPartnerGrade('${p.id}', this.value)">
                    <option value="">(등급 없음)</option>
                    ${BOOTH.grades.map(g => `<option value="${escapeHtml(g)}" ${g === grade ? 'selected' : ''}>${escapeHtml(g)}</option>`).join('')}
               </select>`
            : '<span class="dim">-</span>';
        return `
        <tr class="${joined ? 'row-joined' : isPre ? 'row-pre' : ''}">
            <td>
                <div class="join-cell">
                    <button class="join-btn ${joined ? 'active' : ''}" ${hasConf ? '' : 'disabled'}
                        title="${hasConf ? '이 행사 참가 (클릭하여 토글)' : '먼저 행사를 선택하세요'}"
                        onclick="toggleParticipation('${p.id}', ${joined ? 'false' : 'true'})">참가</button>
                    <button class="pre-btn ${isPre ? 'active' : ''}" ${hasConf ? '' : 'disabled'}
                        title="참가를 망설이는 회사 — 신청전으로 표시(참가 자동 해제)"
                        onclick="togglePreApply('${p.id}')">신청전</button>
                </div>
                ${joined ? `<input class="row-booth" type="number" min="0" value="${escapeHtml(String((CONF_PARTNER_MAP[p.id] && CONF_PARTNER_MAP[p.id].booth) || ''))}" placeholder="부스" title="이 행사 부스 수" onchange="setPartnerBooth('${p.id}', this.value)" style="width:60px;margin-top:5px;padding:3px 5px;border:1px solid var(--border);border-radius:6px;font-size:0.78rem;text-align:center">` : ''}
            </td>
            <td><b>${escapeHtml(p.nameKo || '')}</b></td>
            <td class="en">${escapeHtml(p.nameEn || '-')}</td>
            <td><span class="count-pill">${prods.length}</span> <span style="color:var(--text-dim);font-size:0.82rem">${prodText}</span></td>
            <td>${gradeCell}</td>
            <td>${contactCell}</td>
            <td>${joined ? (tags || '<span class="dim">-</span>') : '<span class="dim">-</span>'}</td>
            <td>
                <div class="row-actions">
                    ${hasConf ? `<button class="btn btn-sm btn-primary" title="이 회사 강의(제목·연자)를 이 행사에 바로 등록" onclick="openPtnLecModal('${p.id}')">➕ 강의</button>` : ''}
                    <button class="btn btn-sm" onclick="editPartner('${p.id}')">수정</button>
                    <button class="btn btn-sm btn-danger-ghost" onclick="deletePartner('${p.id}')">삭제</button>
                </div>
            </td>
        </tr>`;
    }).join('');
}

/* ---------- 제품 입력 행 ---------- */
function productRowHtml(pr = {}) {
    return `<div class="product-item">
        <div class="product-item-head">
            <span class="product-item-title">제품</span>
            <button type="button" class="del" onclick="this.closest('.product-item').remove()" title="삭제">✕ 삭제</button>
        </div>
        <div class="modal-grid2">
            <input type="text" class="prod-ko" placeholder="제품명 (국문)" value="${escapeHtml(pr.nameKo || '')}">
            <input type="text" class="prod-en" placeholder="제품명 (영문)" value="${escapeHtml(pr.nameEn || '')}">
        </div>
        <div style="margin-top:8px">
            <select class="prod-cat">${productCategoryOptions(pr.category || '')}</select>
        </div>
        <div style="margin-top:8px">
            <input type="text" class="prod-desc" placeholder="제품 설명 (수동 입력)" value="${escapeHtml(pr.description || '')}">
        </div>
    </div>`;
}
window.addProductRow = function (pr) {
    document.getElementById('ptnProducts').insertAdjacentHTML('beforeend', productRowHtml(pr));
};

/* ---------- 추가 유료강의 신청 (이 행사) ---------- */
let PAID_ELIGIBLE_COLS = [];   // 이 파트너 등급의 "신청가능(유료)" 강의 종류

function paidRowHtml(col = '', cnt = 1) {
    const opts = PAID_ELIGIBLE_COLS.map(c => `<option value="${escapeHtml(c)}" ${c === col ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('');
    return `<div class="paid-item" style="display:flex;gap:8px;align-items:center;margin-top:6px">
        <select class="paid-col" style="flex:1;padding:8px 10px;border:1px solid var(--border);border-radius:8px;font-size:0.86rem">${opts}</select>
        <input type="number" class="paid-cnt" min="1" max="20" value="${cnt}" style="width:74px;padding:8px;border:1px solid var(--border);border-radius:8px" title="신청 건수">
        <span style="font-size:0.8rem;color:var(--text-dim)">건</span>
        <button type="button" class="btn btn-sm btn-danger-ghost" onclick="this.closest('.paid-item').remove()">✕</button>
    </div>`;
}
window.addPaidLecture = function () {
    if (!PAID_ELIGIBLE_COLS.length) {
        Toast.info('이 등급은 추가 유료강의 신청 대상이 없습니다. (부스 등급별 혜택에서 "신청가능(유료)"으로 설정된 강의 종류가 필요하며, 이 행사 등급을 먼저 지정하세요.)');
        return;
    }
    document.getElementById('ptnPaid').insertAdjacentHTML('beforeend', paidRowHtml());
};
function collectPaidLectures() {
    const out = {};
    document.querySelectorAll('#ptnPaid .paid-item').forEach(row => {
        const col = row.querySelector('.paid-col').value;
        const cnt = parseInt(row.querySelector('.paid-cnt').value, 10) || 0;
        if (col && cnt > 0) out[col] = (out[col] || 0) + cnt;
    });
    return out;
}
// 편집 대상 파트너의 등급 → 신청가능(유료) 강의 종류 계산 + 기존 신청 채우기
function setupPaidSection(p) {
    const field = document.getElementById('ptnPaidField');
    const addBtn = document.getElementById('ptnPaidAddBtn');
    const box = document.getElementById('ptnPaid');
    const hint = document.getElementById('ptnPaidHint');
    box.innerHTML = '';
    if (!p) {   // 신규 등록: 행사·등급 맥락 없음 → 숨김
        field.style.display = 'none'; addBtn.style.display = 'none'; PAID_ELIGIBLE_COLS = [];
        return;
    }
    field.style.display = ''; addBtn.style.display = '';
    const grade = confGradeOf(p);
    const cells = (grade && BOOTH.cells[grade]) || {};
    PAID_ELIGIBLE_COLS = grade ? BOOTH.columns.filter(col => isPaidEligibleCell(cells[col])) : [];
    const existing = paidOf(p);
    Object.keys(existing).forEach(col => {
        const cnt = parseInt(existing[col], 10) || 0;
        if (cnt <= 0) return;
        // 기존 신청 컬럼이 목록에 없어도 표시되도록 포함
        if (!PAID_ELIGIBLE_COLS.includes(col)) PAID_ELIGIBLE_COLS.push(col);
        box.insertAdjacentHTML('beforeend', paidRowHtml(col, cnt));
    });
    hint.textContent = !grade
        ? '이 행사 등급을 먼저 지정하세요. (목록에서 등급 선택)'
        : (PAID_ELIGIBLE_COLS.length ? `선택 가능: ${PAID_ELIGIBLE_COLS.join(', ')}` : '이 등급에는 "신청가능(유료)" 강의가 없습니다.');
}
function collectProducts() {
    return [...document.querySelectorAll('#ptnProducts .product-item')].map(row => ({
        nameKo: row.querySelector('.prod-ko').value.trim(),
        nameEn: row.querySelector('.prod-en').value.trim(),
        category: row.querySelector('.prod-cat').value,
        description: row.querySelector('.prod-desc').value.trim()
    })).filter(pr => pr.nameKo || pr.nameEn);
}

/* ---------- 모달 ---------- */
window.openPartnerModal = function () {
    if (!AdminAuth.requireEdit()) return;
    PTN_EDIT_ID = null;
    document.getElementById('ptnModalTitle').textContent = '파트너사 등록';
    document.getElementById('ptnNameKo').value = '';
    document.getElementById('ptnNameEn').value = '';
    document.getElementById('ptnProducts').innerHTML = '';
    setupPaidSection(null);
    document.getElementById('ptnModal').classList.add('open');
    setTimeout(() => document.getElementById('ptnNameKo').focus(), 50);
};

window.editPartner = function (id) {
    if (!AdminAuth.requireEdit()) return;
    const p = PARTNERS.find(x => x.id === id);
    if (!p) return;
    PTN_EDIT_ID = id;
    document.getElementById('ptnModalTitle').textContent = '파트너사 수정';
    document.getElementById('ptnNameKo').value = p.nameKo || '';
    document.getElementById('ptnNameEn').value = p.nameEn || '';
    document.getElementById('ptnProducts').innerHTML = '';
    partnerProducts(p).forEach(pr => addProductRow(pr));
    setupPaidSection(p);
    document.getElementById('ptnModal').classList.add('open');
};

window.closePartnerModal = function () { document.getElementById('ptnModal').classList.remove('open'); };

window.savePartner = function () {
    if (!AdminAuth.requireEdit()) return;
    const nameKo = document.getElementById('ptnNameKo').value.trim();
    if (!nameKo) { Toast.warning('파트너사 이름(국문)을 입력하세요.'); return; }

    const dup = PARTNERS.find(p => p.id !== PTN_EDIT_ID && (p.nameKo || '').trim() === nameKo);
    if (dup) {
        // 이미 있으면 "안 보인다"는 혼란이 없도록 검색·현황필터를 풀고 그 업체를 목록에 표시한다
        try { localStorage.setItem('asls_ptnStatusFilter', ''); } catch (e) { }
        const sf = document.getElementById('ptnStatusFilter'); if (sf) sf.value = '';
        const sb = document.getElementById('ptnSearch'); if (sb) sb.value = dup.nameKo || nameKo;
        PTN_SEARCH = (dup.nameKo || nameKo).toLowerCase();
        closePartnerModal();
        renderPartners();
        Toast.info(`이미 등록된 참여사입니다 — 아래 목록에 "${dup.nameKo || nameKo}"를 표시했습니다. (참가 체크/등급은 이 행에서 설정)`);
        return;
    }

    const data = {
        nameKo,
        nameEn: document.getElementById('ptnNameEn').value.trim(),
        products: collectProducts(),
        updatedAt: firebase.database.ServerValue.TIMESTAMP
    };

    if (PTN_EDIT_ID) {
        const paid = collectPaidLectures();
        PTN_ROOT.child(PTN_EDIT_ID).update(data)
            .then(() => {
                // 이 행사 추가 유료강의 신청 저장 (행사별 confPartners)
                if (PLACED_CONF_ID) {
                    return database.ref('/adminConferences/' + PLACED_CONF_ID + '/confPartners/' + PTN_EDIT_ID + '/paidLectures')
                        .set(Object.keys(paid).length ? paid : null);
                }
            })
            .then(() => {
                logActivity('update', 'partner', `파트너사 "${nameKo}" 수정`, { confId: PLACED_CONF_ID, entityId: PTN_EDIT_ID });
                Toast.success('저장되었습니다.'); closePartnerModal();
            })
            .catch(e => Toast.error('저장 실패: ' + e.message));
    } else {
        data.order = PARTNERS.length;
        data.createdAt = firebase.database.ServerValue.TIMESTAMP;
        const id = uuid();
        PTN_ROOT.child(id).set(data)
            .then(() => {
                logActivity('create', 'partner', `파트너사 "${nameKo}" 등록`, { entityId: id });
                Toast.success('파트너사가 등록되었습니다.'); closePartnerModal();
            })
            .catch(e => Toast.error('등록 실패: ' + e.message));
    }
};

window.deletePartner = async function (id) {
    if (!AdminAuth.requireEdit()) return;
    const p = PARTNERS.find(x => x.id === id);
    const ok = await confirmDialog(`"${p ? p.nameKo : ''}" 파트너사를 삭제할까요?\n등록된 제품 정보도 함께 삭제됩니다.`, { danger: true, okText: '삭제' });
    if (!ok) return;
    PTN_ROOT.child(id).remove()
        .then(() => {
            logActivity('delete', 'partner', `파트너사 "${p ? p.nameKo : ''}" 삭제`, { entityId: id });
            Toast.success('삭제되었습니다.');
        })
        .catch(e => Toast.error('삭제 실패: ' + e.message));
};

// 배경 클릭으로는 닫지 않음 — 닫기/취소 버튼으로만 닫힘 (입력 보호)

/* ============================================================
   참여사 엑셀 — 양식 다운로드 + 가져오기(일괄 등록)
   양식: 회사명(국문)* | 회사명(영문) | 담당이사 | 담당자 | 연락처 | 이메일 | 부스수 | 참여여부 | 비고
   - 회사명(국문) 기준으로 마스터 파트너사 upsert(없으면 생성)
   - 담당자/연락처/이메일/담당이사 → 선택 행사 담당자(partnerContacts)
   - 참여여부가 '참여확정/신청완료/참여' 등이면 선택 행사 '참가', '검토중/연락예정/논의중'이면 '신청전'
   ============================================================ */
const PTN_IMPORT_HEAD = ['회사명(국문)', '회사명(영문)', '담당이사', '담당자', '연락처', '이메일', '부스수', '참여여부', '비고'];

window.downloadPartnerTemplate = function () {
    if (typeof XLSX === 'undefined') { Toast.error('엑셀 모듈을 불러오지 못했습니다. 새로고침 후 다시 시도하세요.'); return; }
    const example = ['원텍', 'WONTECH', '이민호', '엄희철 차장', '010-0000-0000', 'name@example.com', '2', '참여확정', '요청사항(선택)'];
    const ws = XLSX.utils.aoa_to_sheet([PTN_IMPORT_HEAD, example]);
    ws['!cols'] = [{ wch: 16 }, { wch: 22 }, { wch: 14 }, { wch: 16 }, { wch: 18 }, { wch: 24 }, { wch: 8 }, { wch: 12 }, { wch: 28 }];
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, '참여사');
    XLSX.writeFile(wb, '참여사_가져오기_양식.xlsx');
};

function ptnNorm(s) { return String(s == null ? '' : s).replace(/\s/g, '').toLowerCase(); }
function splitMulti(s) { return String(s == null ? '' : s).split(/[\n;]+/).map(x => x.trim()).filter(Boolean); }
function classifyStatus(v) {
    const s = String(v == null ? '' : v).replace(/\s/g, '');
    if (/(참여확정|신청완료|참여$|^참여|참가확정|확정|^Y$|^O$)/i.test(s)) return 'join';
    if (/(검토중|연락예정|논의중|대기|예정)/.test(s)) return 'pre';
    return '';
}
function buildImportContacts(row) {
    const names = splitMulti(row.manager), tels = splitMulti(row.phone), mails = String(row.email || '').split(/[\s;]+/).map(x => x.trim()).filter(Boolean);
    const out = [];
    if (row.director) out.push({ name: '[이사] ' + row.director, phone: '', email: '' });
    const n = Math.max(names.length, tels.length, mails.length);
    for (let i = 0; i < n; i++) out.push({ name: names[i] || '', phone: tels[i] || '', email: mails[i] || '' });
    return out.filter(c => c.name || c.phone || c.email);
}

function parsePartnerRows(aoa) {
    if (!aoa || !aoa.length) return [];
    let hi = aoa.findIndex(r => r.some(c => String(c || '').includes('회사명')));
    if (hi < 0) hi = 0;
    const H = aoa[hi].map(c => ptnNorm(c));
    const find = (keys, ex) => H.findIndex(h => keys.some(k => h.includes(k)) && !(ex || []).some(e => h.includes(e)));
    const ci = {
        ko: find(['회사명', '업체'], ['영문', '현지']), en: find(['영문', '현지명']),
        dir: find(['이사']), mgr: find(['담당자']), tel: find(['연락처', '전화']), mail: find(['이메일', 'email']),
        booth: find(['부스']), stat: find(['참여여부', '참여', '참가']), note: find(['비고', '요청'])
    };
    const g = (r, i) => (i >= 0 && i < r.length && r[i] != null) ? String(r[i]).trim() : '';
    const out = [];
    for (let i = hi + 1; i < aoa.length; i++) {
        const r = aoa[i]; const ko = g(r, ci.ko);
        if (!ko || /^(total|소계|합계)$/i.test(ko)) continue;
        out.push({ nameKo: ko, nameEn: g(r, ci.en), director: g(r, ci.dir), manager: g(r, ci.mgr), phone: g(r, ci.tel), email: g(r, ci.mail), booth: g(r, ci.booth), participate: g(r, ci.stat), note: g(r, ci.note) });
    }
    return out;
}

window.handlePartnerImportFile = function (input) {
    const f = input.files && input.files[0]; input.value = '';
    if (!f) return;
    if (!AdminAuth.requireEdit()) return;
    if (typeof XLSX === 'undefined') { Toast.error('엑셀 모듈을 불러오지 못했습니다.'); return; }
    if (!PLACED_CONF_ID) { Toast.warning('먼저 위 ‘행사 선택’에서 가져올 행사를 고르세요.'); return; }
    const reader = new FileReader();
    reader.onload = e => {
        try {
            const wb = XLSX.read(new Uint8Array(e.target.result), { type: 'array' });
            const ws = wb.Sheets[wb.SheetNames[0]];
            const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, blankrows: false, defval: '' });
            const rows = parsePartnerRows(aoa);
            importPartners(rows);
        } catch (x) { Toast.error('엑셀 파싱 실패: ' + (x.message || x)); }
    };
    reader.readAsArrayBuffer(f);
};

async function importPartners(rows) {
    if (!rows.length) { Toast.warning('가져올 데이터가 없습니다. 양식(회사명 열)을 확인하세요.'); return; }
    const byName = new Map(PARTNERS.map(p => [ptnNorm(p.nameKo), p]));
    let created = 0, joined = 0, pre = 0, withContacts = 0;
    rows.forEach(r => {
        if (!byName.has(ptnNorm(r.nameKo))) created++;
        const st = classifyStatus(r.participate);
        if (st === 'join') joined++; else if (st === 'pre') pre++;
        if (buildImportContacts(r).length) withContacts++;
    });
    const ok = await confirmDialog(
        `행사: ${PLACED_CONF_NAME}\n\n총 ${rows.length}개사를 가져옵니다.\n· 신규 파트너사 등록: ${created}개사\n· 참가로 표시: ${joined}개사 · 신청전: ${pre}개사\n· 담당자 저장: ${withContacts}개사\n\n※ 같은 회사명은 기존 파트너사에 연결되고, 담당자 정보는 이 행사 기준으로 덮어씁니다.\n계속할까요?`,
        { okText: '가져오기' });
    if (!ok) return;

    const ptnUpdates = {};   // 마스터 신규 생성
    const confUpdates = {};   // 선택 행사: 참가/신청전/담당자
    const privUpdates = {};   // 담당자 연락처 → 비공개 칸
    let idx = PARTNERS.length;
    rows.forEach(r => {
        let p = byName.get(ptnNorm(r.nameKo));
        let pid;
        if (p) pid = p.id;
        else {
            pid = PTN_ROOT.push().key;
            const rec = { nameKo: r.nameKo, nameEn: r.nameEn || '', grade: '', products: [], order: idx++, createdAt: firebase.database.ServerValue.TIMESTAMP };
            ptnUpdates[pid] = rec;
            byName.set(ptnNorm(r.nameKo), { id: pid, ...rec });
        }
        const contacts = buildImportContacts(r);
        if (contacts.length) { if (Contacts.ready) privUpdates[pid] = contacts; else confUpdates['partnerContacts/' + pid] = contacts; }
        const st = classifyStatus(r.participate);
        const meta = { booth: r.booth || '', status: r.participate || '', director: r.director || '', note: r.note || '' };
        if (st === 'join') confUpdates['confPartners/' + pid] = Object.assign({ order: 0, grade: '' }, meta);
        else if (st === 'pre') confUpdates['prePartners/' + pid] = Object.assign({ order: 0 }, meta);
    });

    try {
        if (Object.keys(ptnUpdates).length) await PTN_ROOT.update(ptnUpdates);
        if (Object.keys(confUpdates).length) await database.ref('/adminConferences/' + PLACED_CONF_ID).update(confUpdates);
        if (Object.keys(privUpdates).length) await database.ref('/adminPartnerContacts/' + PLACED_CONF_ID).update(privUpdates);
        logActivity('create', 'partner', `참여사 엑셀 가져오기 — ${rows.length}개사(신규 ${created}, 참가 ${joined})`, { confId: PLACED_CONF_ID, confTitle: PLACED_CONF_NAME });
        Toast.success(`가져오기 완료: ${rows.length}개사 (신규 ${created} · 참가 ${joined} · 신청전 ${pre})`);
    } catch (e) { Toast.error('가져오기 실패: ' + (e.message || e)); }
}
