// THE HTML OF A REPORT (AFB-20261128-1144)
// A pure function: a parsed spec, the project's kit and the pictures of its figures in, one HTML page out. The page has no
// script and forbids any. Every string of the spec is agent-written and is escaped; a colour or a logo is used only when it
// has the exact form the board itself makes. The bridge opens this page, lays its pages out and prints it.

// IMPORTED TYPES
import type { ReportBlock, ReportLook, ReportMark, ReportSpec } from './spec';
// IMPORTED CONSTANTS
import { REPORT_DEFAULT_ACCENT } from '../theme/report';
import { REPORT_SECTIONS } from './spec';
// IMPORTED MODULES
import { generatePalette } from '../theme/palette';
import { reportFontCss } from './fonts';
import { reportLook } from './spec';
import { reportCss, reportPage } from './template.css';

// -- TYPES -- //

/** The look of one project's reports: what the board already holds, and the two lines the project sets. */
export type ReportKit = {
	/** The project's logo, else the organisation's, as a data address. Null prints none. */
	logo: string | null;
	accent: string;
	accentInk: string;
	accentSoft: string;
	accentText: string;
	/** The line under the title. Empty prints nothing. */
	byline: string;
	/** The line at the bottom of each page. Empty prints nothing. */
	footer: string;
};
/** The picture of one figure: the id the bridge asks for, and the markers kept with the picture when the figure reuses them. */
export type ReportFigure = { id: string; marks?: ReportMark[] };

// -- CONSTANTS -- //

const HEX = /^#[0-9a-f]{6}$/i;
const LOGO = /^data:image\/(?:png|jpeg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=]+$/;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// -- FUNCTIONS -- //

/** Text made safe for an element or a quoted attribute. */
export const escapeHtml = (s: string) =>
	s
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#39;');

/** A kit whose colours are all six digit colours, falling back to the app's own accent for any that is not. */
export function safeKit(kit: ReportKit): ReportKit {
	const colour = (value: string, fallback: string) => (HEX.test(value) ? value : fallback);
	return {
		logo: kit.logo && LOGO.test(kit.logo) ? kit.logo : null,
		accent: colour(kit.accent, REPORT_DEFAULT_ACCENT.accent),
		accentInk: colour(kit.accentInk, REPORT_DEFAULT_ACCENT.accentInk),
		accentSoft: colour(kit.accentSoft, REPORT_DEFAULT_ACCENT.accentSoft),
		accentText: colour(kit.accentText, REPORT_DEFAULT_ACCENT.accentText),
		byline: kit.byline.trim(),
		footer: kit.footer.trim()
	};
}

/** A number as a CSS percent with at most two decimals. The number was range checked by the spec. */
const pct = (n: number) => `${Math.round(Math.min(100, Math.max(0, n)) * 100) / 100}%`;

const row = (cells: string[], tag: 'td' | 'th', classes: string[] = []) =>
	`<tr>${cells.map((c, i) => `<${tag}${classes[i] ? ` class="${classes[i]}"` : ''}>${escapeHtml(c)}</${tag}>`).join('')}</tr>`;

function figureHtml(
	block: Extract<ReportBlock, { type: 'figure' }>,
	figures: Record<string, ReportFigure>
): string {
	const figure = figures[block.screen];
	if (!figure || !ID.test(figure.id))
		throw new Error(`The figure names the screen ${block.screen}, which has no picture.`);
	const marks = [...(block.marks === 'screens' ? (figure.marks ?? []) : block.marks)].sort(
		(a, b) => a.n - b.n
	);
	const boxes = marks
		.map(
			(m) =>
				// THE PLACE OF A MARK IS A PERCENT OF THE PICTURE, SO IT IS AN INLINE STYLE
				// A mark at the top or left edge keeps its number inside the box, where the picture's frame cannot cut it off
				`<span class="mark${m.x < 3 || m.y < 3 ? ' edge' : ''}" style="left:${pct(m.x)};top:${pct(m.y)};width:${pct(m.w)};height:${pct(m.h)}"><b>${m.n}</b></span>`
		)
		.join('');
	const legend = marks.length
		? `<ol class="legend">${marks.map((m) => `<li><span class="n">${m.n}</span><span>${escapeHtml(m.label)}</span></li>`).join('')}</ol>`
		: '';
	const caption = block.caption ? `<figcaption>${escapeHtml(block.caption)}</figcaption>` : '';
	return `<figure class="b fig"><div class="shot"><div class="inner"><img src="pictures/${figure.id}" alt="">${boxes}</div></div>${caption}${legend}</figure>`;
}

