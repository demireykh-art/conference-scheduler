/**
 * change-requests.js — 수정 요청함 화면 (작성·목록·상세·승인·완료 기록)
 * 공용 로직·구독은 change-requests-core.js, 데이터 구조는 CHANGE_REQUESTS.md
 */
document.getElementById('sidebarMount').innerHTML = renderSidebar('changereq');

const CR = window.ChangeRequests;
const FILTER = { scope: 'all', status: '', query: '' };
const $ = id => document.getElementById(id);
const TS = () => firebase.database.ServerValue.TIMESTAMP;
const actor = () => ({ uid: AdminAuth.user.uid, name: AdminAuth.user.displayName || AdminAuth.user.email || '', isAdmin: AdminAuth.isAdmin() });
const crRef = id => database.ref('/changeRequests' + (id ? '/' + id : ''));
const newKey = () => crRef().push().key;
let STAFF = [], staffRef = null, MAIN = null, ACTIVE = null, OPEN_ID = '', BUSY = false;

const fmt = ts => {
    if (!ts) return '';
    const d = new Date(ts), p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const badge = s => `<span class="badge cr-st cr-st-${escapeHtml(s)}">${escapeHtml(CR.STATUS[s] || s)}</span>`;

/* ---------- 이미지 (Storage: changeRequests/<올린 사람 uid>/<요청 id>/<이미지 id>.jpg) ---------- */
const URLS = {};
const imageUrl = path => URLS[path] || (URLS[path] = storage.ref(path).getDownloadURL().catch(e => { delete URLS[path]; throw e; }));
function hydrateImages(root) {
    root.querySelectorAll('img[data-path]').forEach(img => {
        const path = img.dataset.path; img.removeAttribute('data-path');
        imageUrl(path).then(u => { img.src = u; const a = img.closest('a'); if (a) a.href = u; })
            .catch(() => { img.alt = '이미지를 불러오지 못했습니다'; img.classList.add('cr-img-fail'); });
    });
}
async function uploadImages(reqId, images) {
    const out = [], added = [];
    try {
        for (const im of images) {
            if (im.path) { out.push({ path: im.path, name: im.name || '' }); continue; }
            const blob = await (await fetch(im.data)).blob();
            const ref = storage.ref(`changeRequests/${AdminAuth.user.uid}/${reqId}/${uuid()}.jpg`);
            await ref.put(blob, { contentType: 'image/jpeg', cacheControl: 'private, max-age=31536000' });
            added.push(ref);
            out.push({ path: ref.fullPath, name: im.name || '' });
        }
    } catch (e) { added.forEach(r => r.delete().catch(() => { })); throw e; }
    return { list: out, undo: () => added.forEach(r => r.delete().catch(() => { })) };
}

/* ---------- 작성기 (새 요청·수정 공용) ---------- */
function makeComposer(mount, init) {
    init = init || {};
    const st = { tags: CR.tagsOf(init).map(t => ({ uid: t.uid, name: t.name })), images: Object.values(init.images || {}).map(i => ({ ...i })), loading: 0 };
    mount.innerHTML = `
        <div class="cr-composer">
            <input class="cr-title" type="text" maxlength="${CR.LIMITS.title}" placeholder="제목 (비워 두면 본문 첫 줄)" aria-label="제목">
            <div class="cr-body-wrap">
                <textarea class="cr-body" maxlength="${CR.LIMITS.body}" rows="6" aria-label="요청 내용"
                    placeholder="고칠 내용을 적어 주세요. 캡처는 Ctrl+V(맥은 ⌘V)로 붙여 넣고, @를 입력하면 이사님을 태그할 수 있습니다."></textarea>
                <div class="cr-menu cr-mention" role="listbox" hidden></div>
            </div>
            <div class="cr-thumbs"></div>
            <div class="cr-tagline"><div class="chips cr-tags"></div></div>
            <div class="cr-tools">
                <label class="btn btn-sm">이미지 첨부<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden></label>
                <div class="cr-tagpick">
                    <button type="button" class="btn btn-sm cr-tagbtn" aria-expanded="false">@ 이사 태그</button>
                    <div class="cr-menu cr-picker" hidden>
                        <input type="text" placeholder="이름 검색" aria-label="태그할 이름 검색" autocomplete="off">
                        <button type="button" class="cr-all">검색된 사람 모두 태그</button>
                        <div class="cr-options"></div>
                    </div>
                </div>
                <span class="cr-hint">이미지를 이 칸에 끌어다 놓아도 됩니다. ${CR.LIMITS.images}장까지.</span>
            </div>
        </div>`;
    const q = s => mount.querySelector(s), root = q('.cr-composer'), title = q('.cr-title'), body = q('.cr-body');
    const menu = q('.cr-mention'), picker = q('.cr-picker'), pInput = picker.querySelector('input'), opts = q('.cr-options'), file = q('input[type=file]');
    title.value = init.title && init.title !== CR.autoTitle(init.body) ? init.title : '';
    body.value = init.body || '';
    let found = [], act = 0;

    const option = (s, i, on) => `<div class="cr-opt${on ? ' active' : ''}" role="option" data-i="${i}">${speakerAvatar({ nameKo: s.name, photoURL: s.photoURL }, 24)}<span>${escapeHtml(s.name)}</span>${st.tags.some(t => t.uid === s.uid) ? '<em>태그됨</em>' : ''}</div>`;
    const none = () => `<div class="cr-none">${STAFF.length ? '일치하는 이름이 없습니다.' : '태그 명단이 아직 없습니다. 관리자가 한 번 접속하면 자동으로 채워집니다.'}</div>`;
    function paintTags() {
        q('.cr-tags').innerHTML = st.tags.map((t, i) => `<span class="chip">@${escapeHtml(t.name)}<button type="button" class="cr-x" data-i="${i}" aria-label="${escapeHtml(t.name)} 태그 빼기">×</button></span>`).join('');
    }
    function paintImages() {
        q('.cr-thumbs').innerHTML = st.images.map((im, i) => `<div class="cr-thumb"><img ${im.data ? `src="${im.data}"` : `data-path="${escapeHtml(im.path)}"`} alt="첨부 이미지 ${i + 1}"><button type="button" class="cr-x" data-i="${i}" aria-label="첨부 이미지 ${i + 1} 삭제">×</button></div>`).join('')
            + (st.loading ? '<div class="cr-thumb cr-thumb-load">불러오는 중</div>' : '');
        hydrateImages(q('.cr-thumbs'));
    }
    const addTag = s => { if (!st.tags.some(t => t.uid === s.uid)) st.tags.push({ uid: s.uid, name: s.name }); paintTags(); };
    async function addFiles(files) {
        for (const f of files) {
            const err = CR.checkImage(f, st.images.length + st.loading);
            if (err) { Toast.warning(err); continue; }
            st.loading++; paintImages();
            try { const data = await compressImage(f, 1920, 0.88); st.images.push({ data, name: (f.name || '').slice(0, 100) }); }
            catch (e) { Toast.error(e.message); }
            st.loading--; paintImages();
        }
    }
    function mention() {
        const m = CR.mentionAt(body.value, body.selectionStart);
        if (!m) { menu.hidden = true; return; }
        found = CR.searchStaff(STAFF, m.query); act = 0;
        menu.innerHTML = found.length ? found.map((s, i) => option(s, i, i === 0)).join('') : none();
        menu.hidden = false;
    }
    function pick(i) {
        const s = found[i], m = CR.mentionAt(body.value, body.selectionStart);
        if (!s || !m) return;
        const end = body.selectionStart, ins = '@' + s.name + ' ';
        body.value = body.value.slice(0, m.start) + ins + body.value.slice(end);
        body.focus(); body.selectionStart = body.selectionEnd = m.start + ins.length;
        menu.hidden = true; addTag(s);
    }
    const paintPicker = () => { const l = CR.searchStaff(STAFF, pInput.value); opts.innerHTML = l.length ? l.map(s => option(s, STAFF.indexOf(s))).join('') : none(); };
    const openPicker = on => { picker.hidden = !on; q('.cr-tagbtn').setAttribute('aria-expanded', on); if (on) { pInput.value = ''; paintPicker(); pInput.focus(); } };

    body.addEventListener('input', mention);
    body.addEventListener('click', mention);
    body.addEventListener('blur', () => setTimeout(() => { menu.hidden = true; }, 150));
    body.addEventListener('keydown', e => {
        if (menu.hidden || e.isComposing) return;
        if (e.key === 'Escape') { menu.hidden = true; e.stopPropagation(); }
        else if (!found.length) return;
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault(); act = (act + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length;
            [...menu.children].forEach((c, i) => c.classList.toggle('active', i === act));
            menu.children[act].scrollIntoView({ block: 'nearest' });
        } else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(act); }
    });
    menu.addEventListener('mousedown', e => { e.preventDefault(); const o = e.target.closest('.cr-opt'); if (o) pick(Number(o.dataset.i)); });
    q('.cr-tagbtn').addEventListener('click', () => openPicker(picker.hidden));
    pInput.addEventListener('input', paintPicker);
    picker.addEventListener('keydown', e => { if (e.key === 'Escape') { openPicker(false); q('.cr-tagbtn').focus(); e.stopPropagation(); } });
    opts.addEventListener('click', e => {
        const o = e.target.closest('.cr-opt'); if (!o) return;
        const s = STAFF[Number(o.dataset.i)], at = st.tags.findIndex(t => t.uid === s.uid);
        if (at >= 0) { st.tags.splice(at, 1); paintTags(); } else addTag(s);
        paintPicker();
    });
    q('.cr-all').addEventListener('click', () => { CR.searchStaff(STAFF, pInput.value).forEach(addTag); paintPicker(); });
    q('.cr-tags').addEventListener('click', e => { const b = e.target.closest('.cr-x'); if (b) { st.tags.splice(Number(b.dataset.i), 1); paintTags(); } });
    q('.cr-thumbs').addEventListener('click', e => { const b = e.target.closest('.cr-x'); if (b) { st.images.splice(Number(b.dataset.i), 1); paintImages(); } });
    file.addEventListener('change', () => { addFiles([...file.files]); file.value = ''; });
    ['dragenter', 'dragover'].forEach(t => root.addEventListener(t, e => { e.preventDefault(); root.classList.add('drag'); }));
    root.addEventListener('dragleave', e => { if (!root.contains(e.relatedTarget)) root.classList.remove('drag'); });
    root.addEventListener('drop', e => { e.preventDefault(); root.classList.remove('drag'); addFiles(CR.imagesFrom(e.dataTransfer, false)); });
    paintTags(); paintImages();
    return {
        closePicker: t => { if (!picker.hidden && !q('.cr-tagpick').contains(t)) openPicker(false); },
        paste(e) { const f = CR.imagesFrom(e.clipboardData, true); if (f.length) { e.preventDefault(); addFiles(f); } },
        value() {
            if (st.loading) throw new Error('이미지를 불러오는 중입니다. 잠시 후 다시 눌러 주세요.');
            const b = body.value.trim();
            if (!b && !st.images.length) throw new Error('요청 내용을 적거나 캡처를 붙여 넣어 주세요.');
            return { title: title.value.trim() || CR.autoTitle(b) || '캡처 첨부 요청', body: b, tags: st.tags, images: st.images };
        }
    };
}
// 캡처는 화면 어디서 붙여 넣어도 현재 작성 중인 칸에 들어간다. 완료 기록 등 다른 창이 열려 있으면 제외
document.addEventListener('paste', e => {
    const c = ACTIVE || (document.querySelector('.modal-overlay.open') ? null : MAIN);
    if (c) c.paste(e);
});
document.addEventListener('mousedown', e => [MAIN, ACTIVE].forEach(c => c && c.closePicker(e.target)));

