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
  // AI 답변의 월 상한(한국시간 기준, 전체 합산). 넘으면 막지 않고 무료 키워드 검색으로 답한다.
  // 승인된 예산 월 300원에 맞춘 값: 1회 약 2.5원 추정(입력 4,500·출력 200토큰, 100만 토큰당 $0.30/$2.50, 1달러 1,450원 가정)
  MONTHLY_AI_LIMIT: 120,
  USAGE_PATH: 'helpBotUsage', // DB 규칙에 없는 경로 → 브라우저에서는 읽기·쓰기 불가
  REFUSAL: '매뉴얼에 없는 내용이라 사무국/관리자에게 확인해 주세요.'
};