function blockHtml(
	block: ReportBlock,
	figures: Record<string, ReportFigure>,
	look: ReportLook
): string {
	switch (block.type) {
		case 'p':
			return `<p class="b">${escapeHtml(block.text)}</p>`;
		case 'note':
			return `<p class="b note">${escapeHtml(block.text)}</p>`;
		case 'before-now':
			return `<table class="b"><thead>${row(['', look.labels.before, look.labels.now], 'th')}</thead><tbody>${block.rows.map((r) => row([r.detail, r.before, r.now], 'td', ['', '', 'now'])).join('')}</tbody></table>`;
		case 'table':
			return `<table class="b"><thead>${row(block.headers, 'th')}</thead><tbody>${block.rows.map((r) => row(r, 'td')).join('')}</tbody></table>`;
		case 'points':
			return `<ol class="b points">${block.items.map((i) => `<li>${escapeHtml(i)}</li>`).join('')}</ol>`;
		case 'callout':
			return `<div class="b callout${block.tone === 'caution' ? ' caution' : ''}">${block.title ? `<strong>${escapeHtml(block.title)}</strong>` : ''}${escapeHtml(block.text)}</div>`;
		case 'figure':
			return figureHtml(block, figures);
	}
}

/**
 * The whole page of a report. `figures` maps each screen slug a figure names to its picture; a figure whose screen is
 * missing throws, so the caller checks first and answers a plain refusal.
 */
export function reportHtml(
	spec: ReportSpec,
	rawKit: ReportKit,
	figures: Record<string, ReportFigure>,
	fontCss?: string
): string {
	const look = reportLook(spec);
	// A colour of the person's own goes through the board's palette generator, so every pair stays readable (AA)
	const palette = look.colour === 'org' ? null : generatePalette(look.colour).light;
	const kit = safeKit(
		palette
			? {
					...rawKit,
					accent: palette.accent,
					accentInk: palette.accentInk,
					accentSoft: palette.accentSoft,
					accentText: palette.accentText
				}
			: rawKit
	);
	const meta = [spec.date, kit.byline].filter(Boolean).map(escapeHtml).join(' · ');
	const band = `<header class="b band">${kit.logo ? `<img class="logo" src="${escapeHtml(kit.logo)}" alt="">` : ''}<h1>${escapeHtml(spec.title)}</h1><p class="lead">${escapeHtml(spec.summary)}</p><div class="meta">${meta}</div></header>`;
	let number = 0;
	const sections = REPORT_SECTIONS.map((s) => {
		const blocks = spec.sections[s.key];
		if (blocks.length === 0) return '';
		number++;
		return `<h2 class="b h"><span class="num">${String(number).padStart(2, '0')}</span><span>${escapeHtml(look.headings[s.key])}</span></h2>${blocks.map((b) => blockHtml(b, figures, look)).join('')}`;
	}).join('');
	const p = reportPage(look.paper);
	return `<!doctype html>
<html lang="${escapeHtml(look.lang)}">
<head>
<meta charset="utf-8">
<meta http-equiv="content-security-policy" content="default-src 'none'; img-src 'self' data:; font-src 'self'; style-src 'unsafe-inline'; script-src 'none'; base-uri 'none'; form-action 'none'">
<title>${escapeHtml(spec.title)}</title>
<style>
${fontCss ?? reportFontCss()}
${reportCss(kit, p)}
</style>
</head>
<body data-footer="${escapeHtml(kit.footer)}" data-page-label="${escapeHtml(look.labels.page)}" data-page-width="${p.width}" data-page-height="${p.height}" data-page-top="${p.top}" data-page-bottom="${p.bottom}">
<div id="flow">${band}${sections}</div>
</body>
</html>`;
}
