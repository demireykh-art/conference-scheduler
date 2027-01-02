/**
 * help-bot-widget.js — '? 사용법' 도움말 봇 (설명: docs/HELP_BOT.md)
 * - 서버 함수 helpChat 이 로그인·권한·횟수를 확인하고 내장 매뉴얼만 근거로 답한다. DB 는 읽지도 쓰지도 않는다.
 * - 질문과 답은 textContent 로만 넣는다(HTML·마크다운 해석 없음).
 * - 데이터 변경을 돕는 기존 AI 도우미(ai-assistant-widget.js)와는 별개다.
 */
(function () {
    if (window.__helpBot || window.top !== window.self) return;
    window.__helpBot = true;
    const API = `https://asia-northeast3-${AppConfig.firebase.projectId}.cloudfunctions.net/helpChat`;
    const MAX = 500, HISTORY = 4;
    const CHIPS = ['강의 등록은 어떻게 해요?', '시간표에 강의를 배치하려면?', '초청연자만 골라 보려면?', '참여사 목록을 엑셀로 받으려면?', '화면에 댓글은 어떻게 달아요?'];
    let history = [], busy = false, seq = 0;

    function el(tag, cls, text, attrs) {
        const n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text != null) n.textContent = text;
        Object.entries(attrs || {}).forEach(([k, v]) => n.setAttribute(k, v));
        return n;
    }
    const fab = el('button', 'hb-fab', '? 사용법', { type: 'button', title: '사용법 도움말', 'aria-label': '사용법 도움말 열기', 'aria-expanded': 'false' });
    fab.hidden = true;
    const panel = el('section', 'hb-panel', null, { role: 'dialog', 'aria-label': '사용법 도움말' });
    panel.hidden = true;
    const head = el('div', 'hb-head');
    const reset = el('button', 'hb-reset', '대화 초기화', { type: 'button' });
    const close = el('button', 'hb-close', '✕', { type: 'button', 'aria-label': '닫기' });
    head.append(el('span', 'hb-title', '사용법 도움말'), reset, close);
    const log = el('div', 'hb-log', null, { 'aria-live': 'polite' });
    const form = el('form', 'hb-form');
    const input = el('input', '', null, { type: 'text', maxlength: MAX, placeholder: '사용법을 물어보세요', 'aria-label': '사용법 질문', autocomplete: 'off' });
    const send = el('button', 'btn btn-primary', '보내기', { type: 'submit' });
    form.append(input, send);
    panel.append(head, log, form);
    document.body.append(fab, panel);

    function toggle(open) {
        panel.hidden = !open;
        document.body.classList.toggle('hb-open', open);
        fab.setAttribute('aria-expanded', String(open));
        (open ? input : fab).focus();
    }
    function start() {
        seq++; history = []; busy = false; send.disabled = false;
        log.replaceChildren(el('div', 'hb-intro', '스케줄러 사용법을 매뉴얼에서 찾아 알려드려요. 데이터를 바꾸지 않아요. 이름·연락처 같은 개인정보는 적지 마세요.'));
        const chips = el('div', 'hb-chips');
        CHIPS.forEach(q => { const b = el('button', 'hb-chip', q, { type: 'button' }); b.onclick = () => ask(q); chips.append(b); });
        log.append(chips);
    }
    function add(cls, text) { const n = el('div', cls, text); log.append(n); n.scrollIntoView({ block: 'nearest' }); return n; }

    async function call(question) {
        const token = await AdminAuth.user.getIdToken();
        let r, b;
        try {
            r = await fetch(API, { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ data: { question, history } }) });
            b = await r.json();
        } catch (e) { throw new Error('도움말 서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.'); }
        if (!b || b.error || !b.result) throw new Error((b && b.error && b.error.message) || '답변을 받지 못했어요.');
        return b.result;
    }
    async function ask(text) {
        const q = text.trim().slice(0, MAX);
        if (!q || busy || !AdminAuth.user) return;
        const my = seq;
        busy = true; send.disabled = true;
        add('hb-me', q);
        // 300ms 안에 답이 오면 표시하지 않고, 한 번 뜨면 500ms 는 유지한다
        let wait = null, shownAt = 0, res, err;
        const timer = setTimeout(() => { if (my === seq) { wait = add('hb-wait', '답을 찾는 중…'); shownAt = Date.now(); } }, 300);
        try { res = await call(q); } catch (e) { err = e; }
        clearTimeout(timer);
        if (wait) { const left = 500 - (Date.now() - shownAt); if (left > 0) await new Promise(r => setTimeout(r, left)); wait.remove(); }
        if (my !== seq) return;   // 기다리는 동안 대화를 초기화했으면 버린다
        busy = false; send.disabled = false;
        if (err) { add('hb-bot hb-err', err.message); return; }
        const box = add('hb-bot', res.text);
        (res.links || []).filter(l => /^[a-z-]+\.html$/.test(l.page)).forEach(l => box.append(el('a', 'hb-link', l.title + ' 화면 열기', { href: l.page })));
        if (res.remaining <= 5) box.append(el('div', 'hb-left', `이번 시간에 ${res.remaining}번 더 물어볼 수 있어요.`));
        box.scrollIntoView({ block: 'nearest' });
        history = history.concat({ role: 'user', text: q }, { role: 'model', text: String(res.text) }).slice(-HISTORY);
    }

    fab.onclick = () => toggle(true);
    close.onclick = () => toggle(false);
    reset.onclick = () => { start(); input.focus(); };
    form.addEventListener('submit', ev => { ev.preventDefault(); if (busy || !input.value.trim()) return; const t = input.value; input.value = ''; ask(t); });
    document.addEventListener('keydown', ev => { if (ev.key === 'Escape' && !panel.hidden && !document.querySelector('.modal-overlay.open')) toggle(false); });
    let uid = null;
    const syncRole = () => {
        const ok = !!AdminAuth.user && (AdminAuth.role === 'admin' || AdminAuth.role === 'editor');
        const now = ok ? AdminAuth.user.uid : null;
        if (now !== uid) { uid = now; start(); }   // 계정이 바뀌면 이전 대화를 지운다
        fab.hidden = !ok;
        if (!ok && !panel.hidden) { panel.hidden = true; document.body.classList.remove('hb-open'); }
    };
    start();
    AdminAuth.onReady(syncRole);
    document.addEventListener('admin-auth-change', syncRole);
})();
