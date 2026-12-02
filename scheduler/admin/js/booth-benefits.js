/**
 * booth-benefits.js — 부스 등급별 혜택 (행사별, 편집 가능한 표)
 * 데이터: /adminConferences/<confId>/boothBenefits = { columns:[], grades:[], cells:{grade:{col:value}} }
 * 신규 행사는 전역 템플릿(/adminBoothBenefits) 또는 기본값으로 시드
 */

let CONFS = [];
let CONF_ID = new URLSearchParams(location.search).get('id') || '';
let GLOBAL_TEMPLATE = null;   // 신규 행사 시드용 템플릿(/adminBoothBenefits)
let boothSub = null;
let EDIT_MODE = false;        // 표 편집 모드 (renderTable이 상단에서 먼저 호출되므로 여기서 선언)
let dragSrc = null;           // 드래그 중인 { type:'grade'|'col', idx }
// 기본값으로 시작 → 권한/데이터가 없어도 표가 비지 않음
let BOOTH = {
    columns: DEFAULT_BOOTH_COLUMNS.slice(),
    grades: DEFAULT_BOOTH_GRADES.slice(),
    cells: JSON.parse(JSON.stringify(DEFAULT_BOOTH_CELLS))
};

const boothRef = () => database.ref('/adminConferences/' + CONF_ID + '/boothBenefits');
const ctitle = () => (CONFS.find(c => c.id === CONF_ID) || {}).title || '';

document.getElementById('sidebarMount').innerHTML = renderSidebar('booth');
renderTable();   // 기본 표 먼저 표시

// 전역 템플릿 1회 로드 (신규 행사 시드용)
database.ref('/adminBoothBenefits').once('value').then(s => {
    const v = s.val();
    if (v && Array.isArray(v.columns) && Array.isArray(v.grades)) GLOBAL_TEMPLATE = v;
}).catch(() => { });

