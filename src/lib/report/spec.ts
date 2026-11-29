// THE REPORT SPEC: WHAT AN AGENT WRITES TO GET A PLAN'S PDF REPORT (AFB-20261128-1144)
// One fixed shape of five sections, each a short list of blocks. The agent writes only the words and the marks of a figure;
// the template, the look and the pages come from the board. Every string is agent-written, so it is untrusted text.

// IMPORTED CONSTANTS
import { PRESETS } from '../theme/presets';
// IMPORTED DEP-MODULES
import { z } from 'zod';

// -- CONSTANTS -- //

/**
 * The languages a report may be written in: the ones whose letters the report fonts carry (Latin and Latin Extended).
 * A language in another script would print in whatever font the printing machine has, so it is refused (AFB-20261129-0041).
 */
export const REPORT_LANGUAGES = [
	'af',
	'az',
	'bs',
	'ca',
	'cs',
	'cy',
	'da',
	'de',
	'en',
	'es',
	'et',
	'eu',
	'fi',
	'fo',
	'fr',
	'ga',
	'gl',
	'hr',
	'hu',
	'id',
	'is',
	'it',
	'lb',
	'lt',
	'lv',
	'ms',
	'mt',
	'nb',
	'nl',
	'nn',
	'no',
	'pl',
	'pt',
	'rm',
	'ro',
	'sk',
	'sl',
	'sq',
	'sv',
	'sw',
	'tl',
	'tr'
] as const;

/** The paper sizes of a report, in millimetres. */
export const REPORT_PAPERS = {
	a4: { width: 210, height: 297 },
	letter: { width: 215.9, height: 279.4 }
} as const;

export type ReportPaper = keyof typeof REPORT_PAPERS;

/** The words a report prints around the agent's own text, in English; another language brings its own. */
export const REPORT_LABELS_EN = {
	before: 'Before',
	now: 'Now',
	page: 'Page {n} of {total}'
} as const;

const LANGUAGE_CODE = /^[a-z]{2,3}(-[a-z0-9]{2,8}){0,3}$/i;
const HEX_COLOUR = /^#[0-9a-f]{6}$/i;

/** The five sections of every report, in reading order. A section with no blocks is left out of the PDF. */
export const REPORT_SECTIONS = [
	{ key: 'summary', title: 'Summary' },
	{ key: 'changed', title: 'What changed' },
	{ key: 'looks', title: 'How it looks' },
	{ key: 'checked', title: 'How it was checked' },
	{ key: 'notes', title: 'Good to know' }
] as const;

export const REPORT_LIMITS = {
	/** The whole spec as JSON text. */
	specChars: 60_000,
	blocksPerSection: 8,
	tableRows: 14,
	tableColumns: 5,
	points: 8,
	figures: 8,
	marks: 9,
	paragraphChars: 1200,
	cellChars: 240
} as const;

/** The longest byline and footer line a project may set for its reports. */
export const REPORT_BYLINE_MAX = 80;
export const REPORT_FOOTER_MAX = 120;

/** A short slug that names a screen of the plan, the same form the Screens tab uses. */
const SCREEN_SLUG = /^[a-z0-9][a-z0-9._-]{0,59}$/;

// -- SCHEMAS -- //

const text = (max: number) => z.string().trim().min(1).max(max);
const cell = z.string().trim().max(REPORT_LIMITS.cellChars);
const percent = z.number().min(0).max(100);

/** One numbered box on a figure: where it is, in percent of the picture, and what it points at. */
export const reportMark = z
	.object({
		n: z.number().int().min(1).max(REPORT_LIMITS.marks),
		x: percent,
		y: percent,
		w: percent.min(1),
		h: percent.min(1),
		label: text(160)
	})
	.strict()
	.refine((m) => m.x + m.w <= 100.5 && m.y + m.h <= 100.5, {
		message: 'A mark must stay inside the picture (x + w and y + h are at most 100).'
	});

