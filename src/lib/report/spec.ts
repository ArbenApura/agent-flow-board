// THE REPORT SPEC: WHAT AN AGENT WRITES TO GET A PLAN'S PDF REPORT (AFB-20261128-1144)
// One fixed shape of five sections, each a short list of blocks. The agent writes only the words and the marks of a figure;
// the template, the look and the pages come from the board. Every string is agent-written, so it is untrusted text.

// IMPORTED DEP-MODULES
import { z } from 'zod';

// -- CONSTANTS -- //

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
			.strict()
	})
	.strict()
	.superRefine((spec, ctx) => {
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

// -- FUNCTIONS -- //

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
