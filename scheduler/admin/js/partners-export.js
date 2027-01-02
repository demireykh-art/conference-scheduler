/**
 * partners-export.js — 행사별 참여사 목록 → .xlsx (브라우저에서 생성, 서버 호출 없음)
 * 데이터 조회·권한 확인은 partners.js 가 하고, 여기서는 넘겨받은 목록만 파일로 바꾼다.
 *
 * 무료판 SheetJS 는 서식(굵게)·틀 고정을 저장하지 못해서, 만들어진 파일 안의
 * styles.xml / sheet1.xml 만 SheetJS 에 들어 있는 CFB(zip) 로 손본다. (추가 라이브러리 없음)
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.PartnersExport = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    const STATUS = { joined: '참가', pre: '신청전', none: '미참가' };
    const MAX_CELL = 32767;   // 엑셀 셀 글자 수 한도

    // 문자열 셀 값: 항상 문자열로 만들고(객체가 수식 셀로 해석되지 않게), XML 에 쓸 수 없는 제어문자는 뺀다
    function text(v) {
        if (v == null || typeof v === 'object') return '';
        return String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '').slice(0, MAX_CELL);
    }
    // 순수 정수만 숫자 셀로. 그 외(앞자리 0 포함)는 텍스트 그대로
    function count(v) {
        const s = text(v).trim();
        return /^(0|[1-9]\d{0,8})$/.test(s) ? Number(s) : s;
    }
    // 담당자가 여러 명이면 한 칸에 줄바꿈으로. 이름·연락처·이메일의 줄이 서로 맞도록 빈 값은 '-'
    function contactLines(r, key) {
        const vals = r.contacts.map(c => text(c && c[key]).trim());
        if (!vals.some(Boolean)) return '';
        return vals.map(v => v || '-').join('\n');
    }
    function benefitLine(b) {
        return `${b.col} 미배치 ${b.un}` + (b.done ? ` · 배치 ${b.done}` : '') + (b.paid ? ` (유료 ${b.paid})` : '');
    }

    const COLUMNS = [
        { head: '번호', wch: 6, get: (r, i) => i + 1 },
        { head: '참가 현황', wch: 11, get: r => STATUS[r.status] || '' },
        { head: '부스 수', wch: 9, get: r => count(r.booth) },
        { head: '파트너사 (국문)', wch: 24, get: r => r.nameKo },
        { head: '파트너사 (영문)', wch: 28, get: r => r.nameEn },
        { head: '제품 수', wch: 9, get: r => r.products.length },
        { head: '제품', wch: 40, get: r => r.products.map(text).filter(Boolean).join(', ') },
        { head: '등급 (이 행사)', wch: 16, get: r => r.grade },
        { head: '담당자', wch: 20, get: r => contactLines(r, 'name') },
        { head: '연락처', wch: 20, get: r => contactLines(r, 'phone') },
        { head: '이메일', wch: 30, get: r => contactLines(r, 'email') },
        { head: '강의 없음', wch: 11, get: r => (r.noLecture ? '불참' : '') },
        { head: '등급 혜택 (미배치/배치)', wch: 42, get: r => r.benefits.map(benefitLine).join('\n') }
    ];

    function toRows(records) {
        return records.map((r, i) => COLUMNS.map(c => {
            const v = c.get(r, i);
            return typeof v === 'number' ? v : text(v);
        }));
    }

    function fileName(title, date) {
        const d = date || new Date(), p = n => String(n).padStart(2, '0');
        const safe = Array.from(text(title).replace(/[\/\\:*?"<>|\r\n\t]+/g, '_').replace(/\s+/g, ' ')).slice(0, 80).join('')
            .replace(/^[\s.]+|[\s.]+$/g, '');
        return `${safe || '행사'}_참여사목록_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}.xlsx`;
    }

    // 서식 번호: 1 = 머리글(굵게), 2 = 텍스트, 3 = 숫자
    // quotePrefix = 엑셀의 앞 ' 처리 — 값은 그대로 보이면서, 셀을 다시 편집해도 수식으로 바뀌지 않는다
    const STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
        + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        + '<fonts count="2"><font><sz val="11"/><name val="맑은 고딕"/><family val="2"/></font>'
        + '<font><b/><sz val="11"/><name val="맑은 고딕"/><family val="2"/></font></fonts>'
        + '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
        + '<fill><patternFill patternType="solid"><fgColor rgb="FFE8EEF9"/><bgColor indexed="64"/></patternFill></fill></fills>'
        + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
        + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
        + '<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
        + '<xf numFmtId="49" fontId="1" fillId="2" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>'
        + '<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" quotePrefix="1" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>'
        + '<xf numFmtId="1" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="center" vertical="top"/></xf></cellXfs>'
        + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

    function patch(XLSX, zip, path, fn) {
        const f = XLSX.CFB.find(zip, path);
        if (!f) throw new Error('엑셀 내부 파일 없음: ' + path);
        const out = new TextEncoder().encode(fn(new TextDecoder().decode(Uint8Array.from(f.content))));
        // CFB 는 브라우저에서 일반 배열/Uint8Array, Node 에서는 Buffer 를 기대한다
        f.content = typeof Buffer !== 'undefined' ? Buffer.from(out) : out;
        f.size = out.length;
    }

    /** records → xlsx 바이트. 0건이면 머리글만 있는 정상 파일 */
    function build(XLSX, records) {
        const head = COLUMNS.map(c => c.head), ws = {};
        const aoa = [head, ...toRows(records)];
        aoa.forEach((row, r) => row.forEach((v, c) => {
            if (v === '') return;
            ws[XLSX.utils.encode_cell({ r, c })] = typeof v === 'number' ? { t: 'n', v } : { t: 's', v };
        }));
        ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: aoa.length - 1, c: head.length - 1 } });
        ws['!cols'] = COLUMNS.map(c => ({ wch: c.wch }));
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, '참여사');

        const raw = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx', bookSST: true }));
        const zip = XLSX.CFB.read(raw, { type: 'array' });
        patch(XLSX, zip, '/xl/styles.xml', () => STYLES);
        patch(XLSX, zip, '/xl/worksheets/sheet1.xml', xml => {
            const out = xml
                .replace(/<sheetView\b[^>]*?(\/>|>[\s\S]*?<\/sheetView>)/, '<sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView>')
                .replace(/<c r="([A-Z]+)(\d+)"([^>]*)>/g, (m, col, row, attrs) =>
                    `<c r="${col}${row}" s="${row === '1' ? 1 : / t="s"/.test(attrs) ? 2 : 3}"${attrs.replace(/ s="\d+"/, '')}>`);
            if (!out.includes('state="frozen"')) throw new Error('틀 고정 적용 실패');
            return out;
        });
        return new Uint8Array(XLSX.CFB.write(zip, { type: 'array', fileType: 'zip', compression: true }));
    }

    return { COLUMNS, toRows, fileName, build };
});