// 저장 버튼 중복 클릭 방지 + 오류 표시
async function run(fn, okMsg) {
    if (BUSY || !AdminAuth.requireEdit()) return false;
    BUSY = true; document.body.classList.add('cr-busy');
    try { await fn(); if (okMsg) Toast.success(okMsg); return true; }
    catch (e) { Toast.error(/permission/i.test(e.message || e.code || '') ? '권한이 없거나 이미 상태가 바뀐 요청입니다. 새로고침 후 확인해 주세요.' : '저장하지 못했습니다: ' + (e.message || e)); return false; }
    finally { BUSY = false; document.body.classList.remove('cr-busy'); }
}

/* ---------- 새 요청 ---------- */
function resetMain() { MAIN = makeComposer($('crComposer')); }
window.createRequest = to => run(async () => {
    const v = MAIN.value(), a = actor(), id = newKey(), ts = TS();
    const up = await uploadImages(id, v.images);
    const base = {
        title: v.title, body: v.body, status: 'draft', createdAt: ts, createdBy: a.uid, createdByName: a.name, updatedAt: ts, updatedBy: a.uid,
        images: up.list, taggedUsers: CR.mergeTags(null, v.tags, a.uid, ts), readBy: { [a.uid]: ts },
        timeline: { [newKey()]: { ts, uid: a.uid, name: a.name, type: 'create' } }
    };
    if (to !== 'draft') {
        const key = newKey(), u = CR.transition(base, to, a, ts, key), ev = u['timeline/' + key];
        delete u['timeline/' + key]; Object.assign(base, u); base.timeline[key] = ev;
    }
    try { await crRef(id).set(base); } catch (e) { up.undo(); throw e; }
    logActivity('create', 'changeRequest', `수정 요청 "${v.title}" (${CR.STATUS[to]})`, { entityId: id });
    resetMain();
}, to === 'draft' ? '임시 저장했습니다.' : to === 'approved' ? '승인된 요청으로 등록했습니다.' : '승인 요청을 보냈습니다.');

