/**
 * speaker-participation.js — 연자 행사 참여 점수·참석 여부 계산 (순수 함수, DB 접근 없음)
 *
 * 자동 점수: 이미 시작한 행사(시작일 ≤ 오늘)마다 최대 1점. 아래 중 하나면 참여로 본다.
 *   lecturePool 연자 / 세션에 배치된 강의 연자 / 세션 좌장(moderators[] 신형 + moderator{} 구형)
 *   / confSpeakers 등록 / 참석 여부를 '참여'로 직접 지정.  '불참'으로 직접 지정하면 제외.
 * 수동 점수: /adminSpeakers/<id>/manualHistory = [{ title, year }]
 * 참석 여부: /adminConferences/<cid>/speakerAttendance/<speakerId> = { status: yes|no|tbd, updatedAt }
 *   기록이 없으면 행사에 등록된 연자는 '참여(자동)', 나머지는 '미정'. confSpeakers 는 읽기만 한다.
 */
(function (root) {
    const STATUS = { yes: '참여', no: '불참', tbd: '미정' };
    const norm = s => String(s == null ? '' : s).normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
    const vals = o => (o && typeof o === 'object') ? Object.values(o).filter(Boolean) : [];

    // 연자 찾기: id 우선, id가 없거나 마스터에서 사라졌으면 이름 매칭. 동명이인은 소속·영문명으로 1명일 때만 인정
    function makeResolver(speakers) {
        const ids = new Set(), byName = new Map();
        const put = (k, s) => { if (!k) return; if (!byName.has(k)) byName.set(k, []); byName.get(k).push(s); };
        (speakers || []).forEach(s => {
            ids.add(s.id);
            new Set([norm(s.nameKo), norm(s.nameEn)]).forEach(k => put(k, s));
        });
        return ref => {
            if (!ref) return null;
            if (ref.id && ids.has(ref.id)) return ref.id;
            const cand = byName.get(norm(ref.nameKo)) || byName.get(norm(ref.nameEn)) || [];
            if (cand.length <= 1) return cand.length ? cand[0].id : null;
            for (const f of ['affiliationKo', 'affiliationEn', 'nameEn']) {
                const v = norm(ref[f]); if (!v) continue;
                const hit = cand.filter(s => norm(s[f]) === v);
                if (hit.length === 1) return hit[0].id;
            }
            return null;
        };
    }

    // 행사 1건 → { registered:Set, assigned:Set }  (assigned = 강의·좌장 배정, registered = assigned + 연자 목록)
    function confMembers(conf, resolve) {
        const assigned = new Set();
        const add = ref => { const id = resolve(ref); if (id) assigned.add(id); };
        const addLecture = l => vals(l.speakers).forEach(add);
        vals(conf.lecturePool).forEach(addLecture);
        vals(conf.rooms).forEach(r => vals(r.sessions).forEach(s => {
            vals(s.moderators).forEach(add);
            add(s.moderator);
            vals(s.lectures).forEach(addLecture);
        }));
        const registered = new Set(assigned);
        Object.keys(conf.confSpeakers || {}).forEach(id => { const r = resolve({ id }); if (r) registered.add(r); });
        return { registered, assigned };
    }

    function explicitStatus(conf, sid) {
        const a = conf && conf.speakerAttendance && conf.speakerAttendance[sid];
        return a && STATUS[a.status] ? a.status : '';
    }
    // conf._m = confMembers 결과
    function attendance(conf, sid) {
        const ex = explicitStatus(conf, sid);
        const registered = !!(conf && conf._m && conf._m.registered.has(sid));
        return {
            status: ex || (registered ? 'yes' : 'tbd'), auto: !ex && registered,
            assigned: !!(conf && conf._m && conf._m.assigned.has(sid))
        };
    }

    const yearOf = s => { const m = String(s || '').match(/(?:19|20)\d{2}/); return m ? m[0] : ''; };
    // 같은 행사 판별 키: 연도 + (연도·공백·기호를 뺀 행사명)
    function eventKey(title, year) {
        const t = String(title || '').normalize('NFC');
        const y = yearOf(year) || yearOf(t);
        const bare = t.toLowerCase().replace(/(?:19|20)\d{2}\s*년?/g, '').replace(/[^\p{L}\p{N}]/gu, '');
        return y + '|' + bare;
    }
    function cleanHistory(h) {
        const seen = new Set(), out = [];
        vals(h).forEach(x => {
            const title = String((typeof x === 'string' ? x : x.title) || '').trim(); if (!title) return;
            const year = yearOf(x.year) || yearOf(title), k = eventKey(title, year);
            if (seen.has(k)) return;
            seen.add(k); out.push({ title, year });
        });
        return out;
    }

    // → { auto:[행사명], manual:[{title,year}], upcoming:[행사명], total }
    function score(speaker, confs, today) {
        const auto = [], upcoming = [], keys = new Set();
        (confs || []).forEach(c => {
            if (attendance(c, speaker.id).status !== 'yes') return;
            if (!c.startDate || c.startDate > today) { upcoming.push(c.title || ''); return; }
            auto.push(c.title || ''); keys.add(eventKey(c.title, c.startDate));
        });
        const manual = cleanHistory(speaker.manualHistory).filter(h => !keys.has(eventKey(h.title, h.year)));
        return { auto, manual, upcoming, total: auto.length + manual.length };
    }

    // 다가오는(진행 중 포함) 행사를 가까운 순으로, 그 뒤에 지난 행사를 최근 순으로
    function orderConfs(confs, today) {
        const end = c => c.endDate || c.startDate || '';
        const up = confs.filter(c => c.startDate && end(c) >= today).sort((a, b) => a.startDate.localeCompare(b.startDate));
        const past = confs.filter(c => !up.includes(c)).sort((a, b) => (b.startDate || '').localeCompare(a.startDate || ''));
        return { up, past };
    }
    function localToday(d) {
        d = d || new Date(); const p = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    }

    const api = { STATUS, makeResolver, confMembers, attendance, explicitStatus, eventKey, cleanHistory, score, orderConfs, localToday };
    if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Participation = api;
})(typeof window !== 'undefined' ? window : globalThis);
