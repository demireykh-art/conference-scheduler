/* ============================================================
 * 저녁 간담회 매칭 (ASLS Board 「저녁 간담회」 + 회사 링크 페이지 roundtable.html)
 * ------------------------------------------------------------
 * 학술대회와 별개로, 여러 날 저녁에 회사와 이사를 4인 테이블로 매칭한다.
 *   - 회사: 로그인 없는 회사별 링크 /roundtableTokens/<token> = { e: eventId, p: partnerId }
 *           → 가능한 날짜(여러 개)·참석 인원(회사가 정함)·인원수만큼 이름·직함·추가 제품·테이블 추가 동의
 *           회사는 하루만 참여: 사무국이 가능한 날짜 중 하루를 확정(fixed)
 *   - 이사: 이사회 앱 로그인 → 가능한 날짜(제한 없음)·날짜별 도착 시간(선택)·날짜별 1지망 회사
 *   - 사무국: 이사회 앱 관리자 또는 사무국 등급 → 날짜 설정, 링크 발급·회수, 회사 날짜 확정, 배정, 확정 공개
 *
 * 데이터 (DB 규칙으로 직접 접근은 모두 막고 이 함수들로만 읽고 씀)
 *   /roundtables/<eventId> = {
 *     title, note, status: 'open'|'closed'|'archived', createdAt, createdBy,
 *     dates:     { <dateId>: { date:'YYYY-MM-DD', start:'19:00', place } },
 *     companies: { <partnerId>: { dates: { <dateId>: true }, n, more, people: [{name,title}], extraProducts: [..], fixed: <dateId>, updatedAt } },
 *     directors: { <uid>: { name, clinic, avail: { <dateId>: { arrive, pick } }, updatedAt } },
 *     extraTables: { <dateId>: { <partnerId>: 1.. } },
 *     assign:    { <dateId>: { <partnerId>: { <tableIdx>: { <uid>: true } } } },
 *     confirmedAt, confirmedBy, changedAfterConfirm: { <partnerId>: ts }
 *   }
 * 테이블 규칙: 4석. 회사 인원 4명 이상이면 테이블 2개로 나누고 회사 인원을 나눠 앉힘.
 *   사무국이 '테이블 추가'를 하면 (회사가 추가 가능에 체크한 경우) 테이블이 하나 더 생김.
 *   이사 좌석 = 4 − 그 테이블의 회사 인원. 테이블은 회사 날짜가 확정된 날에만 생김.
 * ============================================================ */
