// OFFICE FILES AS TEXT FOR AGENTS (AFB-20261210-1641): DOCX TO MARKDOWN, PPTX ONE PART PER SLIDE, XLSX ONE CSV PER SHEET
// Only the XML parts that carry text are opened (zip.ts bounds every inflate), and every line is counted against the text budget
// as it is written (budget.ts), so a file whose text expands stops at the budget and says truncated. A part holding a document
// type declaration is refused: entities are never expanded. The XML is read with plain patterns, never an XML library, because
// only a few tags matter and nothing in a file can make the reader load anything else. The text is untrusted data for a model.

// IMPORTED TYPES
import type { Converted, TextBudget } from './budget';
// IMPORTED MODULES
import { PartWriter } from './budget';
import { ConvertError, fileBudget, listZip, readEntryText } from './zip';

// -- CONSTANTS -- //

/** The most rows of one sheet that are read. */
export const MAX_SHEET_ROWS = 100_000;
/** The most columns of one sheet that are read (column SR). */
export const MAX_SHEET_COLUMNS = 512;
/** The most empty rows written between two rows of a sheet, so row numbers hold without a huge gap filling the text. */
export const MAX_ROW_GAP = 1000;
/** The most slides of one presentation that are read. */
export const MAX_SLIDES = 5000;
// A tag never holds a raw <, so a match attempt stops at the next one: the scan stays linear on a part full of unclosed tags
// The lookahead after the name stops the name from giving back characters one by one on a long run with no end of tag
const TAG = /<(\/?)([A-Za-z_][\w.:-]*)(?=[\s/>])([^<>]*?)(\/?)>|([^<]+)/g;
const ENTITY = /&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi;
const NAMED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

// -- FUNCTIONS -- //

/** XML text with its five named entities and numeric references decoded. Anything else stays as written. */
export function decodeXml(s: string): string {
	return s.replace(ENTITY, (whole, e: string) => {
		const k = e.toLowerCase();
		if (k in NAMED) return NAMED[k];
		const code = k.startsWith('#x') ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
		return Number.isInteger(code) &&
			code > 0 &&
			code <= 0x10ffff &&
			(code < 0xd800 || code > 0xdfff)
			? String.fromCodePoint(code)
			: '';
	});
}

/** Refuses a part that declares a document type, so no entity of the file is ever expanded. */
function refuseDoctype(xml: string) {
	if (/<!DOCTYPE|<!ENTITY/i.test(xml))
		throw new ConvertError('unsupported', 'The file declares a document type, which is not read.');
}

/** The value of one attribute in a tag's attribute text, decoded, or null. */
function attr(attrs: string, name: string): string | null {
	const needle = `${name}="`;
	// A name may also end a longer one (r inside xr:r), so only a match after a space or at the start counts
	for (let at = attrs.indexOf(needle); at >= 0; at = attrs.indexOf(needle, at + 1)) {
		if (at > 0 && !/\s/.test(attrs[at - 1])) continue;
		const from = at + needle.length;
		const to = attrs.indexOf('"', from);
		return to < 0 ? null : decodeXml(attrs.slice(from, to));
	}
	return null;
}

/**
 * The elements named `name` in document order: their attribute text and their content (null for an empty element). Found
 * with indexOf, never a backtracking pattern, so a part full of unclosed tags is read in linear time: once no closing tag is
 * left, no later element can close either and the walk ends. Elements of these names never nest in Office files.
 */
function* elements(xml: string, name: string): Generator<{ attrs: string; body: string | null }> {
	const open = `<${name}`;
	const close = `</${name}>`;
	let at = 0;
	let gt = -1;
	while ((at = xml.indexOf(open, at)) >= 0) {
		const next = xml[at + open.length];
		// A longer name that starts the same (<a:t and <a:tab) is not this element
		if (
			next !== '>' &&
			next !== '/' &&
			next !== ' ' &&
			next !== '\t' &&
			next !== '\r' &&
			next !== '\n'
		) {
			at += open.length;
			continue;
		}
		// The end of the tag is looked up again only once the walk has passed the last one found
		if (gt < at) gt = xml.indexOf('>', at);
		if (gt < 0) return;
		const head = xml.slice(at + open.length, gt);
		const lt = head.indexOf('<');
		if (lt >= 0) {
			at += open.length + lt;
			continue;
		}
		if (head.endsWith('/')) {
			yield { attrs: head.slice(0, -1), body: null };
			at = gt + 1;
			continue;
		}
		const stop = xml.indexOf(close, gt + 1);
		if (stop < 0) return;
		yield { attrs: head, body: xml.slice(gt + 1, stop) };
		at = stop + close.length;
	}
}

