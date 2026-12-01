// THE REPORT SPEC: WHAT AN AGENT WRITES TO GET A PLAN'S PDF REPORT (AFB-20261128-1144, AFB-20261201-0048)
// An ordered list of sections, each a list of blocks. The agent writes only the words, the marks of a figure and a few table
// widths; the template, the look and the pages come from the board. Every string is agent-written, so it is untrusted text.
// The first shape of five fixed sections (summary, changed, looks, checked, notes) is still read: it is turned into the list
// before it is checked, so a report built before the list existed builds again unchanged.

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

/** The states a row of a status table can be in, in the order a reader meets them. */
export const REPORT_STATUSES = ['done', 'done-differently', 'not-done', 'open'] as const;

/** The words a report prints around the agent's own text, in English; another language brings its own. */
export const REPORT_LABELS_EN = {
	before: 'Before',
	now: 'Now',
	page: 'Page {n} of {total}',
	status: {
		done: 'Done',
		'done-differently': 'Done differently',
		'not-done': 'Not done',
		open: 'Open'
	}
} as const;

/** The three column titles of a status table when it names none (English only). */
export const STATUS_TABLE_HEADERS_EN = ['Item', 'Status', 'Evidence'] as const;

const LANGUAGE_CODE = /^[a-z]{2,3}(-[a-z0-9]{2,8}){0,3}$/i;
const HEX_COLOUR = /^#[0-9a-f]{6}$/i;

/** The five sections of the first spec shape, in reading order. A spec of that shape is turned into a list of these. */
export const REPORT_SECTIONS = [
	{ key: 'summary', title: 'Summary' },
	{ key: 'changed', title: 'What changed' },
	{ key: 'looks', title: 'How it looks' },
	{ key: 'checked', title: 'How it was checked' },
	{ key: 'notes', title: 'Good to know' }
] as const;

/** The two starters `report init` writes. They only choose the first draft; the spec itself is always the list. */
export const REPORT_LAYOUTS = ['changelog', 'checklist'] as const;

export const REPORT_LIMITS = {
	/** The whole spec as JSON text. Tables split across pages now, so a report may be long; this cap is only for safety. */
	specChars: 200_000,
	sections: 30,
	blocksPerSection: 40,
	tableRows: 60,
	tableColumns: 6,
	points: 30,
	figures: 12,
	marks: 9,
	paragraphChars: 2000,
	cellChars: 1000,
	allowTerms: 30
} as const;

/** The longest byline and footer line a project may set for its reports. */
export const REPORT_BYLINE_MAX = 80;
export const REPORT_FOOTER_MAX = 120;

/** A short slug that names a screen of the plan, the same form the Screens tab uses. */
const SCREEN_SLUG = /^[a-z0-9][a-z0-9._-]{0,59}$/;
/** The id of a section: a short slug, so an error can name it. */
const SECTION_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

// -- SCHEMAS -- //

/** How long a value is, for a limit message: characters of a string, items of a list. */
const sizeOf = (v: unknown) =>
	typeof v === 'string' || Array.isArray(v) ? v.length.toLocaleString('en') : '?';

const text = (max: number) =>
	z
		.string()
		.trim()
		.min(1, 'This is empty; write at least one character.')
		.max(max, {
			error: (iss) => `${sizeOf(iss.input)} characters, limit ${max.toLocaleString('en')}`
		});
const cell = z
	.string()
	.trim()
	.max(REPORT_LIMITS.cellChars, {
		error: (iss) =>
			`${sizeOf(iss.input)} characters, limit ${REPORT_LIMITS.cellChars.toLocaleString('en')}`
	});
const list = <T extends z.ZodType>(item: T, min: number, max: number, what: string) =>
	z
		.array(item)
		.min(min, `Add at least ${min} ${what}.`)
		.max(max, { error: (iss) => `${sizeOf(iss.input)} ${what}, limit ${max}` });
const percent = z.number().min(0).max(100);
/** Column widths as percents or ratios; they are scaled to fill the page width. */
const widths = z.array(z.number().positive().max(1000)).min(2).max(REPORT_LIMITS.tableColumns);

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

const sameCount = (want: number, got: number | undefined) => got === undefined || got === want;

