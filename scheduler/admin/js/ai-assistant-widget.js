/**
 * ai-assistant-widget.js — 관리자 공통 'AI 도우미' (설계: AI_ASSISTANT_DESIGN.md)
 * - 이 파일은 DB 에 직접 쓰지 않는다. 변경은 [적용] 클릭 → 서버 함수 adminAssistantApply 로만 일어난다.
 * - 사용법 질문은 내장 FAQ(data/help-faq.json)로 바로 답하므로 서버가 없어도 동작한다.
 */
(function () {
    if (window.__aiAssistant || window.top !== window.self) return;   // 1회만, iframe(강의 등록 폼) 안에서는 띄우지 않음
    window.__aiAssistant = true;
    const e = window.escapeHtml;
    const API = `https://asia-northeast3-${AppConfig.firebase.projectId}.cloudfunctions.net/`;
    const EXAMPLES = ['도쿄도 자카르타처럼 등급 복사', '부스 등급 어디서 바꿔?', '참여사 등급은 어떻게 바꿔?'];
    let faq = null, busy = false;

    const fab = document.createElement('button');
    fab.type = 'button'; fab.className = 'aia-fab'; fab.textContent = '?'; fab.hidden = true;
    fab.title = 'AI 도우미'; fab.setAttribute('aria-label', 'AI 도우미 열기'); fab.setAttribute('aria-expanded', 'false');
    const panel = document.createElement('section');
    panel.className = 'aia-panel'; panel.hidden = true;
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'AI 도우미');
    panel.innerHTML = `
        <div class="aia-head"><span>AI 도우미</span><button type="button" class="aia-close" aria-label="닫기">✕</button></div>
        <div class="aia-log" aria-live="polite">
            <div>바꿀 내용을 적으면 먼저 미리보기를 보여드려요. [적용]을 눌러야 실제로 바뀝니다.
                <div class="aia-chips">${EXAMPLES.map(x => `<button type="button" class="aia-chip" data-ex>${e(x)}</button>`).join('')}</div>
            </div>
        </div>
        <form class="aia-form"><input type="text" maxlength="300" placeholder="예: 원텍 도쿄 참가, 등급 GOLD로" aria-label="요청 내용" autocomplete="off">
            <button type="submit" class="btn btn-primary">보내기</button></form>`;
    document.body.append(fab, panel);
    const log = panel.querySelector('.aia-log'), form = panel.querySelector('form'), input = form.querySelector('input');

    function toggle(open) {
        panel.hidden = !open; document.body.classList.toggle('aia-open', open);
        fab.setAttribute('aria-expanded', String(open));
        (open ? input : fab).focus();
    }
    fab.onclick = () => toggle(true);
    panel.querySelector('.aia-close').onclick = () => toggle(false);
    document.addEventListener('keydown', ev => { if (ev.key === 'Escape' && !panel.hidden && !document.querySelector('.modal-overlay.open')) toggle(false); });
    const syncRole = () => {
        const ok = !!AdminAuth.user && (AdminAuth.role === 'admin' || AdminAuth.role === 'editor');
        fab.hidden = !ok;
        if (!ok && !panel.hidden) { panel.hidden = true; document.body.classList.remove('aia-open'); }
    };
    AdminAuth.onReady(syncRole);
    document.addEventListener('admin-auth-change', syncRole);

    function add(html, cls) {
        const el = document.createElement('div');
        if (cls) el.className = cls;
        el.innerHTML = html; log.append(el); el.scrollIntoView({ block: 'nearest' });
        return el;
    }
    async function call(name, data) {
        const token = await AdminAuth.user.getIdToken();
        let r, b = null;
        try {
            r = await fetch(API + name, { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ data }) });
            b = await r.json();
        } catch (err) { throw new Error('AI 도우미 서버에 연결하지 못했어요. 변경 요청은 서버 연결 후 쓸 수 있고, "어디서 바꿔?" 같은 사용법 질문은 지금도 답할 수 있어요.'); }
        if (b && b.error) throw new Error(b.error.message || '요청을 처리하지 못했어요.');
        return b.result;
    }
    // 화면이 보고 있는 행사: 주소의 id → 마지막에 연 행사
    function contextConfId() {
        const id = new URLSearchParams(location.search).get('id');
        if (id) return id;
        try { return localStorage.getItem('asls_lastConfId') || ''; } catch (x) { return ''; }
    }
    async function loadFaq() {
        if (!faq) { const r = await fetch('data/help-faq.json'); if (!r.ok) throw new Error('사용법 안내를 불러오지 못했어요.'); faq = await r.json(); }
        return faq;
    }
    const pageLink = p => (/^[a-z-]+\.html(\?id=[A-Za-z0-9_-]+)?$/.test(p) ? p : 'index.html');

    function showGuide(items, message) {
        if (!items.length) { add(e(message || '해당하는 안내를 찾지 못했어요. 화면 이름이나 하려는 일을 조금 더 적어 주세요.'), 'aia-card'); return; }
        items.forEach(f => add(`<h4>${e(f.title)}</h4><ol>${f.steps.map(s => `<li>${e(s)}</li>`).join('')}</ol>
            <div class="aia-acts"><a class="btn btn-sm btn-primary" href="${pageLink(f.page)}">화면 바로 이동</a></div>`, 'aia-card'));
    }
    function showClarify(r, text, pick) {
        const el = add(`${e(r.message)}<div class="aia-chips">${r.choices.map((c, i) => `<button type="button" class="aia-chip" data-i="${i}">${e(c.label)}</button>`).join('')}</div>`, 'aia-card');
        el.querySelectorAll('[data-i]').forEach(b => b.onclick = () => {
            if (busy) return;
            const c = r.choices[b.dataset.i];
            el.querySelectorAll('button').forEach(x => { x.disabled = true; });
            ask(text, { ...pick, [r.slot]: c.id }, c.label);
        });
    }
    function showPreview(r, text) {
        const c = r.card;
        const el = add(`<h4>${e(c.title)}</h4><div class="aia-target">${e(c.target)}</div>
            ${c.rows.map(x => `<div class="aia-row"><b>${e(x.label)}</b><span class="aia-old">${e(x.before)}</span> → <span class="aia-new">${e(x.after)}</span></div>`).join('')}
            <ul>${c.impact.map(x => `<li>${e(x)}</li>`).join('')}</ul>
            ${c.warnings.map(x => `<div class="aia-warn">${e(x)}</div>`).join('')}
            <div class="aia-acts"><button type="button" class="btn btn-sm" data-no>취소</button><button type="button" class="btn btn-sm btn-primary" data-yes>적용</button></div>`, 'aia-card');
        const acts = el.querySelector('.aia-acts');
        el.querySelector('[data-no]').onclick = () => { if (!busy) acts.textContent = '취소했습니다. 바뀐 것은 없습니다.'; };
        el.querySelector('[data-yes]').onclick = () => run(acts, '적용하는 중…', async () => {
            const done = await call('adminAssistantApply', { action: r.action, args: r.args, hash: r.hash, text });
            acts.innerHTML = `<span>적용 완료 · 되돌리기 가능</span><a class="btn btn-sm" href="${pageLink(c.page)}">화면 확인</a><button type="button" class="btn btn-sm" data-undo>되돌리기</button>`;
            const undo = acts.querySelector('[data-undo]');
            undo.onclick = () => run(acts, '되돌리는 중…', async () => { await call('adminAssistantApply', { undoOpId: done.opId }); acts.textContent = '되돌렸습니다. 적용 전 상태입니다.'; });
        });
    }
    // 버튼 영역 실행 공통: 중복 클릭 방지, 실패하면 이유를 보여준다
    async function run(acts, label, fn) {
        if (busy) return;
        busy = true; acts.textContent = label;
        try { await fn(); } catch (err) { acts.innerHTML = `<span class="aia-err">${e(err.message)}</span>`; }
        busy = false;
    }
    async function ask(text, pick, shown) {
        if (busy) return;
        busy = true;
        add(e(shown || text), 'aia-me');
        const wait = add('확인하는 중…');
        try {
            if (AiFaq.isHowto(text)) showGuide(AiFaq.search(await loadFaq(), text));
            else {
                const r = await call('adminAssistantPlan', { text, pick: pick || {}, contextConfId: contextConfId() });
                if (r.kind === 'preview') showPreview(r, text);
                else if (r.kind === 'guide') showGuide(r.items, r.message);
                else if (r.kind === 'clarify') showClarify(r, text, pick || {});
                else add(e(r.message), 'aia-card');
            }
        } catch (err) { add(e(err.message), 'aia-card aia-err'); }
        wait.remove(); busy = false;
    }
    log.addEventListener('click', ev => { const b = ev.target.closest('[data-ex]'); if (b) ask(b.textContent); });
    form.addEventListener('submit', ev => { ev.preventDefault(); const t = input.value.trim(); if (!t || busy) return; input.value = ''; ask(t); });
})();