module.exports = ({ admin, HttpsError, onCall, boardUser, ServerValue }) => {
  const out = {};
  const SEATS = 4, MAXN = 8;
  const ID = /^[\w-]{4,80}$/;
  const TOKEN = /^[A-Za-z0-9_-]{16,64}$/;
  const DATE = /^\d{4}-\d{2}-\d{2}$/;
  const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
  const str = (v, max) => (typeof v === 'string' ? v.replace(/[\r\n]+/g, ' ').trim() : '').slice(0, max);
  const db = () => admin.database();
  const opt = { region: 'asia-northeast3', timeoutSeconds: 30 };
  const bad = msg => new HttpsError('invalid-argument', msg || '잘못된 요청');

  const loadEvent = async eid => {
    if (!ID.test(eid)) throw bad('간담회 정보가 없습니다.');
    const ev = (await db().ref('/roundtables/' + eid).once('value')).val();
    if (!ev) throw new HttpsError('not-found', '간담회를 찾을 수 없어요.');
    return ev;
  };
  const partnerInfo = async pids => {
    const res = {};
    for (const pid of pids) {
      const p = (await db().ref('/adminPartners/' + pid).once('value')).val() || {};
      res[pid] = { nameKo: p.nameKo || p.nameEn || '', products: (Array.isArray(p.products) ? p.products : Object.values(p.products || {})).map(x => (x && (x.nameKo || x.nameEn)) || '').filter(Boolean) };
    }
    return res;
  };
  const sortedDates = ev => Object.entries(ev.dates || {}).map(([id, d]) => ({ id, date: d.date || '', start: d.start || '', place: d.place || '' }))
    .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  const comp = (ev, pid) => (ev.companies || {})[pid] || null;
  const canDate = (c, dateId) => !!(c && c.dates && c.dates[dateId]);
  // 이사가 이날 1지망으로 고를 수 있는 회사: 이날로 확정됐거나, 아직 미확정인데 이날이 가능일
  const candidate = (c, dateId) => !!(c && (Number(c.n) || 0) > 0 && (c.fixed ? c.fixed === dateId : canDate(c, dateId)));

  // 이날 이 회사 테이블 목록: [{ idx, company, seats }] — 회사 날짜가 이날로 확정됐을 때만
  function tablesFor(ev, dateId, pid) {
    const c = comp(ev, pid), n = Number(c && c.n) || 0;
    if (!c || c.fixed !== dateId || n <= 0) return [];
    const count = (n >= SEATS ? 2 : 1) + (Number(((ev.extraTables || {})[dateId] || {})[pid]) || 0);
    const res = [];
    for (let i = 0; i < count; i++) {
      const company = Math.floor(n / count) + (i < n % count ? 1 : 0);
      res.push({ idx: i, company, seats: Math.max(0, SEATS - company) });
    }
    return res;
  }
  const assignedOf = (ev, dateId, pid, idx) => Object.keys(((((ev.assign || {})[dateId] || {})[pid] || {})[idx]) || {});
  const anyAssigned = (ev, pid) => Object.values(ev.assign || {}).some(day => Object.values((day || {})[pid] || {}).some(t => Object.keys(t || {}).length));
  const companyView = (c, info) => ({ nameKo: (info || {}).nameKo || '', products: [...((info || {}).products || []), ...((c && c.extraProducts) || [])] });

  /* ---------------- 회사 링크 ---------------- */
  out.rtCompany = onCall(opt, async (request) => {
    const d = request.data || {};
    const t = String(d.token || '');
    if (!TOKEN.test(t)) throw new HttpsError('unauthenticated', '링크가 올바르지 않습니다.');
    const tk = (await db().ref('/roundtableTokens/' + t).once('value')).val();
    if (!tk || tk.revoked || !tk.e || !tk.p) throw new HttpsError('unauthenticated', '만료되었거나 잘못된 링크입니다. 학회 사무국에 새 링크를 요청해 주세요.');
    const ev = await loadEvent(tk.e);
    const pid = tk.p;
    const dates = sortedDates(ev);
    const cur = comp(ev, pid) || {};
    const ref = db().ref(`/roundtables/${tk.e}/companies/${pid}`);

    if (d.action === 'save') {
      if (ev.status !== 'open') throw new HttpsError('failed-precondition', '입력이 마감되었어요. 변경은 학회 사무국에 연락해 주세요.');
      const D = d.data || {};
      const pick = {};
      dates.forEach(x => { if ((D.dates || {})[x.id]) pick[x.id] = true; });
      const n = Math.max(0, Math.min(MAXN, Math.floor(Number(D.n) || 0)));
      if (n > 0 && !Object.keys(pick).length) throw bad('참석 가능한 날짜를 하나 이상 골라 주세요.');
      if (cur.fixed && !pick[cur.fixed]) throw new HttpsError('failed-precondition', '이미 확정된 날짜는 뺄 수 없어요. 학회 사무국에 연락해 주세요.');
      if (cur.fixed && n < (Number(cur.n) || 0) && anyAssigned(ev, pid)) throw new HttpsError('failed-precondition', '좌석 배정이 시작돼 인원을 줄일 수 없어요. 학회 사무국에 연락해 주세요.');
      const people = (Array.isArray(D.people) ? D.people : []).slice(0, n).map(p => ({ name: str(p && p.name, 40), title: str(p && p.title, 40) }));
      const extraProducts = (Array.isArray(D.extraProducts) ? D.extraProducts : []).slice(0, 10).map(x => str(x, 60)).filter(Boolean);
      await ref.update({ dates: pick, n, more: !!D.more, people, extraProducts, updatedAt: ServerValue.TIMESTAMP });
      return { ok: true };
    }

    const info = await partnerInfo([pid]);
    const res = {
      title: ev.title || '', note: ev.note || '', status: ev.status || 'open', dates,
      company: { nameKo: info[pid].nameKo, products: info[pid].products, extraProducts: cur.extraProducts || [], people: cur.people || [],
        dates: cur.dates || {}, n: Number(cur.n) || 0, more: !!cur.more, fixed: cur.fixed || '' }
    };
    // 확정 공개 뒤에는 우리 테이블의 이사 이름·병원만 보여줌 (연락처 없음)
    if (ev.confirmedAt && cur.fixed) {
      const dirs = ev.directors || {};
      res.confirmed = { dateId: cur.fixed, tables: tablesFor(ev, cur.fixed, pid).map(tb => ({ idx: tb.idx, company: tb.company,
        directors: assignedOf(ev, cur.fixed, pid, tb.idx).map(uid => ({ name: (dirs[uid] || {}).name || '', clinic: (dirs[uid] || {}).clinic || '' })) })) };
      res.changedAt = ((ev.changedAfterConfirm || {})[pid]) || 0;
    }
    return res;
  });

  /* ---------------- 이사 (이사회 앱) ---------------- */
  out.rtDirector = onCall(opt, async (request) => {
    const d = request.data || {};
    const u = await boardUser(d.idToken);
    if (u.status !== 'active' || u.role === 'kiosk') throw new HttpsError('permission-denied', '승인된 이사만 이용할 수 있어요.');

    if (d.action === 'list') {
      const all = (await db().ref('/roundtables').once('value')).val() || {};
      return { events: Object.entries(all).filter(([, e]) => e && e.status !== 'archived').map(([id, e]) => {
        const ds = sortedDates(e);
        return { id, title: e.title || '', status: e.status || 'open', first: (ds[0] || {}).date || '', last: (ds.at(-1) || {}).date || '', mine: !!((e.directors || {})[u.uid]), confirmed: !!e.confirmedAt };
      }).sort((a, b) => b.first.localeCompare(a.first)) };
    }

    const eid = String(d.eventId || '');
    const ev = await loadEvent(eid);
    const dates = sortedDates(ev);

    if (d.action === 'save') {
      if (ev.status !== 'open') throw new HttpsError('failed-precondition', '신청이 마감되었어요. 변경은 사무국에 말씀해 주세요.');
      const A = (d.data || {}).avail || {};
      const avail = {};
      dates.forEach(x => {
        const a = A[x.id];
        if (!a || !a.on) return;
        const pick = String(a.pick || '');
        avail[x.id] = { arrive: TIME.test(String(a.arrive || '')) ? a.arrive : '', pick: pick && candidate(comp(ev, pick), x.id) ? pick : '' };
      });
      await db().ref(`/roundtables/${eid}/directors/${u.uid}`).set({ name: u.name, clinic: u.clinic, avail, updatedAt: ServerValue.TIMESTAMP });
      return { ok: true };
    }

    // get
    const pids = Object.keys(ev.companies || {});
    const info = await partnerInfo(pids);
    const dirs = ev.directors || {};
    const me = dirs[u.uid] || null;
    return {
      id: eid, title: ev.title || '', note: ev.note || '', status: ev.status || 'open', confirmed: !!ev.confirmedAt,
      dates: dates.map(x => ({ ...x, companies: pids.filter(pid => candidate(comp(ev, pid), x.id)).map(pid => {
        const c = comp(ev, pid), tbs = tablesFor(ev, x.id, pid);
        return { partnerId: pid, ...companyView(c, info[pid]), people: Number(c.n) || 0, fixed: c.fixed === x.id,
          names: (c.people || []).filter(p => p.name).map(p => p.name + (p.title ? ' ' + p.title : '')),
          picks: Object.values(dirs).filter(r => r && r.avail && r.avail[x.id] && r.avail[x.id].pick === pid).length,
          seats: tbs.length ? tbs.reduce((s, t) => s + t.seats, 0) : Math.max(0, ((Number(c.n) || 0) >= SEATS ? 2 * SEATS : SEATS) - (Number(c.n) || 0)),
          // 확정 공개 뒤: 내가 앉는 테이블만 동석자 공개
          mine: ev.confirmedAt ? tbs.filter(t => assignedOf(ev, x.id, pid, t.idx).includes(u.uid)).map(t => ({ idx: t.idx, company: t.company,
            with: assignedOf(ev, x.id, pid, t.idx).filter(id => id !== u.uid).map(id => ({ name: (dirs[id] || {}).name || '', clinic: (dirs[id] || {}).clinic || '' })) })) : undefined };
      }) })),
      me: me ? { avail: me.avail || {} } : null
    };
  });

  /* ---------------- 사무국 (이사회 앱 관리자·사무국 등급) ---------------- */
  out.rtAdmin = onCall({ ...opt, timeoutSeconds: 60 }, async (request) => {
    const d = request.data || {};
    const u = await boardUser(d.idToken);
    if (u.status !== 'active' || !(u.role === 'admin' || u.tier === '사무국')) throw new HttpsError('permission-denied', '이사회 앱 관리자·사무국만 이용할 수 있어요.');
    const who = `${u.name}${u.clinic ? ' ' + u.clinic : ''} (이사회 앱 · ${u.email})`;
    const now = ServerValue.TIMESTAMP;

    if (d.action === 'partners') {   // 스케줄러 파트너사 목록 (링크 발급 대상 고르기)
      const all = (await db().ref('/adminPartners').once('value')).val() || {};
      return { partners: Object.entries(all).filter(([, p]) => p).map(([id, p]) => ({ id, nameKo: p.nameKo || p.nameEn || '', order: p.order || 0 })).sort((a, b) => a.order - b.order) };
    }

    if (d.action === 'saveEvent') {   // 새 간담회 또는 제목·날짜 수정
      const E = d.data || {};
      const title = str(E.title, 100);
      if (!title) throw bad('간담회 이름을 입력해 주세요.');
      const dates = {};
      (Array.isArray(E.dates) ? E.dates : []).slice(0, 30).forEach(x => {
        if (!x || !DATE.test(String(x.date || ''))) return;
        const id = ID.test(String(x.id || '')) ? x.id : db().ref().push().key;
        dates[id] = { date: x.date, start: TIME.test(String(x.start || '')) ? x.start : '19:00', place: str(x.place, 100) };
      });
      if (!Object.keys(dates).length) throw bad('날짜를 하나 이상 넣어 주세요.');
      if (E.id) {
        const ev = await loadEvent(String(E.id));
        const gone = Object.keys(ev.dates || {}).filter(k => !dates[k]);
        if (gone.some(k => Object.values(ev.companies || {}).some(c => c && c.fixed === k))) throw new HttpsError('failed-precondition', '회사가 확정된 날짜는 지울 수 없어요. 회사 날짜를 먼저 바꿔 주세요.');
        await db().ref('/roundtables/' + E.id).update({ title, note: str(E.note, 500), dates, updatedAt: now });
        return { ok: true, id: E.id };
      }
      const ref = await db().ref('/roundtables').push({ title, note: str(E.note, 500), dates, status: 'open', createdAt: now, createdBy: who });
      return { ok: true, id: ref.key };
    }

    if (d.action === 'list') {
      const all = (await db().ref('/roundtables').once('value')).val() || {};
      return { events: Object.entries(all).filter(([, e]) => e).map(([id, e]) => ({ id, title: e.title || '', status: e.status || 'open', dates: sortedDates(e), confirmed: !!e.confirmedAt })) };
    }

    const eid = String(d.eventId || '');
    const ev = await loadEvent(eid);
    const base = db().ref('/roundtables/' + eid);
    const touched = async pid => { if (ev.confirmedAt) await base.child('changedAfterConfirm/' + pid).set(now); };

    if (d.action === 'get') {
      const toks = (await db().ref('/roundtableTokens').orderByChild('e').equalTo(eid).once('value')).val() || {};
      const linked = {};
      Object.entries(toks).forEach(([t, v]) => { if (v && !v.revoked) linked[v.p] = t; });
      const pids = [...new Set([...Object.keys(ev.companies || {}), ...Object.keys(linked)])];
      const info = await partnerInfo(pids);
      const dates = sortedDates(ev);
      const dirs = ev.directors || {};
      return {
        id: eid, title: ev.title || '', note: ev.note || '', status: ev.status || 'open', confirmedAt: ev.confirmedAt || 0, dates,
        companies: pids.map(pid => { const c = comp(ev, pid) || {}; return { partnerId: pid, nameKo: (info[pid] || {}).nameKo || '', token: linked[pid] || '', answered: !!comp(ev, pid),
          n: Number(c.n) || 0, more: !!c.more, dates: c.dates || {}, fixed: c.fixed || '', people: c.people || [] }; }),
        directors: Object.entries(dirs).map(([uid, x]) => ({ uid, name: x.name || '', clinic: x.clinic || '', avail: x.avail || {} })),
        board: dates.map(x => ({
          dateId: x.id,
          // 날짜 미확정인데 이날 가능한 회사 (사무국이 이날로 확정할 후보)
          candidates: pids.filter(pid => { const c = comp(ev, pid); return c && !c.fixed && (Number(c.n) || 0) > 0 && canDate(c, x.id); })
            .map(pid => ({ partnerId: pid, nameKo: (info[pid] || {}).nameKo || '', people: Number(comp(ev, pid).n) || 0, otherDates: Object.keys(comp(ev, pid).dates || {}).length - 1,
              picks: Object.values(dirs).filter(r => r && r.avail && r.avail[x.id] && r.avail[x.id].pick === pid).length })),
          companies: pids.filter(pid => tablesFor(ev, x.id, pid).length).map(pid => {
            const c = comp(ev, pid);
            return { partnerId: pid, ...companyView(c, info[pid]), people: Number(c.n) || 0, more: !!c.more,
              picks: Object.values(dirs).filter(r => r && r.avail && r.avail[x.id] && r.avail[x.id].pick === pid).length,
              tables: tablesFor(ev, x.id, pid).map(t => ({ ...t, directors: assignedOf(ev, x.id, pid, t.idx).map(uid => ({ uid, name: (dirs[uid] || {}).name || '', clinic: (dirs[uid] || {}).clinic || '', arrive: (((dirs[uid] || {}).avail || {})[x.id] || {}).arrive || '' })) })) };
          // 이사가 한 명도 없는 회사 테이블을 위로
          }).sort((a, b) => (a.tables.some(t => !t.directors.length) ? 0 : 1) - (b.tables.some(t => !t.directors.length) ? 0 : 1))
        }))
      };
    }

    if (d.action === 'issueToken' || d.action === 'revokeToken') {
      const pid = String(d.partnerId || '');
      if (!ID.test(pid)) throw bad();
      const toks = (await db().ref('/roundtableTokens').orderByChild('e').equalTo(eid).once('value')).val() || {};
      const up = {};
      Object.entries(toks).forEach(([t, v]) => { if (v && v.p === pid && !v.revoked) up[t + '/revoked'] = true; });
      if (Object.keys(up).length) await db().ref('/roundtableTokens').update(up);
      if (d.action === 'revokeToken') return { ok: true };
      if (!(await db().ref('/adminPartners/' + pid).once('value')).exists()) throw new HttpsError('not-found', '스케줄러 파트너사에 없는 회사예요.');
      const token = require('crypto').randomBytes(18).toString('base64url');
      await db().ref('/roundtableTokens/' + token).set({ e: eid, p: pid, createdAt: now, createdBy: who });
      return { ok: true, token };
    }

    if (d.action === 'status') {   // open | closed | archived
      const s = String(d.status || '');
      if (!['open', 'closed', 'archived'].includes(s)) throw bad();
      await base.update({ status: s });
      return { ok: true };
    }

    // 회사 참석 날짜 확정 (회사는 하루만): dateId '' 이면 확정 취소
    if (d.action === 'fixDate') {
      const pid = String(d.partnerId || ''), dateId = String(d.dateId || '');
      const c = comp(ev, pid);
      if (!ID.test(pid) || !c) throw bad('회사 입력이 아직 없어요.');
      if (dateId && !(ev.dates || {})[dateId]) throw bad('날짜를 찾을 수 없어요.');
      if (dateId && !canDate(c, dateId)) throw new HttpsError('failed-precondition', '회사가 가능하다고 한 날짜가 아니에요.');
      if (c.fixed && c.fixed !== dateId && anyAssigned(ev, pid)) throw new HttpsError('failed-precondition', '이미 배정된 이사가 있어요. 배정을 먼저 빼 주세요.');
      await base.child(`companies/${pid}/fixed`).set(dateId || null);
      await touched(pid);
      return { ok: true };
    }

    if (d.action === 'addTable' || d.action === 'removeTable') {
      const dateId = String(d.dateId || ''), pid = String(d.partnerId || '');
      if (!ID.test(dateId) || !ID.test(pid) || !tablesFor(ev, dateId, pid).length) throw bad();
      const cur = Number(((ev.extraTables || {})[dateId] || {})[pid]) || 0;
      if (d.action === 'addTable') {
        if (!comp(ev, pid).more) throw new HttpsError('failed-precondition', '이 회사는 테이블 추가에 동의하지 않았어요.');
        // 테이블이 늘면 회사 인원이 다시 나뉘어 좌석 수가 바뀜 → 이미 앉힌 이사가 넘치면 거부
        const next = { ...ev, extraTables: { ...(ev.extraTables || {}), [dateId]: { ...((ev.extraTables || {})[dateId] || {}), [pid]: cur + 1 } } };
        if (tablesFor(next, dateId, pid).some(t => assignedOf(ev, dateId, pid, t.idx).length > t.seats)) throw new HttpsError('failed-precondition', '테이블을 늘리면 이미 앉힌 이사 자리가 모자라요. 배정을 먼저 조정해 주세요.');
        await base.child(`extraTables/${dateId}/${pid}`).set(Math.min(cur + 1, 5));
      } else {
        if (!cur) return { ok: true };
        const last = tablesFor(ev, dateId, pid).length - 1;
        if (assignedOf(ev, dateId, pid, last).length) throw new HttpsError('failed-precondition', '마지막 테이블에 배정된 이사를 먼저 빼 주세요.');
        await base.child(`extraTables/${dateId}/${pid}`).set(cur - 1 || null);
      }
      await touched(pid);
      return { ok: true };
    }

    if (d.action === 'assign' || d.action === 'unassign') {
      const dateId = String(d.dateId || ''), pid = String(d.partnerId || ''), uid = String(d.uid || ''), idx = Math.floor(Number(d.idx));
      if (!ID.test(dateId) || !ID.test(pid) || !/^[\w-]{6,128}$/.test(uid)) throw bad();
      const tb = tablesFor(ev, dateId, pid).find(t => t.idx === idx);
      if (!tb) throw bad('테이블을 찾을 수 없어요.');
      const ref = base.child(`assign/${dateId}/${pid}/${idx}/${uid}`);
      if (d.action === 'unassign') { await ref.remove(); }
      else {
        const dir = (ev.directors || {})[uid];
        if (!dir || !dir.avail || !dir.avail[dateId]) throw new HttpsError('failed-precondition', '이 이사는 그날 가능으로 신청하지 않았어요.');
        if (assignedOf(ev, dateId, pid, idx).length >= tb.seats) throw new HttpsError('failed-precondition', '이 테이블은 이사 자리가 꽉 찼어요.');
        const sameDay = Object.entries((ev.assign || {})[dateId] || {}).some(([p, ts]) => Object.entries(ts || {}).some(([i, us]) => (us || {})[uid] && !(p === pid && Number(i) === idx)));
        if (sameDay) throw new HttpsError('failed-precondition', '같은 날 다른 테이블에 이미 배정돼 있어요.');
        await ref.set(true);
      }
      await touched(pid);
      return { ok: true };
    }

    if (d.action === 'confirm') {
      await base.update({ confirmedAt: now, confirmedBy: who, changedAfterConfirm: null });
      return { ok: true };
    }

    // 지출보고서 등 회사 요청용: 회사별 확정 명단 (이사 이름·병원만)
    if (d.action === 'export') {
      const pid = String(d.partnerId || '');
      if (!ID.test(pid)) throw bad();
      const dirs = ev.directors || {};
      const info = await partnerInfo([pid]);
      const rows = [];
      sortedDates(ev).forEach(x => tablesFor(ev, x.id, pid).forEach(t => assignedOf(ev, x.id, pid, t.idx).forEach(uid => rows.push({ date: x.date, start: x.start, place: x.place, table: t.idx + 1, name: (dirs[uid] || {}).name || '', clinic: (dirs[uid] || {}).clinic || '' }))));
      return { company: info[pid].nameKo, rows };
    }

    throw bad('알 수 없는 요청');
  });

  return out;
};
