// THE REPORT THEME OF A PROJECT (AFB-20261201-0048)
// A project defines its brand once (colours, fonts, logo, header, footer, table and voice) and every report of the project
// prints in it, with no styling in the report itself. A theme is a closed set: colours are six digit colours, font names a
// strict pattern, every number bounded and every string printed escaped, so nothing in it can reach the CSS or the HTML as
// code. Fonts and the logo are files of the project's asset store, named by id, never embedded in a theme or a report.
// Pure code: the board checks and stores a theme, and the same rules turn it into the look of a report.

// IMPORTED TYPES
import type { ReportKit } from './html';
// IMPORTED CONSTANTS
import { REPORT_COLOURS, REPORT_DEFAULT_ACCENT } from '../theme/report';
import { REPORT_LANGUAGES, primaryLanguage } from './spec';
// IMPORTED DEP-MODULES
import { z } from 'zod';
// IMPORTED MODULES
import {
	AA_TEXT,
	AA_UI,
	adjustForContrast,
	contrast,
	generatePalette,
	luminance
} from '../theme/palette';

// -- CONSTANTS -- //

const HEX = /^#[0-9a-f]{6}$/i;
/** A font family name: letters, digits, spaces and dashes only, so it can never close a CSS string or rule. */
export const FONT_FAMILY = /^[A-Za-z0-9][A-Za-z0-9 -]{0,63}$/;
const ASSET_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A stored theme as JSON text is at most this long. */
export const MAX_THEME_CHARS = 16 * 1024;
/** The page a report prints on is white; every text colour is checked against it. */
const PAGE = REPORT_COLOURS.page;
/** Text on a filled header or table header is white unless the theme says otherwise. */
const ON_FILL = REPORT_COLOURS.page;

export const THEME_HEADER_STYLES = ['solid', 'light-hero', 'minimal'] as const;
export const THEME_RULES = ['none', 'primary', 'gradient'] as const;
export const THEME_FILLS = ['primary', 'accent', 'ink'] as const;
export const THEME_NUMBER_SHAPES = ['plain', 'square', 'circle'] as const;

// -- SCHEMAS -- //

const hex = z
	.string()
	.trim()
	.regex(HEX, 'A colour is six digits written with a # sign, such as the colour of a page.')
	.transform((s) => s.toLowerCase());
const assetId = z.string().regex(ASSET_ID, 'Name a file of the project by its id.');
const words = (max: number) => z.string().trim().min(1).max(max);

const font = z
	.object({
		family: z
			.string()
			.trim()
			.regex(FONT_FAMILY, 'A font name uses letters, digits, spaces and dashes only.'),
		weight: z.number().int().min(100).max(900).default(400),
		/** The uploaded font files of this family: one file, or one for each range of letters. */
		assets: z.array(assetId).min(1).max(12)
	})
	.strict();

export const reportThemeSchema = z
	.object({
		name: words(60),
		colours: z
			.object({
				primary: hex,
				accent: hex,
				ink: hex,
				tint: hex,
				line: hex,
				warn: hex.optional(),
				danger: hex.optional()
			})
			.strict(),
		fonts: z.object({ heading: font.optional(), body: font.optional() }).strict().optional(),
		logo: z
			.object({
				asset: assetId,
				maxHeightMm: z.number().min(8).max(30).default(14),
				clearSpaceMm: z.number().min(0).max(10).default(4)
			})
			.strict()
			.optional(),
		header: z
			.object({
				style: z.enum(THEME_HEADER_STYLES).default('solid'),
				rule: z.enum(THEME_RULES).default('none')
			})
			.strict()
			.optional(),
		footer: z
			.object({
				left: z.string().trim().max(120).optional(),
				byline: z.string().trim().max(80).optional(),
				showPageNumber: z.boolean().default(true)
			})
			.strict()
			.optional(),
		sectionNumber: z
			.object({
				shape: z.enum(THEME_NUMBER_SHAPES).default('plain'),
				fill: z.enum(['primary', 'accent']).default('primary')
			})
			.strict()
			.optional(),
		table: z
			.object({
				headerFill: z.enum(THEME_FILLS).default('primary'),
				headerInk: hex.default(ON_FILL),
				zebra: z.boolean().default(false),
				radius: z.number().min(0).max(4).default(0)
			})
			.strict()
			.optional(),
		callout: z
			.object({
				radius: z.number().min(0).max(16).default(6),
				borderLeft: z.number().min(0).max(6).default(4)
			})
			.strict()
			.optional(),
		paper: z.enum(['a4', 'letter']).optional(),
		language: z
			.string()
			.trim()
			.refine((c) => (REPORT_LANGUAGES as readonly string[]).includes(primaryLanguage(c)), {
				message: 'A report theme names a language with Latin letters, such as en, sq or de.'
			})
			.optional(),
		voice: z
			.object({
				audienceDefault: z.enum(['client', 'team', 'general']).optional(),
				forbidSecondPerson: z.boolean().default(false),
				forbiddenWords: z.array(words(40)).max(50).default([])
			})
			.strict()
			.optional()
	})
	.strict();

