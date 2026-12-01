// THE STYLESHEET OF A REPORT AND THE FUNCTION THAT LAYS ITS PAGES OUT (AFB-20261128-1144)
// A report is light only, on A4 or Letter paper (AFB-20261129-0041). The content is written as one flow of blocks; the layout function, run in the page by the
// bridge, moves the blocks into fixed page boxes, so the PDF and the page pictures both come from the same boxes and a page
// number is ordinary text. The stylesheet and the function live together because the function reads the stylesheet's classes.

// IMPORTED TYPES
import type { ReportKit, ThemeLook } from './html';
import type { ReportPaper } from './spec';
// IMPORTED CONSTANTS
import { REPORT_COLOURS } from '../theme/report';
import { REPORT_PLAN_SOURCE } from './layout';
import { REPORT_PAPERS } from './spec';

// -- TYPES -- //

export type ReportPageBox = {
	width: number;
	height: number;
	top: number;
	side: number;
	bottom: number;
};

// -- CONSTANTS -- //

/** The page box in millimetres. The layout function reads the same numbers from the data attributes of the body. */
export const REPORT_PAGE = { width: 210, height: 297, top: 16, side: 16, bottom: 18 } as const;

/**
 * The layout function as source text, run by the bridge with `page.evaluate`. It is self-contained on purpose: Playwright
 * sends only the text, so it may not use anything from outside itself. It answers what the build checks.
 */
