// HOW FILE_GET ANSWERS FOR ONE FILE (AFB-20261210-1227): ITS TEXT, THE PICTURE ITSELF, OR A SHORT LIVED LINK
// Pure rules, decided from the stored type and size before any byte is read. A picture is shown to the model only when its
// own bytes say it is the stored type: a file named x.png that is really something else would be refused by the model and
// break the whole conversation, so it is answered with a link instead.
// AFB-20261210-1641 adds documents (a PDF, DOCX, PPTX or XLSX read through its agent copy), text read in pages instead of cut
// at 200 KB, part selectors (3-5, 1,4, a sheet name) and the budgets one reply shares: its text measured as the JSON it
// becomes, and its pictures as base64.

// IMPORTED TYPES
import type { Part } from '../files/budget';
import type { DocFormat } from '../files/agentCopy';
// IMPORTED CONSTANTS
import { CONVERT_MAX_BYTES } from '../files/agentCopy';
// IMPORTED MODULES
import { documentFormat } from '../files/agentCopy';
import { sniffImageMime } from '../ops/imageType';

// -- CONSTANTS -- //

/** The largest text file read, in pages; a larger one answers the link. */
export const TEXT_READ_MAX = CONVERT_MAX_BYTES;
/** The base64 of all pictures one reply may carry together (one picture larger than this answers a link). */
export const IMAGE_BASE64_MAX = 4 * 1024 * 1024;
/** The characters of text one reply answers when the caller names no limit. */
export const READ_LIMIT_DEFAULT = 20_000;
/** The most characters of text one reply may carry, measured as the JSON it becomes. */
export const READ_LIMIT_MAX = 60_000;
/** The widest numeric range a part selector may name. */
const MAX_RANGE = 1000;

const TEXT_MIMES = new Set([
	'text/plain',
	'text/markdown',
	'text/csv',
	'text/tab-separated-values',
	'text/html',
	'application/json'
]);
// The picture types a model accepts; an AVIF screen answers a link
const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const READ_AS: Record<DocFormat, ReadAs> = {
	pdf: 'pages',
	pptx: 'slides',
	xlsx: 'sheets',
	docx: 'document'
};

// -- TYPES -- //

export type Delivery = 'text' | 'image' | 'document' | 'link';

/** What an agent gets when it reads the file, named in file_list so it can plan its reads. */
export type ReadAs = 'text' | 'image' | 'pages' | 'slides' | 'sheets' | 'document' | 'link';

/** One part as the outline names it: where it starts in the joined text and how long it is. */
export type OutlineEntry = { label: string; at: number; chars: number };

// -- FUNCTIONS -- //

/** The base64 length of a number of bytes. */
export const base64Length = (bytes: number) => Math.ceil(bytes / 3) * 4;

/** How a file is answered, from its stored type and size alone. */
export function chooseDelivery(mime: string, size: number): Delivery {
	if (TEXT_MIMES.has(mime) && size <= TEXT_READ_MAX) return 'text';
	if (IMAGE_MIMES.has(mime) && base64Length(size) <= IMAGE_BASE64_MAX) return 'image';
	if (documentFormat(mime) && size <= CONVERT_MAX_BYTES) return 'document';
	return 'link';
}

/** What reading the file gives, from its stored type and size alone. */
export function readAs(mime: string, size: number): ReadAs {
	const how = chooseDelivery(mime, size);
	if (how !== 'document') return how;
	const format = documentFormat(mime);
	return format ? READ_AS[format] : 'link';
}

/** True when the bytes of a picture really are the stored type (GIF read here, the others by sniffImageMime). */
export function imageBytesMatch(bytes: Uint8Array, mime: string): boolean {
	if (mime === 'image/gif') {
		const head = String.fromCharCode(...bytes.subarray(0, 6));
		return head === 'GIF87a' || head === 'GIF89a';
	}
	return sniffImageMime(bytes) === mime;
}

/** The number a selector uses for a part: its page or slide number, else its place in the list (1 first). */
function partNumber(part: Part, index: number, format: DocFormat | 'text'): number {
	if (format === 'pdf' || format === 'pptx') {
		const m = /(\d+)$/.exec(part.label);
		if (m) return Number(m[1]);
	}
	return index + 1;
}

