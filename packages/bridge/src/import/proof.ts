// THE PROOF THAT AN IMPORT CHANGED NOTHING A PERSON SEES (AFB-20261228-0205)
// The original and the prepared page are opened side by side, the prepared one under the policy the board serves, at every width and
// in every state, and compared thing by thing: words, place and look. One difference stops the publish and is named. Two pages that
// are both empty or both broken prove nothing, so each side needs things on show, the state's own text, and no refused script.

// IMPORTED TYPES
import type { Browser } from 'playwright-core';
import type { PageList, PageNode } from '../inspect/collect.js';
import type { DesignState } from './pages.js';
// IMPORTED MODULES
import { MAX_NODES, labelOf } from '../inspect/collect.js';
import { enterState, openDesign, readPage, within } from './pages.js';
import { pool } from './states.js';

// -- TYPES -- //

export type ProofProblem = { state: string; width: number; what: string };
export type Proof = {
	ok: boolean;
	/** Pairs of pages opened and things compared over all of them. */
	pages: number;
	things: number;
	problems: ProofProblem[];
	/** States the original itself does not open at a width: a phone layout has no wide menu. */
	unopened: ProofProblem[];
	/** What the original showed, by `${width}|${state}`: the lists are made from these. */
	lists: Map<string, PageList>;
};

// -- CONSTANTS -- //

const MAX_PROBLEMS = 20;
/** The longest one page may take to open a state and be read. */
const READ_MS = 90_000;
/** Rounding of a browser's layout, never a visible difference. */
const BOX_PX = 0.6;

// -- FUNCTIONS -- //

/** The first difference between two readings of the same thing, or null. */
export function nodeDifference(a: PageNode, b: PageNode): string | null {
	const at = `"${labelOf(a).slice(0, 60) || a.role || a.kind}"`;
	if (a.kind !== b.kind || a.role !== b.role)
		return `${at} is a ${b.kind} ${b.role}, it was a ${a.kind} ${a.role}`;
	if (a.text !== b.text) return `${at} reads "${b.text.slice(0, 60)}"`;
	if (a.name !== b.name || a.placeholder !== b.placeholder) return `${at} has another name`;
	for (const k of ['x', 'y', 'w', 'h'] as const)
		if (Math.abs(a.box[k] - b.box[k]) > BOX_PX)
			return `${at}: ${k} is ${b.box[k]}, it was ${a.box[k]}`;
	for (const [p, v] of Object.entries(a.look))
		if (b.look[p] !== v) return `${at}: ${p} is ${b.look[p]}, it was ${v}`;
	if (JSON.stringify(a.runs) !== JSON.stringify(b.runs))
		return `${at}: a part of it looks different`;
	return null;
}

/** Every difference between two readings of the same page, the first ones named. */
export function pageDifferences(a: PageList, b: PageList): string[] {
	if (!a.nodes.length) return ['the original shows nothing'];
	if (a.nodes.length !== b.nodes.length) {
		const have = new Set(b.nodes.map((n) => `${n.role}|${labelOf(n)}`));
		const lost = a.nodes.find((n) => !have.has(`${n.role}|${labelOf(n)}`));
		return [
			`${b.nodes.length} things are on show, the original has ${a.nodes.length}${lost ? `; the first one missing is "${labelOf(lost).slice(0, 60) || lost.role}"` : ''}`
		];
	}
	const out: string[] = [];
	for (let i = 0; i < a.nodes.length && out.length < MAX_PROBLEMS; i++) {
		const d = nodeDifference(a.nodes[i], b.nodes[i]);
		if (d) out.push(d);
	}
	if (!out.length && a.bodyText !== b.bodyText) out.push('the words of the page differ');
	return out;
}

/** Opens both pages in every state at every width and compares them. */
export async function proveBoard(
	browser: Browser,
	o: {
		original: string;
		prepared: string | null;
		states: DesignState[];
		widths: number[];
		height: number;
		workers: number;
	}
): Promise<Proof> {
	const lists: Proof['lists'] = new Map();
	const problems: ProofProblem[] = [];
	let things = 0;
	const unopened: ProofProblem[] = [];
	const jobs = o.widths.flatMap((width) =>
		o.states.filter((s) => s.widths?.includes(width) ?? true).map((state) => ({ width, state }))
	);
	await pool(jobs, o.workers, async ({ width, state }) => {
		const say = (what: string) => problems.push({ state: state.name, width, what });
		const read = async (html: string, sandboxed: boolean) => {
			const d = await openDesign(browser, { html, sandboxed, width, height: o.height });
			const look = async () => {
				const why = await enterState(d.page, state);
				if (why) return why;
				const list = await readPage(d.page);
				// A list that is cut would leave things out of the proof and of the lines, so it is refused and never sent
				if (list.cut)
					throw new Error(
						`it shows more than ${MAX_NODES} things at once, more than one list takes. Split the page or name the parts as states`
					);
				return { list, errors: [...new Set(d.errors)] };
			};
			try {
				return await within(READ_MS, look());
			} finally {
				await d.close();
			}
		};
		try {
			let a = await read(o.original, false);
			// Once more on its own: a busy computer must not look like a state the design does not have
			if (typeof a === 'string') a = await read(o.original, false);
			if (typeof a === 'string') {
				unopened.push({ state: state.name, width, what: a });
				return;
			}
			lists.set(`${width}|${state.name}`, a.list);
			if (o.prepared === null) return;
			let b = await read(o.prepared, true);
			if (typeof b === 'string') b = await read(o.prepared, true);
			if (typeof b === 'string') {
				say(`the prepared page: ${b}`);
				return;
			}
			// An error the original has too is the design's own; a new one was made here
			const fresh = b.errors.filter((e) => !a.errors.includes(e));
			if (fresh.length) say(`the prepared page fails: ${fresh[0]}`);
			for (const d of pageDifferences(a.list, b.list)) say(d);
			things += a.list.nodes.length;
		} catch (e) {
			say(
				`could not be opened: ${e instanceof Error ? e.message.split('\n')[0].slice(0, 200) : 'unknown error'}`
			);
		}
	});
	return {
		ok: problems.length === 0,
		pages: lists.size,
		unopened,
		things,
		problems: problems.slice(0, MAX_PROBLEMS),
		lists
	};
}