export const REPORT_LAYOUT_SOURCE = `() => {
	${REPORT_PLAN_SOURCE.replaceAll('\n', '\n\t')}
	const flow = document.getElementById('flow');
	if (!flow) return { pages: 0, wide: 0, overflow: 0, broken: 0, fonts: [], cut: 0, warnings: [], errors: [] };
	const d = document.body.dataset;
	const mm = (n) => (Number(n) * 96) / 25.4;
	// A pixel of slack, so a block that fits to the pixel is not pushed on by rounding
	const usable = mm(Number(d.pageHeight) - Number(d.pageTop) - Number(d.pageBottom)) - 1;
	const blocks = Array.from(flow.children);
	const where = (el) => (el.dataset.path || 'a block') + (el.dataset.section ? ' (section ' + el.dataset.section + ')' : '');
	const warnings = [];
	const errors = [];
	// A column narrower than its longest word: measured with words kept whole, before the page breaks them
	flow.classList.add('whole-words');
	blocks.forEach((el) => {
		if (el.tagName !== 'TABLE') return;
		const cols = new Set();
		for (const c of el.querySelectorAll('th, td')) if (c.scrollWidth > c.clientWidth + 1) cols.add(c.cellIndex + 1);
		if (cols.size)
			warnings.push('The table at ' + where(el) + ' has a column narrower than its longest word (column ' + Array.from(cols).join(', ') + '), so a word breaks in the middle. Give that column more room with widths.');
	});
	flow.classList.remove('whole-words');
	// Every block and every table row is measured once, in the flow, at the width of the page
	const outer = (el) => {
		const s = getComputedStyle(el);
		return el.getBoundingClientRect().height + parseFloat(s.marginTop) + parseFloat(s.marginBottom);
	};
	const rowsOf = blocks.map((el) => (el.tagName === 'TABLE' && el.tBodies[0] ? Array.from(el.tBodies[0].rows) : []));
	const units = blocks.map((el, i) => {
		// The band bleeds into the top margin, so that much of it costs no room
		if (el.classList.contains('band')) return { kind: 'band', h: Math.max(0, outer(el) - mm(d.pageTop)) };
		if (el.classList.contains('h')) return { kind: 'heading', h: outer(el) };
		if (el.tagName === 'TABLE') {
			const s = getComputedStyle(el);
			return {
				kind: 'table',
				head: (el.tHead ? el.tHead.getBoundingClientRect().height : 0) + parseFloat(s.marginTop),
				rows: rowsOf[i].map((r) => r.getBoundingClientRect().height),
				tail: parseFloat(s.marginBottom)
			};
		}
		return { kind: el.tagName === 'P' && !el.classList.contains('note') ? 'p' : 'block', h: outer(el) };
	});
	const plan = planPages(units, usable);
	const pages = plan.pages.map((items) => {
		const page = document.createElement('div');
		page.className = 'page';
		document.body.appendChild(page);
		for (const it of items) {
			const el = blocks[it.unit];
			const rows = rowsOf[it.unit];
			if (it.from === undefined || (it.from === 0 && it.to === rows.length)) {
				page.appendChild(el);
				continue;
			}
			// A part of a split table: the same table with its column widths and its header row again, and only these rows
			const part = el.cloneNode(false);
			for (const child of Array.from(el.children))
				if (child.tagName === 'COLGROUP' || child.tagName === 'THEAD') part.appendChild(child.cloneNode(true));
			const body = document.createElement('tbody');
			for (const r of rows.slice(it.from, it.to)) body.appendChild(r);
			part.appendChild(body);
			if (it.to < rows.length) part.classList.add('cont');
			page.appendChild(part);
		}
		return page;
	});
	for (const w of plan.warnings) {
		const el = blocks[w.unit];
		if (w.kind === 'heading-last')
			warnings.push('Page ' + w.page + ' ends with the heading at ' + where(el) + '. Shorten what comes before it, or the block after it.');
		else if (w.kind === 'blank')
			warnings.push('Page ' + w.page + ' is ' + w.empty + '% empty because ' + (el.classList.contains('h') ? 'the next section, with the start of its content,' : 'the block at ' + where(el)) + ' did not fit at its foot. Shorten it, or move a shorter block before it.');
	}
	for (const e of plan.errors) {
		const el = blocks[e.unit];
		if (e.kind === 'row-too-tall')
			errors.push('Row ' + (e.row + 1) + ' of the table at ' + where(el) + ' is taller than a page, so it would be cut on page ' + e.page + '. Shorten its cells or split it into two rows.');
		else errors.push('The block at ' + where(el) + ' is taller than a page, so it would be cut on page ' + e.page + '. Shorten it or split it into two blocks.');
	}
	flow.remove();
	pages.forEach((p, i) => {
		const foot = document.createElement('div');
		foot.className = 'foot';
		const left = document.createElement('span');
		left.textContent = d.footer || '';
		const right = document.createElement('span');
		// The page label comes in the report's language and holds {n} and {total}; a theme may turn the number off
		right.textContent = d.pageNumber === 'off' ? '' : (d.pageLabel || 'Page {n} of {total}').replace('{n}', String(i + 1)).replace('{total}', String(pages.length));
		foot.append(left, right);
		p.appendChild(foot);
	});
	const wide = Array.from(document.querySelectorAll('.page .b')).filter((e) => e.scrollWidth > e.clientWidth + 1).length;
	const over = pages.map((p, i) => (p.scrollHeight > p.clientHeight + 1 ? i + 1 : 0)).filter(Boolean);
	const overflow = over.length;
	// A page that holds more than fits is cut at its foot, so it is an error, said before anything is saved
	if (overflow && !plan.errors.length)
		errors.push('Page ' + over.join(', ') + ' holds more than fits, so its foot would be cut. Shorten the longest block on it.');
	const broken = Array.from(document.images).filter((im) => !im.complete || im.naturalWidth === 0).length;
	const fonts = Array.from(document.fonts).filter((f) => f.status === 'error').map((f) => f.family);
	// A tall picture is cut to one page from its top: a mark that sits below the cut is not seen, though its legend line is
	const cut = Array.from(document.querySelectorAll('.fig .mark')).filter((m) => {
		const shot = m.closest('.shot');
		return shot ? m.getBoundingClientRect().top >= shot.getBoundingClientRect().bottom - 1 : false;
	}).length;
	return { pages: pages.length, wide, overflow, broken, fonts, cut, warnings, errors };
}`;

// -- FUNCTIONS -- //

/** The page box of a paper size: its width and height, with the same margins on every paper. */
export function reportPage(paper: ReportPaper = 'a4'): ReportPageBox {
	return { ...REPORT_PAGE, ...REPORT_PAPERS[paper] };
}