export const reportBlock = z.discriminatedUnion('type', [
	z.object({ type: z.literal('p'), text: text(REPORT_LIMITS.paragraphChars) }).strict(),
	z.object({ type: z.literal('note'), text: text(600) }).strict(),
	z
		.object({
			type: z.literal('before-now'),
			rows: list(
				z.object({ detail: text(200), before: cell, now: cell }).strict(),
				1,
				REPORT_LIMITS.tableRows,
				'rows'
			),
			widths: widths.optional()
		})
		.strict()
		.refine((t) => sameCount(3, t.widths?.length), {
			message: 'A before and now table has three columns, so widths has three numbers.',
			path: ['widths']
		}),
	z
		.object({
			type: z.literal('table'),
			headers: list(text(80), 2, REPORT_LIMITS.tableColumns, 'columns'),
			rows: list(
				list(cell, 2, REPORT_LIMITS.tableColumns, 'cells'),
				1,
				REPORT_LIMITS.tableRows,
				'rows'
			),
			widths: widths.optional()
		})
		.strict()
		.superRefine((t, ctx) => {
			t.rows.forEach((r, i) => {
				if (r.length !== t.headers.length)
					ctx.addIssue({
						code: 'custom',
						path: ['rows', i],
						message: `This row has ${r.length} cells; the table has ${t.headers.length} headers.`
					});
			});
			if (!sameCount(t.headers.length, t.widths?.length))
				ctx.addIssue({
					code: 'custom',
					path: ['widths'],
					message: `widths has ${t.widths?.length} numbers; the table has ${t.headers.length} columns.`
				});
		}),
	z
		.object({
			type: z.literal('status-table'),
			/** The three column titles; English reports may leave them out. */
			headers: z.tuple([text(80), text(80), text(80)]).optional(),
			rows: list(
				z
					.object({
						label: text(300),
						status: z.enum(REPORT_STATUSES, {
							error: () => `The status is one of ${REPORT_STATUSES.join(', ')}.`
						}),
						evidence: cell
					})
					.strict(),
				1,
				REPORT_LIMITS.tableRows,
				'rows'
			),
			widths: widths.optional()
		})
		.strict()
		.refine((t) => sameCount(3, t.widths?.length), {
			message: 'A status table has three columns, so widths has three numbers.',
			path: ['widths']
		}),
	z
		.object({
			type: z.literal('points'),
			items: list(text(600), 1, REPORT_LIMITS.points, 'points')
		})
		.strict(),
	z
		.object({
			type: z.literal('callout'),
			tone: z.enum(['takeaway', 'caution']).default('takeaway'),
			title: text(80).optional(),
			text: text(1000)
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

export const reportSection = z
	.object({
		id: z
			.string()
			.regex(SECTION_ID, 'A section id is a short slug: lower case letters, digits and dashes.'),
		title: text(80),
		blocks: list(reportBlock, 1, REPORT_LIMITS.blocksPerSection, 'blocks')
	})
	.strict();

const statusLabels = z
	.object({
		done: text(30),
		'done-differently': text(30),
		'not-done': text(30),
		open: text(30)
	})
	.strict();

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
		/** The titles of the five sections of the first spec shape. A list of sections carries its own titles. */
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
				}),
				status: statusLabels.optional()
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
		summary: text(400),
		/** The date line as it prints, for example "28 November 2026". */
		date: text(40),
		/** Which starter the draft came from. It changes nothing in print. */
		layout: z.enum(REPORT_LAYOUTS).optional(),
		sections: list(reportSection, 1, REPORT_LIMITS.sections, 'sections'),
		/** The first column of every table that names no widths, in percent, so tables of one shape line up. */
		tableStyle: z
			.object({ firstColumn: z.number().min(10).max(70) })
			.strict()
			.optional(),
		/** Exact words the wording checks let through as code names or file names, such as a field a reader really sees. */
		allowTerms: list(text(60), 0, REPORT_LIMITS.allowTerms, 'terms').optional(),
		/** Build with this version of the project's report theme instead of the one in use. */
		themeVersion: z.number().int().min(1).optional(),
		style: reportStyle.optional()
	})
	.strict()
	.superRefine((spec, ctx) => {
		const seen = new Set<string>();
		spec.sections.forEach((s, i) => {
			if (seen.has(s.id))
				ctx.addIssue({
					code: 'custom',
					path: ['sections', i, 'id'],
					message: `The section id ${s.id} is used twice.`
				});
			seen.add(s.id);
		});
		const english = !spec.style?.language || primaryLanguage(spec.style.language) === 'en';
		// A report in another language brings the words the template prints around the agent's text, so no English is left
		if (!english && !spec.style?.labels)
			ctx.addIssue({
				code: 'custom',
				path: ['style', 'labels'],
				message:
					'A report in another language than English needs the labels before, now and page in that language.'
			});
		const all = spec.sections.flatMap((s, si) => s.blocks.map((b, bi) => ({ b, si, bi })));
		for (const { b, si, bi } of all) {
			if (b.type !== 'status-table' || english) continue;
			if (!spec.style?.labels?.status)
				ctx.addIssue({
					code: 'custom',
					path: ['style', 'labels', 'status'],
					message:
						'A report in another language than English with a status table needs the four status words in that language.'
				});
			if (!b.headers)
				ctx.addIssue({
					code: 'custom',
					path: ['sections', si, 'blocks', bi, 'headers'],
					message: 'A status table in another language than English needs its three column titles.'
				});
		}
		const figures = all.filter((x) => x.b.type === 'figure');
		if (figures.length > REPORT_LIMITS.figures)
			ctx.addIssue({
				code: 'custom',
				path: ['sections'],
				message: `${figures.length} figures, limit ${REPORT_LIMITS.figures}: a report has at most ${REPORT_LIMITS.figures} figures.`
			});
		for (const { b, si, bi } of figures) {
			if (b.type !== 'figure' || b.marks === 'screens') continue;
			const marks = new Set<number>();
			for (const m of b.marks) {
				if (marks.has(m.n))
					ctx.addIssue({
						code: 'custom',
						path: ['sections', si, 'blocks', bi, 'marks'],
						message: `The figure of ${b.screen} uses the mark number ${m.n} twice.`
					});
				marks.add(m.n);
			}
		}
	});