export const reportBlock = z.discriminatedUnion('type', [
	z.object({ type: z.literal('p'), text: text(REPORT_LIMITS.paragraphChars) }).strict(),
	z.object({ type: z.literal('note'), text: text(400) }).strict(),
	z
		.object({
			type: z.literal('before-now'),
			rows: z
				.array(z.object({ detail: text(120), before: cell, now: cell }).strict())
				.min(1)
				.max(REPORT_LIMITS.tableRows)
		})
		.strict(),
	z
		.object({
			type: z.literal('table'),
			headers: z.array(text(60)).min(2).max(REPORT_LIMITS.tableColumns),
			rows: z
				.array(z.array(cell).min(2).max(REPORT_LIMITS.tableColumns))
				.min(1)
				.max(REPORT_LIMITS.tableRows)
		})
		.strict()
		.refine((t) => t.rows.every((r) => r.length === t.headers.length), {
			message: 'Every row of a table has as many cells as the table has headers.'
		}),
	z
		.object({
			type: z.literal('points'),
			items: z.array(text(400)).min(1).max(REPORT_LIMITS.points)
		})
		.strict(),
	z
		.object({
			type: z.literal('callout'),
			tone: z.enum(['takeaway', 'caution']).default('takeaway'),
			title: text(80).optional(),
			text: text(600)
		})
		.strict(),
	z
		.object({
			type: z.literal('figure'),
			/** The slug of one of the plan's own screens, as the Screens tab names it. */
			screen: z.string().regex(SCREEN_SLUG, 'Name a screen of this plan by its slug.'),
			caption: text(200).optional(),
			/** The report's own marks, or the word "screens" to reuse the markers kept with the picture. */
			marks: z
				.union([z.literal('screens'), z.array(reportMark).max(REPORT_LIMITS.marks)])
				.default([])
		})
		.strict()
]);

const blocks = z.array(reportBlock).max(REPORT_LIMITS.blocksPerSection).default([]);

/** How a report looks and which language it prints in, from the person's report preferences. Every field is optional. */
export const reportStyle = z
	.object({
		language: z
			.string()
			.trim()
			.regex(LANGUAGE_CODE, 'Name the language by its code, such as en, sq or de.')
			.refine((code) => (REPORT_LANGUAGES as readonly string[]).includes(primaryLanguage(code)), {
				message:
					'A report can be written only in a language with Latin letters (en, sq, de, fr, it, es and the like); the report fonts carry no other script.'
			})
			.optional(),
		headings: z
			.object({
				summary: text(60),
				changed: text(60),
				looks: text(60),
				checked: text(60),
				notes: text(60)
			})
			.strict()
			.optional(),
		labels: z
			.object({
				before: text(30),
				now: text(30),
				page: text(40).refine((p) => p.includes('{n}') && p.includes('{total}'), {
					message: 'The page label holds {n} and {total}, such as "Page {n} of {total}".'
				})
			})
			.strict()
			.optional(),
		colour: z
			.string()
			.trim()
			.refine((c) => c === 'org' || HEX_COLOUR.test(c) || presetHex(c) !== null, {
				message:
					'The colour is org, a preset name of the board or a six digit colour written with a # sign.'
			})
			.optional(),
		paper: z.enum(['a4', 'letter']).optional()
	})
	.strict();

export const reportSpec = z
	.object({
		title: text(120),
		summary: text(240),
		/** The date line as it prints, for example "28 November 2026". */
		date: text(40),
		sections: z
			.object({
				summary: z.array(reportBlock).min(1).max(REPORT_LIMITS.blocksPerSection),
				changed: blocks,
				looks: blocks,
				checked: blocks,
				notes: blocks
			})
			.strict(),
		style: reportStyle.optional()
	})
	.strict()
	.superRefine((spec, ctx) => {
		// A report in another language brings the words the template prints around the agent's text, so no English is left
		if (spec.style?.language && primaryLanguage(spec.style.language) !== 'en') {
			if (!spec.style.headings)
				ctx.addIssue({
					code: 'custom',
					path: ['style', 'headings'],
					message:
						'A report in another language than English needs the five section titles in that language.'
				});
			if (!spec.style.labels)
				ctx.addIssue({
					code: 'custom',
					path: ['style', 'labels'],
					message:
						'A report in another language than English needs the labels before, now and page in that language.'
				});
		}
		const all = REPORT_SECTIONS.flatMap((s) => spec.sections[s.key]);
		const figures = all.filter((b) => b.type === 'figure');
		if (figures.length > REPORT_LIMITS.figures)
			ctx.addIssue({
				code: 'custom',
				message: `A report has at most ${REPORT_LIMITS.figures} figures.`
			});
		for (const f of figures) {
			if (f.marks === 'screens') continue;
			const seen = new Set<number>();
			for (const m of f.marks) {
				if (seen.has(m.n))
					ctx.addIssue({
						code: 'custom',
						message: `The figure of ${f.screen} uses the mark number ${m.n} twice.`
					});
				seen.add(m.n);
			}
		}
	});

// -- TYPES -- //

