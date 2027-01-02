/**
 * admin-common.js — 공통 유틸 (Toast / UUID / 시간계산 / 사이드바 / 이스케이프)
 * ASLS 리스트형 컨퍼런스 관리 모듈
 */

/* ------------------------------------------------------------
   Toast 알림
   ------------------------------------------------------------ */
window.Toast = {
    _c: null,
    _box() {
        if (!this._c) {
            this._c = document.createElement('div');
            this._c.id = 'toast-container';
            document.body.appendChild(this._c);
        }
        return this._c;
    },
    show(msg, type = 'info', dur = 3000) {
        const el = document.createElement('div');
        el.className = 'toast ' + type;
        const ico = { success: '✅', error: '❌', warning: '⚠️', info: 'ℹ️' }[type] || 'ℹ️';
        el.innerHTML = `<span>${ico}</span><span>${escapeHtml(msg)}</span>`;
        this._box().appendChild(el);
        if (dur > 0) setTimeout(() => el.remove(), dur);
    },
    success(m, d) { this.show(m, 'success', d); },
    error(m, d) { this.show(m, 'error', d || 5000); },
    warning(m, d) { this.show(m, 'warning', d || 4000); },
    info(m, d) { this.show(m, 'info', d); }
};

/* ------------------------------------------------------------
   기본 유틸
   ------------------------------------------------------------ */
window.escapeHtml = function (str) {
    if (str == null) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
};

// 이미지 파일 → 가로 maxW로 축소한 JPEG data URL (연자 사진 등)
window.compressImage = function (file, maxW = 800, quality = 0.82) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
            const img = new Image();
            img.onload = () => {
                let w = img.naturalWidth, h = img.naturalHeight;
                if (w > maxW) { h = Math.round(h * maxW / w); w = maxW; }
                const c = document.createElement('canvas');
                c.width = w; c.height = h;
                const ctx = c.getContext('2d');
                ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h);
                ctx.drawImage(img, 0, 0, w, h);
                resolve(c.toDataURL('image/jpeg', quality));
            };
            img.onerror = () => reject(new Error('이미지를 읽을 수 없습니다.'));
            img.src = reader.result;
        };
        reader.onerror = () => reject(new Error('파일을 읽을 수 없습니다.'));
        reader.readAsDataURL(file);
    });
};

/* ------------------------------------------------------------
   사진 위치 조정(크롭) — 원형 미리보기에서 드래그 이동 + 확대로 얼굴 가운데 맞춤
   외부 라이브러리 없이 canvas만 사용. 적용 시 정사각(out×out) JPEG data URL 반환.
   취소 시 null resolve. (모달 DOM은 자체 주입/정리)
   ------------------------------------------------------------ */
