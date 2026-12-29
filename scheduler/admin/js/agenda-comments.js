/**
 * agenda-comments.js — 화면 댓글: 드래그·우클릭 작성, 우측 패널, 태그 배지, 원클릭 이동
 * 순수 로직은 agenda-comments-core.js, 작성기(@태그·캡처)는 change-requests-composer.js, 데이터 구조는 AGENDA_COMMENTS.md
 * 원본 행사·강의 데이터는 읽기만 한다. 쓰는 곳은 /agendaComments 와 (승격 시) /changeRequests 뿐이다.
 */
(function () {
if (window.AgendaComments || window.top !== window.self || !document.querySelector('.main')) return;
const K = window.AgendaCommentsCore, CR = window.ChangeRequests, { makeComposer, hydrateImages, uploadImages } = window.CRComposer;
const esc = window.escapeHtml, PAGE = location.pathname.split('/').pop() || 'index.html', IS_TT = PAGE === 'timetable.html';
const ICON = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" aria-hidden="true"><path d="M8 3.75H16Q21 3.75 21 8.75V12.75Q21 17.75 16 17.75H11L6.75 20.5Q5 21.5 5 19.5V17C3.5 16 3 14.75 3 12.75V8.75Q3 3.75 8 3.75Z"/></svg>';
const TS = () => firebase.database.ServerValue.TIMESTAMP;
const actor = () => ({ uid: AdminAuth.user.uid, name: AdminAuth.user.displayName || AdminAuth.user.email || '' });
const ref = p => database.ref('/agendaComments' + (p ? '/' + p : ''));
const newKey = () => ref().push().key;
const main = document.querySelector('.main');

let ITEMS = [], me = '', sub = null, loaded = false, error = '', BUSY = false;
let LOCS = {};                     // 댓글 id → 이 화면에서 찾은 위치 { el, range, state }
let ACTIVE_ID = '', DRAFT = null;  // DRAFT: { anchor, mount, composer }
const REPLIES = {};                // 댓글 id → 쓰던 답글 { mount, composer }
const FILTER = { tab: 'open', conferenceId: '', ids: null, label: '' };

const fmt = ts => {
    if (!ts) return '';
    const d = new Date(ts), p = n => String(n).padStart(2, '0');
    return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
// 화면마다 '현재 행사' 변수 이름이 다르다 (일반 스크립트의 최상위 let/const 는 여기서도 보인다)
function confId() {
    if (typeof CONF_ID !== 'undefined') return CONF_ID || '';
    if (typeof GL_CONF_ID !== 'undefined') return GL_CONF_ID || '';
    if (typeof PLACED_CONF_ID !== 'undefined') return PLACED_CONF_ID || '';
    return '';
}
const conf = () => (IS_TT && typeof CONF !== 'undefined' && CONF) || null;
const isHere = c => c.route === PAGE && (PAGE === 'index.html' || (c.conferenceId || '') === confId());
const roomOf = c => (conf() && c.conferenceId === confId() ? K.resolvePlace(conf(), c).roomId : c.roomId);

/* ============================================================
   원문 ↔ 화면 요소
   ============================================================ */
const SKIP = '.cmt-ui,button,select,textarea,script,style';
function textNodes(el) {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: n => n.parentElement.closest(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT });
    const out = []; while (w.nextNode()) out.push(w.currentNode);
    return out;
}
const textOf = el => textNodes(el).map(n => n.data).join(' ');
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
const ROWS = 'tr, .card';

/** 이 노드가 속한 댓글 대상(강의·세션·룸·행사·표의 행). 없으면 null */
function describe(node) {
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    if (!el || !main.contains(el)) return null;
    const a = { route: PAGE, conferenceId: confId() }, C = conf();
    if (C) {
        const tab = el.closest('.room-tab[data-room]'), area = el.closest('#sessions, #roomSettings');
        const row = el.closest('#sessions .lecture-row[data-lec]'), blk = el.closest('#sessions .session-block[data-session]');
        const roomId = tab ? tab.dataset.room : area ? CURRENT_ROOM : '', room = (C.rooms || {})[roomId];
        if (room) {
            Object.assign(a, { roomId, roomName: room.name || '', day: room.date || '' });
            if (blk) { a.sessionId = blk.dataset.session; a.label = clean((((room.sessions || {})[a.sessionId]) || {}).name) || '세션'; }
            if (row) { a.lectureId = row.dataset.lec; a.label = clean((row.querySelector('.lec-title') || row).textContent); }
            return { anchor: a, el: row || blk || tab || area, kind: row ? '이 강의' : blk ? '이 세션' : '이 룸' };
        }
    }
    const card = PAGE === 'index.html' && el.closest('.conf-card[data-id]');
    if (card) {
        a.conferenceId = card.dataset.id; a.label = clean((card.querySelector('.conf-title') || card).textContent);
        return { anchor: a, el: card, kind: '이 행사' };
    }
    const row = el.closest(ROWS);
    if (!row || row.contains(main)) return null;
    if (row.dataset.lec) a.lectureId = row.dataset.lec;
    a.context = clean(textOf(row)).slice(0, K.LIMITS.context);
    if (!a.context && !a.lectureId) return null;
    a.label = [clean(document.querySelector('.main-title').firstChild.textContent), a.context.slice(0, 40)].filter(Boolean).join(' · ');
    return { anchor: a, el: row, kind: '이 칸' };
}

/** 지금 선택된 글 → { anchor, el, rects }. 댓글을 달 수 없는 선택이면 null */
function capture() {
    const s = getSelection();
    if (!s.rangeCount || s.isCollapsed) return null;
    const r = s.getRangeAt(0), anc = r.commonAncestorContainer, box = anc.nodeType === 1 ? anc : anc.parentElement;
    if (!box || (!main.contains(box) && !box.contains(main)) || box.closest('.cmt-ui, .cr-composer')) return null;
    const cut = n => [n === r.startContainer ? r.startOffset : 0, n === r.endContainer ? r.endOffset : n.data.length];
    const parts = textNodes(box).filter(n => main.contains(n) && r.intersectsNode(n) && n.data.slice(...cut(n)).trim());
    if (!parts.length) return null;
    const first = parts[0], last = parts[parts.length - 1], range = document.createRange();
    range.setStart(first, cut(first)[0]); range.setEnd(last, cut(last)[1]);
    const quote = clean(parts.map(n => n.data.slice(...cut(n))).join(' ')).slice(0, K.LIMITS.quote);
    const t = describe(range.commonAncestorContainer) || {
        anchor: { route: PAGE, conferenceId: confId(), label: clean(document.querySelector('.main-title').firstChild.textContent) }, el: main, kind: ''
    };
    const all = textNodes(t.el), i = all.indexOf(first);
    const before = all.slice(0, Math.max(i, 0)).map(n => n.data).join('') + first.data.slice(0, cut(first)[0]);
    t.anchor.quote = quote;
    t.anchor.nth = K.countBefore(all.map(n => n.data).join(''), before, quote);
    return Object.assign(t, { rects: [...range.getClientRects()] });
}

const byData = (sel, attr, v) => v && document.querySelector(`${sel}[${attr}="${CSS.escape(v)}"]`);
/** 댓글이 가리키는 요소를 현재 화면에서 찾는다. state: ok·changed(원문 변경)·moved·gone·missing(화면에 없음) */
function locate(c) {
    let el = null, state = 'ok';
    if (IS_TT) {
        if (!conf()) return null;
        const p = K.resolvePlace(conf(), c); state = p.state;
        if (p.roomId && p.roomId !== CURRENT_ROOM) return { el: null, range: null, state };
        el = byData('#sessions .lecture-row', 'data-lec', p.lectureId) || byData('#sessions .session-block', 'data-session', p.sessionId)
            || (p.roomId ? (c.quote && !p.sessionId ? main : byData('.room-tab', 'data-room', p.roomId)) : c.quote ? main : null);
    } else if (PAGE === 'index.html' && c.conferenceId) el = byData('.conf-card', 'data-id', c.conferenceId);
    else if (c.lectureId) el = byData('tr', 'data-lec', c.lectureId);
    else if (c.context) {
        const rows = [...main.querySelectorAll(ROWS)];
        el = rows[K.bestRow(rows.map(textOf), c.context, c.quote)] || null;
    } else if (c.quote) el = main;
    if (!el) return { el: null, range: null, state: state === 'ok' ? 'missing' : state };
    if (!c.quote) return { el, range: null, state };
    const nodes = textNodes(el), m = K.matchQuote(nodes.map(n => n.data), c.quote, c.nth);
    if (!m) return { el: el === main ? null : el, range: null, state: state === 'gone' ? 'gone' : 'changed' };
    const range = document.createRange();
    range.setStart(nodes[m.start[0]], m.start[1]); range.setEnd(nodes[m.end[0]], m.end[1]);
    return { el, range, state };
}

/* ============================================================
   화면 표시: 원문 강조, 댓글 수, 방·행사 배지
   ============================================================ */
const HL = window.CSS && CSS.highlights && window.Highlight ? CSS.highlights : null;   // 미지원 브라우저는 칸 강조로 대신
const setHl = (name, ranges) => { if (HL) { if (ranges.length) { const h = new Highlight(...ranges); h.priority = name === 'cmt-focus' ? 1 : 0; HL.set(name, h); } else HL.delete(name); } };
let FLASH = null;   // { id, el, until }

const HOSTS = [['.lecture-row', '.lec-tags, .solo-break-line'], ['.session-block', '.session-sub, .solo-break-line'], ['.conf-card', '.conf-title-row'], ['tr', 'td, th']];
function hostOf(el) {
    const h = HOSTS.find(x => el.matches(x[0]));
    return h ? el.querySelector(h[1]) || el : el;
}
function decorate() {
    LOCS = {};
    const keep = new Set(), groups = new Map();
    const chip = (host, cls, text, label, data) => {
        let b = [...host.children].find(x => x.classList.contains(cls) && !keep.has(x));
        if (!b) { b = document.createElement('span'); b.className = 'cmt-ui ' + cls; b.setAttribute('role', 'button'); b.tabIndex = 0; host.appendChild(b); }
        if (b.textContent !== text) b.textContent = text;
        b.title = label; b.setAttribute('aria-label', label); Object.assign(b.dataset, data); keep.add(b);
        return b;
    };
    if (me) {
        ITEMS.filter(isHere).forEach(c => {
            const l = locate(c); if (!l) return;
            LOCS[c.id] = l;
            if (c.resolved || !l.el || l.el === main || l.el.matches('.room-tab')) return;
            if (!groups.has(l.el)) groups.set(l.el, []);
            groups.get(l.el).push(c);
        });
        groups.forEach((list, el) => {
            const n = list.filter(c => K.isUnread(c, me)).length;
            chip(hostOf(el), 'cmt-mark', `댓글 ${list.length}`, `댓글 ${list.length}건${n ? `, 확인하지 않은 태그 ${n}건` : ''} 보기`, { ids: list.map(c => c.id).join(',') })
                .classList.toggle('unread', n > 0);
        });
        const u = K.unreadCounts(ITEMS, me, roomOf), here = K.unreadCounts(ITEMS.filter(c => c.conferenceId === confId()), me, roomOf);
        if (IS_TT) document.querySelectorAll('.room-tab[data-room]').forEach(t => {
            const n = here.byRoom[t.dataset.room];
            if (n) chip(t, 'cmt-badge', String(n), `이 룸에서 나를 태그한 미확인 댓글 ${n}건`, { room: t.dataset.room });
        });
        if (PAGE === 'index.html') document.querySelectorAll('.conf-card[data-id]').forEach(t => {
            const n = u.byConf[t.dataset.id];
            if (n) chip(hostOf(t), 'cmt-badge', String(n), `이 행사에서 나를 태그한 미확인 댓글 ${n}건`, { conf: t.dataset.id });
        });
        document.querySelectorAll('.cs-select option').forEach(o => {
            const n = u.byConf[o.value], had = o.dataset.acBase;
            if (!n && had == null) return;
            if (had == null) o.dataset.acBase = o.textContent;
            const t = o.dataset.acBase + (n ? ` (새 댓글 ${n})` : '');
            if (o.textContent !== t) o.textContent = t;
        });
    }
    main.querySelectorAll('.cmt-mark, .cmt-badge').forEach(b => { if (!keep.has(b)) b.remove(); });
    setHl('cmt-open', ITEMS.filter(c => !c.resolved && LOCS[c.id] && LOCS[c.id].range).map(c => LOCS[c.id].range));
    paintFocus();
    watcher.takeRecords();   // 방금 내가 바꾼 것은 다시 처리하지 않는다
    if (!panel.hidden) renderList();
}
function paintFocus(off) {
    const jumping = FLASH && Date.now() < FLASH.until ? LOCS[FLASH.id] : null;   // 이동 중에는 쓰던 댓글보다 이동한 곳을 강조
    const d = !jumping && DRAFT && isHere(DRAFT.anchor) ? locate(DRAFT.anchor) : null, a = jumping || (!panel.hidden && !DRAFT && LOCS[ACTIVE_ID]);
    const r = (d && d.range) || (a && a.range);
    setHl('cmt-focus', r && !off ? [r] : []);
    // 데이터 갱신으로 화면이 다시 그려져도 깜빡임과 스크롤을 새 요소에 이어 붙인다
    if (jumping && jumping.el && jumping.el !== FLASH.el) { FLASH.el = jumping.el; reveal(jumping); }
}
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const shown = el => !!(el && el.getClientRects().length);   // 접힘·필터로 숨은 칸은 찾지 못한 것으로 본다
function reveal(l) {
    const at = l.range && (l.el === main || l.el.offsetHeight > innerHeight / 2) ? l.range.startContainer.parentElement : l.el;   // 작은 칸은 칸 전체가 보이게
    at.scrollIntoView({ behavior: calm() ? 'auto' : 'smooth', block: matchMedia('(max-width: 860px)').matches ? 'start' : 'center', inline: 'nearest' });
    if (!l.range || !HL) {
        l.el.classList.add('cmt-flash');
        setTimeout(() => l.el.classList.remove('cmt-flash'), 2400);
    }
}
function flash(id) {
    const l = LOCS[id]; if (!l || !l.el) return;
    const f = FLASH = { id, el: l.el, until: Date.now() + 2400 };
    reveal(l);
    if (calm()) return;
    for (let i = 1; i <= 6; i++) setTimeout(() => { if (FLASH === f) paintFocus(i % 2 === 1); }, i * 320);
}
let timer = 0;
const later = () => { clearTimeout(timer); timer = setTimeout(decorate, 120); };
const watcher = new MutationObserver(later);
watcher.observe(main, { childList: true, subtree: true });

/* ============================================================
   우측 패널 (Side Drawer / 모바일은 Bottom Sheet)
   ============================================================ */
const panel = document.createElement('aside');
panel.className = 'cmt-ui cmt-panel'; panel.hidden = true; panel.setAttribute('aria-label', '댓글');
panel.innerHTML = `
    <div class="cmt-head"><b>댓글</b><button type="button" class="cmt-close" aria-label="댓글 패널 닫기">✕</button></div>
    <div class="seg cmt-tabs">
        <button type="button" data-tab="tagged">내게 태그됨<span></span></button>
        <button type="button" data-tab="open">미해결<span></span></button>
        <button type="button" data-tab="resolved">해결됨<span></span></button>
    </div>
    <div class="cmt-scope"><label class="check-inline"><input type="checkbox"> 이 행사만 보기</label><button type="button" class="cmt-only" hidden></button></div>
    <div class="cmt-scroll"><section class="cmt-draft" hidden></section><div class="cmt-list"></div><div class="cmt-empty" hidden></div></div>`;
document.body.appendChild(panel);
const $ = s => panel.querySelector(s), listEl = $('.cmt-list'), draftEl = $('.cmt-draft'), confOnly = $('.cmt-scope input');

function togglePanel(open) {
    panel.hidden = !open; document.body.classList.toggle('cmt-open', open);
    const link = document.querySelector('.side-link[href="#comments"]'); if (link) link.classList.toggle('active', open);
    if (open) renderList(); else { FILTER.ids = null; ACTIVE_ID = ''; }
    paintFocus();
}
const scope = () => ({ tab: FILTER.tab, conferenceId: FILTER.conferenceId, ids: FILTER.ids });

const STATE_TEXT = { changed: '원문 변경됨', moved: '다른 위치로 이동됨', gone: '대상이 삭제됨' };
const shots = o => { const l = Object.values(o.images || {}); return l.length ? `<div class="cr-shots">${l.map((i, n) => `<a target="_blank" rel="noopener"><img data-path="${esc(i.path)}" alt="첨부 이미지 ${n + 1}"></a>`).join('')}</div>` : ''; };
const tags = o => CR.tagsOf(o).length ? `<div class="chips">${CR.tagsOf(o).map(t => `<span class="chip">@${esc(t.name)}</span>`).join('')}</div>` : '';
const requestOf = c => c.promoted && CR.items.find(r => r.id === c.promoted.requestId);

function cardHtml(c, on) {
    const rs = K.repliesOf(c), st = LOCS[c.id] && STATE_TEXT[LOCS[c.id].state], admin = AdminAuth.isAdmin();
    const sent = c.promoted && (requestOf(c) || !CR.loaded);
    return `
        <button type="button" class="cmt-go" data-act="go" title="이 위치로 이동">${esc(K.placeText(c) || c.route)}</button>
        ${K.isUnread(c, me) ? '<span class="cr-new">나를 태그함</span>' : ''}${st ? `<span class="cmt-state">${st}</span>` : ''}
        ${c.quote ? `<blockquote>${esc(c.quote)}</blockquote>` : ''}
        <div class="cmt-meta"><b>${esc(c.createdByName)}</b> ${fmt(c.createdAt)}</div>
        ${c.body ? `<div class="cr-text">${esc(c.body)}</div>` : ''}${shots(c)}${tags(c)}
        ${on ? rs.map(r => `<div class="cmt-reply"><div class="cmt-meta"><b>${esc(r.name)}</b> ${fmt(r.at)}${r.uid === me || admin ? `<button type="button" class="cmt-link" data-act="unreply" data-r="${esc(r.id)}">삭제</button>` : ''}</div>${r.body ? `<div class="cr-text">${esc(r.body)}</div>` : ''}${shots(r)}${tags(r)}</div>`).join('')
            : rs.length ? `<div class="cmt-meta">답글 ${rs.length}개</div>` : ''}
        ${c.resolved && c.resolvedInfo ? `<div class="cmt-meta">${esc(c.resolvedInfo.name)}님이 ${fmt(c.resolvedInfo.at)}에 해결함</div>` : ''}
        ${on ? `<div class="cmt-acts">
            <button type="button" class="btn btn-sm" data-act="resolve">${c.resolved ? '다시 열기' : '해결'}</button>
            ${sent ? `<a class="btn btn-sm" href="change-requests.html?req=${encodeURIComponent(c.promoted.requestId)}">보낸 요청 보기</a>` : '<button type="button" class="btn btn-sm" data-act="promote">수정 요청함으로 보내기</button>'}
            ${c.createdBy === me || admin ? '<button type="button" class="btn btn-sm btn-danger-ghost" data-act="delete">삭제</button>' : ''}</div>` : ''}`;
}
// 카드를 통째로 새로 그리지 않는다 — 답글을 쓰는 중에 다른 사람이 댓글을 달아도 입력(한글 조합)이 끊기지 않게
function renderList() {
    if (!me) return;
    const count = t => K.filterComments(ITEMS, { ...scope(), tab: t }, me).length;
    panel.querySelectorAll('.cmt-tabs button').forEach(b => {
        b.classList.toggle('active', b.dataset.tab === FILTER.tab);
        b.setAttribute('aria-pressed', b.dataset.tab === FILTER.tab);
        b.querySelector('span').textContent = loaded ? count(b.dataset.tab) : '';
    });
    confOnly.closest('label').hidden = !confId() || PAGE === 'index.html';
    const only = $('.cmt-only'); only.hidden = !FILTER.ids && !(FILTER.conferenceId && PAGE === 'index.html');
    only.textContent = (FILTER.label || '선택한 칸') + ' 댓글만 표시 중 ✕'; only.setAttribute('aria-label', '전체 댓글 보기');
    const list = K.filterComments(ITEMS, scope(), me), have = {};
    [...listEl.children].forEach(n => { have[n.dataset.id] = n; });
    const want = new Set(list.map(c => c.id));
    Object.keys(have).forEach(id => { if (!want.has(id)) have[id].remove(); });
    list.forEach((c, i) => {
        let n = have[c.id]; const on = c.id === ACTIVE_ID;
        if (!n) { n = document.createElement('article'); n.dataset.id = c.id; n.innerHTML = '<div class="cmt-body"></div>'; }
        n.className = 'cmt-card' + (on ? ' active' : '') + (K.isUnread(c, me) ? ' unread' : '');
        const html = cardHtml(c, on), body = n.firstElementChild;
        if (n._html !== html) { n._html = html; body.innerHTML = html; hydrateImages(body); }
        const slot = n.children[1];
        if (on && !c.resolved && !slot) n.appendChild(replyBox(c.id)); else if (slot && (!on || c.resolved)) slot.remove();
        if (listEl.children[i] !== n) listEl.insertBefore(n, listEl.children[i] || null);
    });
    const em = $('.cmt-empty'); em.hidden = !!list.length || !!DRAFT;
    em.textContent = error ? '댓글을 불러오지 못했습니다: ' + error : !loaded ? '불러오는 중입니다.'
        : FILTER.tab === 'tagged' ? '나를 태그한 미해결 댓글이 없습니다.' : FILTER.tab === 'resolved' ? '해결된 댓글이 없습니다.'
            : '미해결 댓글이 없습니다. 화면의 글을 드래그하거나 강의·세션 칸을 우클릭해 댓글을 달아 보세요.';
}
const COMPOSER = { noTitle: true, rows: 3, emptyMsg: '댓글을 적거나 캡처를 붙여 넣어 주세요.' };
function replyBox(id) {
    if (!REPLIES[id]) {
        const box = document.createElement('div'), mount = document.createElement('div');
        box.className = 'cmt-replybox'; box.appendChild(mount);
        box.insertAdjacentHTML('beforeend', '<div class="cmt-send"><button type="button" class="btn btn-sm btn-primary" data-act="reply">답글 달기</button></div>');
        REPLIES[id] = { box, composer: makeComposer(mount, null, { ...COMPOSER, rows: 2, placeholder: '답글 입력. @로 이사님 태그, 캡처 붙여넣기 가능' }) };
    }
    return REPLIES[id].box;
}
const composers = () => [DRAFT, ...Object.values(REPLIES)].filter(Boolean);
panel.addEventListener('paste', e => {
    const d = composers().find(x => (x.box || x.mount).contains(e.target));
    if (d) { d.composer.paste(e); e.stopPropagation(); }   // 수정 요청함 화면의 붙여넣기 처리와 겹치지 않게
});
document.addEventListener('mousedown', e => composers().forEach(d => d.composer.closePicker(e.target)));

/* ---------- 새 댓글 ---------- */
async function startDraft(t) {
    hideMini(); closeMenu();
    if (DRAFT && DRAFT.composer.dirty() && !await confirmDialog('쓰던 댓글을 지우고 새로 쓸까요?', { okText: '새로 쓰기' })) { togglePanel(true); return; }
    draftEl.innerHTML = `<div class="cmt-meta">${esc([t.anchor.day, t.anchor.roomName, t.anchor.label].filter(Boolean).join(' · '))}</div>
        ${t.anchor.quote ? `<blockquote>${esc(t.anchor.quote)}</blockquote>` : ''}<div class="cmt-mount"></div>
        <div class="cmt-send"><button type="button" class="btn btn-sm" data-act="cancel">취소</button><button type="button" class="btn btn-sm btn-primary" data-act="create">댓글 달기</button></div>`;
    draftEl.hidden = false;
    const mount = draftEl.querySelector('.cmt-mount');
    DRAFT = { anchor: t.anchor, mount, composer: makeComposer(mount, null, { ...COMPOSER, placeholder: '댓글 입력. @로 이사님 태그, 캡처는 Ctrl+V(맥은 ⌘V)' }) };
    togglePanel(true); $('.cmt-scroll').scrollTop = 0; DRAFT.composer.focus();
}
function endDraft() { DRAFT = null; draftEl.hidden = true; draftEl.innerHTML = ''; renderList(); paintFocus(); }

async function run(fn, okMsg) {
    if (BUSY || !AdminAuth.requireEdit()) return false;
    BUSY = true; panel.classList.add('busy');
    try { await fn(); if (okMsg) Toast.success(okMsg); return true; }
    catch (e) { Toast.error(/permission/i.test(e.message || e.code || '') ? '권한이 없거나 이미 삭제된 댓글입니다.' : '저장하지 못했습니다: ' + (e.message || e)); return false; }
    finally { BUSY = false; panel.classList.remove('busy'); }
}
const createComment = () => run(async () => {
    const d = DRAFT, v = d.composer.value(), id = newKey(), a = d.anchor;
    if (a.conferenceId) a.conferenceTitle = (await database.ref(`/adminConferences/${a.conferenceId}/title`).once('value')).val() || '';
    const up = await uploadImages(id, v.images);
    try { await ref(id).set(K.buildComment(a, { ...v, images: up.list }, actor(), TS())); } catch (e) { up.undo(); throw e; }
    Object.assign(FILTER, { tab: 'open', ids: null, conferenceId: FILTER.conferenceId && confId() }); ACTIVE_ID = id; endDraft();
}, '댓글을 달았습니다.');
const addReply = c => run(async () => {
    const v = REPLIES[c.id].composer.value(), up = await uploadImages(c.id, v.images);
    try { await ref(`${c.id}/replies/${newKey()}`).set(K.buildReply({ ...v, images: up.list }, actor(), TS())); } catch (e) { up.undo(); throw e; }
    REPLIES[c.id].box.remove(); delete REPLIES[c.id]; renderList();
}, '답글을 달았습니다.');
const setResolved = c => run(() => ref(c.id).update({ resolved: !c.resolved, resolvedInfo: c.resolved ? null : { uid: me, name: actor().name, at: TS() } }),
    c.resolved ? '다시 열었습니다.' : '해결로 표시했습니다.');
// 요청 등록과 '보냄' 표시를 한 번에 저장한다. 이미지 파일은 복사하지 않고 같은 경로를 함께 쓴다
const promote = c => run(async () => {
    const id = newKey(), r = K.toRequest(c, actor(), TS(), newKey(), location.href.replace(/[^/]*$/, ''));
    await database.ref().update({ ['changeRequests/' + id]: r, [`agendaComments/${c.id}/promoted`]: { requestId: id, uid: me, at: TS() } });
    logActivity('create', 'changeRequest', `댓글에서 수정 요청 "${r.title}" 등록`, { entityId: id });
}, '수정 요청함에 승인 대기로 보냈습니다.');
async function removeComment(c) {
    if (!await confirmDialog('이 댓글과 답글을 삭제할까요? 되돌릴 수 없습니다.', { danger: true, okText: '삭제' })) return;
    if (!await run(() => ref(c.id).remove(), '삭제했습니다.')) return;
    delete REPLIES[c.id];
    if (!c.promoted) dropImages([c, ...K.repliesOf(c)], c.id);   // 요청함으로 보낸 이미지는 요청이 계속 쓴다
}
// 내가 올린 이미지만 지울 수 있다(Storage 규칙)
const dropImages = (list, id) => list.forEach(o => Object.values(o.images || {}).forEach(i => {
    if (window.storage && i.path.startsWith(`changeRequests/${me}/${id}/`)) storage.ref(i.path).delete().catch(() => { });
}));

/* ---------- 원클릭 이동 ---------- */
const MARKED = new Set();
function markRead(c) {
    const k = c.id + ':' + K.repliesOf(c).length;
    if (!K.isUnread(c, me) || MARKED.has(k)) return;
    MARKED.add(k);
    ref(`${c.id}/readBy/${me}`).set(TS()).catch(e => { MARKED.delete(k); console.warn('댓글 읽음 처리 실패:', e.message); });
}
const until = (fn, ms) => new Promise(done => {
    const end = Date.now() + ms;
    (function tick() { const v = fn(); if (v || Date.now() > end) done(v); else setTimeout(tick, 120); })();
});
let JUMP = 0;
/** 이동 주소로 들어왔는데 다른 행사가 열렸을 때 다시 이동한 댓글 id (무한 이동 방지) */
function hopped(v) {
    try { if (v === undefined) return sessionStorage.getItem('asls_cmtHop') || ''; sessionStorage.setItem('asls_cmtHop', v); } catch (e) { }
}
async function goTo(id, wait) {
    const c = ITEMS.find(x => x.id === id); if (!c) return;
    const link = K.linkFor(c), arrived = !!wait;   // arrived: 이동 주소로 막 들어온 화면
    if (arrived) await until(() => isHere(c), 3000);
    if (!isHere(c)) {
        // 행사가 삭제되면 화면이 다른 행사로 바뀐다. 같은 댓글로는 한 번만 다시 이동한다
        if (!link || (arrived && hopped() !== '' && hopped() === id)) {
            hopped(''); ACTIVE_ID = id; togglePanel(true); markRead(c);
            Toast.warning('댓글을 단 행사나 화면을 찾지 못해 이동할 수 없습니다.'); return;
        }
        if (composers().some(d => d.composer.dirty()) && !await confirmDialog('다른 화면으로 이동하면 쓰던 댓글이 사라집니다. 이동할까요?', { okText: '이동' })) return;
        try { if (c.conferenceId) localStorage.setItem('asls_lastConfId', c.conferenceId); } catch (e) { }
        hopped(arrived ? id : ''); location.href = link; return;
    }
    hopped('');
    const n = ++JUMP;
    ACTIVE_ID = id;
    if (FILTER.ids && !FILTER.ids.includes(id)) FILTER.ids = null;
    if (!K.filterComments([c], scope(), me).length) Object.assign(FILTER, { tab: c.resolved ? 'resolved' : 'open', conferenceId: '', ids: null });
    confOnly.checked = !!FILTER.conferenceId;
    togglePanel(true); markRead(c);
    const card = [...listEl.children].find(x => x.dataset.id === id); if (card) card.scrollIntoView({ block: 'nearest' });
    if (IS_TT) {
        const ready = await until(conf, wait || 800);
        if (n !== JUMP) return;
        if (!ready) { Toast.warning('시간표를 불러오지 못했습니다. 행사가 삭제되었을 수 있습니다.'); return; }
        const p = K.resolvePlace(conf(), c);
        if (p.roomId && p.roomId !== CURRENT_ROOM) selectRoom(p.roomId);
    } else if (PAGE === 'index.html' && !locate(c).el) {
        const find = () => locate(c).el;
        if (!await until(find, wait || 0)) { const t = document.querySelector('#confTabs .tab:not(.active)'); if (t) t.click(); }   // 공개/비공개 탭의 다른 쪽
    }
    await until(() => { const l = locate(c); return l && l.el; }, wait || 800);
    if (n !== JUMP) return;
    clearTimeout(timer); decorate();
    const l = LOCS[id], ok = l && shown(l.el);
    if (ok) flash(id);
    if (!ok) Toast.warning('이 화면에서 댓글을 단 위치를 찾지 못했습니다. 내용이 바뀌었거나 검색·필터로 가려져 있을 수 있습니다.');
    else if (l.state === 'gone') Toast.info('댓글을 단 대상이 삭제되어 가장 가까운 위치를 표시합니다.');
    else if (l.state === 'changed') Toast.info('원문이 변경되어 댓글을 단 칸을 표시합니다.');
}

/* ---------- 패널 이벤트 ---------- */
panel.addEventListener('click', e => {
    const b = e.target.closest('[data-act]'), card = e.target.closest('.cmt-card'), act = b && b.dataset.act;
    if (act === 'cancel') return DRAFT.composer.dirty() ? confirmDialog('쓰던 댓글을 지울까요?', { okText: '지우기' }).then(ok => ok && endDraft()) : endDraft();
    if (act === 'create') return createComment();
    if (!card) return;
    const c = ITEMS.find(x => x.id === card.dataset.id); if (!c) return;
    if (act === 'reply') return addReply(c);
    if (act === 'resolve') return setResolved(c);
    if (act === 'promote') return promote(c);
    if (act === 'delete') return removeComment(c);
    if (act === 'unreply') return confirmDialog('이 답글을 삭제할까요?', { danger: true, okText: '삭제' }).then(async ok => {
        const r = c.replies[b.dataset.r];
        if (ok && await run(() => ref(`${c.id}/replies/${b.dataset.r}`).remove(), '삭제했습니다.')) dropImages([r], c.id);
    });
    if (act !== 'go' && (e.target.closest('a, button, .cmt-replybox') || !getSelection().isCollapsed)) return;
    goTo(c.id);
});
$('.cmt-close').onclick = () => togglePanel(false);
$('.cmt-tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { FILTER.tab = b.dataset.tab; renderList(); } });
confOnly.addEventListener('change', () => { FILTER.conferenceId = confOnly.checked ? confId() : ''; renderList(); });
$('.cmt-only').onclick = () => { FILTER.ids = null; FILTER.conferenceId = ''; confOnly.checked = false; renderList(); };

// 왼쪽 메뉴 '댓글' + 화면의 댓글 수·배지
function openChip(b) {
    const ids = b.dataset.ids && b.dataset.ids.split(','), { room, conf: cid } = b.dataset;
    Object.assign(FILTER, { ids: ids || null, label: ids ? '선택한 칸' : room ? '이 룸' : '이 행사', tab: ids ? 'open' : 'tagged', conferenceId: cid || '' });
    if (room) FILTER.ids = ITEMS.filter(c => c.conferenceId === confId() && c.route === PAGE && roomOf(c) === room).map(c => c.id);
    confOnly.checked = false;
    if (ids && ids.length === 1) return goTo(ids[0]);
    togglePanel(true);
    if (!ids) goNewest();
}
/** 지금 필터 안에서 가장 최근의 미확인 태그 댓글로 이동 */
function goNewest() {
    const c = K.filterComments(ITEMS, scope(), me).find(x => K.isUnread(x, me));
    if (c) goTo(c.id);
}
document.addEventListener('click', e => {
    const m = e.target.closest('.side-link[href="#comments"]');
    if (m) {
        e.preventDefault();
        const sb = document.getElementById('sidebar'); if (sb) sb.classList.remove('open');
        if (!me) { AdminAuth.requireEdit(); return; }
        if (panel.hidden) { Object.assign(FILTER, { ids: null, conferenceId: '', tab: AC.unread() ? 'tagged' : 'open' }); confOnly.checked = false; }
        if (e.target.closest('.side-badge')) { Object.assign(FILTER, { ids: null, conferenceId: '', tab: 'tagged' }); togglePanel(true); goNewest(); return; }   // 숫자를 누르면 바로 이동
        togglePanel(panel.hidden); return;
    }
    const b = e.target.closest('.cmt-mark, .cmt-badge');
    if (b) { e.preventDefault(); e.stopPropagation(); openChip(b); }
}, true);
document.addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('.cmt-mark, .cmt-badge')) { e.preventDefault(); openChip(e.target); }
    if (e.key === 'Escape') { closeMenu(); hideMini(); }
});