/** The stylesheet of a report for one kit and page box. Every colour comes from the kit or the fixed report colours. */
export function reportCss(kit: ReportKit, p: ReportPageBox = REPORT_PAGE): string {
	const c = REPORT_COLOURS;
	return `
@page{size:${p.width}mm ${p.height}mm;margin:0}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:${c.page}}
body{font-family:'Poppins',sans-serif;font-size:10pt;line-height:1.55;color:${c.ink};-webkit-print-color-adjust:exact;print-color-adjust:exact}
#flow{width:${p.width}mm;padding:0 ${p.side}mm}
.page{position:relative;width:${p.width}mm;height:${p.height}mm;padding:${p.top}mm ${p.side}mm ${p.bottom}mm;overflow:hidden;background:${c.page};break-after:page}
.page:last-child{break-after:auto}
.foot{position:absolute;left:${p.side}mm;right:${p.side}mm;bottom:8mm;display:flex;justify-content:space-between;gap:8mm;font-size:8pt;color:${c.muted};font-variant-numeric:tabular-nums}
.b{margin:0 0 4mm;overflow-wrap:break-word;hyphens:manual}
.whole-words th,.whole-words td{overflow-wrap:normal}
.band{margin:-${p.top}mm -${p.side}mm 8mm;padding:${p.top}mm ${p.side}mm 9mm;background:${kit.accent};color:${kit.accentInk}}
#flow>.band{margin-top:0}
.band .logo{display:block;height:11mm;max-width:50mm;object-fit:contain;object-position:left;margin:0 0 6mm;border-radius:2mm}
.band h1{font-family:'Bricolage Grotesque','Poppins',sans-serif;font-size:24pt;line-height:1.15;font-weight:700;margin:0 0 3mm}
.band .lead{font-size:11.5pt;line-height:1.45;margin:0 0 4mm;max-width:150mm}
.band .meta{font-size:8.5pt;opacity:.92}
h2.h{font-family:'Bricolage Grotesque','Poppins',sans-serif;font-size:14.5pt;line-height:1.25;font-weight:700;margin:5mm 0 3mm;display:flex;align-items:baseline;gap:3mm}
h2.h .num{flex:none;font-family:'Geist Mono',monospace;font-size:10pt;font-weight:600;color:${kit.accentText}}
p.note{font-size:8.5pt;color:${c.muted}}
table{width:100%;table-layout:fixed;border-collapse:collapse;font-size:9.5pt;font-variant-numeric:tabular-nums}
table.cont{margin-bottom:0}
th{background:${kit.accent};color:${kit.accentInk};text-align:left;font-weight:600;padding:2.2mm 3mm;vertical-align:bottom}
td{padding:2.2mm 3mm;border-bottom:1px solid ${c.line};vertical-align:top}
tr{break-inside:avoid}
td:first-child{font-weight:500}
td.now{font-weight:600;color:${kit.accentText}}
.pill{display:inline-block;padding:.4mm 2.2mm;border-radius:3mm;font-size:8.5pt;font-weight:600;line-height:1.5;white-space:nowrap}
.pill.done{background:${c.successSoft};color:${c.success}}
.pill.done-differently{background:${c.infoSoft};color:${c.info}}
.pill.not-done{background:${c.dangerSoft};color:${c.danger}}
.pill.open{background:${c.warningSoft};color:${c.warning}}
ol.points{padding-left:6mm}
ol.points li{margin:0 0 1.5mm;padding-left:1mm}
.callout{border-left:1.2mm solid ${kit.accent};background:${kit.accentSoft};color:${kit.accentText};padding:3.5mm 4.5mm;border-radius:0 2mm 2mm 0}
.callout.caution{border-left-color:${c.warning};background:${c.warningSoft};color:${c.warning}}
.callout strong{display:block;font-weight:600;margin:0 0 1mm}
figure.fig{margin:0 0 4mm}
.fig .shot{border:1px solid ${c.line};border-radius:2mm;max-height:120mm;overflow:hidden;background:${c.raised}}
.fig .inner{position:relative}
.fig img{display:block;width:100%}
.fig .mark{position:absolute;border:.6mm solid ${kit.accent};border-radius:1.2mm}
.fig .mark b,.legend .n{display:flex;align-items:center;justify-content:center;width:5mm;height:5mm;border-radius:2.5mm;background:${kit.accent};color:${kit.accentInk};font-family:'Geist Mono',monospace;font-size:7.5pt;font-weight:600}
.fig .mark b{position:absolute;top:-2.8mm;left:-2.8mm}
.fig .mark.edge b{top:.4mm;left:.4mm}
.fig figcaption{font-size:8.5pt;color:${c.muted};margin:2mm 0 0}
.legend{list-style:none;margin:2mm 0 0;padding:0;font-size:9pt}
.legend li{display:flex;gap:2.5mm;align-items:flex-start;margin:0 0 1mm}
.legend .n{flex:none;margin-top:.3mm}
${kit.theme ? themeCss(kit, kit.theme) : ''}
`.trim();
}