// 행사 목록 → 셀렉트 (제목·정렬값만 가볍게 조회. shallow 실패 시 전체 로드 폴백)
(function loadBoothConfs() {
    const DB = (window.AppConfig && AppConfig.firebase && AppConfig.firebase.databaseURL) || '';
    const sel = document.getElementById('boothConfSelect');
    const done = () => {
        if (!CONFS.length) {
            if (sel) sel.innerHTML = '<option value="">등록된 행사가 없습니다</option>';
            document.getElementById('boothArea').style.display = 'none';
            return;
        }
        if (!CONF_ID) { try { CONF_ID = localStorage.getItem('asls_lastConfId') || ''; } catch (e) { } }  // 마지막 보던 행사
        if (!CONF_ID || !CONFS.find(c => c.id === CONF_ID)) CONF_ID = CONFS[0].id;
        if (sel) sel.innerHTML = CONFS.map(c => `<option value="${c.id}" ${c.id === CONF_ID ? 'selected' : ''}>${escapeHtml(c.title || '(제목 없음)')}</option>`).join('');
        subscribeConf();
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
        .then(arr => { CONFS = arr.sort((a, b) => a.order - b.order || (a.title || '').localeCompare(b.title || '', 'ko')); done(); })
        .catch(() => { database.ref('/adminConferences').once('value').then(s => { CONFS = toOrderedArray(s.val() || {}); done(); }).catch(() => { }); });
})();

/* ---------- 다른 행사에서 등급·혜택표만 불러오기 (참여사는 그대로) ---------- */
window.copyBoothFrom = function () {
    if (!AdminAuth.requireEdit() || !requireConf()) return;
    const others = CONFS.filter(c => c.id !== CONF_ID);
    if (!others.length) { Toast.info('불러올 다른 행사가 없습니다.'); return; }
    const ov = document.createElement('div');
    ov.className = 'modal-overlay open';
    ov.innerHTML = `
        <div class="modal" style="max-width:420px">
            <h3>다른 행사 등급·혜택 불러오기</h3>
            <p style="margin:0 0 12px;color:var(--text-dim);font-size:0.88rem;line-height:1.55">
                고른 행사의 <b>등급 종류와 혜택표</b>만 <b>${escapeHtml(ctitle() || '이 행사')}</b>(으)로 불러옵니다.
                <b>참여사·등급 지정은 그대로</b> 두고, 이 행사의 기존 등급·혜택표만 대체됩니다.<br>
                (예: 해외 행사끼리 MEGA·GOLD·SILVER 세트 재사용)
            </p>
            <div class="modal-field">
                <label>불러올 행사</label>
                <select id="boothSrcSel">${others.map(c => `<option value="${c.id}">${escapeHtml(c.title || '(제목 없음)')}</option>`).join('')}</select>
            </div>
            <div class="modal-actions">
                <button class="btn" data-no>취소</button>
                <button class="btn btn-primary" data-yes>불러오기</button>
            </div>
        </div>`;
    document.body.appendChild(ov);
    const close = () => ov.remove();
    ov.querySelector('[data-no]').onclick = close;
    ov.onclick = e => { if (e.target === ov) close(); };
    ov.querySelector('[data-yes]').onclick = () => { const id = ov.querySelector('#boothSrcSel').value; close(); doCopyBooth(id); };
};

async function doCopyBooth(sourceId) {
    if (!sourceId || sourceId === CONF_ID) return;
    const srcTitle = (CONFS.find(c => c.id === sourceId) || {}).title || '선택 행사';
    const ok = await confirmDialog(`"${srcTitle}"의 등급·혜택표를 "${ctitle() || '이 행사'}"(으)로 불러올까요?\n이 행사의 기존 등급·혜택표는 대체됩니다. (참여사는 그대로)`, { danger: true, okText: '불러오기' });
    if (!ok) return;
    try {
        const v = (await database.ref('/adminConferences/' + sourceId + '/boothBenefits').once('value')).val();
        if (!v || !Array.isArray(v.columns) || !Array.isArray(v.grades)) { Toast.warning('그 행사에 등급·혜택표가 없습니다.'); return; }
        const copy = { columns: v.columns.slice(), grades: v.grades.slice(), cells: JSON.parse(JSON.stringify(v.cells || {})) };
        await boothRef().set(copy);
        BOOTH = copy; renderTable();
        logActivity('update', 'booth', `"${srcTitle}" 등급·혜택표 불러오기 (등급 ${copy.grades.length})`, { confId: CONF_ID, confTitle: ctitle() });
        Toast.success(`불러왔습니다: 등급 ${copy.grades.length}개 · 혜택 ${copy.columns.length}열`);
    } catch (e) { Toast.error('불러오기 실패: ' + (e.message || e)); }
}

window.onBoothConfChange = function () {
    CONF_ID = document.getElementById('boothConfSelect').value;
    try { if (CONF_ID) localStorage.setItem('asls_lastConfId', CONF_ID); } catch (e) { }
    const url = new URL(location); url.searchParams.set('id', CONF_ID); history.replaceState(null, '', url);
    subscribeConf();
};

function seedTemplate() {
    const src = GLOBAL_TEMPLATE || { columns: DEFAULT_BOOTH_COLUMNS, grades: DEFAULT_BOOTH_GRADES, cells: DEFAULT_BOOTH_CELLS };
    return { columns: src.columns.slice(), grades: src.grades.slice(), cells: JSON.parse(JSON.stringify(src.cells || {})) };
}

function subscribeConf() {
    if (boothSub) boothSub.off();
    document.getElementById('boothArea').style.display = '';
    boothSub = boothRef();
    boothSub.on('value', snap => {
        const v = snap.val();
        if (v && Array.isArray(v.columns) && Array.isArray(v.grades)) {
            BOOTH = { columns: v.columns, grades: v.grades, cells: v.cells || {} };
            // 기존 데이터 마이그레이션: 정규강의(일) → 정규강의(일,20분)/(일,15분)
            if (migrateColumns() && AdminAuth.canEdit()) { saveAll(); return; }
        } else {
            // 이 행사에 표가 없으면 템플릿으로 시드
            BOOTH = seedTemplate();
            if (AdminAuth.canEdit()) boothRef().set(BOOTH).catch(() => { });
        }
        renderTable();
    }, err => {
        console.warn('부스 혜택 읽기 실패:', err.code);
        renderTable();
    });
}

function requireConf() {
    if (!CONF_ID) { Toast.warning('먼저 행사를 선택하세요.'); return false; }
    return true;
}

function cellVal(g, c) { return (BOOTH.cells[g] && BOOTH.cells[g][c] != null) ? BOOTH.cells[g][c] : ''; }

// 정규강의(일) 열을 정규강의(일,20분)/(일,15분) 두 열로 분리 (셀 값은 양쪽에 복제 → 수동 수정)
function migrateColumns() {
    const OLD = '정규강의(일)';
    const NEW = ['정규강의(일,20분)', '정규강의(일,15분)'];
    const idx = BOOTH.columns.indexOf(OLD);
    if (idx === -1) return false;   // 이미 분리됨 / 없음
    if (NEW.some(n => BOOTH.columns.includes(n))) {
        // 새 열이 이미 있으면 옛 열만 제거
        BOOTH.columns.splice(idx, 1);
        Object.values(BOOTH.cells).forEach(r => { if (r) delete r[OLD]; });
        return true;
    }
    BOOTH.columns.splice(idx, 1, ...NEW);
    Object.values(BOOTH.cells).forEach(r => {
        if (r && r[OLD] != null) { NEW.forEach(n => { if (r[n] == null) r[n] = r[OLD]; }); delete r[OLD]; }
    });
    return true;
}

window.toggleBoothEdit = function () {
    if (!EDIT_MODE && !AdminAuth.requireEdit()) return;   // 보기 → 편집 전환 시 권한 확인
    EDIT_MODE = !EDIT_MODE;
    closeHeaderMenu();
    renderTable();
};
function updateEditBtn() {
    const b = document.getElementById('boothEditBtn');
    if (b) {
        b.textContent = EDIT_MODE ? '✅ 편집 끝내기' : '✏️ 표 편집';
        b.classList.toggle('btn-primary', !EDIT_MODE);
        b.classList.toggle('btn-dark', EDIT_MODE);
    }
    document.querySelectorAll('.booth-edit-only').forEach(el => { el.style.display = EDIT_MODE ? '' : 'none'; });
    const tbl = document.getElementById('boothTable');
    if (tbl) tbl.classList.toggle('booth-editing', EDIT_MODE);
    const hint = document.getElementById('boothEditHint');
    if (hint) hint.style.display = EDIT_MODE ? '' : 'none';
}

function renderTable() {
    const t = document.getElementById('boothTable');
    const handle = (type, idx) => `<span class="drag-handle" draggable="true" title="끌어서 이동 · 눌러서 메뉴(이름 수정·삭제)" data-type="${type}" data-idx="${idx}">⠿</span>`;

    const head = `<thead><tr>
        <th class="booth-th booth-corner">부스등급</th>
        ${BOOTH.columns.map((c, ci) => `<th class="booth-th" data-ci="${ci}">
            ${EDIT_MODE ? handle('col', ci) : ''}
            <span class="booth-colname" data-col="${ci}">${escapeHtml(c)}</span>
        </th>`).join('')}
    </tr></thead>`;

    const body = `<tbody>${BOOTH.grades.map((g, gi) => `<tr data-gi="${gi}">
        <td class="booth-grade-td">
            ${EDIT_MODE ? handle('grade', gi) : ''}
            <b class="booth-gradename" data-grade="${gi}">${escapeHtml(g)}</b>
        </td>
        ${BOOTH.columns.map(c => {
        const v = cellVal(g, c);
        return EDIT_MODE
            ? `<td class="booth-cell-td"><input class="booth-cell" type="text" value="${escapeHtml(v)}" data-grade="${escapeHtml(g)}" data-col="${escapeHtml(c)}" placeholder="-"></td>`
            : `<td class="booth-cell-td"><span class="booth-cell-view">${v ? escapeHtml(v) : '<span class="dim">-</span>'}</span></td>`;
    }).join('')}
    </tr>`).join('')}</tbody>`;

    t.innerHTML = head + body;
    updateEditBtn();
    if (EDIT_MODE) bindEditing();
}

function clearDragOver() { document.querySelectorAll('#boothTable .drag-over').forEach(el => el.classList.remove('drag-over')); }

// 배열 순서 이동 (드래그 드롭 / 메뉴 공용)
function reorder(type, from, to) {
    if (from == null || from === to) return;
    if (!AdminAuth.requireEdit() || !requireConf()) return;
    const a = type === 'grade' ? BOOTH.grades : BOOTH.columns;
    if (from < 0 || from >= a.length || to < 0 || to >= a.length) return;
    const moved = a[from];
    a.splice(from, 1); a.splice(to, 0, moved);
    saveAll();
    logActivity('update', 'booth', `부스 ${type === 'grade' ? '등급' : '혜택 열'} "${moved}" 순서 이동`, { confId: CONF_ID, confTitle: ctitle() });
}

function bindEditing() {
    // 셀 값 (편집 모드에서만 입력 가능)
    document.querySelectorAll('#boothTable .booth-cell').forEach(inp => {
        inp.addEventListener('change', () => {
            if (!AdminAuth.requireEdit() || !requireConf()) { renderTable(); return; }
            const g = inp.dataset.grade, c = inp.dataset.col;
            boothRef().child('cells').child(g).child(c).set(inp.value.trim())
                .then(() => logActivity('update', 'booth', `부스 혜택 [${g} · ${c}] → "${inp.value.trim()}"`, { confId: CONF_ID, confTitle: ctitle() }))
                .catch(e => Toast.error('저장 실패: ' + e.message));
        });
    });
    // ⠿ 손잡이: 드래그로 이동 / 클릭·우클릭으로 메뉴
    document.querySelectorAll('#boothTable .drag-handle').forEach(h => {
        const type = h.dataset.type, idx = Number(h.dataset.idx);
        h.addEventListener('dragstart', e => { dragSrc = { type, idx }; e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', String(idx)); } catch (_) { } });
        h.addEventListener('dragend', () => { dragSrc = null; clearDragOver(); });
        h.addEventListener('click', e => { e.stopPropagation(); showHeaderMenu(e, type, idx); });
        h.addEventListener('contextmenu', e => { e.stopPropagation(); showHeaderMenu(e, type, idx); });
    });
    // 머리글 우클릭으로도 메뉴
    document.querySelectorAll('#boothTable .booth-gradename').forEach(el => el.addEventListener('contextmenu', e => showHeaderMenu(e, 'grade', Number(el.dataset.grade))));
    document.querySelectorAll('#boothTable .booth-colname').forEach(el => el.addEventListener('contextmenu', e => showHeaderMenu(e, 'col', Number(el.dataset.col))));
    // 행(등급) 드롭 대상
    document.querySelectorAll('#boothTable tbody tr').forEach(tr => {
        const gi = Number(tr.dataset.gi);
        tr.addEventListener('dragover', e => { if (dragSrc && dragSrc.type === 'grade') { e.preventDefault(); tr.classList.add('drag-over'); } });
        tr.addEventListener('dragleave', () => tr.classList.remove('drag-over'));
        tr.addEventListener('drop', e => { if (dragSrc && dragSrc.type === 'grade') { e.preventDefault(); reorder('grade', dragSrc.idx, gi); } tr.classList.remove('drag-over'); dragSrc = null; });
    });
    // 열(혜택) 드롭 대상
    document.querySelectorAll('#boothTable thead th.booth-th[data-ci]').forEach(th => {
        const ci = Number(th.dataset.ci);
        th.addEventListener('dragover', e => { if (dragSrc && dragSrc.type === 'col') { e.preventDefault(); th.classList.add('drag-over'); } });
        th.addEventListener('dragleave', () => th.classList.remove('drag-over'));
        th.addEventListener('drop', e => { if (dragSrc && dragSrc.type === 'col') { e.preventDefault(); reorder('col', dragSrc.idx, ci); } th.classList.remove('drag-over'); dragSrc = null; });
    });
}

/* ---------- 머리글 메뉴(이름 수정·이동·삭제) ---------- */
let ctxMenuEl = null, ctxDocHandler = null;
function closeHeaderMenu() {
    if (ctxMenuEl) { ctxMenuEl.remove(); ctxMenuEl = null; }
    if (ctxDocHandler) { document.removeEventListener('mousedown', ctxDocHandler); ctxDocHandler = null; }
}
function showHeaderMenu(e, type, index) {
    e.preventDefault();
    closeHeaderMenu();
    const isGrade = type === 'grade';
    const m = document.createElement('div');
    m.className = 'booth-ctxmenu';
    m.innerHTML = `<button data-a="rename">✏️ 이름 수정</button>`
        + (isGrade ? `<button data-a="up">⬆ 위로</button><button data-a="down">⬇ 아래로</button>`
            : `<button data-a="left">⬅ 왼쪽으로</button><button data-a="right">➡ 오른쪽으로</button>`)
        + `<div class="booth-ctx-sep"></div><button data-a="del" class="danger">🗑 삭제</button>`;
    document.body.appendChild(m);
    ctxMenuEl = m;
    const x = Math.max(8, Math.min((e.clientX || 0), window.innerWidth - 168));
    const y = Math.max(8, Math.min((e.clientY || 0), window.innerHeight - m.offsetHeight - 8));
    m.style.left = x + 'px'; m.style.top = y + 'px';
    m.addEventListener('click', ev => {
        const a = ev.target.getAttribute && ev.target.getAttribute('data-a'); if (!a) return;
        closeHeaderMenu();
        if (a === 'rename') startRename(type, index);
        else if (a === 'del') (isGrade ? delGrade : delColumn)(index);
        else if (a === 'up') moveGrade(index, -1);
        else if (a === 'down') moveGrade(index, 1);
        else if (a === 'left') moveColumn(index, -1);
        else if (a === 'right') moveColumn(index, 1);
    });
    ctxDocHandler = ev => { if (ctxMenuEl && ctxMenuEl.contains(ev.target)) return; closeHeaderMenu(); };
    setTimeout(() => document.addEventListener('mousedown', ctxDocHandler), 0);
}

// 이름 수정 — 머리글을 임시로 편집 가능하게 하고 blur/Enter 시 저장
function startRename(type, index) {
    const sel = type === 'grade' ? `.booth-gradename[data-grade="${index}"]` : `.booth-colname[data-col="${index}"]`;
    const el = document.querySelector('#boothTable ' + sel);
    if (!el) return;
    const orig = (type === 'grade' ? BOOTH.grades : BOOTH.columns)[index] || '';
    el.setAttribute('contenteditable', 'true');
    el.classList.add('renaming');
    el.focus();
    try { const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); } catch (_) { }
    let done = false;
    const finish = save => {
        if (done) return; done = true;
        el.removeEventListener('blur', onBlur); el.removeEventListener('keydown', onKey);
        el.setAttribute('contenteditable', 'false'); el.classList.remove('renaming');
        const name = el.textContent.trim();
        if (save && name && name !== orig) (type === 'grade' ? renameGrade : renameColumn)(index, name);
        else el.textContent = orig;
    };
    const onBlur = () => finish(true);
    const onKey = ev => { if (ev.key === 'Enter') { ev.preventDefault(); el.blur(); } else if (ev.key === 'Escape') { el.textContent = orig; finish(false); el.blur(); } };
    el.addEventListener('blur', onBlur); el.addEventListener('keydown', onKey);
}

function saveAll() { if (CONF_ID) boothRef().set(BOOTH).catch(e => Toast.error('저장 실패: ' + e.message)); }

window.addColumn = function () {
    if (!AdminAuth.requireEdit() || !requireConf()) return;
    let n = '새 혜택', i = 2;
    while (BOOTH.columns.includes(n)) { n = '새 혜택 ' + i++; }
    BOOTH.columns.push(n);
    saveAll();
    logActivity('create', 'booth', `부스 혜택 열 "${n}" 추가`, { confId: CONF_ID, confTitle: ctitle() });
};
window.delColumn = async function (ci) {
    if (!AdminAuth.requireEdit() || !requireConf()) return;
    const c = BOOTH.columns[ci];
    const ok = await confirmDialog(`"${c}" 열을 삭제할까요?`, { danger: true, okText: '삭제' });
    if (!ok) return;
    BOOTH.columns.splice(ci, 1);
    Object.values(BOOTH.cells).forEach(row => { if (row) delete row[c]; });
    saveAll();
    logActivity('delete', 'booth', `부스 혜택 열 "${c}" 삭제`, { confId: CONF_ID, confTitle: ctitle() });
};
window.renameColumn = function (ci, name) {
    if (!requireConf()) { renderTable(); return; }
    const old = BOOTH.columns[ci];
    if (BOOTH.columns.includes(name)) { Toast.warning('이미 있는 혜택명입니다.'); renderTable(); return; }
    BOOTH.columns[ci] = name;
    Object.values(BOOTH.cells).forEach(row => {
        if (row && row[old] != null) { row[name] = row[old]; delete row[old]; }
    });
    saveAll();
    logActivity('update', 'booth', `부스 혜택 열 이름 "${old}" → "${name}"`, { confId: CONF_ID, confTitle: ctitle() });
};

// 열(혜택) 좌우 이동 — 셀은 열 이름으로 저장되므로 배열 순서만 바꾸면 됨
window.moveColumn = function (ci, dir) {
    if (!AdminAuth.requireEdit() || !requireConf()) return;
    const j = ci + dir;
    if (j < 0 || j >= BOOTH.columns.length) return;
    const a = BOOTH.columns;
    const moved = a[ci];
    a.splice(ci, 1); a.splice(j, 0, moved);
    saveAll();
    logActivity('update', 'booth', `부스 혜택 열 "${moved}" 위치 이동`, { confId: CONF_ID, confTitle: ctitle() });
};

// 등급(행) 위아래 이동
window.moveGrade = function (gi, dir) {
    if (!AdminAuth.requireEdit() || !requireConf()) return;
    const j = gi + dir;
    if (j < 0 || j >= BOOTH.grades.length) return;
    const a = BOOTH.grades;
    const moved = a[gi];
    a.splice(gi, 1); a.splice(j, 0, moved);
    saveAll();
    logActivity('update', 'booth', `부스 등급 "${moved}" 위치 ${dir < 0 ? '위로' : '아래로'} 이동`, { confId: CONF_ID, confTitle: ctitle() });
};

window.addGrade = function () {
    if (!AdminAuth.requireEdit() || !requireConf()) return;
    let n = '새 등급', i = 2;
    while (BOOTH.grades.includes(n)) { n = '새 등급 ' + i++; }
    BOOTH.grades.push(n);
    saveAll();
    logActivity('create', 'booth', `부스 등급 "${n}" 추가`, { confId: CONF_ID, confTitle: ctitle() });
};
window.delGrade = async function (gi) {
    if (!AdminAuth.requireEdit() || !requireConf()) return;
    const g = BOOTH.grades[gi];
    const ok = await confirmDialog(`"${g}" 등급을 삭제할까요?`, { danger: true, okText: '삭제' });
    if (!ok) return;
    BOOTH.grades.splice(gi, 1);
    if (BOOTH.cells[g]) delete BOOTH.cells[g];
    saveAll();
    logActivity('delete', 'booth', `부스 등급 "${g}" 삭제`, { confId: CONF_ID, confTitle: ctitle() });
};
window.renameGrade = function (gi, name) {
    if (!requireConf()) { renderTable(); return; }
    const old = BOOTH.grades[gi];
    if (BOOTH.grades.includes(name)) { Toast.warning('이미 있는 등급명입니다.'); renderTable(); return; }
    BOOTH.grades[gi] = name;
    if (BOOTH.cells[old]) { BOOTH.cells[name] = BOOTH.cells[old]; delete BOOTH.cells[old]; }
    saveAll();
    logActivity('update', 'booth', `부스 등급 이름 "${old}" → "${name}"`, { confId: CONF_ID, confTitle: ctitle() });
};
