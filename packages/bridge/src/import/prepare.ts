// agent-flow-board mockup import, PART 2: ONE BOARD MADE READY FOR THE BOARD'S SANDBOX (AFB-20261228-0205)
// The board serves a mockup with no network and no code built from text (serve.ts, script-src 'unsafe-inline'). So the scripts and
// fonts the file carries go inline and the tier is declared. The packed export's runtime builds each page's logic with new Function,
// which the sandbox refuses, so ONE named transform writes that logic as a plain inline function and points the runtime at it. It is
// the only change of code this import makes (decision settled-8, amendment D1), it is matched by the exact text of the runtime, and any
// mismatch is refused, because a runtime that misses its logic draws the page half and says nothing. Nothing visible may change:
// proof.ts opens both pages and compares them.

// IMPORTED TYPES
import type { Board, Bundle } from './unpack.js';

// -- TYPES -- //

export type Prepared = {
	html: string;
	/** What was changed, in plain words, for the notes of the version. */
	changes: string[];
	/** Outside addresses the file does not carry (fonts of other alphabets as a rule). They do not load on the board. */
	missing: string[];
	/** The settings the design declares, with their choices: states start from them. */
	settings: Record<string, { options: (string | number | boolean)[]; default: unknown }>;
	/** The size the design was drawn at, when it says so. */
	preview: { width: number; height: number } | null;
};

// -- CONSTANTS -- //

/** The start of the one function of the runtime that builds a page's logic from text. */
export const RUNTIME_SITE =
	'function $o(e,n){return new Function("DCLogic","StreamableLogic","React",';
const RUNTIME_PATCH =
	'function $o(e,n){if(window.__boardLogic)return window.__boardLogic(te,te,U());return new Function("DCLogic","StreamableLogic","React",';
/** What the runtime hands to the logic on that same line: the patch passes the very same values. */
const RUNTIME_CALL = ')(te,te,U(),n)}';
const LOGIC_TAG = /<script\b([^>]*\btype="text\/x-dc"[^>]*)>([\s\S]*?)<\/script>/;
/** Links to the other boards of the design would leave the page. */
const STAY =
	'document.addEventListener("click",function(e){var a=e.target.closest&&e.target.closest("a[href]");if(a&&!/^#/.test(a.getAttribute("href")))e.preventDefault();},true);';
/** The sandbox has no storage: a page that reads back what it saved gets a storage that lives as long as the page. */
const STORAGE =
	'(function(){["localStorage","sessionStorage"].forEach(function(n){try{window[n].getItem("x")}catch(_){var m=new Map();var s={getItem:function(k){return m.has(String(k))?m.get(String(k)):null},setItem:function(k,v){m.set(String(k),String(v))},removeItem:function(k){m.delete(String(k))},clear:function(){m.clear()},key:function(i){return Array.from(m.keys())[i]||null},get length(){return m.size}};try{Object.defineProperty(window,n,{value:s,configurable:true})}catch(_){}}})})();';

// -- FUNCTIONS -- //

/** Script text that cannot end its own tag or open a comment when it stands inline. */
export const inlineScript = (code: string) =>
	code.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '\\x3C!--');

const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/'/g, '&#39;').replace(/</g, '&lt;');
const unescape = (s: string) =>
	s
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&amp;/g, '&');

/** The config tag of the board: one screen, its title, and the tier that says the look is binding. */
const configTag = (board: Pick<Board, 'key' | 'title'>) =>
	`<meta name="afb-config" content='${attr(
		JSON.stringify({ fidelity: 'handover', screens: [[board.key, board.title.slice(0, 32)]] })
	)}'>`;

/** Puts text right after the opening head tag, or at the very start of a page that has none. */
function intoHead(html: string, text: string): string {
	const head = /<head\b[^>]*>/i.exec(html);
	if (!head) return text + html;
	const at = head.index + head[0].length;
	return html.slice(0, at) + text + html.slice(at);
}

