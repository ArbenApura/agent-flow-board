// agent-flow-board mockup compare: THE BUILT PAGE MEASURED AGAINST THE HANDED-OVER DESIGN, LINE BY LINE (AFB-20261228-0205)
// The agent opens the built page in its own tab of the AFB Browser, in the state and at the width it wants to check. This command only
// reads that tab: it never clicks, types or loads anything in it. The design is opened beside it from the board (or from the original
// file, checked by its checksum), in the same state and width. The result goes to the board, one entry for each line of the list, so
// a line is met because it was measured and never because somebody typed it.

// IMPORTED TYPES
import type { DesignState } from '../import/pages.js';
import type { Fetch } from '../device.js';
import type { PageList, PageNode } from './collect.js';
import type { PairHint } from './autopair.js';
// IMPORTED DEP-MODULES
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// IMPORTED MODULES
import { pageOfTarget, withBridge } from '../browser/service.js';
import { hostOf } from '../browser/redact.js';
import { currentTab } from '../browser/sessions.js';
import { helperKey, readRegistry, readState, withSessionLock } from '../browser/state.js';
import { listed, wordsInside, lineText } from '../import/lines.js';
import { enterState, openDesign, readPage, withDesignBrowser } from '../import/pages.js';
import { unpackDesign } from '../import/unpack.js';
import { call, failure, pullMockup } from '../mockup.js';
import { comparePages } from './autopair.js';
import { MAX_NODES, collectSource, hash, keysOf } from './collect.js';

// -- TYPES -- //

export type CompareOptions = {
	server: string;
	org: string;
	token: string;
	fetch: Fetch;
	/** The published design, or nothing when the original file is given. */
	mockup?: string;
	/** The original file, for a board that has no preview. */
	design?: string;
	item?: string;
	/** Which board of the design, by its key. */
	board?: string;
	session: string;
	helper?: string;
	state: string;
	width: number;
	/** Only this part of the built page is read. */
	within?: string;
	/** The pair file. */
	pairs?: string;
	log: (line: string) => void;
	wait?: (ms: number) => Promise<unknown>;
};
export type LineReport = { key: string; line: string; diffs: string[] };
export type CompareReport = {
	board: string;
	state: string;
	width: number;
	host: string;
	clean: number;
	open: number;
	extras: number;
	/** Lines that are not clean, the first ones. */
	differs: LineReport[];
	/** Things only the built page shows, the first ones. */
	onlyInPage: string[];
	/** Lines accepted as sample data, with the words on both sides left for a person to look at. */
	samples: number;
	more: number;
};
type DesignSource = {
	source: string;
	item: string;
	board: string;
	title: string;
	status: string;
	mockup: string | null;
	mockupVersion: number | null;
	checksum: string;
	widths: number[];
	viewHeight: number | null;
	states: DesignState[];
	lines: {
		key: string;
		class: string;
		text: string;
		place: string;
		shownIn: string[];
		state: string;
	}[];
};

// -- CONSTANTS -- //

const SHOW = 60;
const MAX_EXTRAS = 500;
const DEFAULT_HEIGHT = 1000;
const NOT_FOUND = /^(not found|no such box) in the built page/;

// -- FUNCTIONS -- //

/** Reads the pair file: `[{ "line": "<key>", "words": "<what the page says>", "sample": true }]`. */
export function parsePairs(raw: string): PairHint[] {
	let list: unknown;
	try {
		list = JSON.parse(raw);
	} catch {
		throw new Error('The pair file is not valid JSON.');
	}
	if (!Array.isArray(list)) throw new Error('The pair file holds a list.');
	return list.map((p, i) => {
		const h = p as Partial<PairHint> | null;
		if (
			!h ||
			typeof h.line !== 'string' ||
			!/^[a-z0-9]{8,64}$/.test(h.line) ||
			(h.words === undefined && h.sample !== true)
		)
			throw new Error(
				`Entry ${i + 1} of the pair file needs a "line" (the key of a design line) and "words" (what the page says) or "sample": true.`
			);
		return {
			line: h.line,
			...(h.words !== undefined ? { words: String(h.words).slice(0, 2000) } : {}),
			...(h.sample ? { sample: true } : {})
		};
	});
}

