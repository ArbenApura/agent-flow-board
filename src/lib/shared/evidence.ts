// EVIDENCE PICTURES (AFB-20261210-1221-b): A SCREENSHOT OF A FINDING, KEPT AS A PLAN ATTACHMENT OF KIND 'evidence' AND SHOWN IN A
// SECTION OR A DECISION WITH ![caption](afb:attachment/<id>). Shared by the server, the page and the bridge's contract, so it holds
// no server code. The markers are drawn by the board over the picture; redaction is burned into the pixels before the file is stored.

// -- CONSTANTS -- //

/** The attachment kind an evidence picture is stored under. Only the evidence verb may write it. */
export const EVIDENCE_KIND = 'evidence';
/** What a marker says about the box: a bug found, a note, or something checked and fine. */
export const EVIDENCE_MARK_KINDS = ['bug', 'note', 'ok'] as const;
export const MAX_EVIDENCE_MARKS = 40;
export const MAX_EVIDENCE_MARK_TEXT = 200;
/** Redaction boxes a picture may carry. They are burned in and never stored. */
export const MAX_EVIDENCE_REDACTS = 40;
/** A file of at most 10 MB (the same cap as a screenshot of the Screens tab). */
export const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024;
/** A picture of at most 40 megapixels and 16384 pixels a side, read from its header before anything is decoded (settled-4). */
export const MAX_EVIDENCE_PIXELS = 40_000_000;
export const MAX_EVIDENCE_SIDE = 16_384;
/** Evidence pictures one plan may hold. */
export const MAX_EVIDENCE_PER_ITEM = 100;

// -- TYPES -- //

export type EvidenceMarkKind = (typeof EVIDENCE_MARK_KINDS)[number];
/** A box in pixels of the stored picture (not CSS pixels), with its number and one line of text. */
export type EvidenceBox = { x: number; y: number; w: number; h: number };
export type EvidenceMark = EvidenceBox & { n: number; kind: EvidenceMarkKind; text: string };
/** What a page or a tool reads about one evidence picture. Caption and marker text are untrusted. */
export type EvidenceView = {
	id: string;
	caption: string;
	mime: string;
	pixelWidth: number;
	pixelHeight: number;
	visibility: 'public' | 'private';
	createdAt: string;
	marks: EvidenceMark[];
};

// -- FUNCTIONS -- //

/** The Markdown line that shows an evidence picture in a section or a decision. Brackets in the caption are dropped. */
export function evidenceMarkdown(id: string, caption: string): string {
	const alt = caption.replace(/[[\]\r\n]+/g, ' ').trim();
	return `![${alt}](afb:attachment/${id})`;
}