window.openImageCropper = function (file, opts) {
    opts = opts || {};
    const VIEW = 288, OUT = opts.out || 400, QUALITY = opts.quality || 0.85;
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
            const img = new Image();
            img.onload = () => build(img);
            img.onerror = () => reject(new Error('이미지를 읽을 수 없습니다.'));
            img.src = reader.result;
        };
        reader.onerror = () => reject(new Error('파일을 읽을 수 없습니다.'));
        reader.readAsDataURL(file);

        function build(img) {
            const iw = img.naturalWidth, ih = img.naturalHeight;
            const minScale = Math.max(VIEW / iw, VIEW / ih);
            let scale = minScale, ox = (VIEW - iw * scale) / 2, oy = (VIEW - ih * scale) / 2;
            const r = VIEW / 2 - 2;

            const ov = document.createElement('div');
            ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;z-index:9999;padding:16px';
            const box = document.createElement('div');
            box.style.cssText = 'background:#fff;border-radius:14px;padding:18px;max-width:340px;width:100%;box-shadow:0 12px 44px rgba(0,0,0,.32)';
            box.innerHTML = '<div style="font-weight:700;font-size:0.98rem;margin-bottom:4px">사진 위치 조정</div>'
                + '<div style="font-size:0.78rem;color:#6b7280;margin-bottom:12px">드래그로 이동, 슬라이더로 확대해 얼굴을 원 안에 맞추세요.</div>';
            const canvas = document.createElement('canvas');
            canvas.width = VIEW; canvas.height = VIEW;
            canvas.style.cssText = 'width:100%;max-width:288px;display:block;margin:0 auto;border-radius:10px;background:#f1f3f5;touch-action:none;cursor:grab';
            const ctx = canvas.getContext('2d');
            const zoom = document.createElement('input');
            zoom.type = 'range'; zoom.min = '100'; zoom.max = '300'; zoom.value = '100';
            zoom.style.cssText = 'width:100%;margin:14px 0 4px';
            const acts = document.createElement('div');
            acts.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;margin-top:6px';
            const cancel = document.createElement('button');
            cancel.type = 'button'; cancel.className = 'btn btn-sm'; cancel.textContent = '취소';
            const apply = document.createElement('button');
            apply.type = 'button'; apply.className = 'btn btn-sm btn-primary'; apply.textContent = '적용';
            acts.append(cancel, apply);
            box.append(canvas, zoom, acts);
            ov.append(box);
            document.body.append(ov);

            function clamp() {
                const minOx = VIEW - iw * scale, minOy = VIEW - ih * scale;
                ox = Math.min(0, Math.max(minOx, ox));
                oy = Math.min(0, Math.max(minOy, oy));
            }
            function redraw() {
                ctx.clearRect(0, 0, VIEW, VIEW);
                ctx.drawImage(img, ox, oy, iw * scale, ih * scale);
                ctx.save();
                ctx.fillStyle = 'rgba(0,0,0,0.42)';
                ctx.beginPath();
                ctx.rect(0, 0, VIEW, VIEW);
                ctx.arc(VIEW / 2, VIEW / 2, r, 0, Math.PI * 2, true);
                ctx.fill('evenodd');
                ctx.restore();
                ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 2;
                ctx.beginPath(); ctx.arc(VIEW / 2, VIEW / 2, r, 0, Math.PI * 2); ctx.stroke();
            }
            clamp(); redraw();

            zoom.addEventListener('input', () => {
                const cx = VIEW / 2, cy = VIEW / 2;
                const imgX = (cx - ox) / scale, imgY = (cy - oy) / scale;
                scale = minScale * (Number(zoom.value) / 100);
                ox = cx - imgX * scale; oy = cy - imgY * scale;
                clamp(); redraw();
            });

            let dragging = false, lx = 0, ly = 0;
            const evtK = () => VIEW / (canvas.getBoundingClientRect().width || VIEW);
            canvas.addEventListener('pointerdown', e => { dragging = true; lx = e.clientX; ly = e.clientY; try { canvas.setPointerCapture(e.pointerId); } catch (x) { } canvas.style.cursor = 'grabbing'; });
            canvas.addEventListener('pointermove', e => {
                if (!dragging) return;
                const k = evtK();
                ox += (e.clientX - lx) * k; oy += (e.clientY - ly) * k;
                lx = e.clientX; ly = e.clientY; clamp(); redraw();
            });
            const end = () => { dragging = false; canvas.style.cursor = 'grab'; };
            canvas.addEventListener('pointerup', end);
            canvas.addEventListener('pointercancel', end);

            cancel.addEventListener('click', () => { ov.remove(); resolve(null); });
            apply.addEventListener('click', () => {
                const k = OUT / VIEW;
                const oc = document.createElement('canvas'); oc.width = OUT; oc.height = OUT;
                const octx = oc.getContext('2d');
                octx.fillStyle = '#ffffff'; octx.fillRect(0, 0, OUT, OUT);
                octx.drawImage(img, ox * k, oy * k, iw * scale * k, ih * scale * k);
                ov.remove();
                resolve(oc.toDataURL('image/jpeg', QUALITY));
            });
        }
    });
};

// 타이핑 검색 자동완성 (공용) — input에 입력 시 listEl에 후보 표시, Enter/클릭 선택
// getItems(query) → [{label, value}], onPick(value) 호출
window.setupAutocomplete = function (input, listEl, getItems, onPick) {
    let items = [], active = -1;
    const close = () => { listEl.classList.remove('open'); listEl.innerHTML = ''; active = -1; items = []; };
    const highlight = () => [...listEl.children].forEach((c, i) => c.classList.toggle('active', i === active));
    const render = () => {
        items = getItems(input.value.trim()).slice(0, 8);
        if (!items.length) { listEl.innerHTML = '<div class="ac-empty">일치하는 항목이 없습니다.</div>'; listEl.classList.add('open'); active = -1; return; }
        active = 0;
        listEl.innerHTML = items.map((it, i) => `<div class="ac-item ${i === 0 ? 'active' : ''}" data-i="${i}">${it.label}</div>`).join('');
        listEl.classList.add('open');
    };
    const pick = i => { if (items[i]) { onPick(items[i].value); input.value = ''; close(); } };
    input.addEventListener('focus', render);
    input.addEventListener('input', render);
    input.addEventListener('keydown', e => {
        if (!listEl.classList.contains('open')) return;
        if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(active + 1, items.length - 1); highlight(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(active - 1, 0); highlight(); }
        else if (e.key === 'Enter') { e.preventDefault(); if (active >= 0) pick(active); }
        else if (e.key === 'Escape') { close(); }
    });
    listEl.addEventListener('mousedown', e => { const it = e.target.closest('.ac-item'); if (!it) return; e.preventDefault(); pick(Number(it.dataset.i)); });
    input.addEventListener('blur', () => setTimeout(close, 150));
};

// 연자 사진 소스(Storage URL 우선, 없으면 레거시 base64) — 모든 표시 지점 공용
window.speakerPhotoSrc = function (s) { return (s && (s.photoURL || s.photo)) || ''; };

// 연자 원형 아바타 HTML (사진 없으면 이름 첫 글자)
window.speakerAvatar = function (s, px) {
    px = px || 28;
    const src = speakerPhotoSrc(s);
    if (src) return `<img class="spk-avatar" style="width:${px}px;height:${px}px" src="${escapeHtml(src)}" loading="lazy" alt="">`;
    const ch = ((s && (s.nameKo || s.nameEn)) || '?').trim().charAt(0);
    return `<span class="spk-avatar" style="width:${px}px;height:${px}px">${escapeHtml(ch)}</span>`;
};

