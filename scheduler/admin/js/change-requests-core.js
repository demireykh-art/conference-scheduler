/**
 * change-requests-core.js — 수정 요청함 공용 로직 + 메뉴 배지 (모든 관리자 화면에서 로드)
 * 데이터 구조·외부 연동 방법: scheduler/admin/CHANGE_REQUESTS.md
 *  - /changeRequests/<id>   요청 (관리자·편집자만 읽기, 승인 이후 상태 변경은 관리자만 — database.rules.json)
 *  - /staffDirectory/<uid>  태그용 명단 { name, photoURL, role } (이메일 없음, 관리자 접속 시 /users 에서 자동 동기화)
 */
(function (root) {
    const STATUS = {
        draft: '임시 저장', pending_approval: '승인 대기', approved: '승인 · 구현 요청',
        in_progress: '구현 중', done: '구현 완료', rejected: '보류'
    };
    // database.rules.json 의 changeRequests/$id/status 검증과 같은 표
    const NEXT = {
        draft: ['pending_approval', 'approved'],
        pending_approval: ['draft', 'approved', 'rejected'],
        approved: ['in_progress', 'done', 'rejected'],
        in_progress: ['done', 'approved', 'rejected'],
        done: ['in_progress'],
        rejected: ['draft', 'pending_approval', 'approved']
    };
    const OPEN_TO_STAFF = ['draft', 'pending_approval'];
    const LIMITS = { images: 10, fileBytes: 10 * 1024 * 1024, body: 5000, title: 120 };

    const tagsOf = r => Object.values((r && r.taggedUsers) || {}).filter(t => t && t.uid);
    const isTagged = (r, uid) => tagsOf(r).some(t => t.uid === uid);
    const autoTitle = body => {
        const line = String(body || '').split('\n').map(s => s.trim()).find(Boolean) || '';
        return line.length > 40 ? line.slice(0, 40) + '…' : line;
    };

    function canTransition(from, to, isAdmin) {
        if (!(NEXT[from] || []).includes(to)) return false;
        return !!isAdmin || OPEN_TO_STAFF.includes(to);
    }
    function canEdit(r, uid, isAdmin) {
        if (isAdmin) return r.status !== 'done';
        return r.createdBy === uid && ['draft', 'pending_approval', 'rejected'].includes(r.status);
    }

    /** 상태 변경용 update 객체. opts: { note, implementation:{summary,screens,version,commit} } */
    function transition(r, to, actor, ts, key, opts) {
        opts = opts || {};
        if (!canTransition(r.status, to, actor.isAdmin)) throw new Error(`'${STATUS[r.status]}'에서 '${STATUS[to]}'(으)로 바꿀 수 없습니다.`);
        const u = { status: to, updatedAt: ts, updatedBy: actor.uid };
        if (to === 'pending_approval') { u.submittedAt = ts; u.submittedBy = actor.uid; }
        if (to === 'approved') Object.assign(u, { approvedAt: ts, approvedBy: actor.uid, approvedByName: actor.name });
        if (to === 'rejected') Object.assign(u, { rejectedAt: ts, rejectedBy: actor.uid, rejectReason: opts.note || '' });
        if (to === 'done') {
            const im = opts.implementation || {};
            if (!String(im.summary || '').trim()) throw new Error('구현 요약을 입력하세요.');
            Object.assign(u, { doneAt: ts, doneBy: actor.uid, implementation: im });
        }
        // 임시 저장 중에는 태그 알림을 보내지 않으므로, 처음 제출되는 시점을 태그 시각으로 삼는다
        if (r.status === 'draft' && tagsOf(r).length) u.taggedUsers = tagsOf(r).map(t => Object.assign({}, t, { at: ts }));
        const e = { ts, uid: actor.uid, name: actor.name, type: 'status', from: r.status, to };
        const note = to === 'done' ? opts.implementation.summary : opts.note;
        if (note) e.note = note;
        u['timeline/' + key] = e;
        return u;
    }

    /** 새로 선택한 태그 목록을 저장 형태로. 이미 있던 사람은 기존 태그 시각을 유지(재알림 방지) */
    function mergeTags(prev, picked, actorUid, ts) {
        const old = {}; Object.values(prev || {}).forEach(t => { if (t && t.uid) old[t.uid] = t; });
        const seen = new Set();
        return picked.filter(p => p.uid && !seen.has(p.uid) && seen.add(p.uid))
            .map(p => old[p.uid] || { uid: p.uid, name: p.name, by: actorUid, at: ts });
    }

    /** 내가 아직 확인하지 않은 알림 종류: 'tag' | 'done' | 'pending' | 'rejected' */
    function notices(r, uid, isAdmin) {
        if (!r || !uid || r.status === 'draft') return [];
        const read = Number((r.readBy || {})[uid]) || 0, out = [];
        const fresh = (at, by) => Number(at) > read && by !== uid;
        const mine = r.createdBy === uid, tag = tagsOf(r).find(t => t.uid === uid);
        if (tag && fresh(tag.at, tag.by)) out.push('tag');
        if (r.status === 'done' && (mine || tag || isAdmin) && fresh(r.doneAt, r.doneBy)) out.push('done');
        if (r.status === 'pending_approval' && isAdmin && fresh(r.submittedAt, r.submittedBy)) out.push('pending');
        if (r.status === 'rejected' && (mine || tag) && fresh(r.rejectedAt, r.rejectedBy)) out.push('rejected');
        return out;
    }
    const unreadCount = (list, uid, isAdmin) => list.filter(r => notices(r, uid, isAdmin).length).length;

    function filterRequests(list, f, uid, isAdmin) {
        const q = String(f.query || '').trim().toLowerCase();
        return list.filter(r => {
            if (f.scope === 'tagged' && !isTagged(r, uid)) return false;
            if (f.scope === 'mine' && r.createdBy !== uid) return false;
            if (f.scope === 'unread' && !notices(r, uid, isAdmin).length) return false;
            if (f.status && r.status !== f.status) return false;
            return !q || [r.title, r.body, r.createdByName, ...tagsOf(r).map(t => t.name)].join(' ').toLowerCase().includes(q);
        }).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    }

    /** 커서 바로 앞의 '@검색어' → { start, query } (이메일 주소처럼 글자에 붙은 @ 는 제외) */
    function mentionAt(text, caret) {
        const m = /(^|\s)@([^\s@]{0,20})$/.exec(String(text).slice(0, caret));
        return m ? { start: caret - m[2].length - 1, query: m[2] } : null;
    }
    const searchStaff = (staff, q) => {
        q = String(q || '').trim().toLowerCase();
        return staff.filter(s => !q || (s.name || '').toLowerCase().includes(q));
    };

    /** 붙여넣기·드롭의 DataTransfer 에서 이미지 파일만. 글자가 함께 있으면(엑셀·워드 복사) 붙여넣기는 글자로 처리 */
    function imagesFrom(dt, isPaste) {
        if (!dt) return [];
        if (isPaste && dt.getData && dt.getData('text/plain')) return [];
        let files = Array.from(dt.files || []);
        if (!files.length) files = Array.from(dt.items || []).filter(i => i.kind === 'file').map(i => i.getAsFile()).filter(Boolean);
        return isPaste ? files.filter(f => /^image\//.test(f.type)) : files;
    }
    function checkImage(file, count) {
        if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) return 'PNG·JPG·WEBP·GIF 이미지만 첨부할 수 있습니다.';
        if (file.size > LIMITS.fileBytes) return '이미지 한 장은 10MB까지 첨부할 수 있습니다.';
        if (count >= LIMITS.images) return `이미지는 ${LIMITS.images}장까지 첨부할 수 있습니다.`;
        return '';
    }
    const toList = v => Object.entries(v || {}).filter(([, r]) => r && r.status).map(([id, r]) => Object.assign({}, r, { id }));
    const directoryFrom = users => {
        const o = {};
        Object.entries(users || {}).forEach(([uid, u]) => {
            if (!u || (u.role !== 'admin' && u.role !== 'editor')) return;
            o[uid] = { name: String(u.displayName || '이름 미등록').slice(0, 100), role: u.role };
            if (/^https:\/\//.test(u.photoURL || '') && u.photoURL.length <= 1000) o[uid].photoURL = u.photoURL;
        });
        return o;
    };

    const CR = { STATUS, NEXT, LIMITS, tagsOf, isTagged, autoTitle, canTransition, canEdit, transition, mergeTags, notices, unreadCount, filterRequests, mentionAt, searchStaff, imagesFrom, checkImage, toList, directoryFrom };
    if (typeof module !== 'undefined' && module.exports) { module.exports = CR; return; }
    if (root.ChangeRequests) return;
    root.ChangeRequests = CR;

    /* ---------- 구독 + 메뉴 배지 ---------- */
    CR.items = []; CR.loaded = false; CR.error = ''; CR.me = '';
    let ref = null;
    const emit = () => { paint(); document.dispatchEvent(new CustomEvent('change-requests-change')); };
    function setBadge(host, n, label) {
        if (!host) return;
        let b = host.querySelector('.side-badge');
        if (!n) { if (b) b.remove(); return; }
        if (!b) { b = document.createElement('span'); b.className = 'side-badge'; host.appendChild(b); }
        const t = n > 99 ? '99+' : String(n);
        if (b.textContent !== t) b.textContent = t;
        b.setAttribute('aria-label', label);
    }
    function paint() {
        const n = CR.me ? unreadCount(CR.items, CR.me, AdminAuth.isAdmin()) : 0;
        const c = root.AgendaComments ? root.AgendaComments.unread() : 0;   // 화면 댓글 태그 (agenda-comments.js)
        setBadge(document.querySelector('.side-link[href="change-requests.html"]'), n, `확인하지 않은 수정 요청 ${n}건`);
        setBadge(document.querySelector('.side-link[href="#comments"]'), c, `확인하지 않은 태그 댓글 ${c}건`);
        setBadge(document.querySelector('.mobile-menu-btn'), n + c, `확인하지 않은 알림 ${n + c}건`);
    }
    CR.paintBadges = paint;
    async function syncDirectory() {
        const [u, d] = await Promise.all([database.ref('/users').once('value'), database.ref('/staffDirectory').once('value')]);
        const next = directoryFrom(u.val()), cur = d.val() || {}, up = {};
        const same = (a, b) => a && b && ['name', 'role', 'photoURL'].every(k => (a[k] || '') === (b[k] || ''));
        Object.keys(Object.assign({}, cur, next)).forEach(k => { if (!same(cur[k], next[k])) up[k] = next[k] || null; });
        if (Object.keys(up).length) await database.ref('/staffDirectory').update(up);
    }
    function watch() {
        const ok = AdminAuth.user && (AdminAuth.role === 'admin' || AdminAuth.role === 'editor');
        const uid = ok ? AdminAuth.user.uid : '';
        if (uid === CR.me) { if (ok) emit(); return; }
        if (ref) { ref.off(); ref = null; }
        Object.assign(CR, { me: uid, items: [], loaded: false, error: '' });
        if (!ok) { emit(); return; }
        ref = database.ref('/changeRequests');
        ref.on('value', s => { CR.items = toList(s.val()); CR.loaded = true; CR.error = ''; emit(); },
            e => { CR.error = e.message; emit(); });
        if (AdminAuth.isAdmin()) syncDirectory().catch(e => console.warn('태그 명단 동기화 실패:', e.message));
    }
    document.addEventListener('admin-auth-change', watch);
    AdminAuth.onReady(watch);
})(typeof window !== 'undefined' ? window : globalThis);
