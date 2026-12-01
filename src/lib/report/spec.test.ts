// IMPORTED TYPES
import type { ReportSpecInput } from './spec';
// IMPORTED DEP-MODULES
import { describe, expect, it } from 'vitest';
// IMPORTED MODULES
import {
	REPORT_LIMITS,
	figureScreens,
	normaliseReportSpec,
	parseReportSpec,
	presetHex,
	primaryLanguage,
	reportLook,
	specTexts
} from './spec';
import { reportStarter } from './starter';
import { checkWording } from './wording';

// -- CONSTANTS -- //

const base: ReportSpecInput = {
	title: 'Reports for every plan',
	summary: 'One short document with the result of the work.',
	date: '28 November 2026',
	sections: {
		summary: [
			{ type: 'p', text: 'The update adds a report.' },
			{ type: 'before-now', rows: [{ detail: 'Sharing', before: 'By hand', now: 'One file' }] }
		],
		looks: [
			{
				type: 'figure',
				screen: 'item-report-tab',
				caption: 'The new tab',
				marks: [{ n: 1, x: 10, y: 10, w: 30, h: 10, label: 'The download button' }]
			}
		]
	}
};

describe('the report spec', () => {
	it('turns the first shape into the list and leaves the empty sections out (AFB-20261201-0048)', () => {
		const spec = parseReportSpec(base);
		expect(spec.sections.map((s) => [s.id, s.title])).toEqual([
			['summary', 'Summary'],
			['looks', 'How it looks']
		]);
		expect(figureScreens(spec)).toEqual(['item-report-tab']);
		expect(specTexts(spec).map((t) => t.text)).toContain('The download button');
		// A saved spec is the list, and it parses again to itself
		expect(parseReportSpec(JSON.parse(JSON.stringify(spec)))).toEqual(spec);
		expect(normaliseReportSpec(spec).spec).toBe(spec);
	});

	it('takes any number of sections of its own, in order, and refuses a repeated id', () => {
		const p = { type: 'p' as const, text: 'Fine.' };
		const spec = parseReportSpec({
			...base,
			sections: [
				{ id: 'before', title: 'Before the move', blocks: [p] },
				{ id: 'steps', title: 'Go-live steps', blocks: [p, p] },
				{ id: 'after', title: 'After the move', blocks: [p] }
			]
		});
		expect(spec.sections.map((s) => s.id)).toEqual(['before', 'steps', 'after']);
		expect(specTexts(spec).map((t) => t.text)).toContain('Go-live steps');
		expect(() =>
			parseReportSpec({
				...base,
				sections: [
					{ id: 'a', title: 'A', blocks: [p] },
					{ id: 'a', title: 'B', blocks: [p] }
				]
			})
		).toThrow(/sections\[1\]\.id \(section a\): The section id a is used twice/);
		expect(() =>
			parseReportSpec({ ...base, sections: [{ id: 'a', title: 'A', blocks: [] }] })
		).toThrow(/sections\[0\]\.blocks \(section a\): Add at least 1 blocks/);
	});

	it('takes a status table with a status word for each row, and widths that match its columns', () => {
		const spec = parseReportSpec({
			...base,
			tableStyle: { firstColumn: 30 },
			sections: [
				{
					id: 'list',
					title: 'Checklist',
					blocks: [
						{
							type: 'status-table',
							rows: [{ label: 'Backups', status: 'done-differently', evidence: 'Seen in the log.' }]
						},
						{ type: 'table', headers: ['A', 'B'], widths: [1, 3], rows: [['1', '2']] }
					]
				}
			]
		});
		expect(spec.sections[0].blocks[0]).toMatchObject({ type: 'status-table' });
		expect(() =>
			parseReportSpec({
				...base,
				sections: [
					{
						id: 'list',
						title: 'Checklist',
						blocks: [
							{ type: 'status-table', rows: [{ label: 'X', status: 'maybe', evidence: '' }] }
						]
					}
				]
			})
		).toThrow(/rows\[0\]\.status \(section list\): The status is one of done, done-differently/);
		expect(() =>
			parseReportSpec({
				...base,
				sections: [
					{
						id: 't',
						title: 'T',
						blocks: [{ type: 'table', headers: ['A', 'B'], widths: [1, 2, 3], rows: [['1', '2']] }]
					}
				]
			})
		).toThrow(/widths has 3 numbers; the table has 2 columns/);
	});

	it('builds both starters as they are, with and without screens and tests', () => {
		for (const template of ['changelog', 'checklist'] as const)
			for (const facts of [
				{ title: 'A plan', date: '1 December 2026', figures: [], tests: null },
				{
					title: 'A plan',
					date: '1 December 2026',
					figures: [{ screen: 'home', caption: 'The home page' }],
					tests: { total: 3, passed: 2, failed: 1, notRun: 0 }
				}
			]) {
				const spec = parseReportSpec(reportStarter(template, facts));
				expect(spec.layout).toBe(template);
				expect(checkWording(spec)).toEqual([]);
			}
	});

	it('names the JSON path and the limit of every problem, all at once', () => {
		let message = '';
		try {
			parseReportSpec({
				...base,
				summary: '',
				sections: [
					{
						id: 'notes',
						title: 'Notes',
						blocks: [
							{ type: 'p', text: 'Fine.' },
							{
								type: 'table',
								headers: ['A', 'B'],
								rows: [
									['1', '2'],
									['3', 'y'.repeat(1253)]
								]
							}
						]
					}
				]
			});
		} catch (e) {
			message = (e as Error & { issues: { message: string }[] }).issues
				.map((i) => i.message)
				.join('\n');
		}
		expect(message).toContain('summary: This is empty');
		expect(message).toContain(
			'sections[0].blocks[1].rows[1][1] (section notes): 1,253 characters, limit 1,000'
		);
	});

	it('refuses a spec with no summary block, an unknown key or an unknown block', () => {
		expect(() => parseReportSpec({ ...base, sections: { summary: [] } })).toThrow();
		expect(() => parseReportSpec({ ...base, extra: 1 })).toThrow();
		expect(() =>
			parseReportSpec({ ...base, sections: { summary: [{ type: 'html', text: '<b>x</b>' }] } })
		).toThrow();
	});

	it('refuses what goes over a cap', () => {
		const p = { type: 'p' as const, text: 'Fine.' };
		expect(() =>
			parseReportSpec({
				...base,
				sections: { summary: Array(REPORT_LIMITS.blocksPerSection + 1).fill(p) }
			})
		).toThrow();
		const figure = (i: number) => ({ type: 'figure' as const, screen: `screen-${i}` });
		expect(() =>
			parseReportSpec({
				...base,
				sections: {
					summary: [p],
					changed: [0, 1, 2, 3, 4, 5].map(figure),
					looks: [6, 7, 8, 9, 10, 11, 12].map(figure)
				}
			})
		).toThrow(/at most 12 figures/);
		expect(() =>
			parseReportSpec({
				...base,
				sections: { summary: [{ type: 'p', text: 'x'.repeat(201_000) }] }
			})
		).toThrow(/too long/);
		// The caps of the first spec are gone: 60 rows of 1,000 characters is a normal checklist
		expect(() =>
			parseReportSpec({
				...base,
				sections: {
					summary: [
						{
							type: 'table',
							headers: ['A', 'B'],
							rows: Array.from({ length: 60 }, () => ['x', 'y'.repeat(1000)])
						}
					]
				}
			})
		).not.toThrow();
	});

	it('refuses a mark outside the picture, a repeated mark number and an uneven table', () => {
		const withMarks = (marks: unknown) => ({
			...base,
			sections: { summary: base.sections.summary, looks: [{ type: 'figure', screen: 'a', marks }] }
		});
		expect(() =>
			parseReportSpec(withMarks([{ n: 1, x: 90, y: 10, w: 30, h: 10, label: 'Off the edge' }]))
		).toThrow();
		expect(() =>
			parseReportSpec(
				withMarks([
					{ n: 1, x: 1, y: 1, w: 5, h: 5, label: 'One' },
					{ n: 1, x: 20, y: 20, w: 5, h: 5, label: 'One again' }
				])
			)
		).toThrow(/twice/);
		expect(() =>
			parseReportSpec({
				...base,
				sections: { summary: [{ type: 'table', headers: ['A', 'B'], rows: [['1', '2', '3']] }] }
			})
		).toThrow();
	});

	it('takes the word screens for the marks of a figure', () => {
		const spec = parseReportSpec({
			...base,
			sections: {
				summary: base.sections.summary,
				looks: [{ type: 'figure', screen: 'a', marks: 'screens' }]
			}
		});
		expect(spec.sections[1].blocks[0]).toMatchObject({ marks: 'screens' });
	});
});

