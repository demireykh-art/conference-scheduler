/**
 * ai-faq.js — 사용법 질문 판별 + 내장 FAQ(help-faq.json) 검색. 브라우저와 서버 함수가 같이 쓴다.
 * 수정하면 functions-assistant 에서 `npm run sync` 로 사본을 맞춘다 (테스트가 일치 여부를 검사).
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.AiFaq = factory();
})(this, function () {
    const HOWTO = /어디|어떻게|어떡|방법|사용법|하는\s*법|뭐야|무엇|뭔가요|메뉴|화면\s*(열|이동|알려)|\bhow\b|\bwhere\b/i;
    const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9가-힣]/g, '');
    return {
        isHowto: text => HOWTO.test(text),
        // 점수: 질문에 들어 있는 키워드 길이 합. 같은 점수면 앞에 적힌 항목
        search(faq, q, max) {
            const n = norm(q);
            return faq.map((f, i) => ({ f, i, s: f.keywords.reduce((s, k) => s + (n.includes(norm(k)) ? norm(k).length : 0), 0) }))
                .filter(x => x.s >= 2).sort((a, b) => b.s - a.s || a.i - b.i)
                .filter((x, i, arr) => i === 0 || x.s >= arr[0].s * 0.75)
                .slice(0, max || 2).map(x => x.f);
        }
    };
});