/* ---------- 목록 ---------- */
function render() {
    const uid = CR.me, admin = AdminAuth.isAdmin();
    $('crApproveNew').hidden = !admin;
    const count = s => CR.filterRequests(CR.items, { scope: s }, uid, admin).length;
    document.querySelectorAll('#crScope button').forEach(b => {
        b.classList.toggle('active', b.dataset.scope === FILTER.scope);
        b.querySelector('span').textContent = CR.loaded ? count(b.dataset.scope) : '';
    });
    const list = CR.filterRequests(CR.items, FILTER, uid, admin), el = $('crList');
    if (CR.error) el.innerHTML = `<div class="card empty-state">요청 목록을 불러오지 못했습니다: ${escapeHtml(CR.error)}</div>`;
    else if (!CR.loaded) el.innerHTML = '<div class="card empty-state">불러오는 중입니다.</div>';
    else if (!list.length) el.innerHTML = `<div class="card empty-state">${CR.items.length ? '조건에 맞는 요청이 없습니다.' : '아직 등록된 요청이 없습니다. 위 칸에 첫 요청을 적어 주세요.'}</div>`;
    else el.innerHTML = list.map(r => {
        const n = CR.notices(r, uid, admin), imgs = Object.keys(r.images || {}).length;
        const LABEL = { tag: '나를 태그함', done: '구현 완료 확인', pending: '승인 필요', rejected: '보류 확인' };
        return `<button type="button" class="card cr-item${n.length ? ' unread' : ''}" data-id="${escapeHtml(r.id)}">
            <span class="cr-item-top">${badge(r.status)}<b>${escapeHtml(r.title)}</b>${n.map(k => `<span class="cr-new">${LABEL[k]}</span>`).join('')}</span>
            ${r.body && r.body !== r.title ? `<span class="cr-item-body">${escapeHtml(r.body)}</span>` : ''}
            ${r.status === 'done' && r.implementation ? `<span class="cr-item-done">${escapeHtml(r.implementation.summary)}</span>` : ''}
            <span class="cr-item-meta">${escapeHtml(r.createdByName)} · ${fmt(r.createdAt)}${imgs ? ` · 이미지 ${imgs}장` : ''}${CR.tagsOf(r).length ? ` · 태그 ${CR.tagsOf(r).slice(0, 3).map(t => '@' + escapeHtml(t.name)).join(' ')}${CR.tagsOf(r).length > 3 ? ` 외 ${CR.tagsOf(r).length - 3}명` : ''}` : ''}</span>
        </button>`;
    }).join('');
    if (OPEN_ID && !ACTIVE) paintDetail();
}
$('crList').addEventListener('click', e => { const b = e.target.closest('.cr-item'); if (b) openDetail(b.dataset.id); });
$('crScope').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { FILTER.scope = b.dataset.scope; render(); } });
$('crStatus').innerHTML += Object.entries(CR.STATUS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
$('crStatus').addEventListener('change', e => { FILTER.status = e.target.value; render(); });
$('crSearch').addEventListener('input', e => { FILTER.query = e.target.value; render(); });

/* ---------- 상세 ---------- */
const current = () => CR.items.find(r => r.id === OPEN_ID);
function openDetail(id) {
    OPEN_ID = id; ACTIVE = null;
    const r = current(); if (!r) { OPEN_ID = ''; return; }
    $('crModal').classList.add('open');
    paintDetail(); $('crModal').querySelector('.modal').scrollTop = 0;
}
function closeDetail() { OPEN_ID = ''; ACTIVE = null; $('crModal').classList.remove('open'); render(); }
const MARKED = new Set();   // 읽음 저장이 거부돼도 같은 내용으로 반복 시도하지 않는다
function markRead(r) {
    const k = r.id + ':' + r.updatedAt;
    if (MARKED.has(k) || !CR.notices(r, CR.me, AdminAuth.isAdmin()).length) return;
    MARKED.add(k);
    crRef(r.id).child('readBy/' + CR.me).set(TS()).catch(e => console.warn('읽음 처리 실패:', e.message));
}
function timelineHtml(r) {
    return Object.entries(r.timeline || {}).sort((a, b) => a[1].ts - b[1].ts || (a[0] < b[0] ? -1 : 1)).map(x => x[1]).map(e => {
        const what = e.type === 'create' ? '요청 작성' : e.type === 'edit' ? '내용 수정' : `${escapeHtml(CR.STATUS[e.from] || '')} → <b>${escapeHtml(CR.STATUS[e.to] || '')}</b>`;
        return `<li><div>${what}</div><div class="cr-dim">${escapeHtml(e.name)} · ${fmt(e.ts)}</div>${e.note ? `<div class="cr-note">${escapeHtml(e.note)}</div>` : ''}${e.prevBody ? `<details><summary>수정 전 내용</summary><div class="cr-note">${escapeHtml(e.prevBody)}</div></details>` : ''}</li>`;
    }).join('');
}
function paintDetail() {
    const r = current(); if (!r) { closeDetail(); return; }
    markRead(r);
    const admin = AdminAuth.isAdmin(), uid = CR.me, im = r.implementation, can = to => CR.canTransition(r.status, to, admin) && (admin || r.createdBy === uid);
    const acts = [];
    if (admin || (r.createdBy === uid && r.status === 'draft')) acts.push('<button class="btn btn-danger-ghost" data-act="delete">삭제</button>');
    acts.push('<span class="cr-gap"></span>');
    if (CR.canEdit(r, uid, admin)) acts.push('<button class="btn" data-act="edit">내용 수정</button>');
    if (can('rejected')) acts.push('<button class="btn" data-act="rejected">보류</button>');
    if (can('pending_approval') && !admin) acts.push('<button class="btn btn-primary" data-act="pending_approval">승인 요청</button>');
    if (r.status === 'done' && admin) acts.push('<button class="btn" data-act="in_progress">다시 구현 중으로</button>');
    if (r.status === 'approved' && admin) acts.push('<button class="btn" data-act="in_progress">구현 시작</button>');
    if (['approved', 'in_progress'].includes(r.status) && admin) acts.push('<button class="btn btn-success" data-act="done">구현 완료 기록</button>');
    if (['draft', 'pending_approval', 'rejected'].includes(r.status) && admin) acts.push('<button class="btn btn-primary" data-act="approved">승인하고 구현 요청</button>');
    $('crDetail').innerHTML = `
        <div class="cr-head"><div>${badge(r.status)}<h3>${escapeHtml(r.title)}</h3><div class="cr-dim">${escapeHtml(r.createdByName)} · ${fmt(r.createdAt)}</div></div>
            <button class="btn btn-sm" data-act="close">닫기</button></div>
        ${r.status === 'done' && im ? `<div class="cr-impl"><b>이렇게 구현했습니다</b><div class="cr-text">${escapeHtml(im.summary)}</div>
            ${[['바뀐 화면', im.screens], ['버전', im.version], ['커밋', im.commit]].filter(x => x[1]).map(x => `<div class="cr-dim">${x[0]}: ${escapeHtml(x[1])}</div>`).join('')}</div>` : ''}
        ${r.status === 'rejected' && r.rejectReason ? `<div class="cr-impl hold"><b>보류 사유</b><div class="cr-text">${escapeHtml(r.rejectReason)}</div></div>` : ''}
        ${r.body ? `<div class="cr-text">${escapeHtml(r.body)}</div>` : ''}
        <div class="cr-shots">${Object.values(r.images || {}).map((i, n) => `<a target="_blank" rel="noopener"><img data-path="${escapeHtml(i.path)}" alt="첨부 이미지 ${n + 1}"></a>`).join('')}</div>
        ${CR.tagsOf(r).length ? `<div class="chips">${CR.tagsOf(r).map(t => `<span class="chip">@${escapeHtml(t.name)}</span>`).join('')}</div>` : ''}
        <h4>진행 기록</h4><ol class="cr-timeline">${timelineHtml(r)}</ol>
        <div class="modal-actions cr-actions">${acts.join('')}</div>`;
    hydrateImages($('crDetail'));
}
$('crDetail').addEventListener('click', async e => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const act = b.dataset.act, r = current();
    if (act === 'close') return closeDetail();
    if (act === 'cancel') { ACTIVE = null; return paintDetail(); }
    if (!r) return;
    if (act === 'edit') return openEdit(r);
    if (act === 'save') return saveEdit(r, '');
    if (act === 'save-approve') return saveEdit(r, 'approved');
    if (act === 'save-submit') return saveEdit(r, 'pending_approval');
    if (act === 'delete') {
        if (!await confirmDialog(`"${r.title}" 요청을 삭제할까요? 되돌릴 수 없습니다.`, { danger: true, okText: '삭제' })) return;
        if (await run(() => crRef(r.id).remove(), '삭제했습니다.')) {
            logActivity('delete', 'changeRequest', `수정 요청 "${r.title}" 삭제`, { entityId: r.id });
            // 내가 올린 이미지만 지울 수 있다(Storage 규칙)
            Object.values(r.images || {}).forEach(i => { if (i.path.startsWith(`changeRequests/${CR.me}/`)) storage.ref(i.path).delete().catch(() => { }); });
            closeDetail();
        }
        return;
    }
    let o = {};
    if (act === 'done' || act === 'rejected') { o = await askForm(act); if (!o) return; }
    const now = current(); if (!now) return;
    run(async () => {
        await crRef(now.id).update(CR.transition(now, act, actor(), TS(), newKey(), o));
        logActivity('update', 'changeRequest', `수정 요청 "${now.title}" → ${CR.STATUS[act]}`, { entityId: now.id });
    }, `'${CR.STATUS[act]}'(으)로 바꿨습니다.`);
});
$('crModal').addEventListener('mousedown', e => { if (e.target === $('crModal') && !ACTIVE) closeDetail(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && OPEN_ID && !ACTIVE && !document.querySelector('.cr-ask')) closeDetail(); });