// -- TYPES -- //

export type ReportTheme = z.infer<typeof reportThemeSchema>;
export type ReportThemeInput = z.input<typeof reportThemeSchema>;
/** One text and background pair the template prints, and whether it reads well enough. */
export type ThemePair = {
	name: string;
	fg: string;
	bg: string;
	min: number;
	ratio: number;
	ok: boolean;
};
/** A font file of a theme as the template loads it: its id and its type, read from its bytes when it was uploaded. */
export type ThemeFontFile = { id: string; mime: string };
/** The theme a report is built with: which one and which version, so a rebuild prints the same. */
export type ThemeUsed = { name: string; version: number };

// -- FUNCTIONS -- //

const fillOf = (t: ReportTheme, fill: (typeof THEME_FILLS)[number]) =>
	fill === 'ink' ? t.colours.ink : fill === 'accent' ? t.colours.accent : t.colours.primary;

/** Every text and background pair a theme makes the template print, each with its contrast. */
export function themePairs(t: ReportTheme): ThemePair[] {
	const table = t.table ?? { headerFill: 'primary' as const, headerInk: ON_FILL };
	const header = t.header?.style ?? 'solid';
	const number = t.sectionNumber ?? { shape: 'plain' as const, fill: 'primary' as const };
	const list: Omit<ThemePair, 'ratio' | 'ok'>[] = [
		{ name: 'Text on the page', fg: t.colours.ink, bg: PAGE, min: AA_TEXT },
		{
			name: 'Text on the tint (callouts, striped rows)',
			fg: t.colours.ink,
			bg: t.colours.tint,
			min: AA_TEXT
		},
		{
			name: 'Table header text on its fill',
			fg: table.headerInk ?? ON_FILL,
			bg: fillOf(t, table.headerFill ?? 'primary'),
			min: AA_TEXT
		},
		header === 'solid'
			? {
					name: 'Title on the header band',
					fg: table.headerInk ?? ON_FILL,
					bg: t.colours.primary,
					min: AA_TEXT
				}
			: header === 'light-hero'
				? { name: 'Title on the header band', fg: t.colours.ink, bg: t.colours.tint, min: AA_TEXT }
				: { name: 'Title on the page', fg: t.colours.ink, bg: PAGE, min: AA_TEXT },
		number.shape === 'plain'
			? {
					name: 'Section numbers on the page',
					fg: fillOf(t, number.fill ?? 'primary'),
					bg: PAGE,
					min: AA_TEXT
				}
			: {
					name: 'Section numbers on their shape',
					fg: table.headerInk ?? ON_FILL,
					bg: fillOf(t, number.fill ?? 'primary'),
					min: AA_TEXT
				},
		// The status pills print their word in fixed colours, so a status is never told by colour alone
		{
			name: 'Status: done',
			fg: REPORT_COLOURS.success,
			bg: REPORT_COLOURS.successSoft,
			min: AA_TEXT
		},
		{
			name: 'Status: done differently',
			fg: REPORT_COLOURS.info,
			bg: REPORT_COLOURS.infoSoft,
			min: AA_TEXT
		},
		{
			name: 'Status: not done',
			fg: REPORT_COLOURS.danger,
			bg: REPORT_COLOURS.dangerSoft,
			min: AA_TEXT
		},
		{
			name: 'Status: open',
			fg: REPORT_COLOURS.warning,
			bg: REPORT_COLOURS.warningSoft,
			min: AA_TEXT
		}
	];
	if (t.colours.warn)
		list.push({ name: 'Warning edge on the page', fg: t.colours.warn, bg: PAGE, min: AA_UI });
	if (t.colours.danger)
		list.push({ name: 'Danger colour on the page', fg: t.colours.danger, bg: PAGE, min: AA_UI });
	const seen = new Set<string>();
	return list
		.filter((p) => {
			const key = `${p.fg}|${p.bg}|${p.min}`;
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		})
		.map((p) => {
			const ratio = Math.round(contrast(p.fg, p.bg) * 100) / 100;
			return { ...p, ratio, ok: ratio >= p.min };
		});
}