/** Compares two readings and names each line by its key in the design list. */
export function compareLists(o: {
	board: string;
	design: PageList;
	page: PageList;
	within?: string;
	hints?: PairHint[];
}) {
	const keys = keysOf(o.board, o.design.nodes);
	const at = new Map(keys.map((k, i) => [k, o.design.nodes[i].i]));
	const unknown = (o.hints ?? []).filter((h) => !at.has(h.line));
	const design = listed(o.design.nodes);
	const page = listed(o.page.nodes);
	const root = o.within ? (o.page.area ?? null) : null;
	const r = comparePages({
		design,
		page,
		allDesign: o.design.nodes,
		allPage: o.page.nodes,
		widthDesign: o.design.width,
		area: root ?? { x: 0, y: 0, w: o.page.width, h: 1e6 },
		part: Boolean(o.within),
		hints: new Map((o.hints ?? []).filter((h) => at.has(h.line)).map((h) => [at.get(h.line)!, h]))
	});
	const insideP = wordsInside(o.page.nodes);
	const seen = new Map<string, number>();
	const extras = r.extras.map((i) => {
		const n = o.page.nodes[i] as PageNode;
		const text = lineText(n, o.page.nodes, insideP);
		const facts = [n.kind, n.role, text, n.path].join('\u0000');
		const nth = (seen.get(facts) ?? 0) + 1;
		seen.set(facts, nth);
		return {
			key: hash(o.board, 'extra', facts, String(nth)),
			text: text.slice(0, 2000),
			place: (n.path.replace(/^ > /, '') || 'page').slice(-1000)
		};
	});
	return {
		results: r.results.map((x) => ({
			key: keys[x.index],
			ok: x.ok,
			diffs: x.diffs,
			sample: x.sample
		})),
		extras,
		unknown: unknown.map((h) => h.line)
	};
}

async function send<T>(
	o: CompareOptions,
	method: 'GET' | 'POST',
	path: string,
	body?: unknown
): Promise<T> {
	const res = await call(
		o,
		method,
		`/orgs/${encodeURIComponent(o.org)}${path}`,
		body === undefined ? undefined : JSON.stringify(body),
		body === undefined ? {} : { 'content-type': 'application/json' },
		`compare-${randomBytes(12).toString('hex')}`
	);
	if (!res.ok) throw new Error(await failure(res));
	return (await res.json()) as T;
}

/** Finds the list a comparison belongs to: by its mockup, or by the board of the original file. */
async function findSource(o: CompareOptions): Promise<DesignSource> {
	let item = o.item;
	if (!item && o.mockup) {
		const m = await send<{ plan: { ref: string } | null }>(
			o,
			'GET',
			`/mockups/${encodeURIComponent(o.mockup)}`
		);
		item = m.plan?.ref;
	}
	if (!item) throw new Error('Name the plan the design belongs to: --item <reference>.');
	const read = await send<{
		trace: {
			lists?: { id: string; list: string; board?: string; status: string; mockup: string | null }[];
		} | null;
	}>(o, 'GET', `/trace?item=${encodeURIComponent(item)}&list=design&state=retired`);
	const lists = (read.trace?.lists ?? []).filter(
		(l) => l.list === 'design' && l.status === 'complete'
	);
	if (!lists.length)
		throw new Error(
			`${item} has no complete design list. Import the design first: agent-flow-board mockup import.`
		);
	const fits = o.mockup
		? lists.filter((l) => l.mockup === o.mockup)
		: lists.filter((l) => !o.board || l.board === o.board);
	if (fits.length !== 1)
		throw new Error(
			o.mockup
				? 'That mockup is not an imported design of this plan.'
				: `Say which board: --board <key>. This plan has ${lists.map((l) => l.board).join(', ')}.`
		);
	return send<DesignSource>(o, 'GET', `/trace/design/${fits[0].id}`);
}