function openEdit(r) {
    const admin = AdminAuth.isAdmin();
    $('crDetail').innerHTML = `<h3>요청 내용 수정</h3><div id="crEdit"></div>
        <div class="modal-actions cr-actions"><button class="btn" data-act="cancel">취소</button><button class="btn${admin && CR.canTransition(r.status, 'approved', true) ? '' : ' btn-primary'}" data-act="save">저장</button>
        ${!admin && r.status !== 'pending_approval' ? '<button class="btn btn-primary" data-act="save-submit">저장하고 승인 요청</button>' : ''}
        ${admin && r.status !== 'approved' && CR.canTransition(r.status, 'approved', true) ? '<button class="btn btn-primary" data-act="save-approve">승인하고 구현 요청</button>' : ''}</div>`;
    ACTIVE = makeComposer($('crEdit'), r);
    ACTIVE.baseAt = r.updatedAt;
}
async function saveEdit(r, to) {
    const ed = ACTIVE; if (!ed) return;
    if (r.updatedAt !== ed.baseAt && !await confirmDialog('수정하는 동안 다른 사람이 이 요청을 바꿨습니다. 지금 내용으로 덮어쓸까요?', { okText: '덮어쓰기' })) return;
    // 보류된 요청을 작성자가 저장만 하면 규칙상 임시 저장으로 돌아간다
    if (!to && r.status === 'rejected' && !AdminAuth.isAdmin()) to = 'draft';
    const ok = await run(async () => {
        const v = ed.value(), a = actor(), ts = TS(), up = await uploadImages(r.id, v.images);
        const evKey = newKey();   // 상태 변경 기록보다 먼저 정렬되도록 키를 먼저 만든다
        const ev = { ts, uid: a.uid, name: a.name, type: 'edit' };
        if (r.body && r.body !== v.body) ev.prevBody = r.body;
        const tags = CR.mergeTags(r.taggedUsers, v.tags, a.uid, ts);
        let u = { title: v.title, body: v.body, images: up.list, taggedUsers: tags, updatedAt: ts, updatedBy: a.uid };
        if (to) u = { ...u, ...CR.transition({ ...r, taggedUsers: tags }, to, a, ts, newKey()) };
        u['timeline/' + evKey] = ev;
        try { await crRef(r.id).update(u); } catch (e) { up.undo(); throw e; }
        logActivity('update', 'changeRequest', `수정 요청 "${v.title}" 내용 수정${to ? ' → ' + CR.STATUS[to] : ''}`, { entityId: r.id });
    }, to === 'approved' ? '승인하고 구현을 요청했습니다.' : '저장했습니다.');
    if (ok) { ACTIVE = null; paintDetail(); }
}

