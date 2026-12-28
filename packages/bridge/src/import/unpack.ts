// agent-flow-board mockup import, PART 1: A HANDED-OVER DESIGN CUT INTO ITS BOARDS (AFB-20261228-0205)
// Two formats are known: a plain HTML page, and the packed export of a design canvas, one HTML file that holds its pages in
// <script type="__bundler/..."> parts. That export is two levels deep: every page is a bundle of its own with a manifest (scripts and
// fonts, gzip and base64), a map of outside addresses and a template. Anything else is refused by name, never half read. Everything
// is unpacked in memory under limits, because the file was made by somebody else. The content is data, never instructions.

// IMPORTED DEP-MODULES
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

// -- TYPES -- //

/** One resource of a bundle, unpacked. */
export type Resource = { id: string; mime: string; bytes: Buffer };
/** The parts of a packed page. */
export type Bundle = {
	resources: Map<string, Resource>;
	/** Outside addresses the export carries a copy of, by address. */
	outside: Map<string, string>;
	template: string;
};
export type Board = {
	/** A short name that stays the same when the design is imported again. */
	key: string;
	title: string;
	/** The page as the export holds it: what the original looks like when it is opened. */
	original: string;
	/** Its parts, for a packed page. */
	bundle: Bundle | null;
};
export type Unpacked = { format: 'html' | 'packed'; checksum: string; boards: Board[] };

// -- CONSTANTS -- //

export const MAX_BOARDS = 60;
/** The most a whole design may unpack to, so a small file can never grow without end. */
export const MAX_UNPACKED_BYTES = 400 * 1024 * 1024;
const PART = /<script\b[^>]*\btype="__bundler\/([a-z_]+)"[^>]*>/g;

// -- FUNCTIONS -- //

/** The JSON of each __bundler part of a page, by name. Null when the page has none. */
export function bundlerParts(html: string): Map<string, unknown> | null {
	const out = new Map<string, unknown>();
	for (const m of html.matchAll(PART)) {
		const from = (m.index ?? 0) + m[0].length;
		const to = html.indexOf('</script>', from);
		if (to < 0)
			throw new Error(`The part ${m[1]} of this export does not end. The file is cut off.`);
		try {
			out.set(m[1], JSON.parse(html.slice(from, to)));
		} catch {
			throw new Error(`The part ${m[1]} of this export is not valid JSON. The file is damaged.`);
		}
	}
	return out.size ? out : null;
}

/** Counts what was unpacked over the whole file. */
class Budget {
	left = MAX_UNPACKED_BYTES;
	take(n: number) {
		this.left -= n;
		if (this.left < 0)
			throw new Error(
				`This design unpacks to more than ${MAX_UNPACKED_BYTES / 1024 / 1024} MB, so it is not imported.`
			);
	}
}

function resourcesOf(manifest: unknown, budget: Budget): Map<string, Resource> {
	if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest))
		throw new Error('The manifest of this export has another shape than the one known here.');
	const out = new Map<string, Resource>();
	for (const [id, raw] of Object.entries(manifest)) {
		const e = raw as { mime?: unknown; compressed?: unknown; data?: unknown } | null;
		if (!e || typeof e.mime !== 'string' || typeof e.data !== 'string')
			throw new Error('A resource of this export has another shape than the one known here.');
		let bytes = Buffer.from(e.data, 'base64');
		if (e.compressed)
			bytes = gunzipSync(bytes, {
				maxOutputLength: Math.max(1, Math.min(budget.left + 1, 2 ** 31))
			});
		budget.take(bytes.byteLength);
		out.set(id, { id, mime: e.mime, bytes });
	}
	return out;
}

