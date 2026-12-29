/**
 * agenda-comments-core.js — 화면 댓글(드래그·우클릭)의 순수 로직 (DOM·DB 미사용, node 테스트 가능)
 * 데이터 구조: AGENDA_COMMENTS.md  /  화면 동작: agenda-comments.js
 */
(function (root) {
    const CR = typeof module !== 'undefined' && module.exports ? require('./change-requests-core.js') : root.ChangeRequests;
    const LIMITS = { quote: 1000, context: 300, label: 200 };
    const ROUTE = /^[a-z][a-z-]*\.html$/;

    const squash = s => String(s || '').replace(/\s+/g, '');
    const toList = v => Object.entries(v || {}).filter(([, c]) => c && c.createdBy && c.route).map(([id, c]) => Object.assign({}, c, { id }));
    const repliesOf = c => Object.entries((c && c.replies) || {}).filter(([, r]) => r && r.uid).map(([id, r]) => Object.assign({}, r, { id }))
        .sort((a, b) => (a.at || 0) - (b.at || 0) || (a.id < b.id ? -1 : 1));

    /* ---------- 원문 앵커 ---------- */
    /**
     * 글 조각 배열(texts)에서 quote 를 찾아 { start:[조각, 위치], end:[조각, 위치(끝 다음)] } 를 돌려준다. 없으면 null.
     * 공백·줄바꿈은 무시하고 비교한다. nth = 같은 글이 여러 번 나올 때 몇 번째인지(0부터). 그만큼 없으면 마지막 것.
     */
    function matchQuote(texts, quote, nth) {
        const q = squash(quote); if (!q) return null;
        let flat = ''; const map = [];
        texts.forEach((t, i) => { for (let k = 0; k < t.length; k++) if (!/\s/.test(t[k])) { flat += t[k]; map.push([i, k]); } });
        let at = -1, from = 0;
        for (let n = 0; n <= (nth || 0); n++) {
            const p = flat.indexOf(q, from); if (p < 0) break;
            at = p; from = p + 1;
        }
        if (at < 0) return null;
        const e = map[at + q.length - 1];
        return { start: map[at], end: [e[0], e[1] + 1] };
    }
    /** 선택 시작 전까지의 글(before)을 보고 같은 문구 중 몇 번째인지 센다 */
    function countBefore(full, before, quote) {
        const f = squash(full), q = squash(quote), end = squash(before).length;
        let n = 0, p = q ? f.indexOf(q) : -1;
        while (p >= 0 && p < end) { n++; p = f.indexOf(q, p + 1); }
        return n;
    }
    /** ID 가 없는 표·카드에서 저장해 둔 앞부분(context)과 가장 비슷한 행의 순번. 없으면 -1 */
    function bestRow(rowTexts, context, quote) {
        const c = squash(context), q = squash(quote);
        let best = -1, score = 0;
        rowTexts.forEach((t, i) => {
            const s = squash(t); let k = 0;
            while (k < c.length && k < s.length && c[k] === s[k]) k++;
            const v = k + (q && s.includes(q) ? 0.5 : 0);
            if (v > score) { score = v; best = i; }
        });
        return c && score >= Math.min(6, c.length) ? best : -1;
    }

    /* ---------- 시간표 위치 ---------- */
    /**
     * 저장된 룸·세션·강의가 지금 어디 있는지.
     * state: ok(그대로) · moved(다른 룸/세션으로 이동) · gone(대상이 삭제되어 남은 상위 항목으로 대체)
     */
    function resolvePlace(conf, c) {
        const rooms = (conf && conf.rooms) || {}, out = (roomId, sessionId, lectureId, state) => ({ roomId, sessionId, lectureId, state });
        const sess = (r, s) => ((rooms[r] || {}).sessions || {})[s];
        if (c.lectureId) {
            const own = sess(c.roomId, c.sessionId);
            if (own && (own.lectures || {})[c.lectureId]) return out(c.roomId, c.sessionId, c.lectureId, 'ok');
            for (const r of Object.keys(rooms)) for (const s of Object.keys(rooms[r].sessions || {}))
                if ((rooms[r].sessions[s].lectures || {})[c.lectureId]) return out(r, s, c.lectureId, 'moved');
        }
        if (c.sessionId) {
            const st = c.lectureId ? 'gone' : 'ok';
            if (sess(c.roomId, c.sessionId)) return out(c.roomId, c.sessionId, '', st);
            for (const r of Object.keys(rooms)) if (sess(r, c.sessionId)) return out(r, c.sessionId, '', c.lectureId ? 'gone' : 'moved');
        }
        if (rooms[c.roomId]) return out(c.roomId, '', '', c.sessionId || c.lectureId ? 'gone' : 'ok');
        return out('', '', '', c.roomId ? 'gone' : 'ok');
    }

    /** 원클릭 이동 주소. route 는 이 폴더의 화면 파일명만 허용한다 */
    function linkFor(c) {
        if (!ROUTE.test(c.route || '')) return '';
        const p = new URLSearchParams();
        if (c.conferenceId) p.set('id', c.conferenceId);
        if (c.route === 'timetable.html') {
            if (c.day) p.set('day', c.day);
            if (c.roomId) p.set('room', c.roomId);
            if (c.sessionId) p.set('session', c.sessionId);
            if (c.lectureId) p.set('lec', c.lectureId);
        }
        p.set('comment', c.id);
        return c.route + '?' + p;
    }

    /* ---------- 태그·알림 ---------- */
    const tagsFor = (c, uid) => [c, ...repliesOf(c)].flatMap(x => CR.tagsOf(x)).filter(t => t.uid === uid);
    const isTagged = (c, uid) => tagsFor(c, uid).length > 0;
    /** 나를 태그했고 아직 열어 보지 않은 댓글인가 (해결된 댓글·내가 나를 태그한 것은 제외) */
    function isUnread(c, uid) {
        if (!c || !uid || c.resolved) return false;
        const read = Number((c.readBy || {})[uid]) || 0;
        return tagsFor(c, uid).some(t => t.by !== uid && Number(t.at) > read);
    }
    /** { total, byConf:{행사:n}, byRoom:{룸:n} }. roomOf 를 주면 이동한 강의는 현재 룸으로 센다 */
    function unreadCounts(list, uid, roomOf) {
        const o = { total: 0, byConf: {}, byRoom: {} };
        list.forEach(c => {
            if (!isUnread(c, uid)) return;
            o.total++;
            if (c.conferenceId) o.byConf[c.conferenceId] = (o.byConf[c.conferenceId] || 0) + 1;
            const r = c.route === 'timetable.html' ? (roomOf ? roomOf(c) : c.roomId) : '';
            if (r) o.byRoom[r] = (o.byRoom[r] || 0) + 1;
        });
        return o;
    }
    /** f: { tab:'tagged'|'open'|'resolved', conferenceId, ids:[댓글 id] } */
    function filterComments(list, f, uid) {
        return list.filter(c => {
            if (f.tab === 'tagged' && (!isTagged(c, uid) || c.resolved)) return false;
            if (f.tab === 'open' && c.resolved) return false;
            if (f.tab === 'resolved' && !c.resolved) return false;
            if (f.conferenceId && c.conferenceId !== f.conferenceId) return false;
            return !f.ids || f.ids.includes(c.id);
        }).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0) || (a.id < b.id ? 1 : -1));
    }

    const placeText = c => [c.conferenceTitle, c.day, c.roomName, c.label].filter(Boolean).join(' · ');

    /* ---------- 저장 형태 ---------- */
    const WHERE = ['route', 'conferenceId', 'conferenceTitle', 'day', 'roomId', 'roomName', 'sessionId', 'lectureId', 'label', 'context'];
    function buildComment(anchor, v, actor, ts) {
        const o = { quote: String(anchor.quote || '').slice(0, LIMITS.quote), nth: anchor.nth || 0 };
        WHERE.forEach(k => { o[k] = String(anchor[k] || '').slice(0, LIMITS.context); });
        return Object.assign(o, {
            body: v.body, images: v.images || [], taggedUsers: CR.mergeTags(null, v.tags || [], actor.uid, ts),
            resolved: false, createdBy: actor.uid, createdByName: actor.name, createdAt: ts, readBy: { [actor.uid]: ts }
        });
    }
    const buildReply = (v, actor, ts) => ({ body: v.body, images: v.images || [], taggedUsers: CR.mergeTags(null, v.tags || [], actor.uid, ts), uid: actor.uid, name: actor.name, at: ts });

    /** 댓글 → 수정 요청(승인 대기). 본문·캡처·@태그를 복사하고 위치·원문·링크를 덧붙인다 */
    function toRequest(c, actor, ts, evKey, baseUrl) {
        const link = linkFor(c), tail = ['', '', `[댓글 위치] ${placeText(c) || c.route}`];
        if (c.quote) tail.push(`[원문] "${c.quote}"`);
        if (link) tail.push(`[바로 가기] ${baseUrl || ''}${link}`);
        const t = tail.join('\n');
        return {
            title: (CR.autoTitle(c.body) || CR.autoTitle(c.quote) || '댓글에서 보낸 요청').slice(0, CR.LIMITS.title),
            body: (String(c.body || '').slice(0, CR.LIMITS.body - t.length) + t).trim(),
            status: 'pending_approval', createdAt: ts, createdBy: actor.uid, createdByName: actor.name, updatedAt: ts, updatedBy: actor.uid,
            submittedAt: ts, submittedBy: actor.uid,
            images: Object.values(c.images || {}).map(i => ({ path: i.path, name: i.name || '' })),
            taggedUsers: CR.mergeTags(null, CR.tagsOf(c), actor.uid, ts), readBy: { [actor.uid]: ts },
            timeline: { [evKey]: { ts, uid: actor.uid, name: actor.name, type: 'create', note: '화면 댓글에서 보냄' } }
        };
    }

    const AC = { LIMITS, squash, toList, repliesOf, matchQuote, countBefore, bestRow, resolvePlace, linkFor, isTagged, isUnread, unreadCounts, filterComments, placeText, buildComment, buildReply, toRequest };
    if (typeof module !== 'undefined' && module.exports) { module.exports = AC; return; }
    root.AgendaCommentsCore = AC;
})(typeof window !== 'undefined' ? window : globalThis);