/** The content of the first element named `name`, or undefined. */
function firstBody(xml: string, name: string): string | undefined {
	for (const e of elements(xml, name)) return e.body ?? '';
	return undefined;
}

/** The relationship targets of a .rels part, by id. */
function relationships(xml: string | null): Map<string, string> {
	const out = new Map<string, string>();
	if (!xml) return out;
	refuseDoctype(xml);
	for (const e of elements(xml, 'Relationship')) {
		const id = attr(e.attrs, 'Id');
		const target = attr(e.attrs, 'Target');
		if (id && target) out.set(id, target);
	}
	return out;
}

/** The zip path of a relationship target written relative to `base` (a folder such as ppt/ or xl/). */
function resolveTarget(base: string, target: string): string {
	const parts = (target.startsWith('/') ? target.slice(1) : `${base}${target}`).split('/');
	const out: string[] = [];
	for (const p of parts) {
		if (p === '..') out.pop();
		else if (p && p !== '.') out.push(p);
	}
	return out.join('/');
}

/** One Markdown table cell: no pipe and no line break may break the row. */
const cellText = (s: string) =>
	s
		.replace(/\|/g, '\\|')
		.replace(/\s*\n\s*/g, ' ')
		.trim();

/** A DOCX as Markdown: headings, paragraphs, list items and tables, one part per heading of level 1 or 2. */
export async function docxToText(bytes: Uint8Array, budget: TextBudget): Promise<Converted> {
	const entries = listZip(bytes);
	const xml = await readEntryText(bytes, entries, 'word/document.xml', fileBudget());
	if (xml === null) throw new ConvertError('damaged', 'The file has no document text.');
	refuseDoctype(xml);
	const w = new PartWriter(budget);
	let headings = 0;
	let tableDepth = 0;
	let rows: string[][] = [];
	let row: string[] | null = null;
	let cell: string[] | null = null;
	type Para = { text: string[]; style: string | null; list: boolean };
	// Paragraphs nest (a text box inside a run of its anchor paragraph), so they are a stack: an inner one never replaces
	// the outer one, whose text before and after the box is kept
	const paras: Para[] = [];
	let para: Para | null = null;
	let inText = false;
	// The Fallback copy of a text box repeats the Choice copy, so its content is skipped
	let fallbackDepth = 0;
	let changeDepth = 0;

	const emitTable = () => {
		const kept = rows.filter((r) => r.some((c) => c));
		if (!kept.length) return;
		// A loop, not Math.max(...rows): a very long table would pass the argument limit
		let width = 0;
		for (const r of kept) width = Math.max(width, r.length);
		const line = (r: string[]) =>
			`| ${Array.from({ length: width }, (_, i) => cellText(r[i] ?? '')).join(' | ')} |`;
		w.line(line(kept[0]));
		w.line(`|${' --- |'.repeat(width)}`);
		for (const r of kept.slice(1)) if (!w.line(line(r))) return;
		w.line('');
	};

	const emitParagraph = (p: NonNullable<typeof para>) => {
		const text = p.text.join('').trim();
		if (!text) return;
		const style = (p.style ?? '').toLowerCase();
		const m = /^heading\s?(\d)$/.exec(style);
		const level = style === 'title' ? 1 : m ? Math.min(6, Number(m[1])) : 0;
		if (level && level <= 2) {
			headings++;
			w.start(text);
		}
		w.line(level ? `${'#'.repeat(level)} ${text}` : p.list ? `- ${text}` : text);
		w.line('');
	};

	for (const t of xml.matchAll(TAG)) {
		if (w.full) break;
		const [, close, name, attrs, selfClose, text] = t;
		if (name === 'mc:Fallback' && !selfClose) {
			fallbackDepth = Math.max(0, fallbackDepth + (close ? -1 : 1));
			continue;
		}
		if (fallbackDepth > 0) continue;
		if (text !== undefined) {
			if (inText && para) para.text.push(decodeXml(text));
			continue;
		}
		if (name === 'w:tbl') {
			if (close) {
				if (tableDepth === 1) {
					emitTable();
					rows = [];
				}
				tableDepth = Math.max(0, tableDepth - 1);
			} else if (!selfClose) tableDepth++;
		} else if (name === 'w:tr' && tableDepth === 1) {
			if (close) {
				if (row) rows.push(row);
				row = null;
			} else row = [];
		} else if (name === 'w:tc' && tableDepth === 1) {
			if (close) {
				if (row && cell) row.push(cell.join(' '));
				cell = null;
			} else cell = [];
		} else if (name === 'w:p') {
			if (close) {
				const done = paras.pop();
				para = paras[paras.length - 1] ?? null;
				if (done) {
					if (tableDepth > 0) {
						const text = done.text.join('').trim();
						if (text) cell?.push(text);
					} else emitParagraph(done);
				}
			} else if (!selfClose) {
				para = { text: [], style: null, list: false };
				paras.push(para);
			}
		} else if (name === 'w:pPrChange' && !selfClose) {
			// A tracked formatting change holds the old style: its pStyle and numPr are not the paragraph's
			changeDepth = Math.max(0, changeDepth + (close ? -1 : 1));
		} else if (name === 'w:pStyle' && para && !changeDepth) para.style = attr(attrs, 'w:val');
		else if (name === 'w:numPr' && para && !close && !changeDepth) para.list = true;
		else if (name === 'w:t') inText = !close && !selfClose;
		else if ((name === 'w:tab' || name === 'w:br' || name === 'w:cr') && para && !close)
			para.text.push(name === 'w:tab' ? '\t' : '\n');
	}
	return w.finish(headings ? 'Start' : 'Document');
}

