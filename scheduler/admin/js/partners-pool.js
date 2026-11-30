/**
 * partners-pool.js — 전체 참여사 리스트 (마스터 풀)
 * 데이터:
 *   /adminPartners/<id> = { nameKo, nameEn, products:[{nameKo,nameEn,category,description}], order }
 *   각 행사 참여/등급 → /adminConferences/<cid>/confPartners/<pid> = { grade, order, ... }
 *                       /adminConferences/<cid>/prePartners/<pid>  = { ... }  (신청전)
 *   담당자(비공개)   → /adminPartnerContacts/<cid>/<pid> = [{ name, phone, email }]  (관리자·편집자만)
 * 역할: 전 업체를 한 곳에서 보고(참여이력·등급·제품·담당자), 여기서 직접 신규 등록/수정/삭제.
 */

const PP_ROOT = database.ref('/adminPartners');
let PP_PARTNERS = [];
let PP_HISTORY = {};        // { pid: [{confId, title, grade, status:'joined'|'pre', order}] }
let PP_CONFS = [];          // [{id, title, order}]
let PP_SEARCH = '';
let PP_SORT = 'nameAsc';
let PP_FILTER = '';         // '', 'joined', 'none'
let PP_EDIT_ID = null;
let PP_HIST_LOADED = false;

document.getElementById('sidebarMount').innerHTML = renderSidebar('partnerspool');

/* ---------- 참여사 마스터 ---------- */
PP_ROOT.on('value', snap => {
    PP_PARTNERS = toOrderedArray(snap.val())
        .sort((a, b) => (a.nameKo || '').localeCompare(b.nameKo || '', 'ko'));
    render();
});

// 담당자(비공개 칸)가 로드/변경되면 다시 그린다
document.addEventListener('contacts-change', render);

/* ---------- 참여 이력: 행사별 confPartners/prePartners 를 가볍게 모아 구성 ----------
   대용량(포스터·시간표·강의풀) 제외하고 title/order/confPartners/prePartners 만 읽는다. */
(function loadHistory() {
    const DB = (window.AppConfig && AppConfig.firebase && AppConfig.firebase.databaseURL) || '';

    const build = confs => {
        PP_CONFS = confs.map(c => ({ id: c.id, title: c.title, order: c.order }))
            .sort((a, b) => a.order - b.order || (a.title || '').localeCompare(b.title || '', 'ko'));
        const hist = {};
        confs.forEach(c => {
            const cp = c.confPartners || {};
            Object.keys(cp).forEach(pid => {
                (hist[pid] = hist[pid] || []).push({
                    confId: c.id, title: c.title, grade: (cp[pid] && cp[pid].grade) || '', status: 'joined', order: c.order
                });
            });
            Object.keys(c.prePartners || {}).forEach(pid => {
                if (cp[pid]) return;   // 이미 참가로 집계됨
                (hist[pid] = hist[pid] || []).push({
                    confId: c.id, title: c.title, grade: '', status: 'pre', order: c.order
                });
            });
        });
        Object.values(hist).forEach(arr => arr.sort((x, y) => x.order - y.order));
        PP_HISTORY = hist;
        PP_HIST_LOADED = true;
        render();
    };

    fetch(DB + '/adminConferences.json?shallow=true&_=' + Date.now(), { cache: 'no-store' })
        .then(r => r.ok ? r.json() : null)
        .then(keymap => {
            if (!keymap) throw new Error('shallow unavailable');
            const ids = Object.keys(keymap);
            return Promise.all(ids.map(id => Promise.all([
                database.ref('/adminConferences/' + id + '/title').once('value').then(s => s.val()).catch(() => ''),
                database.ref('/adminConferences/' + id + '/order').once('value').then(s => s.val()).catch(() => null),
                database.ref('/adminConferences/' + id + '/confPartners').once('value').then(s => s.val()).catch(() => null),
                database.ref('/adminConferences/' + id + '/prePartners').once('value').then(s => s.val()).catch(() => null)
            ]).then(([title, order, confPartners, prePartners]) => ({
                id, title: title || '', order: order == null ? 9999 : order, confPartners, prePartners
            }))));
        })
        .then(build)
        .catch(() => {   // 폴백: 전체 1회 로드
            database.ref('/adminConferences').once('value').then(s => {
                const v = s.val() || {};
                build(Object.entries(v).map(([id, c]) => ({
                    id, title: (c && c.title) || '', order: (c && c.order) == null ? 9999 : c.order,
                    confPartners: c && c.confPartners, prePartners: c && c.prePartners
                })));
            }).catch(() => { PP_HIST_LOADED = true; render(); });
        });
})();