/* ------------------------------------------------------------
   연자 사진 Storage 업로드 — base64 dataURL → Firebase Storage → 다운로드 URL
   Storage SDK 미로드/미설정 시 null 반환(호출측에서 base64 폴백).
   ------------------------------------------------------------ */
window.storageReady = function () { return !!(window.firebase && firebase.storage && window.storage); };
window.uploadSpeakerPhoto = async function (speakerId, dataUrl) {
    if (!storageReady() || !speakerId) return null;
    if (!/^data:/.test(dataUrl || '')) return null;   // 이미 URL이거나 빈 값이면 업로드 대상 아님
    if (!window.auth || !auth.currentUser) return null;
    // 서버 함수가 편집자 권한·형식·용량을 확인하고 저장한다
    const r = await fetch(`https://asia-northeast3-${AppConfig.firebase.projectId}.cloudfunctions.net/uploadSpeakerPhoto`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await auth.currentUser.getIdToken() },
        body: JSON.stringify({ data: { speakerId, file: dataUrl.slice(dataUrl.indexOf(',') + 1) } })
    });
    const j = await r.json();
    if (!r.ok || !j.result) throw new Error((j.error && j.error.message) || '사진 업로드 실패');
    return j.result.url;
};

window.uuid = function () {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    // 폴백
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
        const r = (Math.random() * 16) | 0;
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
    });
};

/* ------------------------------------------------------------
   시간 헬퍼 (HH:MM ↔ 분)
   ------------------------------------------------------------ */
window.parseTime = function (t) {
    if (!t || typeof t !== 'string' || !t.includes(':')) return 9 * 60;
    const [h, m] = t.split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
};
window.formatTime = function (mins) {
    mins = ((mins % 1440) + 1440) % 1440;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
};
window.formatDuration = function (mins) {
    if (mins < 60) return `${mins}분`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m ? `${h}시간 ${m}분` : `${h}시간`;
};

/* ------------------------------------------------------------
   정렬 헬퍼 — { id: {order, ...} } 오브젝트를 order 순 배열로
   ------------------------------------------------------------ */
window.toOrderedArray = function (obj) {
    if (!obj) return [];
    return Object.entries(obj)
        .map(([id, v]) => ({ id, ...v }))
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
};

/* 정렬 헬퍼 — 이름순/역순/등록순 (목록 페이지 공용) */
window.sortList = function (arr, sort, nameKey) {
    nameKey = nameKey || 'nameKo';
    const a = arr.slice();
    const byName = (x, y) => (x[nameKey] || '').localeCompare(y[nameKey] || '', 'ko');
    switch (sort) {
        case 'nameDesc': return a.sort((x, y) => byName(y, x));
        case 'oldest': return a.sort((x, y) => (x.order ?? 0) - (y.order ?? 0));
        case 'newest': return a.sort((x, y) => (y.order ?? 0) - (x.order ?? 0));
        default: return a.sort(byName);   // nameAsc
    }
};