/**
 * The rules a project's report theme adds over the board's own look (AFB-20261201-0048). Every value was checked by
 * safeKit, so a colour is six digits, a font name letters, digits, spaces and dashes, and a number is in its range. The
 * theme's fonts come first and the board's own follow, so a letter the theme font lacks prints in a board font, never in
 * whatever font the printing machine has.
 */
function themeCss(kit: ReportKit, t: ThemeLook): string {
	const c = REPORT_COLOURS;
	const body = `${t.bodyFont ? `'${t.bodyFont}',` : ''}'Poppins',sans-serif`;
	const heading = `${t.headingFont ? `'${t.headingFont}',` : ''}'Bricolage Grotesque','Poppins',sans-serif`;
	const faces = t.fontFaces
		.map(
			(f) =>
				`@font-face{font-family:'${f.family}';src:url('${f.src}') format('${f.format}');font-weight:${f.weight};font-style:normal;font-display:block}`
		)
		.join('\n');
	// THE HEADER BAND: SOLID IN THE PRIMARY, LIGHT ON THE TINT, OR MINIMAL ON THE PAGE WITH A LINE UNDER IT
	const band =
		t.headerStyle === 'light-hero'
			? `.band{background:${t.tint};color:${t.ink}}`
			: t.headerStyle === 'minimal'
				? `.band{background:${c.page};color:${t.ink};border-bottom:1px solid ${t.line}}`
				: '';
	const rule =
		t.rule === 'none'
			? ''
			: `.band{position:relative}.band::after{content:'';position:absolute;left:0;right:0;bottom:0;height:1.5mm;background:${t.rule === 'gradient' ? `linear-gradient(90deg,${kit.accent},${t.accent})` : kit.accent}}`;
	const number =
		t.numberShape === 'plain'
			? `h2.h .num{color:${kit.accentText}}`
			: `h2.h .num{display:inline-flex;align-items:center;justify-content:center;min-width:7mm;height:7mm;padding:0 1.4mm;background:${t.numberFill};color:${kit.accentInk};border-radius:${t.numberShape === 'circle' ? '3.5mm' : '1mm'};align-self:center}`;
	return `
${faces}
body{font-family:${body};font-weight:${t.bodyWeight};color:${t.ink}}
.band h1,h2.h{font-family:${heading};font-weight:${t.headingWeight}}
h2.h{color:${t.ink}}
${band}
${rule}
.band .logo{height:auto;max-height:${t.logoHeightMm}mm;max-width:80mm;object-fit:contain;border-radius:0;margin:0 ${t.logoClearMm}mm ${Math.max(t.logoClearMm, 2)}mm 0}
${number}
th{background:${t.tableHeaderFill};color:${kit.accentInk}}
thead th:first-child{border-top-left-radius:${t.tableRadius}mm}
thead th:last-child{border-top-right-radius:${t.tableRadius}mm}
td{border-bottom-color:${t.line}}
${t.zebra ? `tbody tr:nth-child(even) td{background:${t.tint}}` : ''}
.callout{background:${t.tint};color:${t.ink};border-left-width:${t.calloutBorder}px;border-radius:0 ${t.calloutRadius}px ${t.calloutRadius}px 0}
.callout.caution{border-left-color:${t.warn};background:${c.warningSoft};color:${t.ink}}
.fig .mark{border-color:${kit.accent}}
`;
}
