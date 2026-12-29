/**
 * change-requests-composer.js — 캡처 붙여넣기·@이사 태그 작성기 (수정 요청함 + 화면 댓글 공용)
 * 의존: change-requests-core.js, admin-common.js. 스타일은 css/change-requests.css (.cr-)
 */
(function () {
if (window.CRComposer) return;
const CR = window.ChangeRequests;
let STAFF = [], staffRef = null;

// Storage SDK 를 싣지 않은 화면(시간표 등)에서는 이미지를 처음 쓸 때 불러온다
let sdk = null;
function ensureStorage() {
    if (window.storage) return Promise.resolve();
    return sdk || (sdk = new Promise((ok, no) => {
        const s = document.createElement('script');
        s.src = 'https://www.gstatic.com/firebasejs/10.7.1/firebase-storage-compat.js';
        s.onload = () => { window.storage = firebase.storage(); ok(); };
        s.onerror = () => { sdk = null; s.remove(); no(new Error('이미지 저장 기능을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.')); };
        document.head.appendChild(s);
    }));
}

/* ---------- 이미지 (Storage: changeRequests/<올린 사람 uid>/<요청 id>/<이미지 id>.jpg) ---------- */
const URLS = {};
const imageUrl = path => URLS[path] || (URLS[path] = ensureStorage().then(() => storage.ref(path).getDownloadURL()).catch(e => { delete URLS[path]; throw e; }));
function hydrateImages(root) {
    root.querySelectorAll('img[data-path]').forEach(img => {
        const path = img.dataset.path; img.removeAttribute('data-path');
        imageUrl(path).then(u => { img.src = u; const a = img.closest('a'); if (a) a.href = u; })
            .catch(() => { img.alt = '이미지를 불러오지 못했습니다'; img.classList.add('cr-img-fail'); });
    });
}
async function uploadImages(reqId, images) {
    const out = [], added = [];
    if (images.some(im => !im.path)) await ensureStorage();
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
// opts(댓글용): { noTitle, rows, placeholder, emptyMsg }
function makeComposer(mount, init, opts) {
    init = init || {}; opts = opts || {};
    const st = { tags: CR.tagsOf(init).map(t => ({ uid: t.uid, name: t.name })), images: Object.values(init.images || {}).map(i => ({ ...i })), loading: 0 };
    mount.innerHTML = `
        <div class="cr-composer">
            <input class="cr-title" type="text" maxlength="${CR.LIMITS.title}" placeholder="제목 (비워 두면 본문 첫 줄)" aria-label="제목"${opts.noTitle ? ' hidden' : ''}>
            <div class="cr-body-wrap">
                <textarea class="cr-body" maxlength="${CR.LIMITS.body}" rows="${opts.rows || 6}" aria-label="${opts.noTitle ? '댓글 내용' : '요청 내용'}"
                    placeholder="${escapeHtml(opts.placeholder || '고칠 내용을 적어 주세요. 캡처는 Ctrl+V(맥은 ⌘V)로 붙여 넣고, @를 입력하면 이사님을 태그할 수 있습니다.')}"></textarea>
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
    const menu = q('.cr-mention'), picker = q('.cr-picker'), pInput = picker.querySelector('input'), optBox = q('.cr-options'), file = q('input[type=file]');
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
    const paintPicker = () => { const l = CR.searchStaff(STAFF, pInput.value); optBox.innerHTML = l.length ? l.map(s => option(s, STAFF.indexOf(s))).join('') : none(); };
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
    optBox.addEventListener('click', e => {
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
        focus: () => body.focus(),
        dirty: () => !!(body.value.trim() || st.images.length || st.tags.length || st.loading),
        closePicker: t => { if (!picker.hidden && !q('.cr-tagpick').contains(t)) openPicker(false); },
        paste(e) { const f = CR.imagesFrom(e.clipboardData, true); if (f.length) { e.preventDefault(); addFiles(f); } },
        value() {
            if (st.loading) throw new Error('이미지를 불러오는 중입니다. 잠시 후 다시 눌러 주세요.');
            const b = body.value.trim();
            if (!b && !st.images.length) throw new Error(opts.emptyMsg || '요청 내용을 적거나 캡처를 붙여 넣어 주세요.');
            return { title: title.value.trim() || CR.autoTitle(b) || '캡처 첨부 요청', body: b, tags: st.tags, images: st.images };
        }
    };
}

/* ---------- 태그 명단 구독 ---------- */
function watchStaff() {
    if (CR.me && !staffRef) {
        staffRef = database.ref('/staffDirectory');
        staffRef.on('value', s => { STAFF = Object.entries(s.val() || {}).map(([uid, v]) => ({ uid, ...v })).sort((a, b) => a.name.localeCompare(b.name, 'ko')); }, () => { staffRef = null; });
    } else if (!CR.me && staffRef) { staffRef.off(); staffRef = null; STAFF = []; }
}
document.addEventListener('change-requests-change', watchStaff);
watchStaff();
window.CRComposer = { makeComposer, hydrateImages, uploadImages };
})();