/** A PPTX as one part per slide, in the order of the presentation, each paragraph a line. */
export async function pptxToText(bytes: Uint8Array, budget: TextBudget): Promise<Converted> {
	const entries = listZip(bytes);
	const inflate = fileBudget();
	const pres = await readEntryText(bytes, entries, 'ppt/presentation.xml', inflate);
	if (pres === null) throw new ConvertError('damaged', 'The file has no slides.');
	refuseDoctype(pres);
	const rels = relationships(
		await readEntryText(bytes, entries, 'ppt/_rels/presentation.xml.rels', inflate)
	);
	// Each slide file once, in presentation order: a list naming one slide many times reads it once
	const paths: string[] = [];
	const seen = new Set<string>();
	for (const e of elements(pres, 'p:sldId')) {
		const id = attr(e.attrs, 'r:id');
		const target = id ? rels.get(id) : undefined;
		if (!target) continue;
		const path = resolveTarget('ppt/', target);
		if (seen.has(path)) continue;
		seen.add(path);
		paths.push(path);
	}
	const w = new PartWriter(budget);
	if (paths.length > MAX_SLIDES) w.cut = true;
	let n = 0;
	for (const path of paths.slice(0, MAX_SLIDES)) {
		if (w.full) break;
		const xml = await readEntryText(bytes, entries, path, inflate);
		if (xml === null) continue;
		refuseDoctype(xml);
		n++;
		w.start(`Slide ${n}`);
		let any = false;
		for (const p of elements(xml, 'a:p')) {
			if (p.body === null) continue;
			// A soft line break becomes a line break of the text, not two words run together
			const body = p.body.replace(/<a:br\b[^<>]*>/g, '<a:t>\n</a:t>');
			const text = [...elements(body, 'a:t')]
				.map((t) => decodeXml(t.body ?? ''))
				.join('')
				.trim();
			if (!text) continue;
			any = true;
			if (!w.line(text)) break;
		}
		if (!any) w.markEmpty();
	}
	return w.finish('Slide 1');
}