/* ============================================================
   드래그 미니 버튼 + 우클릭·길게 누르기 메뉴
   ============================================================ */
const mini = document.createElement('div'), menu = document.createElement('div');
mini.className = 'cmt-ui cmt-mini'; menu.className = 'cmt-ui cmt-menu'; menu.setAttribute('role', 'menu'); mini.hidden = menu.hidden = true;
document.body.append(mini, menu);
let picked = null, touch = false;
const hideMini = () => { mini.hidden = true; };
const closeMenu = () => { menu.hidden = true; };
function place(el, x, y) {
    el.hidden = false;
    el.style.left = Math.max(8, Math.min(x, innerWidth - el.offsetWidth - 8)) + 'px';
    el.style.top = Math.max(8, Math.min(y, innerHeight - el.offsetHeight - 8)) + 'px';
}
function showMini() {
    const t = me && menu.hidden && capture();
    if (!t || !t.rects.length) return hideMini();
    picked = t;
    // 손가락으로는 글자를 피해 칸만 누르기 어려워 '칸 전체'도 함께 준다
    mini.innerHTML = `<button type="button" data-m="text" title="선택한 글에 댓글 달기">${ICON}<span>댓글</span></button>${touch && t.kind ? `<button type="button" data-m="cell">${t.kind} 전체</button>` : ''}`;
    const r = t.rects[t.rects.length - 1];
    place(mini, r.right + 6, r.bottom + 6);
}
const whole = t => ({ ...t, anchor: { ...t.anchor, quote: '', nth: 0 } });
function showMenu(x, y, cell, sel) {
    hideMini(); picked = sel || cell;
    const n = cell ? ITEMS.filter(c => !c.resolved && LOCS[c.id] && LOCS[c.id].el === cell.el).map(c => c.id) : [];
    menu.innerHTML = (sel ? `<button type="button" role="menuitem" data-m="text">${ICON}선택한 글에 댓글 달기</button>` : '')
        + (cell ? `<button type="button" role="menuitem" data-m="cell">${ICON}${sel ? cell.kind + ' 전체에 댓글 달기' : cell.kind + '에 댓글 달기'}</button>` : '')
        + (n.length ? `<button type="button" role="menuitem" data-m="view" data-ids="${esc(n.join(','))}">댓글 ${n.length}건 보기</button>` : '')
        + (sel ? '<button type="button" role="menuitem" data-m="copy">복사</button>' : '');
    menu._cell = cell;
    place(menu, x, y); menu.querySelector('button').focus({ preventScroll: true });
}
[mini, menu].forEach(box => {
    box.addEventListener('mousedown', e => e.preventDefault());   // 누르는 동안 선택이 풀리지 않게
    box.addEventListener('click', e => {
        const b = e.target.closest('[data-m]'); if (!b) return;
        const m = b.dataset.m, cell = box === menu ? menu._cell : picked;
        if (m === 'text') startDraft(picked);
        if (m === 'cell') startDraft(whole(cell));
        if (m === 'view') { closeMenu(); openChip(b); }
        if (m === 'copy') { closeMenu(); navigator.clipboard.writeText(picked.anchor.quote).then(() => Toast.success('복사했습니다.'), () => Toast.error('복사하지 못했습니다.')); }
    });
});
menu.addEventListener('keydown', e => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault(); const l = [...menu.children], i = l.indexOf(document.activeElement);
    l[(i + (e.key === 'ArrowDown' ? 1 : l.length - 1)) % l.length].focus();
});

