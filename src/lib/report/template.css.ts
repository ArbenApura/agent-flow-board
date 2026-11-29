// THE STYLESHEET OF A REPORT AND THE FUNCTION THAT LAYS ITS PAGES OUT (AFB-20261128-1144)
// A report is light only, on A4 or Letter paper (AFB-20261129-0041). The content is written as one flow of blocks; the layout function, run in the page by the
// bridge, moves the blocks into fixed page boxes, so the PDF and the page pictures both come from the same boxes and a page
// number is ordinary text. The stylesheet and the function live together because the function reads the stylesheet's classes.

// IMPORTED TYPES
import type { ReportKit } from './html';
import type { ReportPaper } from './spec';
// IMPORTED CONSTANTS
import { REPORT_COLOURS } from '../theme/report';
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
	const flow = document.getElementById('flow');
	if (!flow) return { pages: 0, wide: 0, overflow: 0, broken: 0, fonts: [], cut: 0 };
	const d = document.body.dataset;
	const mm = (n) => (Number(n) * 96) / 25.4;
	const usable = mm(Number(d.pageHeight) - Number(d.pageTop) - Number(d.pageBottom));
	const blocks = Array.from(flow.children);
	const heightOf = (el) => {
		const s = getComputedStyle(el);
		return el.getBoundingClientRect().height + parseFloat(s.marginTop) + parseFloat(s.marginBottom);
	};
	const sizes = blocks.map(heightOf);
	const pages = [];
	let page = null;
	let used = 0;
	const open = () => {
		page = document.createElement('div');
		page.className = 'page';
		document.body.appendChild(page);
		pages.push(page);
		used = 0;
	};
	open();
	for (let i = 0; i < blocks.length; i++) {
		const el = blocks[i];
		// The band bleeds into the top margin, so that much of it costs no room
		const need = el.classList.contains('band') ? Math.max(0, sizes[i] - mm(d.pageTop)) : sizes[i];
		// A heading takes its next block with it, so it never ends a page
		const together = el.classList.contains('h') && i + 1 < blocks.length ? need + sizes[i + 1] : need;
		if (used > 0 && used + together > usable) open();
		page.appendChild(el);
		used += need;
	}
	flow.remove();
	pages.forEach((p, i) => {
		const foot = document.createElement('div');
		foot.className = 'foot';
		const left = document.createElement('span');
		left.textContent = d.footer || '';
		const right = document.createElement('span');
		// The page label comes in the report's language and holds {n} and {total}
		right.textContent = (d.pageLabel || 'Page {n} of {total}').replace('{n}', String(i + 1)).replace('{total}', String(pages.length));
		foot.append(left, right);
		p.appendChild(foot);
	});
	const wide = Array.from(document.querySelectorAll('.page .b')).filter((e) => e.scrollWidth > e.clientWidth + 1).length;
	const overflow = pages.filter((p) => p.scrollHeight > p.clientHeight + 1).length;
	const broken = Array.from(document.images).filter((im) => !im.complete || im.naturalWidth === 0).length;
	const fonts = Array.from(document.fonts).filter((f) => f.status === 'error').map((f) => f.family);
	// A tall picture is cut to one page from its top: a mark that sits below the cut is not seen, though its legend line is
	const cut = Array.from(document.querySelectorAll('.fig .mark')).filter((m) => {
		const shot = m.closest('.shot');
		return shot ? m.getBoundingClientRect().top >= shot.getBoundingClientRect().bottom - 1 : false;
	}).length;
	return { pages: pages.length, wide, overflow, broken, fonts, cut };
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
.b{margin:0 0 4mm;overflow-wrap:anywhere}
.band{margin:-${p.top}mm -${p.side}mm 8mm;padding:${p.top}mm ${p.side}mm 9mm;background:${kit.accent};color:${kit.accentInk}}
#flow>.band{margin-top:0}
.band .logo{display:block;height:11mm;max-width:50mm;object-fit:contain;object-position:left;margin:0 0 6mm;border-radius:2mm}
.band h1{font-family:'Bricolage Grotesque','Poppins',sans-serif;font-size:24pt;line-height:1.15;font-weight:700;margin:0 0 3mm}
.band .lead{font-size:11.5pt;line-height:1.45;margin:0 0 4mm;max-width:150mm}
.band .meta{font-size:8.5pt;opacity:.92}
h2.h{font-family:'Bricolage Grotesque','Poppins',sans-serif;font-size:14.5pt;line-height:1.25;font-weight:700;margin:5mm 0 3mm;display:flex;align-items:baseline;gap:3mm}
h2.h .num{flex:none;font-family:'Geist Mono',monospace;font-size:10pt;font-weight:600;color:${kit.accentText}}
p.note{font-size:8.5pt;color:${c.muted}}
table{width:100%;border-collapse:collapse;font-size:9.5pt;font-variant-numeric:tabular-nums}
th{background:${kit.accent};color:${kit.accentInk};text-align:left;font-weight:600;padding:2.2mm 3mm}
td{padding:2.2mm 3mm;border-bottom:1px solid ${c.line};vertical-align:top}
td:first-child{font-weight:500}
td.now{font-weight:600;color:${kit.accentText}}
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
`.trim();
}
