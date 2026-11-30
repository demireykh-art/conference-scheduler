/**
 * trip-submit.js — 해외 연자 전용 입력 앱 (공개, 로그인 불필요)
 * 링크: trip-submit.html?c=<confId>&s=<speakerId>  또는  ?t=<token>
 * 파일(항공권 캡처·CV·강의초록)은 Firebase Storage(tripUploads/<token>/)로 업로드하고 URL만 저장.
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
    const MAX_FILE = 10 * 1024 * 1024;   // 10MB (Storage 규칙과 동일)
    // 업로드 폴더용 1회성 토큰
    const UPLOAD_TOKEN = (Date.now().toString(36) + Math.random().toString(36).slice(2, 10));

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

    // 파일 1개 → Storage 업로드 → 다운로드 URL. Storage 미설정/빈 파일이면 ''.
    // 중요: 업로드(put)·URL조회(getDownloadURL)가 실패해도 제출 전체가 막히지 않도록 ''을 돌려준다.
    //   (Storage 읽기 규칙이 비로그인 연자에게 막혀 getDownloadURL 이 실패하는 경우 등 → 강의 텍스트는 그대로 제출됨)
    async function uploadFile(name, file) {
        if (!file || !window.storage) return '';
        if (file.size > MAX_FILE) throw new Error((LANG === 'ko' ? '파일이 너무 큽니다(최대 10MB): ' : 'File too large (max 10MB): ') + file.name);
        const ext = ((file.name.split('.').pop() || '').toLowerCase().replace(/[^a-z0-9]/g, '')) || 'bin';
        const ref = storage.ref('tripUploads/' + UPLOAD_TOKEN + '/' + name + '.' + ext);
        try {
            await ref.put(file, { contentType: file.type || 'application/octet-stream', cacheControl: 'public, max-age=31536000' });
            return await ref.getDownloadURL();
        } catch (e) {
            // 업로드 자체는 됐는데 URL 조회만 막힌 경우가 많음 — 제출은 계속 진행(파일은 Storage에 남아 관리자가 확인 가능)
            console.warn('[trip-submit] file upload/url failed, continuing without url:', name, e && (e.message || e));
            return '';
        }
    }
    function pickFile(sel, root) { const el = (root || document).querySelector(sel); return (el && el.files && el.files[0]) || null; }

    function init() {
        if (!SPK_ID) { $('tpSub').innerHTML = '<span class="tp-err">Invalid link. Please use the submission link provided by the committee. / 잘못된 링크입니다.</span>'; return; }
        Promise.all([
            CONF_ID ? database.ref('/adminConferences/' + CONF_ID + '/title').once('value').then(s => s.val()).catch(() => '') : Promise.resolve(''),
            database.ref('/adminSpeakers/' + SPK_ID).once('value').then(s => s.val() || {}).catch(() => ({}))
        ]).then(([title, spk]) => {
            CONF_TITLE = title || '';
            $('tpNameEn').value = spk.nameEn || '';
            $('tpNameKo').value = spk.nameKo || '';
            $('tpAffEn').value = spk.affiliationEn || spk.affiliationKo || '';
            $('tpNat').value = spk.nationalityEn || spk.nationalityKo || '';
            $('tpEmail').value = spk.email || '';
            $('tpPhone').value = spk.phone || '';
            lecRow();   // 기본 강의 1행
            setLang('en');
            onStatus();
            onMode();   // 기본 국내 → 여행·서류 숨김
            onComp();
            $('tpForm').style.display = '';
        });
    }

    window.submitTrip = async function () {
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
            await database.ref('/tripSubmissions').push(entry);
            $('tpCard').innerHTML = '<div class="tp-done"><div class="ico">✅</div>'
                + '<h2 style="margin:10px 0 6px">' + (LANG === 'ko' ? '제출이 완료되었습니다.' : 'Submitted. Thank you!') + '</h2>'
                + '<div style="color:var(--text-dim)">' + (LANG === 'ko' ? '학회에서 확인 후 반영됩니다. 수정이 필요하면 다시 제출해 주세요.' : 'The committee will review it. You can submit again to update.') + '</div></div>';
        } catch (e) {
            $('tpSubmitBtn').disabled = false;
            setMsg((LANG === 'ko' ? '제출 실패: ' : 'Submit failed: ') + (e && e.message || e), 'tp-err');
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
