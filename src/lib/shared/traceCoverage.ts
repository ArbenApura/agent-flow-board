// FINDING A HANDOVER'S OWN WORDS IN ITS TEXT, AND WHAT NOBODY QUOTED (AFB-20261228-0205)
// A handover file is one text, or the labelled parts of a converted document. It is cut into blocks (a heading, a paragraph, a list
// line, a table row, a fenced code block), prose included. A requirement line quotes words of one place. Coverage says which
// blocks hold words no line quotes, so a rule nobody listed is seen and never skipped in silence. Pure functions, no database.

// -- TYPES -- //

export type HandoverPart = { label: string; text: string };
export type BlockKind = 'heading' | 'paragraph' | 'list' | 'row' | 'code';
export type Block = {
	kind: BlockKind;
	/** The label of its part, '' for a plain text file. */
	part: string;
	/** First and last line, counted from 1 inside the part. */
	from: number;
	to: number;
	/** The heading it stands under. */
	heading: string;
	text: string;
};
export type Place = { part: string; from: number; to: number };

// -- CONSTANTS -- //

/** Words this short left over in a block (an "and", a full stop) do not make it uncovered. */
const LEFTOVER_CHARS = 12;
const FENCE = /^\s*(```|~~~)/;
const HEADING = /^\s{0,3}#{1,6}\s+/;
const LIST = /^\s*(?:[-*+]|\d{1,3}[.)])\s+/;
const ROW = /^\s*\|/;
/** The line under a table's head: only bars, dashes, colons and spaces. */
const RULE = /^[\s|:-]+$/;

// -- FUNCTIONS -- //

/**
 * The words of a text without the marks around them: list and heading marks, table bars, emphasis, link addresses and line wraps
 * are dropped and spaces joined, so a quote matches whether it was copied from the source or from the page it draws.
 */
export function plainWords(text: string): string {
	return (
		text
			.replace(/\r\n?/g, '\n')
			.split('\n')
			.map((l) =>
				l
					.replace(HEADING, '')
					.replace(LIST, '')
					.replace(/^\s*>\s?/, '')
			)
			.join(' ')
			.replace(/!?\[([^\]]*)\]\([^)\s]*\)/g, '$1')
			// A table bar parts two words; an emphasis mark stands against them, so nothing is left in its place
			.replace(/\|+/g, ' ')
			.replace(/[*_`]+/g, '')
			.replace(/[\u2018\u2019]/g, "'")
			.replace(/[\u201c\u201d]/g, '"')
			.replace(/\u00ad/g, '')
			.replace(/\s+/g, ' ')
			.trim()
	);
}

/** Cuts the parts of a handover into blocks. A blank line, a table rule and a horizontal line are no block. */
export function blocksOf(parts: readonly HandoverPart[]): Block[] {
	const out: Block[] = [];
	for (const part of parts) {
		const lines = part.text.replace(/\r\n?/g, '\n').split('\n');
		let heading = '';
		let i = 0;
		const push = (kind: BlockKind, from: number, to: number) => {
			const text = lines.slice(from, to + 1).join('\n');
			if (plainWords(text).length < 2) return;
			out.push({ kind, part: part.label, from: from + 1, to: to + 1, heading, text });
		};
		while (i < lines.length) {
			const line = lines[i];
			if (!line.trim() || RULE.test(line)) {
				i++;
				continue;
			}
			if (FENCE.test(line)) {
				let end = i + 1;
				while (end < lines.length && !FENCE.test(lines[end])) end++;
				push('code', i, Math.min(end, lines.length - 1));
				i = end + 1;
				continue;
			}
			if (HEADING.test(line)) {
				heading = plainWords(line).slice(0, 300);
				push('heading', i, i);
				i++;
				continue;
			}
			if (ROW.test(line)) {
				push('row', i, i);
				i++;
				continue;
			}
			// A list line or a paragraph goes on over its wrapped lines
			const kind: BlockKind = LIST.test(line) ? 'list' : 'paragraph';
			let end = i;
			while (
				end + 1 < lines.length &&
				lines[end + 1].trim() &&
				!FENCE.test(lines[end + 1]) &&
				!HEADING.test(lines[end + 1]) &&
				!LIST.test(lines[end + 1]) &&
				!ROW.test(lines[end + 1])
			)
				end++;
			push(kind, i, end);
			i = end + 1;
		}
	}
	return out;
}

/** Reads `12`, `12-14`, `Page 3#12` or `Page 3#12-14`. Null when it is none of them. */
export function parsePlace(raw: string): Place | null {
	const m = /^(?:(.{1,150})#)?(\d{1,7})(?:-(\d{1,7}))?$/.exec(raw.trim());
	if (!m) return null;
	const from = Number(m[2]);
	const to = m[3] ? Number(m[3]) : from;
	if (from < 1 || to < from) return null;
	return { part: m[1]?.trim() ?? '', from, to };
}

export const placeText = (p: Place) =>
	`${p.part ? `${p.part}#` : ''}${p.from}${p.to > p.from ? `-${p.to}` : ''}`;

/**
 * The blocks a quote stands in, when its words are really there: the blocks the named place touches are joined and searched. Null
 * when the place does not exist or the words are not in it, so a requirement can never be reworded.
 */
export function findQuote(blocks: readonly Block[], quote: string, place: Place): Block[] | null {
	const words = plainWords(quote);
	if (words.length < 2) return null;
	const near = blocks.filter(
		(b) => b.part === place.part && b.to >= place.from && b.from <= place.to
	);
	if (!near.length) return null;
	return plainWords(near.map((b) => b.text).join('\n')).includes(words) ? near : null;
}

/** The blocks that hold words no quote covers. A heading counts as covered when anything under it was quoted, since it only names it. */
export function uncoveredBlocks(
	blocks: readonly Block[],
	quotes: readonly { text: string; place: Place }[]
): Block[] {
	const underQuoted = new Set<string>();
	const left = new Map<Block, string>();
	for (const b of blocks) left.set(b, plainWords(b.text));
	for (const q of quotes) {
		const near = findQuote(blocks, q.text, q.place);
		if (!near) continue;
		const words = plainWords(q.text);
		for (const b of near) {
			const have = left.get(b)!;
			const own = plainWords(b.text);
			if (have.includes(words)) left.set(b, have.replace(words, ' '));
			else if (words.includes(own)) left.set(b, '');
			else {
				// A quote over several blocks: take out of this one the longest run of words the two share at its edge
				const cut = overlap(own, words);
				if (!cut) continue;
				left.set(b, have.replace(cut, ' '));
			}
			underQuoted.add(`${b.part}\u0000${b.heading}`);
		}
	}
	return blocks.filter((b) => {
		if (b.kind === 'heading' && underQuoted.has(`${b.part}\u0000${b.heading}`)) return false;
		const rest = left.get(b) ?? '';
		// A block nobody touched counts however short it is; only the rest of a quoted one may be a stray word
		const limit = rest === plainWords(b.text) ? 0 : LEFTOVER_CHARS;
		return rest.replace(/[^\p{L}\p{N}]+/gu, '').length > limit;
	});
}

/** The longest end of `own` that starts `words`, or start of `own` that ends `words`. */
function overlap(own: string, words: string): string {
	for (let n = Math.min(own.length, words.length); n > 3; n--) {
		if (own.endsWith(words.slice(0, n))) return words.slice(0, n);
		if (own.startsWith(words.slice(words.length - n))) return words.slice(words.length - n);
	}
	return '';
}