// -- TYPES -- //

export type ReportSpec = z.infer<typeof reportSpec>;
/** What an agent may send: the list of sections, or the first shape of five fixed sections. */
export type ReportSpecInput = z.input<typeof reportSpec> | LegacyReportSpecInput;
export type ReportBlock = z.infer<typeof reportBlock>;
export type ReportSection = z.infer<typeof reportSection>;
export type ReportMark = z.infer<typeof reportMark>;
export type ReportStatus = (typeof REPORT_STATUSES)[number];
export type ReportStyle = z.infer<typeof reportStyle>;
export type ReportSectionKey = (typeof REPORT_SECTIONS)[number]['key'];
export type ReportBlockInput = z.input<typeof reportBlock>;
/** The first shape: the five fixed sections as an object, the summary required. */
export type LegacyReportSpecInput = Omit<z.input<typeof reportSpec>, 'sections'> & {
	sections: { summary: ReportBlockInput[] } & Partial<
		Record<Exclude<ReportSectionKey, 'summary'>, ReportBlockInput[]>
	>;
};

/** A style with every default filled in, as the template uses it. */
export type ReportLook = {
	/** The language code as written, for the lang attribute. */
	lang: string;
	/** Its primary subtag in lower case: "en-GB" is "en". */
	language: string;
	labels: {
		before: string;
		now: string;
		page: string;
		status: Record<ReportStatus, string>;
	};
	/** `org`, or a six digit colour (a preset is already resolved to its colour). */
	colour: string;
	paper: ReportPaper;
};

/** One problem of a spec: where it is, as a JSON path, and what is wrong. */
export type ReportSpecIssue = { path: string; message: string };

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
		labels: {
			before: s.labels?.before ?? REPORT_LABELS_EN.before,
			now: s.labels?.now ?? REPORT_LABELS_EN.now,
			page: s.labels?.page ?? REPORT_LABELS_EN.page,
			status: { ...REPORT_LABELS_EN.status, ...s.labels?.status }
		},
		colour,
		paper: s.paper ?? 'a4'
	};
}

/** A JSON path as a person reads it: `sections[2].blocks[1].rows[3][1]`. */
export function issuePath(path: readonly PropertyKey[]): string {
	let out = '';
	for (const p of path) out += typeof p === 'number' ? `[${p}]` : out ? `.${String(p)}` : String(p);
	return out || 'report';
}

const isObject = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Turns a spec of the first shape (five fixed sections as an object) into the list, with each section titled from
 * `style.headings` or the English default, and the empty ones left out. A spec that is already a list is returned as is.
 * The problems only the first shape can have come back as issues.
 */
