/**
 * lecture-filters.js — 강의 관리 헤더 필터 (엑셀식 검색 + 다중선택). 화면 필터일 뿐 DB 는 쓰지 않는다.
 * 규칙: 같은 묶음 안에서는 하나라도 맞으면 표시(OR), 다른 묶음·다른 열끼리는 모두 맞아야 표시(AND), 미선택 = 전체.
 * ctx = { placed: {강의id: [{room}]}, speaker(s) → 연자 마스터|null, grade(l) → 행사 등급, grades: [등급 순서] }
 */
(function (root) {
    const KINDS = ['학회강의', '스폰강의', '오픈렉처', '기타'];
    const KIND_LABEL = { '기타': '기타 (유형 없음)' };
    const ROLES = [['asls', 'ASLS 관계자 전체'], ['amb', '엠베서더'], ['exec', 'ASLS 임원'], ['advisor', 'ASLS 고문'], ['moderator', '좌장(사회 가능)'], ['invited', '초청연자'], ['none', '구분 없음']];
    const LAST = 1e6;   // '(없음)' 항목은 목록 맨 뒤

    // 부스 혜택 유형(정규·일반강의, 런천, 온부스 등)은 모두 참여사 몫이라 스폰강의로 묶는다
    const kindOfType = t => /학회강의/.test(t) ? '학회강의' : /오픈\s*렉/.test(t) ? '오픈렉처' : '스폰강의';
    const typesOf = l => (l.types || []).filter(Boolean);
    const norm = s => String(s == null ? '' : s).trim();
    function rolesOf(s) {
        const r = [];
        if (!s) return r;
        if (s.roleExec || s.roleAdvisor || s.roleAmb || s.roleModerator) r.push('asls');   // 전체 연자 리스트와 같은 기준
        if (s.roleAmb) r.push('amb');
        if (s.roleExec) r.push('exec');
        if (s.roleAdvisor) r.push('advisor');
        if (s.roleModerator) r.push('moderator');
        if (s.roleInvited) r.push('invited');
        return r;
    }
    const orNone = (arr, label) => arr.length ? arr : [{ key: '', label, rank: LAST }];
    const named = v => ({ key: norm(v).toLowerCase(), label: norm(v) });   // 대소문자만 다른 태그(Thread/thread)는 한 항목

    // 묶음(facet) → 강의 1건이 가진 값 [{ key, label, rank }]
    const VALUES = {
        kind: l => {
            const ts = typesOf(l), ks = ts.length ? ts.map(kindOfType) : ['기타'];
            return ks.map(k => ({ key: 'k:' + k, label: KIND_LABEL[k] || k, rank: KINDS.indexOf(k) }))
                .concat(ts.map(t => ({ key: 't:' + t, label: t, rank: 10 + KINDS.indexOf(kindOfType(t)) })));
        },
        tag: l => orNone((l.tags || []).filter(t => norm(t)).map(named), '(태그 없음)'),
        role: (l, ctx) => {
            const ks = new Set();
            (l.speakers || []).forEach(s => { const r = rolesOf(ctx.speaker(s)); (r.length ? r : ['none']).forEach(k => ks.add(k)); });
            return ROLES.map(([key, label], rank) => ({ key, label, rank })).filter(o => ks.has(o.key));
        },
        name: l => orNone((l.speakers || []).map(s => s.nameKo || s.nameEn).filter(norm).map(named), '(연자 없음)'),
        cat: l => orNone([...new Set([l.productCategory, ...(l.categories || [])].filter(Boolean))].map(c => ({ key: c, label: c, rank: (root.PRODUCT_CATEGORIES || []).indexOf(c) })), '(분류 없음)'),
        grade: (l, ctx) => {
            if (!l.partnerId && !l.partnerKo) return [{ key: '-', label: '(파트너사 없음)', rank: LAST + 1 }];
            const g = ctx.grade(l), i = (ctx.grades || []).indexOf(g);
            return g ? [{ key: 'g:' + g, label: g, rank: i < 0 ? 999 : i }] : [{ key: '', label: '(등급 미지정)', rank: LAST }];
        },
        time: l => [{ key: String(Number(l.duration) || 0), label: `${Number(l.duration) || 0}분`, rank: Number(l.duration) || 0 }],
        status: (l, ctx) => {
            const n = (ctx.placed[l.id] || []).length;
            return [n > 1 ? { key: 'dup', label: '배치/중복', rank: 1 } : n ? { key: 'on', label: '배치됨', rank: 0 } : { key: 'off', label: '미배치', rank: 2 }];
        },
        room: (l, ctx) => (ctx.placed[l.id] || []).map(s => ({ key: norm(s.room), label: norm(s.room) }))
    };
    const COLS = {
        type: { title: '분류 / 태그', sections: [['kind', '강의 종류', 'k:'], ['kind', '세부 유형', 't:'], ['tag', '태그']] },
        speaker: { title: '연자', sections: [['role', 'ASLS 구분'], ['name', '연자명']] },
        partner: { title: '파트너사·제품', sections: [['cat', '제품 분류'], ['grade', '참여행사 등급']] },
        time: { title: '시간', sections: [['time', '강의 시간']] },
        place: { title: '배치/중복', sections: [['status', '배치 상태'], ['room', '룸']] }
    };
    const facetsOf = col => [...new Set(COLS[col].sections.map(s => s[0]))];

    // 선택 상태: 묶음 → Map(key → label)
    const newState = () => Object.fromEntries(Object.keys(VALUES).map(f => [f, new Map()]));
    function apply(list, state, ctx, except) {
        const on = Object.keys(VALUES).filter(f => f !== except && state[f].size);
        return on.length ? list.filter(l => on.every(f => VALUES[f](l, ctx).some(v => state[f].has(v.key)))) : list;
    }
    // 열 하나의 선택지: 다른 조건을 적용한 뒤 남은 강의에 실제로 있는 값 + 건수 (선택해 둔 값은 0건이어도 남겨 해제할 수 있게)
    function options(col, list, state, ctx) {
        const cache = {};
        return COLS[col].sections.map(([facet, title, prefix]) => {
            if (!cache[facet]) {
                const m = cache[facet] = new Map();
                apply(list, state, ctx, facet).forEach(l => {
                    const seen = new Set();
                    VALUES[facet](l, ctx).forEach(v => {
                        if (seen.has(v.key)) return;
                        seen.add(v.key);
                        if (m.has(v.key)) m.get(v.key).count++; else m.set(v.key, { rank: 0, ...v, count: 1 });
                    });
                });
                state[facet].forEach((label, key) => { if (!m.has(key)) m.set(key, { key, label, rank: LAST + 2, count: 0 }); });
            }
            const items = [...cache[facet].values()].filter(o => !prefix || o.key.startsWith(prefix))
                .sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label, 'ko', { numeric: true }));
            return { facet, title, items };
        }).filter(s => s.items.length);
    }
    function selected(col, state) { return facetsOf(col).flatMap(f => [...state[f].values()]); }
    const summary = labels => labels.length > 1 ? `${labels[0]} 외 ${labels.length - 1}건` : labels[0] || '';

    const core = { COLS, newState, apply, options, selected, summary, rolesOf, kindOfType };
    if (typeof module !== 'undefined' && module.exports) { module.exports = core; return; }

    /* ---------- 화면 ---------- */
    const state = newState();
    let getList, getCtx, onChange, panel, openCol = '', anchor = null, secs = [];
    const esc = root.escapeHtml;
    const btns = () => document.querySelectorAll('[data-lf-col]');
    const q = () => panel.querySelector('.lf-search').value.trim().toLowerCase();
    const shown = s => s.items.filter(o => o.label.toLowerCase().includes(q()));

    function drawList() {
        const box = panel.querySelector('.lf-list'), top = box.scrollTop;
        const act = document.activeElement, key = act && box.contains(act) ? act.dataset.k || act.dataset.all : null;
        secs = options(openCol, getList(), state, getCtx());
        const html = secs.map((s, si) => {
            const items = shown(s);
            if (!items.length) return '';
            const all = items.every(o => state[s.facet].has(o.key));
            return `<div class="lf-sec" role="group" aria-label="${esc(s.title)}"><div class="lf-sec-head"><span>${esc(s.title)}</span><button type="button" data-all="${si}">${all ? '모두 해제' : '모두 선택'}</button></div>`
                + items.map(o => `<label><input type="checkbox" autocomplete="off" data-k="${si}:${s.items.indexOf(o)}" ${state[s.facet].has(o.key) ? 'checked' : ''}><span>${esc(o.label)}</span><em>${o.count}</em></label>`).join('') + '</div>';
        }).join('');
        box.innerHTML = html || '<div class="lf-empty">일치하는 항목이 없습니다.</div>';
        box.scrollTop = top;
        if (key != null) { const n = box.querySelector(`[data-k="${key}"], [data-all="${key}"]`); if (n) n.focus({ preventScroll: true }); }
        panel.querySelector('.lf-reset').disabled = !selected(openCol, state).length;
    }
    function place() {
        if (!openCol) return;
        const r = anchor.getBoundingClientRect(), vw = document.documentElement.clientWidth, vh = root.innerHeight, w = panel.offsetWidth;
        const below = vh - r.bottom - 16, above = r.top - 16, up = below < 280 && above > below;
        panel.style.maxHeight = Math.max(200, Math.min(460, up ? above : below)) + 'px';
        panel.style.left = Math.max(12, Math.min(r.left, vw - w - 12)) + 'px';
        panel.style.top = up ? 'auto' : r.bottom + 6 + 'px';
        panel.style.bottom = up ? vh - r.top + 6 + 'px' : 'auto';
    }
    function sync() {
        btns().forEach(b => {
            const labels = selected(b.dataset.lfCol, state), n = b.querySelector('.lf-n');
            b.classList.toggle('active', !!labels.length);
            b.title = labels.length ? '선택: ' + labels.slice(0, 8).join(', ') + (labels.length > 8 ? ` 외 ${labels.length - 8}건` : '') : '검색·다중선택 필터';
            if (n) { n.textContent = labels.length; n.hidden = !labels.length; }
            else b.querySelector('span').textContent = summary(labels) || b.dataset.lfText;
        });
        document.getElementById('lfResetAll').hidden = !Object.values(state).some(m => m.size);
    }
    function close(refocus) {
        if (!openCol) return;
        openCol = ''; panel.hidden = true; anchor.setAttribute('aria-expanded', 'false');
        if (refocus) anchor.focus();
    }
    function open(btn) {
        close();
        openCol = btn.dataset.lfCol; anchor = btn; btn.setAttribute('aria-expanded', 'true');
        panel.setAttribute('aria-label', COLS[openCol].title + ' 필터');
        panel.querySelector('.lf-search').value = '';
        panel.hidden = false;
        drawList(); panel.querySelector('.lf-list').scrollTop = 0; place();
        // 터치 기기는 키보드가 목록을 가리므로 검색칸에 자동으로 들어가지 않는다
        (root.matchMedia('(pointer: coarse)').matches ? panel : panel.querySelector('.lf-search')).focus({ preventScroll: true });
    }
    function changed() { onChange(); if (openCol) place(); }
    const set = (facet, o, on) => on ? state[facet].set(o.key, o.label) : state[facet].delete(o.key);

    root.LectureFilters = {
        ...core,
        init(o) {
            getList = o.list; getCtx = o.ctx; onChange = o.onChange;
            panel = document.createElement('div');
            panel.className = 'lf-panel'; panel.hidden = true; panel.tabIndex = -1; panel.setAttribute('role', 'dialog');
            panel.innerHTML = `<input type="text" class="lf-search" placeholder="항목 검색" aria-label="필터 항목 검색" autocomplete="off">
                <div class="lf-list"></div>
                <div class="lf-foot"><button type="button" class="btn btn-sm lf-reset">선택 해제</button><button type="button" class="btn btn-sm btn-primary lf-close">닫기</button></div>`;
            document.body.appendChild(panel);
            btns().forEach(b => {
                b.setAttribute('aria-haspopup', 'dialog'); b.setAttribute('aria-expanded', 'false');
                b.addEventListener('click', () => openCol && anchor === b ? close() : open(b));
            });
            panel.querySelector('.lf-search').addEventListener('input', () => { drawList(); panel.querySelector('.lf-list').scrollTop = 0; });
            panel.addEventListener('change', e => {
                if (!e.target.dataset.k) return;
                const [si, oi] = e.target.dataset.k.split(':'), s = secs[si];
                set(s.facet, s.items[oi], e.target.checked); changed();
            });
            panel.addEventListener('click', e => {
                if (e.target.dataset.all) {
                    const s = secs[e.target.dataset.all], items = shown(s), on = !items.every(o => state[s.facet].has(o.key));
                    items.forEach(o => set(s.facet, o, on)); changed();
                } else if (e.target.closest('.lf-reset')) { facetsOf(openCol).forEach(f => state[f].clear()); changed(); }
                else if (e.target.closest('.lf-close')) close(true);
            });
            document.getElementById('lfResetAll').addEventListener('click', () => { this.clear(); changed(); });
            document.addEventListener('pointerdown', e => { if (openCol && !panel.contains(e.target) && !anchor.contains(e.target)) close(); }, true);
            document.addEventListener('keydown', e => { if (e.key === 'Escape' && openCol) close(true); });
            panel.addEventListener('focusout', e => { if (openCol && e.relatedTarget && !panel.contains(e.relatedTarget) && !anchor.contains(e.relatedTarget)) close(); });
            root.addEventListener('resize', () => { if (openCol && !anchor.offsetParent) close(); else place(); });
            document.addEventListener('scroll', e => { if (openCol && !panel.contains(e.target)) place(); }, true);
            sync();
        },
        filter(list, ctx) { return apply(list, state, ctx); },
        clear() { Object.values(state).forEach(m => m.clear()); },
        refresh() { sync(); if (openCol) drawList(); }   // 목록을 다시 그릴 때마다 호출
    };
})(typeof window !== 'undefined' ? window : globalThis);