/** Every address a page would load from outside itself, in its markup and styles. */
export function outsideAddresses(html: string): string[] {
	const page = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, (s) =>
		s.slice(0, s.indexOf('>') + 1)
	);
	const out = new Set<string>();
	for (const m of page.matchAll(/url\(\s*["']?((?:https?:)?\/\/[^"')\s]+)/gi)) out.add(m[1]);
	for (const m of page.matchAll(
		/<(?:script|img|iframe|source|video|audio|embed)\b[^>]*\bsrc\s*=\s*["']((?:https?:)?\/\/[^"']+)/gi
	))
		out.add(m[1]);
	for (const m of page.matchAll(/<link\b[^>]*>/gi)) {
		if (!/\brel\s*=\s*["']?(?:stylesheet|icon|preload)/i.test(m[0])) continue;
		const href = /\bhref\s*=\s*["']((?:https?:)?\/\/[^"']+)/i.exec(m[0]);
		if (href) out.add(href[1]);
	}
	return [...out];
}

/** Files a page loads by a relative address. The import has only the page, so these would be lost. */
export function relativeFiles(html: string): string[] {
	const out = new Set<string>();
	for (const m of html.matchAll(
		/<(?:script|img|source|video|audio|embed)\b[^>]*\bsrc\s*=\s*["'](?!data:|blob:|https?:|\/\/|#)([^"']+)/gi
	))
		out.add(m[1]);
	for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
		if (!/\brel\s*=\s*["']?stylesheet/i.test(m[0])) continue;
		const href = /\bhref\s*=\s*["'](?!data:|https?:|\/\/)([^"']+)/i.exec(m[0]);
		if (href) out.add(href[1]);
	}
	return [...out];
}

/** The settings a packed page declares, with the choices of each. */
export function settingsOf(template: string): Pick<Prepared, 'settings' | 'preview'> {
	const none = { settings: {}, preview: null };
	const tag = LOGIC_TAG.exec(template);
	const raw = tag && /\bdata-props="([^"]*)"/.exec(tag[1])?.[1];
	if (!raw) return none;
	try {
		const parsed = JSON.parse(unescape(raw)) as Record<string, Record<string, unknown>>;
		const settings: Prepared['settings'] = {};
		for (const [name, p] of Object.entries(parsed)) {
			if (name.startsWith('$') || !p || typeof p !== 'object') continue;
			const options =
				Array.isArray(p.options) &&
				p.options.every((o) => ['string', 'number', 'boolean'].includes(typeof o))
					? (p.options as (string | number | boolean)[])
					: typeof p.default === 'boolean'
						? [true, false]
						: [];
			settings[name] = { options, default: p.default };
		}
		const size = parsed.$preview as { width?: unknown; height?: unknown } | undefined;
		return {
			settings,
			preview:
				typeof size?.width === 'number' && typeof size.height === 'number'
					? { width: size.width, height: size.height }
					: null
		};
	} catch {
		return none;
	}
}

/** The one resource of a bundle that is the page runtime. */
function runtimeOf(bundle: Bundle): string | null {
	for (const r of bundle.resources.values()) {
		if (!/javascript/.test(r.mime)) continue;
		const code = r.bytes.toString('utf8');
		if (code.includes('dc-runtime')) return code;
	}
	return null;
}

/** THE NAMED TRANSFORM: the runtime calls an inline function instead of building the same one from text. */
export function patchRuntime(code: string): string {
	const at = code.indexOf(RUNTIME_SITE);
	const next = code.indexOf('\n', at + RUNTIME_SITE.length + 200);
	const site = at < 0 ? '' : code.slice(at, next < 0 ? undefined : next + 400);
	if (at < 0 || code.indexOf(RUNTIME_SITE, at + 1) >= 0 || !site.includes(RUNTIME_CALL))
		throw new Error(
			"This export was made by another version of the design tool than the one this import knows: the place where its pages build their code looks different. Nothing was changed. The design's list can still be made from the original."
		);
	return code.replace(RUNTIME_SITE, () => RUNTIME_PATCH);
}

function preparePacked(board: Board, bundle: Bundle): Prepared {
	let page = bundle.template;
	if (/<(?:x-import|dc-import)\b/i.test(page))
		throw new Error(
			`"${board.title}" loads parts from other files (x-import), which this import does not carry over.`
		);
	const runtime = runtimeOf(bundle);
	if (!runtime)
		throw new Error(`"${board.title}" is packed without the runtime this import knows.`);
	const logic = LOGIC_TAG.exec(page);
	const changes = [
		"Scripts and fonts of the file stand inside the page. The runtime's code built from text is written as an inline function with the same words, because the board runs no code built from text.",
		'Links to other boards stay on the page.'
	];
	// The libraries stand before the runtime, which then finds them and loads nothing
	const libraries: string[] = [];
	for (const [url, id] of bundle.outside) {
		const lib = bundle.resources.get(id);
		if (!lib || !/javascript/.test(lib.mime)) continue;
		libraries.push(
			`<script data-part="library" data-from="${attr(url)}">${inlineScript(lib.bytes.toString('utf8'))}</script>`
		);
	}
	if (logic) {
		const code = logic[2];
		page =
			page.slice(0, logic.index) +
			`<script data-part="board-logic">window.__boardLogic=function(DCLogic,StreamableLogic,React){\n${inlineScript(code)}\n;return (typeof Component!=="undefined"&&Component)||undefined;};</script>\n<script${logic[1]}>class Component extends DCLogic{}</script>` +
			page.slice(logic.index + logic[0].length);
	}
	const patched = logic ? patchRuntime(runtime) : runtime;
	for (const r of bundle.resources.values()) {
		if (!page.includes(r.id)) continue;
		if (/javascript/.test(r.mime)) {
			const code = r.bytes.toString('utf8');
			const inline = `<script data-part="runtime">${inlineScript(code === runtime ? patched : code)}</script>`;
			page = page.replace(
				new RegExp(`<script\\b[^>]*\\bsrc="${r.id}"[^>]*>\\s*</script>`, 'g'),
				() => inline
			);
		} else page = page.replaceAll(r.id, `data:${r.mime};base64,${r.bytes.toString('base64')}`);
	}
	if (!page.includes('data-part="runtime"'))
		throw new Error(`"${board.title}" does not load its runtime where this import expects it.`);
	page = intoHead(
		page,
		`${configTag(board)}<script data-part="sandbox">${STORAGE}window.__resources={};${STAY}</script>${libraries.join('')}`
	);
	const where = motionParts(page);
	if (where) changes.push(where);
	return { html: page, changes, missing: outsideAddresses(page), ...settingsOf(bundle.template) };
}

/** Names the parts of a prepared page that hold its motion and behaviour, by the keys mockup_get reads them with. The libraries are left out. */
export function motionParts(html: string): string | null {
	const scripts = [...html.matchAll(/<script\b[^>]*>[\s\S]*?<\/script>/gi)];
	const logic = scripts.findIndex((m) => m[0].startsWith('<script data-part="board-logic"'));
	const styles = [...html.matchAll(/<style\b[^>]*>[\s\S]*?<\/style>/gi)];
	const moving = styles
		.map((m, i) => ({
			key: `style:${i + 1}`,
			moves: /@keyframes|\btransition|\banimation/i.test(m[0])
		}))
		.filter((s) => s.moves)
		.map((s) => s.key);
	if (logic < 0 && !moving.length) return null;
	return `To read for behaviour and motion, and nothing else of this page: ${[...(logic < 0 ? [] : [`behavior:${logic + 1}`]), ...moving].join(', ')}.`;
}

/** Makes one board ready to publish. Throws a plain sentence when it cannot be done without losing something. */
export function prepareBoard(board: Board): Prepared {
	if (board.bundle) return preparePacked(board, board.bundle);
	const files = relativeFiles(board.original);
	if (files.length)
		throw new Error(
			`"${board.title}" loads ${files.length} ${files.length === 1 ? 'file' : 'files'} beside it (${files.slice(0, 3).join(', ')}), which one HTML file does not carry. Export the design as one file.`
		);
	// A page that already names a tier keeps its config; the tier is what the import says it is
	const page = board.original.replace(/<meta\b[^>]*\bname\s*=\s*["']afb-config["'][^>]*>/gi, '');
	return {
		html: intoHead(
			page,
			`${configTag(board)}<script data-part="sandbox">${STORAGE}${STAY}</script>`
		),
		changes: ['Links stay on the page.'],
		missing: outsideAddresses(page),
		settings: {},
		preview: null
	};
}
