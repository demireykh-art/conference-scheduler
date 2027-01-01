/**
 * trip-submit.js — 해외 연자 전용 입력 앱 (공개, 로그인 불필요)
 * 링크: trip-submit.html?c=<confId>&s=<speakerId>  또는  ?t=<token>
 * 파일(항공권 캡처·CV·강의초록)은 서버 함수 uploadTripFile 로 올리고 URL만 저장.
 * 제출: /tripSubmissions/<pushId> = {
 *   confId, speakerId, nameKo, nameEn, affiliationEn, nationality, email, phone, cvFileUrl,
 *   travel:{status, arriveDate, arriveTime, departDate, departTime, nights, companions, flight, requests, ticketUrl},
 *   lectures:[{title, type, sponsor, lang, duration, note, abstractUrl}], note, lang, status:'pending', submittedAt }
 */
(function () {
    const params = new URLSearchParams(location.search);
    let CONF_ID = params.get('c') || '';
    let SPK_ID = params.get('s') || '';
    const TOKEN = params.get('t') || '';
    let LANG = 'en';
    let CONF_TITLE = '';
    let LOCKED = false;                    // 사무국이 '강의 수정 마감'을 누르면 true
    // 연자별 고정 제출 ID — 다시 제출하면 같은 레코드를 덮어써 제출함에 중복이 쌓이지 않음(수정=덮어쓰기)
    //  (?t= 토큰 링크는 CONF_ID/SPK_ID 해석 후 init()에서 다시 계산)
    let SUB_ID = (CONF_ID && SPK_ID) ? (CONF_ID + '__' + SPK_ID) : '';
    let DRAFT_KEY = 'asls_tripdraft_' + (SUB_ID || SPK_ID || 'x');   // 같은 기기 재방문 시 지난 입력 복원
    const MAX_FILE = 10 * 1024 * 1024;   // 10MB (서버 함수와 동일)

    const $ = id => document.getElementById(id);
    function setMsg(t, cls) { const m = $('tpMsg'); if (m) { m.textContent = t || ''; m.className = 'tp-msg' + (cls ? ' ' + cls : ''); } }
    function esc(s) { return (s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

    window.setLang = function (l) {
        LANG = l;
        $('tpLangEn').classList.toggle('on', l === 'en');
        $('tpLangKo').classList.toggle('on', l === 'ko');
        document.documentElement.lang = l;
        document.querySelectorAll('[data-en]').forEach(el => {
            const v = l === 'ko' ? el.getAttribute('data-ko') : el.getAttribute('data-en');
            if (v != null) el.textContent = v;
        });
        // placeholder 다국어 (data-en-ph / data-ko-ph)
        document.querySelectorAll('[data-en-ph]').forEach(el => {
            const v = l === 'ko' ? el.getAttribute('data-ko-ph') : el.getAttribute('data-en-ph');
            if (v != null) el.setAttribute('placeholder', v);
        });
        // 달력(날짜·시간)은 항상 영어로 표시 — 문서 lang 변경에 영향받지 않게 고정
        document.querySelectorAll('#tpDates input[type="date"], #tpDates input[type="time"]').forEach(el => el.setAttribute('lang', 'en'));
        $('tpSub').innerHTML = l === 'ko'
            ? (CONF_TITLE ? '<b>' + esc(CONF_TITLE) + '</b> · ' : '') + '강의 제목(해외 연자는 여행 일정·서류 포함)을 입력해 <b>제출</b>해 주세요. 제출하면 학회 시스템에 반영됩니다.'
            : (CONF_TITLE ? '<b>' + esc(CONF_TITLE) + '</b> · ' : '') + 'Please submit your lecture title (overseas speakers: also travel & documents), then <b>Submit</b>.';
        $('tpTitle').textContent = l === 'ko' ? '강의·일정 제출' : 'Lecture & Travel Submission';
    };

    // 국내/해외 전환 — 해외일 때만 여행 일정·서류 표시
    window.onMode = function () {
        const el = document.querySelector('input[name="tpmode"]:checked');
        const mode = el ? el.value : 'domestic';
        document.querySelectorAll('#tpMode label').forEach(l => l.classList.toggle('on', l.getAttribute('data-val') === mode));
        const overseas = mode === 'overseas';
        const tv = $('tpTravelSec'), dc = $('tpDocsSec');
        if (tv) tv.style.display = overseas ? '' : 'none';
        if (dc) dc.style.display = overseas ? '' : 'none';
        if (window.applyLock) applyLock();   // 잠금 안내 언어(국내 국문 / 해외 영문) 갱신
    };
    function currentMode() { const el = document.querySelector('input[name="tpmode"]:checked'); return el ? el.value : 'domestic'; }

    // 동반자 수 >= 1 이면 동반자 정보 입력란 표시
    window.onComp = function () {
        const n = Number(($('tpComp') || {}).value) || 0;
        const w = $('tpCompInfoWrap'); if (w) w.style.display = n >= 1 ? '' : 'none';
    };

    function lecRow(data) {
        data = data || {};
        const d = document.createElement('div');
        d.className = 'tp-lec';
        d.innerHTML =
            '<button type="button" class="tp-lec-del" onclick="this.closest(\'.tp-lec\').remove()">✕</button>' +
            '<div class="tp-field"><label data-en="Lecture title (leave blank if undecided)" data-ko="강의 제목(미정이면 비워두세요)">Lecture title</label><input class="lec-title"></div>' +
            '<div class="tp-grid2">' +
            '<div class="tp-field"><label data-en="Topic / type (if title undecided)" data-ko="강의 종류/주제(제목 미정 시)">Topic / type</label><input class="lec-type" placeholder="e.g. Filler, Laser, Thread…"></div>' +
            '<div class="tp-field"><label data-en="Sponsor (if any)" data-ko="스폰서(있으면)">Sponsor</label><input class="lec-sponsor"></div>' +
            '</div>' +
            '<div class="tp-grid2">' +
            '<div class="tp-field"><label data-en="Language" data-ko="발표 언어">Language</label>' +
            '<select class="lec-lang"><option value="EN">English</option><option value="KO">Korean</option><option value="EN/KO">EN + KO</option></select></div>' +
            '<div class="tp-field"><label data-en="Desired duration (min)" data-ko="희망 시간(분)">Duration (min)</label><input class="lec-dur" type="number" min="5" step="5" placeholder="20"></div>' +
            '</div>' +
            '<div class="tp-field"><label data-en="Note (product, requests, etc.)" data-ko="메모(제품·요청 등)">Note</label><input class="lec-note"></div>' +
            '<div class="tp-field"><label data-en="Abstract file (image/PDF, optional)" data-ko="강의 초록 파일(이미지/PDF, 선택)">Abstract file</label><input class="lec-abstract" type="file" accept="image/*,application/pdf"></div>';
        d.querySelector('.lec-title').value = data.title || '';
        $('tpLectures').appendChild(d);
        d.querySelectorAll('[data-en]').forEach(el => { const v = LANG === 'ko' ? el.getAttribute('data-ko') : el.getAttribute('data-en'); if (v != null) el.textContent = v; });
        return d;
    }
    window.addLecture = function () { lecRow(); };

    window.onStatus = function () {
        const v = document.querySelector('input[name="tpst"]:checked').value;
        document.querySelectorAll('#tpStatus label').forEach(l => l.classList.toggle('on', l.getAttribute('data-val') === v));
        $('tpDates').style.display = v === 'confirmed' ? '' : 'none';
    };
    window.calcNights = function () {
        const a = $('tpArrDate').value, d = $('tpDepDate').value;
        if (a && d) {
            const n = Math.round((new Date(d) - new Date(a)) / 86400000);
            $('tpNights').textContent = n >= 0 ? (LANG === 'ko' ? `숙박 ${n}박` : `${n} night(s)`) : '';
            if (n >= 0) $('tpNightsManual').value = n;
        } else $('tpNights').textContent = '';
    };

    // 파일 1개 → 서버 함수(uploadTripFile)가 형식·용량·개수를 확인하고 저장 → 보기 링크. 빈 파일이면 ''.
    // 업로드가 실패해도 제출은 계속하고, 빠진 파일은 완료 화면에서 알려준다.
    let FAILED_FILES = [];
    function readBase64(file) {
        return new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = () => no(r.error); r.readAsDataURL(file); });
    }
    async function uploadFile(name, file) {
        if (!file) return '';
        if (file.size > MAX_FILE) throw new Error((LANG === 'ko' ? '파일이 너무 큽니다(최대 10MB): ' : 'File too large (max 10MB): ') + file.name);
        try {
            const r = await fetch(`https://asia-northeast3-${AppConfig.firebase.projectId}.cloudfunctions.net/uploadTripFile`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ data: { confId: CONF_ID, speakerId: SPK_ID, kind: name, file: await readBase64(file) } })
            });
            const j = await r.json();
            if (!r.ok || !j.result) throw new Error((j.error && j.error.message) || 'HTTP ' + r.status);
            return j.result.url;
        } catch (e) {
            console.warn('[trip-submit] file upload failed, continuing without file:', name, e && (e.message || e));
            FAILED_FILES.push(file.name);
            return '';
        }
    }
    function pickFile(sel, root) { const el = (root || document).querySelector(sel); return (el && el.files && el.files[0]) || null; }

    // 잠금 안내 + 제출 버튼 비활성화. 국내 모드=국문, 해외 모드=영문.
    window.applyLock = function () {
        const banner = $('tpLockBanner'), btn = $('tpSubmitBtn');
        const ko = currentMode ? currentMode() === 'domestic' : true;
        if (LOCKED) {
            if (banner) {
                banner.textContent = ko
                    ? '🔒 강의 수정이 마감되었습니다. 인쇄물 제작을 위해 더 이상 수정할 수 없습니다. 변경이 필요하면 학회 사무국으로 문의해 주세요.'
                    : '🔒 Editing is closed. Submissions can no longer be changed as printing has started. Please contact the ASLS secretariat if a change is needed.';
                banner.style.display = '';
            }
            if (btn) { btn.disabled = true; btn.textContent = ko ? '수정 마감됨' : 'Closed'; }
        } else {
            if (banner) banner.style.display = 'none';
            if (btn) btn.disabled = false;
        }
    };

    // 같은 기기 재방문 시 지난 입력(강의·여행·구분) 복원
    function loadDraft() {
        let d = null;
        try { d = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); } catch (e) { }
        if (!d || typeof d !== 'object') return false;
        try {
            if (d.mode) { const el = document.querySelector(`input[name="tpmode"][value="${d.mode}"]`); if (el) el.checked = true; }
            if (d.travel) {
                const t = d.travel;
                const st = document.querySelector(`input[name="tpst"][value="${t.status === 'confirmed' ? 'confirmed' : 'undecided'}"]`); if (st) st.checked = true;
                ['tpArrDate:arriveDate', 'tpArrTime:arriveTime', 'tpDepDate:departDate', 'tpDepTime:departTime', 'tpFlight:flight', 'tpReq:requests', 'tpCompInfo:companionInfo'].forEach(p => { const [id, k] = p.split(':'); if ($(id) && t[k] != null) $(id).value = t[k]; });
                if ($('tpComp') && t.companions != null) $('tpComp').value = t.companions;
                if ($('tpNightsManual') && t.nights != null) $('tpNightsManual').value = t.nights;
            }
            if ($('tpNote') && d.note != null) $('tpNote').value = d.note;
            const lecs = Array.isArray(d.lectures) ? d.lectures : [];
            if (lecs.length) {
                $('tpLectures').innerHTML = '';
                lecs.forEach(l => {
                    const row = lecRow();
                    row.querySelector('.lec-title').value = l.title || '';
                    row.querySelector('.lec-type').value = l.type || '';
                    row.querySelector('.lec-sponsor').value = l.sponsor || '';
                    if (l.lang) row.querySelector('.lec-lang').value = l.lang;
                    row.querySelector('.lec-dur').value = l.duration || '';
                    row.querySelector('.lec-note').value = l.note || '';
                });
                return true;
            }
        } catch (e) { }
        return false;
    }
    function saveDraft(payload) { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(payload)); } catch (e) { } }

    function init() {
        if (!SPK_ID) { $('tpSub').innerHTML = '<span class="tp-err">Invalid link. Please use the submission link provided by the committee. / 잘못된 링크입니다.</span>'; return; }
        // 토큰 링크로 뒤늦게 해석된 경우 고정 ID·초안키 재계산
        SUB_ID = (CONF_ID && SPK_ID) ? (CONF_ID + '__' + SPK_ID) : '';
        DRAFT_KEY = 'asls_tripdraft_' + (SUB_ID || SPK_ID || 'x');
        Promise.all([
            CONF_ID ? database.ref('/adminConferences/' + CONF_ID + '/title').once('value').then(s => s.val()).catch(() => '') : Promise.resolve(''),
            database.ref('/adminSpeakers/' + SPK_ID).once('value').then(s => s.val() || {}).catch(() => ({})),
            CONF_ID ? database.ref('/adminConferences/' + CONF_ID + '/submitLocked').once('value').then(s => s.val() === true).catch(() => false) : Promise.resolve(false)
        ]).then(([title, spk, locked]) => {
            CONF_TITLE = title || '';
            LOCKED = !!locked;
            $('tpNameEn').value = spk.nameEn || '';
            $('tpNameKo').value = spk.nameKo || '';
            $('tpAffEn').value = spk.affiliationEn || spk.affiliationKo || '';
            $('tpNat').value = spk.nationalityEn || spk.nationalityKo || '';
            $('tpEmail').value = spk.email || '';
            $('tpPhone').value = spk.phone || '';
            const restored = loadDraft();   // 지난 입력 있으면 복원
            if (!restored) lecRow();        // 없으면 기본 강의 1행
            setLang('en');
            onStatus();
            onMode();   // 구분(국내/해외)에 따라 여행·서류 표시 + 잠금 안내 언어
            onComp();
            applyLock();
            $('tpForm').style.display = '';
        });
    }

    window.submitTrip = async function () {
        if (LOCKED) { applyLock(); return; }        // 마감되면 제출 불가
        const nameEn = $('tpNameEn').value.trim(), nameKo = $('tpNameKo').value.trim();
        if (!nameEn && !nameKo) { setMsg(LANG === 'ko' ? '이름을 입력해 주세요.' : 'Please enter your name.', 'tp-err'); return; }
        const mode = currentMode();                 // 'domestic' | 'overseas'
        const overseas = mode === 'overseas';
        const status = document.querySelector('input[name="tpst"]:checked').value;
        // 강의 행 수집(제목 또는 종류가 있으면 포함)
        const lecEls = [...document.querySelectorAll('#tpLectures .tp-lec')].map(d => ({
            el: d,
            title: d.querySelector('.lec-title').value.trim(),
            type: d.querySelector('.lec-type').value.trim(),
            sponsor: d.querySelector('.lec-sponsor').value.trim(),
            lang: d.querySelector('.lec-lang').value,
            duration: Number(d.querySelector('.lec-dur').value) || 0,
            note: d.querySelector('.lec-note').value.trim(),
            abstractFile: pickFile('.lec-abstract', d)
        })).filter(l => l.title || l.type);

        // 국내 연자는 강의가 제출의 핵심 → 최소 1건 필요(미정이면 '강의 종류'라도)
        if (!overseas && !lecEls.length) {
            setMsg(LANG === 'ko' ? '강의를 1개 이상 입력해 주세요. (제목 미정이면 강의 종류라도 입력)' : 'Please enter at least one lecture (topic/type if title undecided).', 'tp-err');
            return;
        }

        $('tpSubmitBtn').disabled = true;
        setMsg(LANG === 'ko' ? '업로드·제출 중… (파일이 크면 잠시 걸립니다)' : 'Uploading & submitting…');
        try {
            FAILED_FILES = [];
            // 파일 업로드 — 해외 연자만(국내는 여행·서류 숨김)
            const ticketUrl = overseas ? await uploadFile('ticket', pickFile('#tpTicket')) : '';
            const cvFileUrl = overseas ? await uploadFile('cv', pickFile('#tpCv')) : '';
            const lectures = [];
            for (let i = 0; i < lecEls.length; i++) {
                const l = lecEls[i];
                const abstractUrl = await uploadFile('lec' + i + '_abstract', l.abstractFile);
                lectures.push({ title: l.title, type: l.type, sponsor: l.sponsor, lang: l.lang, duration: l.duration, note: l.note, abstractUrl: abstractUrl });
            }
            // 여행 정보: 해외는 입력값, 국내는 status:'domestic' 로 표시(제출함이 국내로 처리 → 여행 저장 없이 강의만 등록)
            const travel = overseas ? {
                status,
                arriveDate: status === 'confirmed' ? $('tpArrDate').value : '',
                arriveTime: status === 'confirmed' ? $('tpArrTime').value : '',
                departDate: status === 'confirmed' ? $('tpDepDate').value : '',
                departTime: status === 'confirmed' ? $('tpDepTime').value : '',
                nights: Number($('tpNightsManual').value) || 0,
                companions: Number($('tpComp').value) || 0,
                companionInfo: (Number($('tpComp').value) || 0) >= 1 ? $('tpCompInfo').value.trim() : '',
                flight: $('tpFlight').value.trim(),
                requests: $('tpReq').value.trim(),
                ticketUrl: ticketUrl
            } : { status: 'domestic' };
            const entry = {
                confId: CONF_ID, speakerId: SPK_ID, nameEn, nameKo,
                affiliationEn: $('tpAffEn').value.trim(), nationality: $('tpNat').value.trim(),
                email: $('tpEmail').value.trim(), phone: $('tpPhone').value.trim(),
                cvFileUrl: cvFileUrl,
                // 국내 연자만 source:'link' — 제출함 travelLine 이 '국내 연자(개인 링크)'로 표시.
                // 해외는 source 미설정 → 기존 해외 처리(여행 일정 저장) 그대로.
                source: overseas ? null : 'link',
                travel,
                lectures,
                note: $('tpNote').value.trim(),
                lang: LANG, status: 'pending',
                submittedAt: firebase.database.ServerValue.TIMESTAMP
            };
            // 연자별 고정 ID로 덮어쓰기(수정=같은 레코드 갱신, 제출함 중복 방지). ID 없으면 기존처럼 새로 추가.
            if (SUB_ID) await database.ref('/tripSubmissions/' + SUB_ID).set(entry);
            else await database.ref('/tripSubmissions').push(entry);
            // 같은 기기 재방문 시 복원용 초안 저장(파일 제외)
            saveDraft({ mode, note: entry.note, travel: overseas ? { status, arriveDate: travel.arriveDate, arriveTime: travel.arriveTime, departDate: travel.departDate, departTime: travel.departTime, nights: travel.nights, companions: travel.companions, companionInfo: travel.companionInfo, flight: travel.flight, requests: travel.requests } : { status: 'domestic' }, lectures: lectures.map(l => ({ title: l.title, type: l.type, sponsor: l.sponsor, lang: l.lang, duration: l.duration, note: l.note })) });
            $('tpCard').innerHTML = '<div class="tp-done"><div class="ico">✅</div>'
                + '<h2 style="margin:10px 0 6px">' + (LANG === 'ko' ? '제출이 완료되었습니다.' : 'Submitted. Thank you!') + '</h2>'
                + '<div style="color:var(--text-dim)">' + (LANG === 'ko' ? '학회에서 확인 후 반영됩니다. 이 링크를 다시 열면 입력한 내용을 수정해 다시 제출할 수 있습니다(마감 전까지).' : 'The committee will review it. Reopen this link anytime to edit and resubmit (until editing is closed).') + '</div>'
                + (FAILED_FILES.length ? '<div class="tp-err" style="margin-top:12px;overflow-wrap:anywhere">' + (LANG === 'ko' ? '첨부하지 못한 파일이 있습니다. 사무국에 이메일로 보내 주세요: ' : 'These files could not be attached. Please email them to the secretariat: ') + esc(FAILED_FILES.join(', ')) + '</div>' : '') + '</div>';
        } catch (e) {
            $('tpSubmitBtn').disabled = false;
            const msg = (e && (e.message || e) || '') + '';
            const isPerm = /permission|denied/i.test(msg);
            if (isPerm) {
                // 권한 거부 → '정말 마감인지' 다시 확인한다. 마감이 아니면 다른 원인이므로
                //  '마감'으로 잘못 안내하지 않고 실제 코드를 보여 사무국이 진단할 수 있게 한다.
                let locked = false;
                try { locked = CONF_ID ? (await database.ref('/adminConferences/' + CONF_ID + '/submitLocked').once('value')).val() === true : false; } catch (_) { }
                if (locked) {
                    LOCKED = true; applyLock();
                    setMsg(currentMode() === 'domestic' ? '수정이 마감되어 제출할 수 없습니다. 사무국에 문의해 주세요.' : 'Editing is closed — please contact the secretariat.', 'tp-err');
                } else {
                    console.error('[trip-submit] 쓰기 거부(마감 아님):', e);
                    setMsg((LANG === 'ko' ? '제출이 거부되었습니다. 사무국에 문의해 주세요. (코드: ' : 'Submission rejected. Please contact the secretariat. (code: ') + msg + ')', 'tp-err');
                }
            } else {
                setMsg((LANG === 'ko' ? '제출 실패: ' : 'Submit failed: ') + msg, 'tp-err');
            }
        }
    };

    function start() {
        if (TOKEN && (!CONF_ID || !SPK_ID)) {
            database.ref('/tripTokens/' + TOKEN).once('value').then(snap => {
                const v = snap.val(); if (v) { CONF_ID = v.c || CONF_ID; SPK_ID = v.s || SPK_ID; }
                init();
            }).catch(() => init());
        } else init();
    }
    if (window.database) start();
    else setTimeout(() => { if (window.database) start(); else $('tpSub').innerHTML = '<span class="tp-err">Connection failed. Please refresh.</span>'; }, 800);
})();
