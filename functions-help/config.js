/** 사용법 도움말 봇 설정 — 모델·길이·호출 제한은 여기서만 바꾼다. */
module.exports = {
  MODEL: process.env.GEMINI_MODEL || 'gemini-flash-lite-latest',
  TEMPERATURE: 0.1,
  MAX_OUTPUT_TOKENS: 600,
  LLM_TIMEOUT_MS: 12000,
  MAX_QUESTION_CHARS: 500,
  MAX_ANSWER_CHARS: 1200,
  HISTORY_MESSAGES: 4,        // 함께 보내는 최근 대화 수 (질문·답변 합계)
  HISTORY_CHARS: 400,         // 대화 1건당 글자 수
  USER_HOURLY_LIMIT: 20,      // 사용자 1명, 첫 질문부터 60분
  GLOBAL_DAILY_LIMIT: 300,    // 전체 합산, 한국시간 자정에 초기화
  USAGE_PATH: 'helpBotUsage', // DB 규칙에 없는 경로 → 브라우저에서는 읽기·쓰기 불가
  REFUSAL: '매뉴얼에 없는 내용이라 사무국/관리자에게 확인해 주세요.'
};