export function normaliseReportSpec(raw: unknown): {
	spec: unknown;
	issues: { path: (string | number)[]; message: string }[];
} {
	if (!isObject(raw) || !isObject(raw.sections)) return { spec: raw, issues: [] };
	const issues: { path: (string | number)[]; message: string }[] = [];
	const old = raw.sections;
	const known = REPORT_SECTIONS.map((s) => s.key as string);
	for (const key of Object.keys(old))
		if (!known.includes(key))
			issues.push({
				path: ['sections', key],
				message: `There is no section called ${key}; name sections in a list to add your own.`
			});
	if (!Array.isArray(old.summary) || old.summary.length === 0)
		issues.push({
			path: ['sections', 'summary'],
			message: 'The summary section needs at least one block.'
		});
	const style = isObject(raw.style) ? raw.style : {};
	const headings = isObject(style.headings) ? style.headings : {};
	const language = typeof style.language === 'string' ? primaryLanguage(style.language) : 'en';
	if (language !== 'en' && !isObject(style.headings))
		issues.push({
			path: ['style', 'headings'],
			message:
				'A report in another language than English needs the five section titles in that language.'
		});
	const sections = REPORT_SECTIONS.filter(
		(s) =>
			old[s.key] !== undefined &&
			!(Array.isArray(old[s.key]) && (old[s.key] as unknown[]).length === 0)
	).map((s) => ({
		id: s.key,
		title: typeof headings[s.key] === 'string' ? headings[s.key] : s.title,
		blocks: old[s.key]
	}));
	return { spec: { ...raw, sections }, issues };
}

/** The issues of a Zod error as JSON paths, each section also named by its id when the spec names one. */
function issuesOf(
	issues: readonly { path: readonly PropertyKey[]; message: string }[],
	spec: unknown
): ReportSpecIssue[] {
	const sections = isObject(spec) && Array.isArray(spec.sections) ? spec.sections : [];
	return issues.map((i) => {
		const at =
			i.path[0] === 'sections' && typeof i.path[1] === 'number' ? sections[i.path[1]] : null;
		const id = isObject(at) && typeof at.id === 'string' ? ` (section ${at.id})` : '';
		return { path: issuePath(i.path), message: `${issuePath(i.path)}${id}: ${i.message}` };
	});
}

/** A refusal of a spec: a Zod error whose every message starts with the JSON path it is about. */
function refusal(issues: ReportSpecIssue[]): z.ZodError {
	return new z.ZodError(
		issues.map((i) => ({ code: 'custom' as const, path: [], message: i.message, input: undefined }))
	);
}

/**
 * Parses a spec an agent sent. The size is checked first, so a huge body is refused before it is walked; a spec of the
 * first shape is turned into the list. Every problem is answered at once, each with its JSON path.
 */
export function parseReportSpec(raw: unknown): ReportSpec {
	const size = JSON.stringify(raw ?? null).length;
	if (size > REPORT_LIMITS.specChars)
		throw refusal([
			{
				path: 'report',
				message: `report: ${size.toLocaleString('en')} characters, limit ${REPORT_LIMITS.specChars.toLocaleString('en')}. The report is too long.`
			}
		]);
	const { spec, issues } = normaliseReportSpec(raw);
	const parsed = reportSpec.safeParse(spec);
	const all = [
		...issuesOf(issues, spec),
		...(parsed.success ? [] : issuesOf(parsed.error.issues, spec))
	];
	if (all.length || !parsed.success) throw refusal(all);
	return parsed.data;
}

/** The slugs of the screens a spec's figures name, each once, in reading order. */
export function figureScreens(spec: ReportSpec): string[] {
	const out: string[] = [];
	for (const s of spec.sections)
		for (const b of s.blocks)
			if (b.type === 'figure' && !out.includes(b.screen)) out.push(b.screen);
	return out;
}

/** Every piece of text in a spec with the place it sits in, for the wording checks. */
export function specTexts(spec: ReportSpec): { where: string; text: string }[] {
	const out: { where: string; text: string }[] = [
		{ where: 'title', text: spec.title },
		{ where: 'summary', text: spec.summary },
		{ where: 'date', text: spec.date }
	];
	// The labels print too, so the wording checks read them like any other text
	const labels = spec.style?.labels;
	if (labels) {
		for (const k of ['before', 'now', 'page'] as const)
			out.push({ where: `style.labels.${k}`, text: labels[k] });
		if (labels.status)
			for (const [k, v] of Object.entries(labels.status))
				out.push({ where: `style.labels.status.${k}`, text: v });
	}
	spec.sections.forEach((s, si) => {
		out.push({ where: `sections[${si}].title (section ${s.id})`, text: s.title });
		s.blocks.forEach((b, bi) => {
			const where = `sections[${si}].blocks[${bi}] (section ${s.id})`;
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
			} else if (b.type === 'status-table') {
				b.headers?.forEach(add);
				for (const r of b.rows) {
					add(r.label);
					add(r.evidence);
				}
			} else if (b.type === 'points') b.items.forEach(add);
			else if (b.type === 'callout') {
				add(b.title);
				add(b.text);
			} else {
				add(b.caption);
				if (b.marks !== 'screens') for (const m of b.marks) add(m.label);
			}
		});
	});
	return out;
}
