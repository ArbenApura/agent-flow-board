// IMPORTED TYPES
import type { ReportSpecInput } from './spec';
// IMPORTED DEP-MODULES
import { describe, expect, it } from 'vitest';
// IMPORTED MODULES
import {
	REPORT_LIMITS,
	figureScreens,
	parseReportSpec,
	presetHex,
	primaryLanguage,
	reportLook,
	specTexts
} from './spec';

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
	it('parses the fixed shape and fills the empty sections', () => {
		const spec = parseReportSpec(base);
		expect(spec.sections.changed).toEqual([]);
		expect(spec.sections.notes).toEqual([]);
		expect(figureScreens(spec)).toEqual(['item-report-tab']);
		expect(specTexts(spec).map((t) => t.text)).toContain('The download button');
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
					changed: [0, 1, 2, 3, 4].map(figure),
					looks: [5, 6, 7, 8].map(figure)
				}
			})
		).toThrow(/at most 8 figures/);
		expect(() =>
			parseReportSpec({ ...base, sections: { summary: [{ type: 'p', text: 'x'.repeat(61_000) }] } })
		).toThrow(/characters long/);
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
		expect(spec.sections.looks[0]).toMatchObject({ marks: 'screens' });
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
		expect(reportLook(spec).headings.summary).toBe('Përmbledhje');
		const where = specTexts(spec).map((t) => t.where);
		expect(where).toContain('Heading of Summary');
		expect(where).toContain('Label page');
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
