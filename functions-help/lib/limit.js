/**
 * limit.js — 호출 횟수 제한. 서버 DB 의 helpBotUsage 에 횟수와 시각만 적는다(질문 내용은 저장하지 않음).
 * tx(path, fn): fn(현재값) 이 undefined 를 돌려주면 저장하지 않는 트랜잭션. { committed, value } 를 돌려준다.
 */
const C = require('../config');
const HOUR = 3600e3, KST = 9 * HOUR;

class LimitError extends Error {
  constructor(message, details) { super(message); this.details = details; }
}
const wait = ms => {
  const min = Math.max(1, Math.ceil(ms / 60e3));
  return min < 60 ? `${min}분` : `${Math.floor(min / 60)}시간${min % 60 ? ` ${min % 60}분` : ''}`;
};

async function consume(tx, uid, now = Date.now()) {
  const u = await tx(`${C.USAGE_PATH}/users/${uid}`, v => {
    if (!v || now - v.start >= HOUR) return { start: now, n: 1 };
    return v.n >= C.USER_HOURLY_LIMIT ? undefined : { start: v.start, n: v.n + 1 };
  });
  if (!u.committed) {
    const ms = Math.max(0, u.value.start + HOUR - now);
    throw new LimitError(`한 시간에 ${C.USER_HOURLY_LIMIT}번까지 물어볼 수 있어요. 남은 횟수는 0회이고, 약 ${wait(ms)} 뒤에 다시 질문해 주세요.`, { scope: 'user', limit: C.USER_HOURLY_LIMIT, remaining: 0, retryAfterSec: Math.ceil(ms / 1000) });
  }
  const day = new Date(now + KST).toISOString().slice(0, 10);
  const g = await tx(`${C.USAGE_PATH}/daily`, v => {
    if (!v || v.day !== day) return { day, n: 1 };
    return v.n >= C.GLOBAL_DAILY_LIMIT ? undefined : { day, n: v.n + 1 };
  });
  if (!g.committed) {
    const ms = Date.parse(day + 'T00:00:00Z') + 24 * HOUR - KST - now;
    throw new LimitError(`오늘 도움말 봇의 전체 사용 횟수(${C.GLOBAL_DAILY_LIMIT}회)를 모두 썼어요. 남은 횟수는 0회이고, 약 ${wait(ms)} 뒤(자정)에 다시 이용해 주세요. 급하면 사무국/관리자에게 문의해 주세요.`, { scope: 'daily', limit: C.GLOBAL_DAILY_LIMIT, remaining: 0, retryAfterSec: Math.ceil(ms / 1000) });
  }
  return { remaining: C.USER_HOURLY_LIMIT - u.value.n };
}

// AI 를 한 번 부를 수 있으면 true. 월 상한을 다 썼거나 기록에 실패하면 false(키워드 검색으로 답한다)
async function takeAi(tx, now = Date.now()) {
  const month = new Date(now + KST).toISOString().slice(0, 7);
  try {
    return (await tx(`${C.USAGE_PATH}/monthlyAi`, v => {
      if (!v || v.month !== month) return { month, n: 1 };
      return v.n >= C.MONTHLY_AI_LIMIT ? undefined : { month, n: v.n + 1 };
    })).committed;
  } catch (e) { console.warn('help ai budget:', e.name); return false; }
}
module.exports = { consume, takeAi, LimitError };