/**
 * A theme whose pairs all read well enough: the theme itself when they do. With `adjust`, each failing pair's own colour
 * (the fill behind light text, the tint behind dark text, the ink, a number or an edge) is moved in lightness only, hue
 * kept, until it passes, and each move is named; without it, the failing pairs are answered and nothing is changed.
 */
export function guardTheme(
	theme: ReportTheme,
	adjust: boolean
): { theme: ReportTheme; failing: ThemePair[]; changed: string[] } {
	let t = structuredClone(theme);
	const changed: string[] = [];
	const move = (key: keyof ReportTheme['colours'], against: string, min: number, label: string) => {
		const was = t.colours[key];
		if (!was) return;
		const direction = luminance(was) <= luminance(against) ? 'darker' : 'lighter';
		const now = adjustForContrast(was, [against], min, direction);
		if (now !== was) {
			t = { ...t, colours: { ...t.colours, [key]: now } };
			changed.push(`${label}: ${String(key)} ${was} became ${now}`);
		}
	};
	if (adjust) {
		const ink = t.table?.headerInk ?? ON_FILL;
		// The fills behind the light text first, then the tint behind the dark text, then the ink on what is left
		move('primary', ink, AA_TEXT, 'Table header and band');
		if (t.table?.headerFill === 'accent' || t.sectionNumber?.fill === 'accent')
			move('accent', ink, AA_TEXT, 'Accent fill');
		move('tint', t.colours.ink, AA_TEXT, 'Tint');
		move('ink', t.colours.tint, AA_TEXT, 'Text');
		move('ink', PAGE, AA_TEXT, 'Text');
		if ((t.sectionNumber?.shape ?? 'plain') === 'plain')
			move(t.sectionNumber?.fill ?? 'primary', PAGE, AA_TEXT, 'Section numbers');
		move('warn', PAGE, AA_UI, 'Warning edge');
		move('danger', PAGE, AA_UI, 'Danger colour');
	}
	return { theme: t, failing: themePairs(t).filter((p) => !p.ok), changed };
}

/** Parses a theme a person sent: the closed set first, then its size as stored text. Throws a Zod error with paths. */
export function parseReportTheme(raw: unknown): ReportTheme {
	const theme = reportThemeSchema.parse(raw);
	if (JSON.stringify(theme).length > MAX_THEME_CHARS)
		throw new z.ZodError([
			{
				code: 'custom',
				path: [],
				message: `The theme is longer than ${MAX_THEME_CHARS.toLocaleString('en')} characters.`,
				input: undefined
			}
		]);
	return theme;
}

/** Every asset id a theme names, with the kind it must be. */
export function themeAssets(t: ReportTheme): { id: string; kind: 'logo' | 'font' }[] {
	const out: { id: string; kind: 'logo' | 'font' }[] = [];
	if (t.logo) out.push({ id: t.logo.asset, kind: 'logo' });
	for (const f of [t.fonts?.heading, t.fonts?.body])
		for (const id of f?.assets ?? []) out.push({ id, kind: 'font' });
	return out;
}

/** The CSS format name of a font file, from its type. */
const fontFormat = (mime: string) =>
	mime === 'font/woff2'
		? 'woff2'
		: mime === 'font/woff'
			? 'woff'
			: mime === 'font/otf'
				? 'opentype'
				: 'truetype';

