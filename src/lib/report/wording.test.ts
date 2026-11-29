// IMPORTED TYPES
import type { ReportSpecInput } from './spec';
// IMPORTED DEP-MODULES
import { describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { parseReportSpec } from './spec';
import { checkWording, refusalLine } from './wording';

// -- FUNCTIONS -- //

/** A clean spec whose one paragraph is the text under test. */
const specWith = (text: string): ReportSpecInput => ({
	title: 'Reports for every plan',
	summary: 'One short document with the result of the work.',
	date: '28 November 2026',
	sections: { summary: [{ type: 'p', text }] }
});
const rulesOf = (text: string) => checkWording(parseReportSpec(specWith(text))).map((r) => r.rule);

describe('the wording checks of a report', () => {
	it('passes a clean spec', () => {
		expect(
			rulesOf('The update makes one short document for every finished piece of work.')
		).toEqual([]);
	});

	it('refuses each internal form with one line', () => {
		expect(rulesOf('This was done under AFB-20261128-1144 last week.')).toEqual(['plan-reference']);
		expect(rulesOf('It was finished in step 1.3 of the work.')).toEqual(['step-key']);
		expect(rulesOf('Phase 2 added the page.')).toEqual(['step-key']);
		expect(rulesOf('The change is in src/lib/report/spec.ts today.')).toEqual(['file-path']);
		expect(rulesOf('See report.json for the details.')).toEqual(['file-path']);
		expect(rulesOf('The verb `saveReport` stores it.')).toEqual(['code-name']);
		expect(rulesOf('The column report_byline holds it.')).toEqual(['code-name']);
		expect(rulesOf('The function updateProject saves it.')).toEqual(['code-name']);
		expect(rulesOf('It works — as before.')).toEqual(['em-dash']);
		expect(rulesOf('Open localhost to see it.')).toEqual(['local-address']);
	});

	it('lets ordinary English and well-known names through', () => {
		for (const text of [
			'The next phase of the rollout starts in March.',
			'Staff joined a training session about the change.',
			'An insurance claim is handled the same way as before.',
			'Each step is shown on the screen, and/or in the summary.',
			'It works on an iPhone, an iPad and macOS.',
			'The page uses JavaScript and opens in PowerPoint or on YouTube.',
			'Support is available 24/7 at https://example.com/help/page.html for everyone.',
			'The site is built with Node.js.'
		])
			expect(rulesOf(text), text).toEqual([]);
	});

	it('names the place and the words in a refusal', () => {
		const [first] = checkWording(
			parseReportSpec({
				...specWith('Fine.'),
				sections: {
					summary: [{ type: 'p', text: 'Fine.' }],
					changed: [{ type: 'points', items: ['Ok.', 'Done in step 2.1.'] }]
				}
			})
		);
		expect(first.where).toBe('What changed, block 1');
		expect(refusalLine(first)).toContain('"step 2.1"');
	});

	it('checks the headings and labels too, and runs the English word check only for English (AFB-20261129-0041)', () => {
		const words = {
			headings: {
				summary: 'Përmbledhje',
				changed: 'Çfarë ndryshoi',
				looks: 'Si duket',
				checked: 'Si u kontrollua',
				notes: 'Plani AFB-20261129-0041'
			},
			labels: { before: 'Më parë', now: 'Tani', page: 'Faqja {n} nga {total}' }
		};
		const sq = parseReportSpec({
			...specWith('Hapi step 2 u bë.'),
			style: { language: 'sq', ...words }
		});
		const refusals = checkWording(sq);
		expect(refusals.map((r) => r.rule)).toEqual(['plan-reference']);
		expect(refusals[0].where).toBe('Heading of Good to know');
		// en-GB is English, so the step key is refused there
		const gb = parseReportSpec({
			...specWith('This was step 2 of the work.'),
			style: { language: 'en-GB' }
		});
		expect(checkWording(gb).map((r) => r.rule)).toEqual(['step-key']);
	});
});
