// THE LISTS OF AN IMPORT AND THEIR PAIRING, WITHOUT A BROWSER (AFB-20261228-0205)

// IMPORTED TYPES
import type { PageNode } from '../inspect/collect.js';
import type { DesignLine } from './lines.js';
// IMPORTED DEP-MODULES
import { describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { foldPills, inOrder, shownWords } from '../inspect/autopair.js';
import { keysOf } from '../inspect/collect.js';
import { parsePairs } from '../inspect/compare.js';
import { targetOf } from './pages.js';
import { batches, readStatesFile } from './run.js';
import { controlsOf, newWords, parseStates, proofOf } from './states.js';

// -- FUNCTIONS -- //

const node = (i: number, over: Partial<PageNode>): PageNode => ({
	i,
	parent: -1,
	kind: 'text',
	role: '',
	text: '',
	name: '',
	placeholder: '',
	path: ' > main',
	box: { x: 0, y: 0, w: 100, h: 20 },
	ink: null,
	drawn: false,
	look: { backgroundColor: 'rgba(0, 0, 0, 0)', textTransform: 'none' },
	runs: [],
	row: false,
	rowBox: null,
	sample: false,
	tpl: '',
	...over
});
const page = (nodes: PageNode[]) => ({
	title: '',
	width: 1440,
	height: 900,
	nodes,
	folded: 0,
	cut: false,
	shown: [],
	bodyText: '',
	area: null
});

// -- TESTS -- //

describe('the keys of a list', () => {
	it('stay the same when a page is read again, tell twins apart, and leave sample words out', () => {
		const a = [
			node(0, { text: 'Save' }),
			node(1, { text: 'Save' }),
			node(2, { text: 'GBP 1', sample: true })
		];
		const b = [...a.slice(0, 2), node(2, { text: 'GBP 2', sample: true })];
		expect(keysOf('x', a)).toEqual(keysOf('x', b));
		expect(new Set(keysOf('x', a)).size).toBe(3);
		expect(keysOf('y', a)[0]).not.toBe(keysOf('x', a)[0]);
	});
});

describe('finding states', () => {
	it('tries each control once, never a day or a page number, and knows a button of a row', () => {
		const c = (i: number, text: string, path = ' > main > button', tpl = '7') =>
			node(i, { kind: 'control', role: 'button', text, path, tpl });
		expect(
			controlsOf([
				c(0, 'Open'),
				c(1, 'Open'),
				c(2, '14'),
				c(3, ''),
				c(4, 'Rate', ' > table > row > columnheader > button'),
				c(5, 'Decline', ' > table > row > cell > button', ''),
				node(6, { text: 'Words' })
			])
		).toEqual([
			{ target: 'button|Open|1|7', inRow: false },
			{ target: 'button|Rate|1|7', inRow: false },
			{ target: 'button|Decline|1', inRow: true }
		]);
		expect(targetOf('button', 'A|B')).toBe('button|A B|1');
	});

	it('names what is new, and proves a state with a heading before a number', () => {
		const now = page([
			node(0, { text: 'Old' }),
			node(1, { text: '12' }),
			node(2, { text: 'Some words' }),
			node(3, { text: 'The title', role: 'heading' })
		]);
		const fresh = newWords(now, new Set(['old']));
		expect(fresh).toEqual(['12', 'Some words', 'The title']);
		expect(proofOf(now, fresh)).toBe('The title');
		expect(proofOf(now, ['12'])).toBe('');
	});

	it('refuses a states file that would list a state nobody can prove', () => {
		const ok = [
			{ name: 'default' },
			{ name: 'menu', actions: [{ do: 'click', target: 'button|Menu|1' }], proof: ' Log out ' }
		];
		expect(parseStates(JSON.stringify(ok))[1].proof).toBe('Log out');
		for (const [bad, why] of [
			['{', /valid JSON/],
			['[]', /list/],
			[JSON.stringify([{ name: 'A b' }]), /name/],
			[JSON.stringify([ok[0], ok[0]]), /twice/],
			[JSON.stringify([{ name: 'x', actions: [{ do: 'eval' }], proof: 'a' }]), /click, fill/],
			[JSON.stringify([{ ...ok[1], proof: '' }]), /proof/]
		] as const)
			expect(() => parseStates(bad)).toThrow(why);
		expect(Object.keys(readStatesFile(JSON.stringify({ hub: ok })))).toEqual(['hub']);
		expect(() => readStatesFile(JSON.stringify({ hub: [] }))).toThrow(/Board hub/);
	});
});

describe('sending a list', () => {
	it('cuts it by number and by size, and loses nothing', () => {
		const line = (i: number, text = 'a'): DesignLine => ({
			key: `k${i}`,
			class: 'text',
			text,
			screen: '',
			place: '',
			shownIn: ['default'],
			fingerprint: ''
		});
		const many = Array.from({ length: 901 }, (_, i) => line(i));
		expect(batches(many).map((b) => b.length)).toEqual([400, 400, 101]);
		expect(batches(many).flat()).toEqual(many);
		expect(batches([line(0, 'a'.repeat(500_000)), line(1, 'a'.repeat(500_000))])).toHaveLength(2);
		expect(batches([])).toEqual([]);
	});
});

describe('pairing', () => {
	it('finds the longest run in the same order and skips empty words', () => {
		expect(inOrder(['a', 'b', 'c'], ['b', 'a', 'c'])).toHaveLength(2);
		expect(inOrder(['', 'a'], ['', 'a'])).toEqual([[1, 1]]);
		expect(inOrder([], ['a'])).toEqual([]);
	});

	it('reads capitals the way the screen shows them', () => {
		const n = node(0, { text: 'Due now', look: { textTransform: 'uppercase' } });
		expect(shownWords(n)).toBe('DUE NOW');
	});

	it('takes a box round one plain line as that line with a surface, and leaves a card alone', () => {
		const box = node(0, {
			kind: 'region',
			drawn: true,
			box: { x: 0, y: 0, w: 60, h: 24 },
			look: { backgroundColor: 'rgb(1, 2, 3)' }
		});
		const pill = foldPills([box, node(1, { parent: 0, text: 'New' })]);
		expect(pill.became.get(0)).toBe(1);
		expect(pill.nodes[1]).toMatchObject({
			drawn: true,
			box: { w: 60 },
			look: { backgroundColor: 'rgb(1, 2, 3)' }
		});
		expect(
			foldPills([box, node(1, { parent: 0, text: 'A' }), node(2, { parent: 0, text: 'B' })]).became
				.size
		).toBe(0);
	});

	it('reads a pair file and says which entry is wrong', () => {
		expect(parsePairs('[{"line":"abcdefgh12","sample":true}]')).toEqual([
			{ line: 'abcdefgh12', sample: true }
		]);
		expect(() => parsePairs('[{"line":"abcdefgh12"}]')).toThrow(/Entry 1/);
		expect(() => parsePairs('{}')).toThrow(/list/);
	});
});
