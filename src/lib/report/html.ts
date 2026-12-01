// THE HTML OF A REPORT (AFB-20261128-1144)
// A pure function: a parsed spec, the project's kit and the pictures of its figures in, one HTML page out. The page has no
// script and forbids any. Every string of the spec is agent-written and is escaped; a colour or a logo is used only when it
// has the exact form the board itself makes. The bridge opens this page, lays its pages out and prints it.

// IMPORTED TYPES
import type { ReportBlock, ReportLook, ReportMark, ReportSpec } from './spec';
// IMPORTED CONSTANTS
import { REPORT_COLOURS, REPORT_DEFAULT_ACCENT } from '../theme/report';
import { STATUS_TABLE_HEADERS_EN } from './spec';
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
	/** The project's report theme as the template uses it (AFB-20261201-0048). None keeps the board's own look. */
	theme?: ThemeLook;
};
/** The parts of a report theme the stylesheet reads, every value already checked (src/lib/report/theme.ts). */
export type ThemeLook = {
	name: string;
	ink: string;
	tint: string;
	line: string;
	accent: string;
	warn: string;
	headerStyle: 'solid' | 'light-hero' | 'minimal';
	rule: 'none' | 'primary' | 'gradient';
	headingFont: string | null;
	headingWeight: number;
	bodyFont: string | null;
	bodyWeight: number;
	fontFaces: { family: string; weight: number; src: string; format: string }[];
	logoHeightMm: number;
	logoClearMm: number;
	numberShape: 'plain' | 'square' | 'circle';
	numberFill: string;
	tableHeaderFill: string;
	zebra: boolean;
	tableRadius: number;
	calloutRadius: number;
	calloutBorder: number;
	showPageNumber: boolean;
};
/** The picture of one figure: the id the bridge asks for, and the markers kept with the picture when the figure reuses them. */
export type ReportFigure = { id: string; marks?: ReportMark[] };

// -- CONSTANTS -- //

const HEX = /^#[0-9a-f]{6}$/i;
/** A logo is a data address the board made, or a file of the project's theme that the bridge hands the page. */
const LOGO =
	/^(?:data:image\/(?:png|jpeg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=]+|assets\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const FAMILY = /^[A-Za-z0-9][A-Za-z0-9 -]{0,63}$/;
const ASSET_SRC = /^assets\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FORMATS = ['woff2', 'woff', 'truetype', 'opentype'];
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
		footer: kit.footer.trim(),
		...(kit.theme ? { theme: safeTheme(kit.theme) } : {})
	};
}

/**
 * A theme look whose every value has the exact form the stylesheet may print: six digit colours, font names of letters,
 * digits, spaces and dashes, file addresses of the theme's own assets and bounded numbers. A value of any other form
 * falls back to the board's own, so nothing in a theme can reach the CSS as code.
 */
function safeTheme(t: ThemeLook): ThemeLook {
	const colour = (v: string, fallback: string) => (HEX.test(v) ? v : fallback);
	const family = (v: string | null) => (v && FAMILY.test(v) ? v : null);
	const num = (v: number, lo: number, hi: number, fallback: number) =>
		Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
	const one = <T extends string>(v: T, allowed: readonly T[], fallback: T) =>
		allowed.includes(v) ? v : fallback;
	return {
		name: t.name,
		ink: colour(t.ink, REPORT_COLOURS.ink),
		tint: colour(t.tint, REPORT_COLOURS.raised),
		line: colour(t.line, REPORT_COLOURS.line),
		accent: colour(t.accent, REPORT_DEFAULT_ACCENT.accent),
		warn: colour(t.warn, REPORT_COLOURS.warning),
		headerStyle: one(t.headerStyle, ['solid', 'light-hero', 'minimal'], 'solid'),
		rule: one(t.rule, ['none', 'primary', 'gradient'], 'none'),
		headingFont: family(t.headingFont),
		headingWeight: num(t.headingWeight, 100, 900, 700),
		bodyFont: family(t.bodyFont),
		bodyWeight: num(t.bodyWeight, 100, 900, 400),
		fontFaces: t.fontFaces.filter(
			(f) => FAMILY.test(f.family) && ASSET_SRC.test(f.src) && FORMATS.includes(f.format)
		),
		logoHeightMm: num(t.logoHeightMm, 8, 30, 14),
		logoClearMm: num(t.logoClearMm, 0, 10, 4),
		numberShape: one(t.numberShape, ['plain', 'square', 'circle'], 'plain'),
		numberFill: colour(t.numberFill, REPORT_DEFAULT_ACCENT.accent),
		tableHeaderFill: colour(t.tableHeaderFill, REPORT_DEFAULT_ACCENT.accent),
		zebra: t.zebra === true,
		tableRadius: num(t.tableRadius, 0, 4, 0),
		calloutRadius: num(t.calloutRadius, 0, 16, 6),
		calloutBorder: num(t.calloutBorder, 0, 6, 4),
		showPageNumber: t.showPageNumber !== false
	};
}

/** A number as a CSS percent with at most two decimals. The number was range checked by the spec. */
const pct = (n: number) => `${Math.round(Math.min(100, Math.max(0, n)) * 100) / 100}%`;