// 정렬 드롭다운 옵션 HTML
window.sortOptionsHtml = function (cur, nameLabel) {
    nameLabel = nameLabel || '이름';
    return [
        ['nameAsc', nameLabel + '순 (가나다)'],
        ['nameDesc', nameLabel + '순 (역순)'],
        ['newest', '최신 등록순'],
        ['oldest', '오래된 등록순']
    ].map(([v, l]) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${l}</option>`).join('');
};

/* ------------------------------------------------------------
   변경이력(감사 로그) — 누가·언제·무엇을 했는지 append-only 기록
   데이터: /adminActivityLog/<autoKey> = { ts, uid, userName, action, entity, summary, confId?, confTitle?, entityId? }
   ------------------------------------------------------------ */
window.logActivity = function (action, entity, summary, extra) {
    try {
        const u = (window.AdminAuth && AdminAuth.user) || null;
        if (!u) return;   // 로그인 상태에서만 기록
        const entry = {
            ts: firebase.database.ServerValue.TIMESTAMP,
            uid: u.uid,
            userName: u.displayName || u.email || '',
            action: action || 'update',
            entity: entity || '',
            summary: summary || ''
        };
        if (extra && typeof extra === 'object') {
            ['confId', 'confTitle', 'entityId'].forEach(k => { if (extra[k]) entry[k] = extra[k]; });
        }
        database.ref('/adminActivityLog').push(entry).catch(() => { });
    } catch (e) { /* 로깅 실패는 무시 (본 작업에 영향 없음) */ }
};


/* ---------- 연자 제목 수정 표시 (서버 함수 editLectureTitle 이 lecturePool/<id>/titleEdit 에 기록) ---------- */
window.titleEditBadge = function (confId, lec) {
    const t = lec && lec.titleEdit;
    if (!t || t.ack) return '';
    const d = t.at ? new Date(t.at) : null, p = n => String(n).padStart(2, '0');
    const when = d ? `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}` : '';
    const tip = `연자가 제목을 수정했습니다 (${when})\n수정: ${t.by || ''}\n이전 제목: ${t.prevKo || '(없음)'}${t.prevEn ? '\n이전 영문: ' + t.prevEn : ''}\n\n클릭하면 확인 처리(표시 해제)됩니다.`;
    return `<span class="badge badge-title-edit" title="${escapeHtml(tip)}" onclick="event.stopPropagation();ackTitleEdit('${confId}','${lec.id}')">✏️ 연자 수정 ${escapeHtml(when)}</span>`;
};
window.ackTitleEdit = function (confId, lid) {
    if (!AdminAuth.requireEdit()) return;
    const ref = database.ref(`/adminConferences/${confId}/lecturePool/${lid}/titleEdit`);
    ref.once('value').then(s => {
        const t = s.val(); if (!t) return;
        return ref.update({ ack: true, ackAt: firebase.database.ServerValue.TIMESTAMP, ackBy: (AdminAuth.user && (AdminAuth.user.displayName || AdminAuth.user.email)) || '' })
            .then(() => { logActivity('update', 'lecture', `연자 제목 수정 확인: "${t.prevKo || ''}" → 현재 제목`, { confId, entityId: lid }); Toast.success('확인 처리했습니다.'); });
    }).catch(e => Toast.error('확인 실패: ' + e.message));
};
// 연자 개인 제목 수정 링크: 비밀 토큰 /lectureEditTokens/<token> = { s, c, createdAt, by } (관리자·편집자만 읽음)
window.lectureEditLink = async function (speakerId, confId) {
    const all = (await database.ref('/lectureEditTokens').once('value')).val() || {};
    let tok = Object.keys(all).find(k => all[k] && all[k].s === speakerId && (all[k].c || '') === (confId || '') && !all[k].revoked);
    if (!tok) {
        const a = new Uint8Array(18); crypto.getRandomValues(a);
        tok = btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        await database.ref('/lectureEditTokens/' + tok).set({ s: speakerId, c: confId || '', createdAt: firebase.database.ServerValue.TIMESTAMP, by: (AdminAuth.user && AdminAuth.user.email) || '' });
    }
    const u = new URL('../../mylectures.html', location.href); u.searchParams.set('t', tok);
    return u.href;
};

/* ------------------------------------------------------------
   JSON 다운로드 + 연자 데이터 백업 (위험 작업 전 스냅샷)
   ------------------------------------------------------------ */
window.downloadJson = function (filename, obj) {
    const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
};
window.exportSpeakersBackup = function () {
    // 페이지 상태와 무관하게 DB(/adminSpeakers)에서 직접 읽어 백업 — id를 키로 한 오브젝트(복원 가능 형태)
    database.ref('/adminSpeakers').once('value').then(snap => {
        const byId = snap.val() || {};
        // 비공개 칸의 연락처도 백업에 합침 (복원 시 연락처가 빠지지 않게)
        const pc = (window.Contacts && Contacts.spk) || {};
        Object.entries(pc).forEach(([id, c]) => { if (byId[id] && c) { if (c.email) byId[id].email = c.email; if (c.phone) byId[id].phone = c.phone; } });
        const n = Object.keys(byId).length;
        if (!n) { if (window.Toast) Toast.warning('백업할 연자 데이터가 없습니다.'); return; }
        const d = new Date();
        const p = x => String(x).padStart(2, '0');
        const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
        window.downloadJson(`adminSpeakers_backup_${stamp}.json`, byId);
        if (window.Toast) Toast.success(`연자 ${n}명 백업(JSON)을 저장했습니다.`);
    }).catch(e => { if (window.Toast) Toast.error('백업 실패: ' + (e && e.message || e)); });
};

/* ------------------------------------------------------------
   룸 시간 자동 계산
   sessions/lectures를 order 순으로 정렬하고 시작·종료 시각을 누적 계산
   세션 선택 필드 startTime("HH:MM")이 있으면 그 세션은 해당 시각에 고정(_fixed=true),
   없으면 앞 세션 끝에 자동 연결. 고정 세션이 앞보다 이른 시각이어도 커서는 뒤로 가지 않는다.
   반환: [{ id, name, order, _start, _end, _count, _total, _fixed, lectures:[{...,_start,_end}] }]
   ------------------------------------------------------------ */
window.sessionFixedStart = function (session) {
    const t = session && session.startTime;
    if (typeof t !== 'string' || !/^\d{1,2}:\d{2}$/.test(t.trim())) return null;
    return parseTime(t.trim());
};
window.computeRoom = function (room) {
    const base = parseTime(room && room.startTime ? room.startTime : '09:00');
    let cursor = base;
    const sessions = toOrderedArray(room && room.sessions);
    return sessions.map(session => {
        const lectures = toOrderedArray(session.lectures);
        const fixed = sessionFixedStart(session);
        const sStart = fixed != null ? fixed : cursor;
        let c = sStart;
        const computedLectures = lectures.map(lec => {
            const s = c;
            const dur = Number(lec.duration) || 0;
            c += dur;
            return { ...lec, _start: s, _end: c };
        });
        cursor = Math.max(cursor, c);
        return {
            ...session,
            lectures: computedLectures,
            _start: sStart,
            _end: c,
            _count: computedLectures.length,
            _total: c - sStart,
            _fixed: fixed != null
        };
    });
};

/* ------------------------------------------------------------
   📌 세션 공백·겹침 감지 (computeRoom 결과 기반, 표시 전용 — 저장/배치를 막지 않음)
   - 기준 prevEnd = 앞 세션들 중 가장 늦은 _end (고정 세션이 앞보다 이른 경우까지 포함)
   - prevEnd < _start → gap(공백), prevEnd > _start → overlap(겹침)
   - 앞쪽 빈 구간 예외: 앞에 강의가 있는 세션이 하나도 없으면(룸 시작~첫 고정 세션) 경고 없음
   - 강의 없는(총 0분) 세션은 경고 대상 아님. startTime 없는 룸은 항상 0건
   반환: { list:[{ sessionId, sessionName, prevId, prevName, prevEnd, start, type, minutes, gapBefore, overlapBefore, fixed, message }], bySession:{id:w} }
   ------------------------------------------------------------ */
window.computeRoomWarnings = function (room, computed) {
    const ss = computed || computeRoom(room);
    const list = [], bySession = {};
    let prevEnd = null, prevId = '', prevName = '', hasContent = false;
    ss.forEach(s => {
        if (hasContent && s._total > 0 && prevEnd != null && prevEnd !== s._start) {
            const gap = prevEnd < s._start;
            const minutes = Math.abs(s._start - prevEnd);
            const a = Math.min(prevEnd, s._start), b = Math.max(prevEnd, s._start);
            const w = {
                sessionId: s.id, sessionName: s.name || '', prevId, prevName, prevEnd, start: s._start,
                type: gap ? 'gap' : 'overlap', minutes,
                gapBefore: gap ? minutes : 0, overlapBefore: gap ? 0 : minutes, fixed: !!s._fixed,
                message: `${formatTime(a)}~${formatTime(b)} ${minutes}분 ${gap ? '공백' : '겹침'}`
            };
            list.push(w); bySession[s.id] = w;
        }
        if (s._total > 0) hasContent = true;
        if (prevEnd == null || s._end >= prevEnd) { prevEnd = s._end; prevId = s.id; prevName = s.name || ''; }
    });
    return { list, bySession };
};

/* ------------------------------------------------------------
   행사 상태 계산 (예정 / 진행 / 종료)
   ------------------------------------------------------------ */
window.confStatus = function (conf) {
    const today = new Date().toISOString().slice(0, 10);
    const s = conf.startDate, e = conf.endDate || conf.startDate;
    if (!s) return { key: 'upcoming', label: '예정' };
    if (today < s) return { key: 'upcoming', label: '예정' };
    if (today > e) return { key: 'ended', label: '종료' };
    return { key: 'ongoing', label: '진행중' };
};

window.fmtDateRange = function (s, e) {
    if (!s) return '-';
    if (!e || e === s) return s;
    return `${s} ~ ${e}`;
};

/* ------------------------------------------------------------
   확인 다이얼로그 (Promise<boolean>)
   ------------------------------------------------------------ */
window.confirmDialog = function (message, { danger = false, okText = '확인' } = {}) {
    return new Promise(resolve => {
        const ov = document.createElement('div');
        ov.className = 'modal-overlay open';
        ov.innerHTML = `
            <div class="modal" style="max-width:360px">
                <h3>확인</h3>
                <p style="margin:0 0 4px;color:var(--text-dim);font-size:0.9rem;line-height:1.5">${escapeHtml(message)}</p>
                <div class="modal-actions">
                    <button class="btn" data-no>취소</button>
                    <button class="btn ${danger ? 'btn-primary' : 'btn-primary'}" data-yes
                        ${danger ? 'style="background:var(--danger);border-color:var(--danger)"' : ''}>${escapeHtml(okText)}</button>
                </div>
            </div>`;
        document.body.appendChild(ov);
        const close = v => { ov.remove(); resolve(v); };
        ov.querySelector('[data-no]').onclick = () => close(false);
        ov.querySelector('[data-yes]').onclick = () => close(true);
        ov.onclick = e => { if (e.target === ov) close(false); };
    });
};

/* ------------------------------------------------------------
   사이드바 렌더 (모든 admin 페이지 공통)
   activeKey: 현재 활성 메뉴 키
   ------------------------------------------------------------ */
const SIDE_MENU = [
    {
        // 미확인 배지가 스크롤 없이 보이도록 맨 위에 둔다
        group: '요청', gkey: 'req', collapsible: true, items: [
            { key: 'changereq', label: '📝 수정 요청함', href: 'change-requests.html', editOnly: true },
            { key: 'comments', label: '💬 댓글', href: '#comments', editOnly: true }   // 페이지 이동 없이 우측 댓글 패널을 연다
        ]
    },
    {
        group: '강의', gkey: 'lec', collapsible: true, items: [
            { key: 'timetable', label: '🗓️ 시간표' },
            { key: 'lectures', label: '📚 강의 관리', href: 'lectures.html' },
            { key: 'gradelectures', label: '📊 등급별 강의 구성표', href: 'grade-lectures.html', editOnly: true },
            { key: 'placement', label: '📏 배치 기준', href: 'placement-rules.html', editOnly: true }
        ]
    },
    {
        group: '연자', gkey: 'spk', collapsible: true, items: [
            { key: 'speakers', label: '🧑‍⚕️ 전체 연자 리스트', href: 'speakers.html' },
            { key: 'confspeakers', label: '🗣️ 행사별 연자/사회자', href: 'conf-speakers.html' },
            { key: 'spksched', label: '🗂️ 연자별 강의 일정', href: 'speaker-schedule.html' },
            { key: 'special', label: '🎟️ 특별행사 참석명단', href: 'special-events.html' },
            { key: 'spkdupes', label: '🔍 중복 연자 점검', href: 'speaker-dupes.html' }
        ]
    },
    {
        group: '참여사', gkey: 'ptn', collapsible: true, items: [
            // 참여사 관리는 사무국·관리자(편집 권한)만 — 전체 그룹 editOnly
            { key: 'partnerspool', label: '🏢 전체 참여사 리스트', href: 'partners-pool.html', editOnly: true },
            { key: 'partners', label: '🗂️ 행사별 참여사 관리', href: 'partners.html', editOnly: true },
            { key: 'booth', label: '🏅 부스 등급별 혜택', href: 'booth-benefits.html', editOnly: true },
            { key: 'sponsor', label: '🎤 스폰서 강의 점검', href: 'sponsor-roster.html', editOnly: true }
        ]
    },
    {
        group: '관리', gkey: 'mng', collapsible: true, items: [
            // 사무국·관리자 전용. 단, 스케줄러 사용방법·변경이력은 전체 접속자도 볼 수 있게(플래그 없음)
            { key: 'poster', label: '🖼️ 연자 포스터 생성', href: 'poster.html', editOnly: true },
            { key: 'tripinbox', label: '📨 강의·일정 제출함 (승인)', href: 'trip-inbox.html', editOnly: true },
            { key: 'activity', label: '🕘 변경이력', href: 'activity.html' },
            { key: 'users', label: '👥 사용자 관리', href: 'users.html', adminOnly: true },
            { key: 'guide', label: '📘 스케쥴러 사용방법', href: 'https://app.notion.com/p/3a28bb6212958047bfc7cdff64b732bf', external: true }
        ]
    }
    // 숨김(메뉴에서 제외): 인기 강의(설문)·ASLS Week 관리·CV 제출함 — 페이지는 유지(직접 URL 접근 가능)
];

window.renderSidebar = function (activeKey) {
    // '시간표' 바로가기 → 마지막에 연 행사의 시간표 (없으면 행사 목록)
    let lastConf = '';
    try { lastConf = localStorage.getItem('asls_lastConfId') || ''; } catch (e) { }
    const timetableHref = lastConf ? `timetable.html?id=${lastConf}` : 'timetable.html';
    const confSpkHref = lastConf ? `conf-speakers.html?id=${lastConf}` : 'conf-speakers.html';
    const gradeLecHref = lastConf ? `grade-lectures.html?id=${lastConf}` : 'grade-lectures.html';

    const links = SIDE_MENU.map(g => {
        const visible = g.items.filter(it => (it.href || it.key === 'timetable') && !it.hidden);
        if (!visible.length) return '';
        const items = visible.map(it => {
            const active = it.key === activeKey ? ' active' : '';
            const href = it.key === 'timetable' ? timetableHref : (it.key === 'confspeakers' ? confSpkHref : (it.key === 'gradelectures' ? gradeLecHref : it.href));
            const ext = it.external ? ' target="_blank" rel="noopener"' : '';
            // 관리자/편집자 전용 링크는 기본 숨김 → 확인 시 노출 (applyAdminOnlyLinks / applyEditOnlyLinks)
            const roleCls = it.adminOnly ? ' admin-only' : (it.editOnly ? ' edit-only' : '');
            const hide = (it.adminOnly || it.editOnly) ? ' style="display:none"' : '';
            return `<a class="side-link${active}${roleCls}" href="${href}"${ext}${hide}>${escapeHtml(it.label)}</a>`;
        }).join('');
        if (g.collapsible) {
            const gid = g.gkey || g.group;
            const hasActive = visible.some(it => it.key === activeKey);
            let open = true;
            try { if (localStorage.getItem('asls_side_' + gid) === '0') open = false; } catch (e) { }
            if (hasActive) open = true;   // 현재 페이지가 속한 그룹은 펼친다
            // 모든 항목이 권한 전용이면 처음엔 그룹째 숨겼다가, 권한 확인되면 applySideGroupVisibility 가 노출
            const allRestricted = visible.every(it => it.adminOnly || it.editOnly);
            const gHide = allRestricted ? ' style="display:none"' : '';
            return `<div class="side-group collapsible${open ? ' open' : ''}" data-group="${escapeHtml(gid)}"${gHide}>`
                + `<button type="button" class="side-group-label side-toggle" onclick="toggleSideGroup('${escapeHtml(gid)}')"><span>${escapeHtml(g.group)}</span><span class="side-chev">▾</span></button>`
                + `<div class="side-group-items">${items}</div></div>`;
        }
        return `<div class="side-group-label">${escapeHtml(g.group)}</div>${items}`;
    }).join('');

    return `
        <aside class="sidebar" id="sidebar">
            <div class="sidebar-header">
                <span>ASLS 행사 관리</span>
                <span class="collapse-icon" onclick="document.getElementById('sidebar').classList.remove('open')">‹</span>
            </div>
            <a class="sidebar-home${activeKey === 'events' ? ' active' : ''}" href="index.html">🗓️ 행사 개설/관리</a>
            ${links}
            <div class="sidebar-footer" id="sideLogout">로그아웃</div>
        </aside>`;
};

// 사이드바 그룹 접기/펼치기 (localStorage에 상태 저장)
window.toggleSideGroup = function (gid) {
    const g = document.querySelector(`.side-group[data-group="${gid}"]`);
    if (!g) return;
    const open = g.classList.toggle('open');
    try { localStorage.setItem('asls_side_' + gid, open ? '1' : '0'); } catch (e) { }
};

// 관리자 전용 사이드바 링크(사용자 관리 등) 표시 제어 — 관리자만 노출
window.applyAdminOnlyLinks = function () {
    const isAdmin = !!(window.AdminAuth && AdminAuth.isAdmin && AdminAuth.isAdmin());
    document.querySelectorAll('.side-link.admin-only').forEach(a => { a.style.display = isAdmin ? '' : 'none'; });
};
// 편집자/관리자(사무국) 전용 링크(연자 포스터 생성 등) 표시 제어
window.applyEditOnlyLinks = function () {
    const canEdit = !!(window.AdminAuth && AdminAuth.canEdit && AdminAuth.canEdit());
    document.querySelectorAll('.side-link.edit-only').forEach(a => { a.style.display = canEdit ? '' : 'none'; });
};
// 그룹 안에 (권한에 따라) 보이는 링크가 하나도 없으면 그룹 제목·토글까지 숨긴다 — 빈 '참여사' 머리글 방지
window.applySideGroupVisibility = function () {
    document.querySelectorAll('.side-group.collapsible').forEach(g => {
        const links = g.querySelectorAll('.side-link');
        if (!links.length) return;
        const anyVisible = [...links].some(a => a.style.display !== 'none');
        g.style.display = anyVisible ? '' : 'none';
    });
};
function applyRoleLinks() { window.applyAdminOnlyLinks(); window.applyEditOnlyLinks(); window.applySideGroupVisibility(); }
document.addEventListener('admin-auth-change', applyRoleLinks);
if (window.AdminAuth && AdminAuth.onReady) AdminAuth.onReady(applyRoleLinks);

/* ------------------------------------------------------------
   제품 분류 (하드코딩) — 파트너사 제품 등록/강의에서 공용
   ------------------------------------------------------------ */
window.PRODUCT_CATEGORIES = [
    'Energy-Based & Aesthetic Devices',
    'Injectables & Threads',
    'Regeneratives & Bio',
    'Cosmeceuticals & Consumables',
    'Digital, AI & Management',
    'Clinical & Academic',
    'Others'
];

// 부스 등급별 혜택 — 기본 컬럼/등급/셀 (부스 표 시드 + 파트너사 등급/유형 연동)
window.DEFAULT_BOOTH_COLUMNS = ['정규강의(일,20분)', '정규강의(일,15분)', '일반강의(토)', '일반강의(일)', '정규룸 런천', '일반룸 런천', '오픈렉처'];
window.DEFAULT_BOOTH_GRADES = ['얼티밋', '엘리트', '다이아몬드', '에메랄드', '플래티넘', '골드', '클래식', '베이직'];
window.DEFAULT_BOOTH_CELLS = {
    '얼티밋': { '정규강의(일,20분)': '별도 협의', '정규강의(일,15분)': '별도 협의', '일반강의(토)': '별도 협의', '일반강의(일)': '별도 협의', '정규룸 런천': '별도 협의', '일반룸 런천': '별도 협의', '오픈렉처': '별도 협의' },
    '엘리트': { '정규강의(일,20분)': '4', '정규강의(일,15분)': '4', '정규룸 런천': '1', '오픈렉처': '1' },
    '다이아몬드': { '정규강의(일,20분)': '3', '정규강의(일,15분)': '3', '일반강의(일)': '1', '오픈렉처': '1' },
    '에메랄드': { '정규강의(일,20분)': '3', '정규강의(일,15분)': '3', '일반강의(토)': '1', '오픈렉처': '1' },
    '플래티넘': { '정규강의(일,20분)': '2', '정규강의(일,15분)': '2', '일반강의(토)': '1', '오픈렉처': '1' },
    '골드': { '정규강의(일,20분)': '1', '정규강의(일,15분)': '1', '일반강의(토)': '신청가능(유료)', '오픈렉처': '신청가능(유료)' },
    '클래식': { '오픈렉처': '신청가능(유료)' },
    '베이직': { '오픈렉처': '신청가능(유료)' }
};

// 강의 유형 (체크박스, 태그처럼 표시) — 부스 혜택 컬럼과 동일하게 맞춰 연동
window.LECTURE_TYPES = window.DEFAULT_BOOTH_COLUMNS.slice();

window.productCategoryOptions = function (selected) {
    return '<option value="">-- 제품분류 선택 --</option>' +
        PRODUCT_CATEGORIES.map(c =>
            `<option value="${escapeHtml(c)}"${c === selected ? ' selected' : ''}>${escapeHtml(c)}</option>`
        ).join('');
};

// 아직 구현 안 된 메뉴 클릭 시 안내
document.addEventListener('click', function (e) {
    const soon = e.target.closest('[data-soon="1"]');
    if (soon) {
        e.preventDefault();
        Toast.info('이 메뉴는 준비 중입니다. (현재 범위: 행사 개설/관리 · 시간표)');
    }
});

/* ------------------------------------------------------------
   모바일 사이드바(드로어): 열림 시 배경 스크롤 잠금 + 백드롭(탭하면 닫힘)
   사이드바는 페이지 스크립트가 #sidebarMount에 주입하므로 나타날 때까지 대기.
   ------------------------------------------------------------ */
(function () {
    function getSidebar() { return document.getElementById('sidebar'); }
    function backdrop() {
        let b = document.getElementById('sidebarBackdrop');
        if (!b) {
            b = document.createElement('div');
            b.id = 'sidebarBackdrop';
            b.className = 'sidebar-backdrop';
            b.addEventListener('click', function () { const s = getSidebar(); if (s) s.classList.remove('open'); });
            document.body.appendChild(b);
        }
        return b;
    }
    function apply(open) {
        document.documentElement.classList.toggle('nav-open', open);
        document.body.classList.toggle('nav-open', open);
        backdrop().classList.toggle('show', open);
    }
    let tries = 0;
    (function attach() {
        const s = getSidebar();
        if (!s) { if (tries++ < 60) setTimeout(attach, 100); return; }
        new MutationObserver(function () { apply(s.classList.contains('open')); })
            .observe(s, { attributes: true, attributeFilter: ['class'] });
        apply(s.classList.contains('open'));
    })();
})();

/* ------------------------------------------------------------
   모달 열림 시 배경(뒤 페이지) 스크롤 잠금 — 모든 .modal-overlay 공통
   정적 모달 + 동적 생성 모달(confirmDialog 등) 모두 감지.
   ------------------------------------------------------------ */
(function () {
    function refresh() {
        const open = !!document.querySelector('.modal-overlay.open');
        document.documentElement.classList.toggle('modal-open', open);
        document.body.classList.toggle('modal-open', open);
    }
    const attrObs = new MutationObserver(refresh);
    function watch(el) { try { attrObs.observe(el, { attributes: true, attributeFilter: ['class'] }); } catch (e) { } }
    function scan() { document.querySelectorAll('.modal-overlay').forEach(watch); refresh(); }
    // 동적으로 추가/제거되는 오버레이(confirmDialog 등)까지 반영
    new MutationObserver(function (muts) {
        muts.forEach(function (m) {
            (m.addedNodes || []).forEach(function (n) {
                if (n.nodeType !== 1) return;
                if (n.classList && n.classList.contains('modal-overlay')) watch(n);
                else if (n.querySelectorAll) n.querySelectorAll('.modal-overlay').forEach(watch);
            });
        });
        refresh();
    }).observe(document.body, { childList: true, subtree: true });
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scan);
    else scan();
})();

console.log('✅ admin-common.js 로드 완료');

/* ------------------------------------------------------------
   AI 도우미 위젯 — 사이드바가 있는 관리자 화면에만 1회 로드
   (공개 제출 페이지에는 #sidebarMount 가 없어 뜨지 않는다)
   ------------------------------------------------------------ */
window.addEventListener('load', function () {
    if (!document.getElementById('sidebarMount') || !window.AdminAuth || window.top !== window.self) return;
    const v = '?v=' + encodeURIComponent(window.APP_VERSION || '');
    ['css/ai-assistant-widget.css', 'css/change-requests.css', 'css/agenda-comments.css', 'css/help-bot-widget.css'].forEach(href => {
        const css = document.createElement('link');
        css.rel = 'stylesheet'; css.href = href + v;
        document.head.appendChild(css);
    });
    // 수정 요청함 배지 → 화면 댓글(드래그·우클릭) → AI 도우미 → 사용법 도움말 봇. 요청함 화면이 이미 실은 파일은 각 파일의 중복 방지가 거른다
    ['js/change-requests-core.js', 'js/change-requests-composer.js', 'js/agenda-comments-core.js', 'js/agenda-comments.js', 'js/ai-faq.js', 'js/ai-assistant-widget.js', 'js/help-bot-widget.js'].forEach(src => {
        const s = document.createElement('script');
        s.src = src + v; s.async = false;   // 순서 보장
        document.body.appendChild(s);
    });
});