const NATIVE = 'input, textarea, select, a[href], [contenteditable="true"], img:not(.spk-avatar), .cmt-ui, .cr-composer';
let down = null;   // 우클릭 직전의 선택. 맥은 우클릭할 때 단어를 자동 선택하므로 그 전에 잡아 둔다
document.addEventListener('pointerdown', e => {
    touch = e.pointerType === 'touch';
    if (e.target.closest('.cmt-mini, .cmt-menu')) return;
    closeMenu(); hideMini();
}, true);
document.addEventListener('mousedown', e => {
    if (e.button === 2 || (e.button === 0 && e.ctrlKey)) down = { sel: capture(), at: Date.now() };
}, true);
document.addEventListener('contextmenu', e => {
    const d = down; down = null;
    if (!me || e.defaultPrevented || e.shiftKey || !main.contains(e.target) || e.target.closest(NATIVE)) return;   // Shift+우클릭은 브라우저 기본 메뉴
    let sel = d && Date.now() - d.at < 1500 ? d.sel : capture();
    if (sel && e.clientX && !touch && !sel.rects.some(r => e.clientX >= r.left - 3 && e.clientX <= r.right + 3 && e.clientY >= r.top - 3 && e.clientY <= r.bottom + 3)) sel = null;
    const cell = describe(e.target);
    if (!sel && !cell) return;
    e.preventDefault(); showMenu(e.clientX, e.clientY, cell, sel);
});
document.addEventListener('mouseup', e => { if (e.button === 0 && !e.ctrlKey && !e.target.closest('.cmt-ui')) setTimeout(showMini, 0); });
let selTimer = 0;
document.addEventListener('selectionchange', () => {
    if (getSelection().isCollapsed) { if (!mini.matches(':hover')) hideMini(); return; }
    if (touch) { clearTimeout(selTimer); selTimer = setTimeout(showMini, 350); }
});
addEventListener('scroll', () => { hideMini(); closeMenu(); }, { passive: true, capture: true });
// 아이폰·아이패드는 길게 눌러도 contextmenu 가 오지 않는다
let press = 0, from = null;
const stopPress = () => { clearTimeout(press); press = 0; };
document.addEventListener('touchstart', e => {
    stopPress();
    if (!me || e.touches.length !== 1 || !main.contains(e.target) || e.target.closest(NATIVE + ', button:not(.room-tab), .grip')) return;
    const p = e.touches[0], el = e.target; from = [p.clientX, p.clientY];
    press = setTimeout(() => { const cell = getSelection().isCollapsed && menu.hidden && describe(el); if (cell) showMenu(...from, cell, null); }, 600);
}, { passive: true });
document.addEventListener('touchmove', e => { const p = e.touches[0]; if (press && Math.hypot(p.clientX - from[0], p.clientY - from[1]) > 10) stopPress(); }, { passive: true });
['touchend', 'touchcancel'].forEach(t => document.addEventListener(t, stopPress, { passive: true }));