const row = (cells: string[], tag: 'td' | 'th', classes: string[] = []) =>
	`<tr>${cells.map((c, i) => `<${tag}${classes[i] ? ` class="${classes[i]}"` : ''}>${escapeHtml(c)}</${tag}>`).join('')}</tr>`;

/**
 * The width of each column of a table, in percent: the block's own widths scaled to fill the page, else the document's
 * first column with the rest shared evenly, else the default of the table's kind. Tables of one shape therefore line up.
 */
export function columnWidths(
	columns: number,
	kind: 'table' | 'before-now' | 'status-table',
	own: number[] | undefined,
	firstColumn: number | undefined
): number[] {
	if (own && own.length === columns) {
		const sum = own.reduce((a, b) => a + b, 0);
		return own.map((w) => (w / sum) * 100);
	}
	if (kind === 'status-table') {
		const first = firstColumn ?? 34;
		// The status column holds one pill; "Done differently" fits in a fifth of the page
		return [first, 20, 100 - first - 20];
	}
	const first = firstColumn ?? (columns === 2 ? 30 : kind === 'before-now' ? 30 : 100 / columns);
	const rest = (100 - first) / (columns - 1);
	return [first, ...Array.from({ length: columns - 1 }, () => rest)];
}

/** The colgroup of a table. The widths are numbers this file computed, so they are written as they are. */
const colgroup = (widths: number[]) =>
	`<colgroup>${widths.map((w) => `<col style="width:${Math.round(w * 100) / 100}%">`).join('')}</colgroup>`;

/** Where a block sits, for the messages of the layout: its JSON path and its section. */
type Place = { path: string; section: string };
const placeAttrs = (p: Place) =>
	` data-path="${escapeHtml(p.path)}" data-section="${escapeHtml(p.section)}"`;

function figureHtml(
	block: Extract<ReportBlock, { type: 'figure' }>,
	figures: Record<string, ReportFigure>,
	at: string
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
	return `<figure class="b fig"${at}><div class="shot"><div class="inner"><img src="pictures/${figure.id}" alt="">${boxes}</div></div>${caption}${legend}</figure>`;
}

function blockHtml(
	block: ReportBlock,
	figures: Record<string, ReportFigure>,
	look: ReportLook,
	place: Place,
	firstColumn: number | undefined
): string {
	const at = placeAttrs(place);
	switch (block.type) {
		case 'p':
			return `<p class="b"${at}>${escapeHtml(block.text)}</p>`;
		case 'note':
			return `<p class="b note"${at}>${escapeHtml(block.text)}</p>`;
		case 'before-now':
			return `<table class="b"${at}>${colgroup(columnWidths(3, 'before-now', block.widths, firstColumn))}<thead>${row(['', look.labels.before, look.labels.now], 'th')}</thead><tbody>${block.rows.map((r) => row([r.detail, r.before, r.now], 'td', ['', '', 'now'])).join('')}</tbody></table>`;
		case 'table':
			return `<table class="b"${at}>${colgroup(columnWidths(block.headers.length, 'table', block.widths, firstColumn))}<thead>${row(block.headers, 'th')}</thead><tbody>${block.rows.map((r) => row(r, 'td')).join('')}</tbody></table>`;
		case 'status-table': {
			const headers = block.headers ?? [...STATUS_TABLE_HEADERS_EN];
			// The status prints as its word on a tint, so it is never told by colour alone
			const rows = block.rows
				.map(
					(r) =>
						`<tr><td>${escapeHtml(r.label)}</td><td><span class="pill ${r.status}">${escapeHtml(look.labels.status[r.status])}</span></td><td>${escapeHtml(r.evidence)}</td></tr>`
				)
				.join('');
			return `<table class="b status"${at}>${colgroup(columnWidths(3, 'status-table', block.widths, firstColumn))}<thead>${row(headers, 'th')}</thead><tbody>${rows}</tbody></table>`;
		}
		case 'points':
			return `<ol class="b points"${at}>${block.items.map((i) => `<li>${escapeHtml(i)}</li>`).join('')}</ol>`;
		case 'callout':
			return `<div class="b callout${block.tone === 'caution' ? ' caution' : ''}"${at}>${block.title ? `<strong>${escapeHtml(block.title)}</strong>` : ''}${escapeHtml(block.text)}</div>`;
		case 'figure':
			return figureHtml(block, figures, at);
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
	const firstColumn = spec.tableStyle?.firstColumn;
	const sections = spec.sections
		.map((s, si) => {
			const heading = `<h2 class="b h"${placeAttrs({ path: `sections[${si}]`, section: s.id })}><span class="num">${String(si + 1).padStart(2, '0')}</span><span>${escapeHtml(s.title)}</span></h2>`;
			const blocks = s.blocks
				.map((b, bi) =>
					blockHtml(
						b,
						figures,
						look,
						{ path: `sections[${si}].blocks[${bi}]`, section: s.id },
						firstColumn
					)
				)
				.join('');
			return heading + blocks;
		})
		.join('');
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
<body data-footer="${escapeHtml(kit.footer)}" data-page-label="${escapeHtml(look.labels.page)}" data-page-number="${kit.theme && !kit.theme.showPageNumber ? 'off' : 'on'}" data-page-width="${p.width}" data-page-height="${p.height}" data-page-top="${p.top}" data-page-bottom="${p.bottom}">
<div id="flow">${band}${sections}</div>
</body>
</html>`;
}