/* ---------- 담당자(비공개) 전 행사 합치기 ---------- */
function aggContacts(pid) {
    const src = (window.Contacts && Contacts.partner) || {};
    const seen = new Set(), out = [];
    Object.keys(src).forEach(cid => {
        const list = src[cid] && src[cid][pid];
        if (!Array.isArray(list)) return;
        list.forEach(c => {
            if (!c) return;
            const key = (c.name || '') + '|' + (c.phone || '') + '|' + (c.email || '');
            if (key === '||' || seen.has(key)) return;
            seen.add(key); out.push(c);
        });
    });
    return out;
}

/* ---------- 검색·정렬·필터 ---------- */
document.getElementById('ppSearch').addEventListener('input', e => { PP_SEARCH = e.target.value.trim().toLowerCase(); render(); });
(function initSort() {
    const sel = document.getElementById('ppSort');
    sel.innerHTML = sortOptionsHtml(PP_SORT, '이름');
    sel.addEventListener('change', () => { PP_SORT = sel.value; render(); });
})();
window.ppOnFilter = function () { PP_FILTER = document.getElementById('ppFilter').value; render(); };

function ppProducts(p) { return Array.isArray(p.products) ? p.products : []; }
function histOf(pid) { return PP_HISTORY[pid] || []; }

