// QUOTES AND COVERAGE OF A HANDOVER (AFB-20261228-0205): WORDS ARE FOUND WHERE THEY STAND, AND WHAT NOBODY QUOTED IS NAMED

// IMPORTED DEP-MODULES
import { describe, expect, it } from 'vitest';
// IMPORTED MODULES
import {
	blocksOf,
	findQuote,
	parsePlace,
	placeText,
	plainWords,
	uncoveredBlocks
} from '../../src/lib/shared/traceCoverage';

// -- CONSTANTS -- //

const TEXT = `# Build handover

Keep the programme type transient. Do not edit the
current question list; add a second one.

## Rules

1. Build each page to match **its canvas screen**.
2. These are allowed:
   - real data in place of samples

| Rule | Value |
|---|---|
| Deadline | 23:59, the buyer's zone |

\`\`\`sql
alter table x
  add column y text;
\`\`\`
`;

// -- FUNCTIONS -- //

const blocks = blocksOf([{ label: '', text: TEXT }]);
const quote = (text: string, place: string) => ({ text, place: parsePlace(place)! });

describe('blocks', () => {
	it('cuts headings, prose, list lines, table rows and one block of code', () => {
		expect(blocks.map((b) => [b.kind, b.from, b.to])).toEqual([
			['heading', 1, 1],
			['paragraph', 3, 4],
			['heading', 6, 6],
			['list', 8, 8],
			['list', 9, 9],
			['list', 10, 10],
			['row', 12, 12],
			['row', 14, 14],
			['code', 16, 19]
		]);
		expect(blocks[3].heading).toBe('Rules');
	});

	it('drops marks, link addresses and wraps from words', () => {
		expect(plainWords('- **A** [link](https://x.test/y) and\n  more')).toBe('A link and more');
	});
});

describe('quotes', () => {
	it('finds words over a line wrap and through emphasis, only at their place', () => {
		expect(
			findQuote(blocks, 'Do not edit the current question list', parsePlace('3-4')!)
		).toHaveLength(1);
		expect(
			findQuote(blocks, 'Build each page to match its canvas screen.', parsePlace('8')!)
		).toHaveLength(1);
		expect(
			findQuote(blocks, 'Build each page to match its canvas screen.', parsePlace('3')!)
		).toBeNull();
		expect(
			findQuote(blocks, 'Build each page like its canvas screen', parsePlace('8')!)
		).toBeNull();
		expect(findQuote(blocks, 'Keep the programme', parsePlace('900')!)).toBeNull();
	});

	it('reads a place in a part of a document', () => {
		expect(parsePlace('Page 3#12-14')).toEqual({ part: 'Page 3', from: 12, to: 14 });
		expect(placeText({ part: 'Page 3', from: 12, to: 14 })).toBe('Page 3#12-14');
		for (const bad of ['', 'x', '0', '9-3', '#4']) expect(parsePlace(bad)).toBeNull();
	});
});

describe('coverage', () => {
	it('names prose nobody quoted, and the rest of a block that was quoted in part', () => {
		const left = uncoveredBlocks(blocks, [quote('Keep the programme type transient.', '3')]);
		// The second sentence of the paragraph is still not listed
		expect(left.some((b) => b.kind === 'paragraph')).toBe(true);
		const all = uncoveredBlocks(blocks, [
			quote('Keep the programme type transient.', '3'),
			quote('Do not edit the current question list; add a second one.', '3-4')
		]);
		expect(all.some((b) => b.kind === 'paragraph')).toBe(false);
		// A heading only names what is under it
		expect(all.some((b) => b.text === '# Build handover')).toBe(false);
		expect(all.some((b) => b.text === '## Rules')).toBe(true);
	});

	it('is empty when every block is quoted, a quote over several blocks included', () => {
		expect(
			uncoveredBlocks(blocks, [
				quote('Keep the programme type transient.', '3'),
				quote('Do not edit the current question list; add a second one.', '3-4'),
				quote(
					'Build each page to match its canvas screen. These are allowed: real data in place of samples',
					'8-10'
				),
				quote('Rule Value', '12'),
				quote("Deadline 23:59, the buyer's zone", '14'),
				quote('sql alter table x add column y text;', '16-19')
			])
		).toEqual([]);
	});
});