describe('the style of a report spec (AFB-20261129-0041)', () => {
	const sq = {
		language: 'sq',
		headings: {
			summary: 'Përmbledhje',
			changed: 'Çfarë ndryshoi',
			looks: 'Si duket',
			checked: 'Si u kontrollua',
			notes: 'Mirë të dihet'
		},
		labels: { before: 'Më parë', now: 'Tani', page: 'Faqja {n} nga {total}' }
	};
	const parse = (style: unknown) => () => parseReportSpec({ ...base, style });

	it('fills every default when the spec has no style', () => {
		expect(reportLook(parseReportSpec(base))).toMatchObject({
			lang: 'en',
			language: 'en',
			colour: 'org',
			paper: 'a4',
			labels: { before: 'Before', now: 'Now', page: 'Page {n} of {total}' }
		});
	});

	it('takes a Latin-script language with its headings and labels, and lists them for the wording checks', () => {
		const spec = parseReportSpec({ ...base, style: sq });
		expect(spec.sections[0].title).toBe('Përmbledhje');
		const where = specTexts(spec).map((t) => t.where);
		expect(where).toContain('sections[0].title (section summary)');
		expect(where).toContain('style.labels.page');
	});

	it('refuses a bad code, another script, and another language without its words', () => {
		expect(parse({ language: 'english' })).toThrow(/by its code/);
		expect(parse({ language: 'ru' })).toThrow(/Latin letters/);
		expect(parse({ language: 'sq' })).toThrow(/five section titles/);
		expect(parse({ ...sq, labels: { ...sq.labels, page: 'Faqja' } })).toThrow(
			/\{n\} and \{total\}/
		);
		// English in any form needs no words of its own
		expect(parse({ language: 'EN-gb' })).not.toThrow();
		expect(primaryLanguage('EN-gb')).toBe('en');
	});

	it('takes a preset in any case or a six digit colour, and refuses anything else', () => {
		expect(reportLook(parseReportSpec({ ...base, style: { colour: 'teal' } })).colour).toBe(
			'#0d9488'
		);
		expect(reportLook(parseReportSpec({ ...base, style: { colour: '#0D9488' } })).colour).toBe(
			'#0d9488'
		);
		expect(presetHex('TEAL')).toBe('#0d9488');
		expect(parse({ colour: '#0d9' })).toThrow(/six digit colour/);
		expect(parse({ colour: 'red;x:y' })).toThrow(/six digit colour/);
		expect(parse({ paper: 'a3' })).toThrow();
		expect(parse({ shade: 'dark' })).toThrow();
	});

	it('has no font choice: a font in the style is refused', () => {
		expect(parse({ font: 'serif' })).toThrow();
	});
});