/**
 * The look of a report with its theme applied, as the kit the template takes. The order is: the report's own style (its
 * colour), then the project's theme, then the organisation's colour and logo with the project's byline and footer (`base`,
 * what every report had before themes), then the board's defaults. `files` gives each font file's type.
 */
export function themedKit(
	base: ReportKit,
	theme: ReportTheme | null,
	files: Record<string, ThemeFontFile>,
	styleColour: string | null
): ReportKit {
	if (!theme) return base;
	const c = theme.colours;
	const headerInk = theme.table?.headerInk ?? ON_FILL;
	// A colour of the report's own wins over the theme's primary, through the palette generator so it stays readable
	const own = styleColour ? generatePalette(styleColour).light : null;
	const primary = own?.accent ?? c.primary;
	const tint = own?.accentSoft ?? c.tint;
	// Text in the primary colour (a number, a "now" cell) falls back to the ink when the primary is too light to read
	const primaryText =
		contrast(primary, PAGE) >= AA_TEXT && contrast(primary, tint) >= AA_TEXT ? primary : c.ink;
	const faces = (f: ReportTheme['fonts'], which: 'heading' | 'body') => {
		const one = f?.[which];
		if (!one) return [];
		return one.assets
			.filter((id) => files[id])
			.map((id) => ({
				family: one.family,
				weight: one.weight,
				src: `assets/${id}`,
				format: fontFormat(files[id].mime)
			}));
	};
	const fill = (which: (typeof THEME_FILLS)[number]) =>
		which === 'primary' ? primary : which === 'accent' ? c.accent : c.ink;
	return {
		...base,
		logo: theme.logo ? `assets/${theme.logo.asset}` : base.logo,
		accent: primary,
		accentInk: headerInk,
		accentSoft: tint,
		accentText: primaryText,
		byline: theme.footer?.byline ?? base.byline,
		footer: theme.footer?.left ?? base.footer,
		theme: {
			name: theme.name,
			ink: c.ink,
			tint,
			line: c.line,
			accent: c.accent,
			warn: c.warn ?? REPORT_COLOURS.warning,
			headerStyle: theme.header?.style ?? 'solid',
			rule: theme.header?.rule ?? 'none',
			headingFont: theme.fonts?.heading?.family ?? null,
			headingWeight: theme.fonts?.heading?.weight ?? 700,
			bodyFont: theme.fonts?.body?.family ?? null,
			bodyWeight: theme.fonts?.body?.weight ?? 400,
			fontFaces: [...faces(theme.fonts, 'heading'), ...faces(theme.fonts, 'body')],
			logoHeightMm: theme.logo?.maxHeightMm ?? 14,
			logoClearMm: theme.logo?.clearSpaceMm ?? 4,
			numberShape: theme.sectionNumber?.shape ?? 'plain',
			numberFill: fill(theme.sectionNumber?.fill ?? 'primary'),
			tableHeaderFill: fill(theme.table?.headerFill ?? 'primary'),
			zebra: theme.table?.zebra ?? false,
			tableRadius: theme.table?.radius ?? 0,
			calloutRadius: theme.callout?.radius ?? 6,
			calloutBorder: theme.callout?.borderLeft ?? 4,
			showPageNumber: theme.footer?.showPageNumber ?? true
		}
	};
}

/** The font families a themed report may embed besides the board's own, for the stray font check of the bridge. */
export function themeFamilies(theme: ReportTheme | null): string[] {
	return [theme?.fonts?.heading?.family, theme?.fonts?.body?.family].filter(
		(f): f is string => !!f
	);
}

/** A sample theme of the shape a person starts from: the organisation's colour, the board's fonts and no logo. */
export function starterTheme(name: string, seed: string | null): ReportThemeInput {
	const p = generatePalette(seed && HEX.test(seed) ? seed : REPORT_DEFAULT_ACCENT.accent).light;
	return {
		name: name.slice(0, 60) || 'Report theme',
		colours: {
			primary: p.accent,
			accent: p.accentText,
			ink: REPORT_COLOURS.ink,
			tint: p.accentSoft,
			line: REPORT_COLOURS.line
		},
		header: { style: 'solid', rule: 'none' },
		table: { headerFill: 'primary', headerInk: p.accentInk, zebra: false, radius: 0 }
	};
}