/** The HTML of the design as it is compared: the version the list was made with, or the original file with the right checksum. */
async function designHtml(
	o: CompareOptions,
	source: DesignSource
): Promise<{ html: string; sandboxed: boolean }> {
	if (o.design) {
		const unpacked = unpackDesign(new Uint8Array(readFileSync(o.design)));
		if (unpacked.checksum !== source.checksum)
			throw new Error(
				'That file is not the design this list was made from: its checksum is another one.'
			);
		const board = unpacked.boards.find((b) => b.key === source.board);
		if (!board) throw new Error(`The file has no board ${source.board}.`);
		return { html: board.original, sandboxed: false };
	}
	if (!source.mockup || !source.mockupVersion)
		throw new Error(
			'This board has no preview on the board. Give the original file with --design.'
		);
	const dir = mkdtempSync(join(tmpdir(), 'afb-compare-'));
	try {
		const out = join(dir, 'design.html');
		await pullMockup({
			server: o.server,
			org: o.org,
			token: o.token,
			fetch: o.fetch,
			mockup: source.mockup,
			out,
			version: source.mockupVersion,
			log: () => undefined,
			wait: o.wait
		});
		return { html: readFileSync(out, 'utf8'), sandboxed: true };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** Reads the session's own tab as it stands. Nothing in it is changed. */
async function readTab(
	o: CompareOptions,
	state: DesignState
): Promise<{ list: PageList; host: string }> {
	const key = o.helper ? helperKey(o.session, o.helper) : o.session;
	return withSessionLock(key, async () => {
		const running = readState();
		const registry = readRegistry();
		const entry = Object.hasOwn(registry.sessions, key) ? registry.sessions[key] : null;
		const tab = entry ? currentTab(entry) : null;
		if (!running || !tab)
			throw new Error(
				`This session has no open page. Open the built page first: agent-flow-board browser open <address> --session ${o.session}`
			);
		return withBridge(running.port, async (browser) => {
			const page = await pageOfTarget(browser, tab.targetId);
			if (!page) throw new Error('That tab was closed. Open the built page again.');
			const list = (await page.evaluate(
				collectSource({ within: o.within, max: MAX_NODES })
			)) as PageList;
			if (list.width !== o.width)
				throw new Error(
					`The page is ${list.width} px wide. Set the width first: agent-flow-board browser viewport ${o.width} ${list.height} --session ${o.session}`
				);
			if (!list.nodes.length)
				throw new Error(
					o.within
						? `Nothing on the page is "${o.within}", or it is empty.`
						: 'The page shows nothing.'
				);
			if (list.cut)
				throw new Error(
					`The page shows more than ${MAX_NODES} things. Name a part of it with --within.`
				);
			const proof = state.proof.replace(/\s+/g, '').toLowerCase();
			if (proof && !list.bodyText.replace(/\s+/g, '').toLowerCase().includes(proof))
				throw new Error(
					`The page is not in the state "${state.name}": its text "${state.proof.slice(0, 120)}" is not on show. Open that state first.${state.actions.length ? ` In the design it opens with: ${state.actions.map((a) => `${a.do} ${a.target ?? a.value ?? ''}`).join(', then ')}.` : ''}`
				);
			return { list, host: hostOf(page.url()) };
		});
	});
}

/** Runs one comparison: one board, one state, one width. */
export async function compareBuild(o: CompareOptions): Promise<CompareReport> {
	const source = await findSource(o);
	if (!source.widths.includes(o.width))
		throw new Error(
			`This design is compared at ${source.widths.join(' and ')} px. Pass --width with one of them.`
		);
	const state = source.states.find((s) => s.name === o.state);
	if (!state)
		throw new Error(
			`This design has no state "${o.state}". Its states: ${source.states.map((s) => s.name).join(', ')}.`
		);
	if (state.widths && !state.widths.includes(o.width))
		throw new Error(
			`The design has the state "${state.name}" only at ${state.widths.join(' and ')} px. There is nothing to compare at ${o.width}.`
		);
	const pairText = o.pairs ? readFileSync(o.pairs, 'utf8') : null;
	const hints = pairText ? parsePairs(pairText) : [];
	// The page first: a wrong width or state is said before anything is opened
	const { list: page, host } = await readTab(o, state);
	const { html, sandboxed } = await designHtml(o, source);
	const design = await withDesignBrowser(async (browser) => {
		const d = await openDesign(browser, {
			html,
			sandboxed,
			width: o.width,
			height: source.viewHeight ?? DEFAULT_HEIGHT
		});
		try {
			const why = await enterState(d.page, state);
			if (why) throw new Error(`The design does not open its state "${state.name}": ${why}.`);
			return await readPage(d.page);
		} finally {
			await d.close();
		}
	});
	if (design.cut)
		throw new Error(
			`The design shows more than ${MAX_NODES} things in this state, more than one comparison reads.`
		);
	const r = compareLists({ board: source.board, design, page, within: o.within, hints });
	if (r.unknown.length)
		o.log(
			`${r.unknown.length} entries of the pair file name a line this state does not show: ${r.unknown.slice(0, 5).join(', ')}.`
		);
	if (r.extras.length > MAX_EXTRAS)
		throw new Error(
			`The page shows ${r.extras.length} things the design does not have. It is probably another page or part: name the part with --within.`
		);
	const lines = new Map(source.lines.map((l) => [l.key, l]));
	const mine = r.results
		.filter((x) => lines.get(x.key)?.shownIn.includes(state.name))
		// Only a part of the page was read: what is not in it may stand in another part, so nothing is said about it and it stays as it was
		.filter((x) => !o.within || !x.diffs.some((d) => NOT_FOUND.test(d)));
	// A line of this state that the design does not show at this width (a phone menu at 1440) has nothing to compare here. If the page
	// shows it all the same it is among the extras, and the server never takes a line as met that no width showed
	const read = new Set(r.results.map((x) => x.key));
	const absent = source.lines
		.filter((l) => l.class !== 'unchecked' && l.class !== 'extra')
		.filter((l) => l.shownIn.includes(state.name) && !read.has(l.key))
		.map((l) => ({ key: l.key, ok: true, diffs: [], absent: true }));
	const said = await send<{ clean: number; open: number; extras: number }>(
		o,
		'POST',
		'/trace/compare',
		{
			source: source.source,
			width: o.width,
			state: state.name,
			area: o.within ?? '',
			designVersion: source.mockupVersion,
			host,
			pairs: pairText ? createHash('sha256').update(pairText).digest('hex') : null,
			results: [...mine.map(({ sample, ...x }) => (sample ? { ...x, sample } : x)), ...absent],
			extras: r.extras
		}
	);
	// A line somebody settled another way is not news; the rest is named
	const settled = new Set(['asked', 'differs', 'excluded', 'superseded', 'allowed']);
	const differs = mine
		.filter((x) => !x.ok && !settled.has(lines.get(x.key)!.state))
		.map((x) => ({ key: x.key, line: `${lines.get(x.key)!.text.slice(0, 120)}`, diffs: x.diffs }));
	return {
		board: source.board,
		state: state.name,
		width: o.width,
		host,
		clean: said.clean,
		open: said.open,
		extras: said.extras,
		differs: differs.slice(0, SHOW),
		onlyInPage: r.extras.slice(0, SHOW).map((e) => e.text.slice(0, 160)),
		samples: mine.filter((x) => x.sample).length,
		more: Math.max(0, differs.length - SHOW) + Math.max(0, r.extras.length - SHOW)
	};
}