export type ReportSpec = z.infer<typeof reportSpec>;
export type ReportSpecInput = z.input<typeof reportSpec>;
export type ReportBlock = z.infer<typeof reportBlock>;
export type ReportMark = z.infer<typeof reportMark>;
export type ReportSectionKey = (typeof REPORT_SECTIONS)[number]['key'];
export type ReportStyle = z.infer<typeof reportStyle>;

/** A style with every default filled in, as the template uses it. */
export type ReportLook = {
	/** The language code as written, for the lang attribute. */
	lang: string;
	/** Its primary subtag in lower case: "en-GB" is "en". */
	language: string;
	headings: Record<ReportSectionKey, string>;
	labels: { before: string; now: string; page: string };
	/** `org`, or a six digit colour (a preset is already resolved to its colour). */
	colour: string;
	paper: ReportPaper;
};

// -- FUNCTIONS -- //

/** The primary subtag of a language code in lower case, the one form every check compares: "EN-gb" is "en". */
export function primaryLanguage(code: string): string {
	return code.trim().toLowerCase().split('-')[0];
}

/** The colour of a preset of the board by its name, in any case, or null. */
export function presetHex(name: string): string | null {
	const n = name.trim().toLowerCase();
	return PRESETS.find((p) => p.name.toLowerCase() === n)?.hex ?? null;
}

/** The look of a report with every default filled in: English, the organisation colour and A4. */
export function reportLook(spec: ReportSpec): ReportLook {
	const s = spec.style ?? {};
	const lang = s.language?.trim() || 'en';
	const colour =
		!s.colour || s.colour === 'org' ? 'org' : (presetHex(s.colour) ?? s.colour.toLowerCase());
	return {
		lang,
		language: primaryLanguage(lang),
		headings: s.headings ?? {
			summary: REPORT_SECTIONS[0].title,
			changed: REPORT_SECTIONS[1].title,
			looks: REPORT_SECTIONS[2].title,
			checked: REPORT_SECTIONS[3].title,
			notes: REPORT_SECTIONS[4].title
		},
		labels: s.labels ?? { ...REPORT_LABELS_EN },
		colour,
		paper: s.paper ?? 'a4'
	};
}

/** Parses a spec an agent sent. The size is checked first, so a huge body is refused before it is walked. */
export function parseReportSpec(raw: unknown): ReportSpec {
	const size = JSON.stringify(raw ?? null).length;
	if (size > REPORT_LIMITS.specChars)
		throw new z.ZodError([
			{
				code: 'custom',
				path: [],
				message: `The report is ${size} characters long; the most is ${REPORT_LIMITS.specChars}.`
			}
		]);
	return reportSpec.parse(raw);
}

/** The slugs of the screens a spec's figures name, each once, in reading order. */
export function figureScreens(spec: ReportSpec): string[] {
	const out: string[] = [];
	for (const s of REPORT_SECTIONS)
		for (const b of spec.sections[s.key])
			if (b.type === 'figure' && !out.includes(b.screen)) out.push(b.screen);
	return out;
}

/** Every piece of text in a spec with the place it sits in, for the wording checks. */
export function specTexts(spec: ReportSpec): { where: string; text: string }[] {
	const out: { where: string; text: string }[] = [
		{ where: 'Title', text: spec.title },
		{ where: 'Summary line', text: spec.summary },
		{ where: 'Date', text: spec.date }
	];
	// The headings and labels print too, so the wording checks read them like any other text
	const look = reportLook(spec);
	if (spec.style?.headings)
		for (const s of REPORT_SECTIONS)
			out.push({ where: `Heading of ${s.title}`, text: look.headings[s.key] });
	if (spec.style?.labels)
		for (const [k, v] of Object.entries(look.labels)) out.push({ where: `Label ${k}`, text: v });
	for (const s of REPORT_SECTIONS)
		spec.sections[s.key].forEach((b, i) => {
			const where = `${s.title}, block ${i + 1}`;
			const add = (t: string | undefined) => {
				if (t) out.push({ where, text: t });
			};
			if (b.type === 'p' || b.type === 'note') add(b.text);
			else if (b.type === 'before-now')
				for (const r of b.rows) {
					add(r.detail);
					add(r.before);
					add(r.now);
				}
			else if (b.type === 'table') {
				b.headers.forEach(add);
				for (const r of b.rows) r.forEach(add);
			} else if (b.type === 'points') b.items.forEach(add);
			else if (b.type === 'callout') {
				add(b.title);
				add(b.text);
			} else {
				add(b.caption);
				if (b.marks !== 'screens') for (const m of b.marks) add(m.label);
			}
		});
	return out;
}