/* ---------- 렌더 ---------- */
function render() {
    document.getElementById('ppCount').textContent = PP_PARTNERS.length;
    const q = PP_SEARCH;
    let list = q
        ? PP_PARTNERS.filter(p => [p.nameKo, p.nameEn].some(v => (v || '').toLowerCase().includes(q))
            || ppProducts(p).some(pr => [pr.nameKo, pr.nameEn].some(v => (v || '').toLowerCase().includes(q)))
            || histOf(p.id).some(h => (h.title || '').toLowerCase().includes(q)))
        : PP_PARTNERS.slice();
    if (PP_FILTER === 'joined') list = list.filter(p => histOf(p.id).length);
    else if (PP_FILTER === 'none') list = list.filter(p => !histOf(p.id).length);
    list = sortList(list, PP_SORT, 'nameKo');

    const body = document.getElementById('ppBody');
    if (!list.length) {
        body.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--text-dim);padding:40px">
            ${PP_PARTNERS.length ? '검색/필터 결과가 없습니다.' : '등록된 참여사가 없습니다. <b>+ 참여사 등록</b>으로 추가하세요.'}</td></tr>`;
        return;
    }
    body.innerHTML = list.map(p => {
        const prods = ppProducts(p);
        const prodText = prods.length
            ? `<span class="count-pill">${prods.length}</span> <span style="color:var(--text-dim);font-size:0.82rem">${escapeHtml(prods.map(pr => pr.nameKo || pr.nameEn || '').filter(Boolean).join(', '))}</span>`
            : '<span class="dim">-</span>';
        const contacts = aggContacts(p.id);
        const contactCell = contacts.length
            ? contacts.slice(0, 4).map(c => `<div class="pp-contact-line"><span class="nm">${escapeHtml(c.name || '-')}</span>${c.phone ? ' · ' + escapeHtml(c.phone) : ''}${c.email ? ' · ' + escapeHtml(c.email) : ''}</div>`).join('')
                + (contacts.length > 4 ? `<div class="pp-contact-line">외 ${contacts.length - 4}명</div>` : '')
            : '<span class="dim">-</span>';
        const hist = histOf(p.id);
        const histCell = hist.length
            ? `<div class="pp-chips">${hist.map(h =>
                `<span class="pp-chip${h.status === 'pre' ? ' pp-chip-pre' : ''}" title="${escapeHtml(h.title)}${h.status === 'pre' ? ' (신청전)' : ''}">${escapeHtml(h.title || '(제목)')}${h.status === 'pre' ? ' · 신청전' : (h.grade ? ` · <b>${escapeHtml(h.grade)}</b>` : '')}</span>`
            ).join('')}</div>`
            : (PP_HIST_LOADED ? '<span class="dim">참여 이력 없음</span>' : '<span class="dim">…</span>');
        return `
        <tr>
            <td data-label="참여사"><b>${escapeHtml(p.nameKo || '')}</b></td>
            <td data-label="영문" class="en">${escapeHtml(p.nameEn || '-')}</td>
            <td data-label="제품">${prodText}</td>
            <td data-label="담당자">${contactCell}</td>
            <td data-label="참여 이력">${histCell}</td>
            <td data-label="관리">
                <div class="row-actions">
                    <button class="btn btn-sm" onclick="editPp('${p.id}')">수정</button>
                    <button class="btn btn-sm btn-danger-ghost" onclick="deletePp('${p.id}')">삭제</button>
                </div>
            </td>
        </tr>`;
    }).join('');
}

/* ---------- 제품 입력 행 ---------- */
function ppProductRowHtml(pr) {
    pr = pr || {};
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
window.ppAddProduct = function (pr) { document.getElementById('ppProducts').insertAdjacentHTML('beforeend', ppProductRowHtml(pr)); };
function ppCollectProducts() {
    return [...document.querySelectorAll('#ppProducts .product-item')].map(row => ({
        nameKo: row.querySelector('.prod-ko').value.trim(),
        nameEn: row.querySelector('.prod-en').value.trim(),
        category: row.querySelector('.prod-cat').value,
        description: row.querySelector('.prod-desc').value.trim()
    })).filter(pr => pr.nameKo || pr.nameEn);
}

/* ---------- 모달 ---------- */
window.openPpModal = function () {
    if (!AdminAuth.requireEdit()) return;
    PP_EDIT_ID = null;
    document.getElementById('ppModalTitle').textContent = '참여사 등록';
    document.getElementById('ppNameKo').value = '';
    document.getElementById('ppNameEn').value = '';
    document.getElementById('ppProducts').innerHTML = '';
    document.getElementById('ppHistField').style.display = 'none';
    document.getElementById('ppModal').classList.add('open');
    setTimeout(() => document.getElementById('ppNameKo').focus(), 50);
};

window.editPp = function (id) {
    if (!AdminAuth.requireEdit()) return;
    const p = PP_PARTNERS.find(x => x.id === id);
    if (!p) return;
    PP_EDIT_ID = id;
    document.getElementById('ppModalTitle').textContent = '참여사 수정';
    document.getElementById('ppNameKo').value = p.nameKo || '';
    document.getElementById('ppNameEn').value = p.nameEn || '';
    document.getElementById('ppProducts').innerHTML = '';
    ppProducts(p).forEach(pr => ppAddProduct(pr));
    const hist = histOf(id);
    const hf = document.getElementById('ppHistField');
    if (hist.length) {
        hf.style.display = '';
        document.getElementById('ppHistBox').innerHTML = hist.map(h =>
            `<span class="pp-chip${h.status === 'pre' ? ' pp-chip-pre' : ''}">${escapeHtml(h.title || '(제목)')}${h.status === 'pre' ? ' · 신청전' : (h.grade ? ` · <b>${escapeHtml(h.grade)}</b>` : '')}</span>`
        ).join('');
    } else hf.style.display = 'none';
    document.getElementById('ppModal').classList.add('open');
};

window.closePpModal = function () { document.getElementById('ppModal').classList.remove('open'); };

window.savePp = function () {
    if (!AdminAuth.requireEdit()) return;
    const nameKo = document.getElementById('ppNameKo').value.trim();
    if (!nameKo) { Toast.warning('회사명(국문)을 입력하세요.'); return; }
    const dup = PP_PARTNERS.find(p => p.id !== PP_EDIT_ID && (p.nameKo || '').trim() === nameKo);
    if (dup) { Toast.warning('이미 등록된 참여사입니다.'); return; }

    const data = {
        nameKo,
        nameEn: document.getElementById('ppNameEn').value.trim(),
        products: ppCollectProducts(),
        updatedAt: firebase.database.ServerValue.TIMESTAMP
    };
    if (PP_EDIT_ID) {
        PP_ROOT.child(PP_EDIT_ID).update(data)
            .then(() => { logActivity('update', 'partner', `참여사 "${nameKo}" 수정`, { entityId: PP_EDIT_ID }); Toast.success('저장되었습니다.'); closePpModal(); })
            .catch(e => Toast.error('저장 실패: ' + e.message));
    } else {
        data.order = PP_PARTNERS.length;
        data.createdAt = firebase.database.ServerValue.TIMESTAMP;
        const id = uuid();
        PP_ROOT.child(id).set(data)
            .then(() => { logActivity('create', 'partner', `참여사 "${nameKo}" 등록`, { entityId: id }); Toast.success('참여사가 등록되었습니다. (행사별 참여사 관리에도 나타납니다)'); closePpModal(); })
            .catch(e => Toast.error('등록 실패: ' + e.message));
    }
};

window.deletePp = async function (id) {
    if (!AdminAuth.requireEdit()) return;
    const p = PP_PARTNERS.find(x => x.id === id);
    const hist = histOf(id);
    const warn = hist.length ? `\n\n⚠️ 이 업체는 ${hist.length}개 행사 참여 이력이 있습니다. 삭제해도 각 행사의 참가 기록 자체는 남지만, 전체 리스트에서는 사라집니다.` : '';
    const ok = await confirmDialog(`"${p ? p.nameKo : ''}" 참여사를 전체 리스트에서 삭제할까요?\n등록된 제품 정보도 함께 삭제됩니다.${warn}`, { danger: true, okText: '삭제' });
    if (!ok) return;
    PP_ROOT.child(id).remove()
        .then(() => { logActivity('delete', 'partner', `참여사 "${p ? p.nameKo : ''}" 삭제`, { entityId: id }); Toast.success('삭제되었습니다.'); })
        .catch(e => Toast.error('삭제 실패: ' + e.message));
};

// 배경 클릭으로는 닫지 않음 — 닫기/취소 버튼으로만 닫힘 (입력 보호)