/** The zero-based column of a cell reference such as AB12, or null. */
function columnOf(ref: string | null): number | null {
	const m = ref ? /^([A-Z]{1,3})\d*$/.exec(ref) : null;
	if (!m) return null;
	let n = 0;
	for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
	return n - 1;
}

/** One CSV field, quoted when it holds a comma, a quote or a line break. */
const csvField = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** The text of every <t> inside a string item, joined (rich text runs included). */
const runText = (xml: string) =>
	[...elements(xml, 't')].map((t) => decodeXml(t.body ?? '')).join('');

/** An XLSX as one CSV part per sheet: values as stored (a date is its serial number), gaps between columns kept. */
export async function xlsxToText(bytes: Uint8Array, budget: TextBudget): Promise<Converted> {
	const entries = listZip(bytes);
	const inflate = fileBudget();
	const book = await readEntryText(bytes, entries, 'xl/workbook.xml', inflate);
	if (book === null) throw new ConvertError('damaged', 'The file has no sheets.');
	refuseDoctype(book);
	const rels = relationships(
		await readEntryText(bytes, entries, 'xl/_rels/workbook.xml.rels', inflate)
	);
	const sharedXml = await readEntryText(bytes, entries, 'xl/sharedStrings.xml', inflate);
	const shared: string[] = [];
	if (sharedXml) {
		refuseDoctype(sharedXml);
		for (const si of elements(sharedXml, 'si')) shared.push(si.body ? runText(si.body) : '');
	}
	const w = new PartWriter(budget);
	for (const s of elements(book, 'sheet')) {
		if (w.full) break;
		const name = attr(s.attrs, 'name') ?? 'Sheet';
		const id = attr(s.attrs, 'r:id');
		const target = id ? rels.get(id) : undefined;
		if (!target) continue;
		const xml = await readEntryText(bytes, entries, resolveTarget('xl/', target), inflate);
		if (xml === null) continue;
		refuseDoctype(xml);
		w.start(name);
		let rowCount = 0;
		let lastRow = 0;
		let any = false;
		for (const r of elements(xml, 'row')) {
			if (w.full) break;
			if (!r.body) continue;
			if (++rowCount > MAX_SHEET_ROWS) {
				w.cut = true;
				break;
			}
			const cells: string[] = [];
			let length = 0;
			let next = 0;
			for (const c of elements(r.body, 'c')) {
				const col = columnOf(attr(c.attrs, 'r')) ?? next;
				next = col + 1;
				if (col >= MAX_SHEET_COLUMNS) {
					w.cut = true;
					break;
				}
				const type = attr(c.attrs, 't');
				const body = c.body ?? '';
				const v = firstBody(body, 'v');
				let value = '';
				if (type === 's') value = shared[Number(v)] ?? '';
				else if (type === 'inlineStr') value = runText(body);
				else if (type === 'b') value = v === '1' ? 'TRUE' : v === '0' ? 'FALSE' : '';
				else if (v !== undefined) value = decodeXml(v);
				// The row is counted while it is built, so one long string repeated in many cells stops at the budget
				length += value.length + 1;
				if (length > w.budget.left) {
					w.budget.truncated = true;
					break;
				}
				while (cells.length < col) cells.push('');
				cells[col] = value;
			}
			if (w.full) break;
			while (cells.length && !cells[cells.length - 1]) cells.pop();
			if (!cells.length) continue;
			// Line n of the CSV is row n of the sheet: empty rows between are written as empty lines, up to a gap cap
			const number = Number(attr(r.attrs, 'r')) || lastRow + 1;
			const gap = number - lastRow - 1;
			if (gap > MAX_ROW_GAP) w.cut = true;
			for (let i = 0; i < Math.min(Math.max(0, gap), MAX_ROW_GAP); i++) if (!w.line('')) break;
			lastRow = number;
			any = true;
			if (!w.line(cells.map(csvField).join(','))) break;
		}
		if (!any) w.markEmpty();
	}
	return w.finish('Sheet');
}