/**
 * The parts a selector names, in document order: a number (3), a range (3-5), a list (1,4,6-7) or a part's label (a sheet
 * name, Slide 3), matched without regard to case. Null when it names no part, so the caller can answer with the outline.
 */
export function selectParts(
	parts: Part[],
	selector: string,
	format: DocFormat | 'text'
): Part[] | null {
	const sel = selector.trim();
	if (/^\d+(\s*-\s*\d+)?(\s*,\s*\d+(\s*-\s*\d+)?)*$/.test(sel)) {
		const wanted = new Set<number>();
		for (const piece of sel.split(',')) {
			const [a, b] = piece.split('-').map((s) => Number(s.trim()));
			const from = Math.min(a, b ?? a);
			const to = Math.min(Math.max(a, b ?? a), from + MAX_RANGE);
			for (let n = from; n <= to; n++) wanted.add(n);
		}
		const out = parts.filter((p, i) => wanted.has(partNumber(p, i, format)));
		// A sheet or heading named with digits (2024) is still found by its name
		if (out.length) return out;
	}
	const byName = parts.filter((p) => p.label.toLowerCase() === sel.toLowerCase());
	return byName.length ? byName : null;
}

/** The parts as one text, each under a heading line naming it, with where each one starts. */
export function joinParts(
	parts: Part[],
	format: DocFormat
): { text: string; outline: OutlineEntry[] } {
	const outline: OutlineEntry[] = [];
	let text = '';
	for (const p of parts) {
		// A DOCX part already starts with its own heading; pages, slides and sheets get a line naming them
		const head = format === 'docx' ? '' : `--- ${p.label} ---\n`;
		if (text) text += '\n\n';
		outline.push({ label: p.label, at: text.length, chars: p.text.length });
		text += head + p.text;
	}
	return { text, outline };
}

/** The length of a text written as a JSON string, without its quotes. */
export const escapedLength = (text: string) => JSON.stringify(text).length - 2;

/** The longest start of a text whose JSON form fits `max` characters. */
export function fitEscaped(text: string, max: number): string {
	let out = text;
	for (let len = escapedLength(out); len > max && out.length; len = escapedLength(out))
		out = out.slice(0, Math.max(0, Math.min(out.length - 1, Math.floor((out.length * max) / len))));
	return out;
}

/**
 * One page of a text: from `offset`, at most `limit` characters as JSON. `next` is the offset to read on from, or null at
 * the end. An offset past the end answers an empty page.
 */
export function pageOf(text: string, offset: number, limit: number) {
	const start = Math.min(Math.max(0, offset), text.length);
	// A page never ends between the two halves of a surrogate pair (an emoji), so it is never garbled across two pages
	const cut = (s: string) => {
		const last = s.charCodeAt(s.length - 1);
		return s.length > 1 && last >= 0xd800 && last <= 0xdbff ? s.slice(0, -1) : s;
	};
	let page = cut(fitEscaped(cut(text.slice(start, start + limit)), limit));
	// A page always moves on by at least one character, so following next never loops on one place
	if (!page && start < text.length) {
		const code = text.charCodeAt(start);
		page = text.slice(start, start + (code >= 0xd800 && code <= 0xdbff ? 2 : 1));
	}
	const end = start + page.length;
	return { text: page, offset: start, total: text.length, next: end < text.length ? end : null };
}

/** The text and picture budget one reply shares across every file it answers. */
export class ReplyBudget {
	text = READ_LIMIT_MAX;
	pictures = IMAGE_BASE64_MAX;

	/** The characters a file may still answer, never more than it asked for. */
	textFor(asked: number) {
		return Math.max(0, Math.min(asked, this.text));
	}

	/** Counts a page of text against the budget. */
	spendText(text: string) {
		this.text -= escapedLength(text);
	}

	/** True when a picture of this base64 length still fits, and counts it. */
	takePicture(base64: number) {
		if (base64 > this.pictures) return false;
		this.pictures -= base64;
		return true;
	}
}