/* ============================================================
   구독 + 링크로 들어온 댓글 열기
   ============================================================ */
const AC = window.AgendaComments = { unread: () => me ? K.unreadCounts(ITEMS, me).total : 0 };
let LINK = new URLSearchParams(location.search).get('comment') || '';
function changed() {
    CR.paintBadges(); decorate();
    if (!loaded || !LINK) return;
    const id = LINK; LINK = '';
    const u = new URL(location.href); u.searchParams.delete('comment'); history.replaceState(history.state, '', u);   // 새로고침 때 다시 이동하지 않게
    const c = ITEMS.find(x => x.id === id);
    if (c) { if (K.isTagged(c, me) && !c.resolved) FILTER.tab = 'tagged'; goTo(id, 10000); } else Toast.warning('삭제된 댓글입니다.');
}
function watch() {
    if (CR.me === me) { if (!panel.hidden) renderList(); return; }
    if (sub) { sub.off(); sub = null; }
    me = CR.me; ITEMS = []; loaded = false; error = '';
    if (!me) { togglePanel(false); changed(); return; }
    sub = ref();
    sub.on('value', s => { ITEMS = K.toList(s.val()); loaded = true; error = ''; changed(); }, e => { error = e.message; changed(); });
}
document.addEventListener('change-requests-change', watch);
watch();
})();