// 완료 기록·보류 사유 입력창 → 값 또는 null(취소)
function askForm(kind) {
    return new Promise(resolve => {
        const done = kind === 'done', ov = document.createElement('div');
        ov.className = 'modal-overlay open cr-ask';
        ov.innerHTML = `<form class="modal wide"><h3>${done ? '구현 완료 기록' : '보류'}</h3>
            <div class="modal-field"><label for="crAskMain">${done ? '어떤 화면이 어떻게 바뀌었나요?' : '보류 사유 (선택)'}</label><textarea id="crAskMain" rows="4" maxlength="3000" ${done ? 'required' : ''}></textarea></div>
            ${done ? `<div class="modal-field"><label for="crAskScreens">바뀐 화면 (선택)</label><input id="crAskScreens" maxlength="300"></div>
            <div class="modal-grid2"><div class="modal-field"><label for="crAskVer">버전 (선택)</label><input id="crAskVer" maxlength="60" placeholder="${escapeHtml(window.APP_VERSION || '')}"></div>
            <div class="modal-field"><label for="crAskCommit">커밋 (선택)</label><input id="crAskCommit" maxlength="60"></div></div>` : ''}
            <div class="modal-actions"><button type="button" class="btn" data-no>취소</button><button class="btn btn-primary">${done ? '완료로 바꾸고 알리기' : '보류하기'}</button></div></form>`;
        document.body.appendChild(ov);
        const val = id => ov.querySelector('#' + id).value.trim(), end = v => { ov.remove(); resolve(v); };
        ov.querySelector('[data-no]').onclick = () => end(null);
        ov.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); end(null); } });
        ov.querySelector('form').onsubmit = e => {
            e.preventDefault();
            if (!done) return end({ note: val('crAskMain') });
            if (!val('crAskMain')) return Toast.warning('구현 요약을 입력하세요.');
            end({ implementation: { summary: val('crAskMain'), screens: val('crAskScreens'), version: val('crAskVer'), commit: val('crAskCommit') } });
        };
        ov.querySelector('textarea').focus();
    });
}

/* ---------- 구독 ---------- */
function watchStaff() {
    if (CR.me && !staffRef) {
        staffRef = database.ref('/staffDirectory');
        staffRef.on('value', s => { STAFF = Object.entries(s.val() || {}).map(([uid, v]) => ({ uid, ...v })).sort((a, b) => a.name.localeCompare(b.name, 'ko')); }, () => { staffRef = null; });
    } else if (!CR.me && staffRef) { staffRef.off(); staffRef = null; STAFF = []; }
}
document.addEventListener('change-requests-change', () => { watchStaff(); render(); });
resetMain(); watchStaff(); render();
console.log('✅ change-requests.js 로드 완료');