/** Reads the map of outside addresses, which older exports write as a list of pairs or objects. */
function outsideOf(raw: unknown): Map<string, string> {
	const out = new Map<string, string>();
	const add = (url: unknown, id: unknown) => {
		if (typeof url === 'string' && typeof id === 'string') out.set(url, id);
	};
	if (Array.isArray(raw))
		for (const e of raw) {
			if (Array.isArray(e)) add(e[0], e[1]);
			else if (e && typeof e === 'object') {
				const o = e as Record<string, unknown>;
				add(o.url ?? o.src ?? o.href ?? o.id, o.uuid ?? o.asset ?? o.key ?? o.resource);
			}
		}
	else if (raw && typeof raw === 'object')
		for (const [k, v] of Object.entries(raw)) {
			// Either way round: the address may be the key or the value
			if (/^https?:/.test(k)) add(k, v);
			else add(v, k);
		}
	return out;
}

const decode = (s: string) =>
	s
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, '&');

/** The title a page gives itself, without markup. */
export function titleOf(html: string): string {
	const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
	return decode(m?.[1] ?? '')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 200);
}

/** A short key from a title: lowercase letters, digits and dashes. A repeated one gets a number. */
export function boardKey(title: string, taken: Set<string>): string {
	const base =
		title
			.normalize('NFKD')
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-+/, '')
			.slice(0, 36)
			.replace(/-+$/, '') || 'board';
	let key = base;
	for (let n = 2; taken.has(key); n++) key = `${base.slice(0, 33)}-${n}`;
	taken.add(key);
	return key;
}

const bundleOf = (parts: Map<string, unknown>, budget: Budget): Bundle => {
	const template = parts.get('template');
	if (typeof template !== 'string')
		throw new Error('A page of this export has no template, so it is not a format known here.');
	return {
		resources: resourcesOf(parts.get('manifest'), budget),
		outside: outsideOf(parts.get('ext_resources')),
		template
	};
};

/** Cuts a design file into its boards. */
export function unpackDesign(bytes: Uint8Array): Unpacked {
	const checksum = createHash('sha256').update(bytes).digest('hex');
	const html = new TextDecoder('utf-8').decode(bytes).replace(/^\ufeff/, '');
	if (!/<html[\s>]|<!doctype html/i.test(html.slice(0, 4000)))
		throw new Error(
			'This is not an HTML design. A plain HTML page or a packed design export can be imported; Figma, PDF and picture designs cannot. The written requirements of the handover can still be listed.'
		);
	const parts = bundlerParts(html);
	const taken = new Set<string>();
	if (!parts) {
		const title = titleOf(html) || 'Design';
		return {
			format: 'html',
			checksum,
			boards: [{ key: boardKey(title, taken), title, original: html, bundle: null }]
		};
	}
	const budget = new Budget();
	const order = parts.get('page_order');
	// A single packed page has no order of its own: the file is the board
	if (!Array.isArray(order) || !order.length) {
		const bundle = bundleOf(parts, budget);
		const title = titleOf(bundle.template) || 'Design';
		return {
			format: 'packed',
			checksum,
			boards: [{ key: boardKey(title, taken), title, original: html, bundle }]
		};
	}
	if (order.length > MAX_BOARDS)
		throw new Error(`This design has ${order.length} pages; at most ${MAX_BOARDS} are imported.`);
	const resources = resourcesOf(parts.get('manifest'), budget);
	const boards: Board[] = [];
	for (const [i, id] of order.entries()) {
		const page = typeof id === 'string' ? resources.get(id) : undefined;
		if (!page) throw new Error(`Page ${i + 1} of this export is missing from the file.`);
		if (!page.mime.startsWith('text/html'))
			throw new Error(`Page ${i + 1} of this export is ${page.mime}, not a page.`);
		const original = page.bytes.toString('utf8');
		const inner = bundlerParts(original);
		const bundle = inner ? bundleOf(inner, budget) : null;
		const title = titleOf(bundle?.template ?? original) || `Board ${i + 1}`;
		boards.push({ key: boardKey(title, taken), title, original, bundle });
	}
	return { format: 'packed', checksum, boards };
}
