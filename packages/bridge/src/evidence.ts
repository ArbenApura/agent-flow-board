// agent-flow-board evidence push <file>: UPLOADS ONE EVIDENCE PICTURE OF A FINDING TO A PLAN OVER /api/v1 (AFB-20261210-1221-b)
// The picture is read by path, so its bytes never pass through a model's output. The board burns the redaction boxes into the pixels,
// stores the picture as a plan attachment of kind 'evidence' and answers the Markdown line that shows it. Never queued: a failure is
// said out loud and run again. Every box is in pixels of the picture file.

// IMPORTED DEP-MODULES
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { extname } from 'node:path';
// IMPORTED MODULES
import type { Fetch } from './device.js';
import { failure } from './mockup.js';

// -- TYPES -- //

export type EvidenceMarkKind = 'bug' | 'note' | 'ok';
export type EvidenceBox = { x: number; y: number; w: number; h: number };
export type EvidenceMark = EvidenceBox & { n: number; kind: EvidenceMarkKind; text: string };
/** The marker file `agent-flow-board browser capture` writes beside a picture: boxes in CSS pixels of the page. */
type CaptureMark = {
	n: number;
	kind: string;
	x: number;
	y: number;
	w: number;
	h: number;
	text: string;
};
/** The parts of the capture sidecar this command reads (the rest is in browser/capture.ts). */
export type EvidenceSidecar = {
	width: number;
	pixelWidth: number;
	pixelHeight: number;
	checksum?: string;
};
export type EvidencePushOptions = {
	server: string;
	org: string;
	token: string;
	fetch: Fetch;
	file: string;
	item: string;
	caption: string;
	/** Every --mark value, in the order of the flags. */
	marks: string[];
	/** Every --redact value, in the order of the flags. */
	redacts: string[];
	visibility?: 'public' | 'private';
	/** For tests: the idempotency key, otherwise a fresh uuid. */
	key?: string;
};
export type EvidencePushResult = {
	evidence: {
		id: string;
		caption: string;
		pixelWidth: number;
		pixelHeight: number;
		marks: EvidenceMark[];
	};
	markdown: string;
	redacted: number;
	/** Marks of the capture sidecar that fell past the picture's edge and were left out (named by their number and text). */
	dropped: string[];
	/** Markers sent, from the sidecar and the flags together. */
	sent: number;
};

// -- CONSTANTS -- //

// Copied from src/lib/shared/evidence.ts, which the bridge cannot import: keep the two in step
export const EVIDENCE_MARK_KINDS: readonly EvidenceMarkKind[] = ['bug', 'note', 'ok'];
export const MAX_EVIDENCE_MARKS = 40;
export const MAX_EVIDENCE_MARK_TEXT = 200;
export const MAX_EVIDENCE_REDACTS = 40;
export const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024;
const PICTURE_TYPES = ['.png', '.jpg', '.jpeg', '.webp'];
/** The capture's kinds and the evidence kinds they become. */
const SIDECAR_KINDS: Record<string, EvidenceMarkKind> = {
	problem: 'bug',
	change: 'note',
	look: 'ok'
};

export const EVIDENCE_USAGE =
	'Usage: agent-flow-board evidence push <file> --item <ref> --caption <text> [--mark kind:x,y,w,h:text]... [--redact x,y,w,h]... [--private|--public] --server <url> --org <slug>\n' +
	'Every box (x,y,w,h) is in pixels of the picture file, not CSS pixels. --mark kind is bug, note or ok and may be repeated; its text may hold colons and commas. --redact boxes are burned into the picture before it is stored.\n' +
	'A picture taken with `agent-flow-board browser capture` brings its markers (the .marks.json beside it, converted to picture pixels) with it; --mark flags are added after them.\n' +
	'The Markdown line is printed on stdout: paste it into a section or a decision.';

// -- FUNCTIONS -- //

/** Every value of a flag that may be repeated, in order (`--mark a --mark b`, or `--mark=a`). */
export function repeatedFlag(argv: string[], name: string): string[] {
	const out: string[] = [];
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === name) {
			const v = argv[i + 1];
			if (v === undefined) throw new Error(`${name} needs a value.`);
			out.push(v);
			i++;
		} else if (argv[i].startsWith(`${name}=`)) out.push(argv[i].slice(name.length + 1));
	}
	return out;
}

/** A box written x,y,w,h in whole pixels: x and y at least 0, w and h at least 1. */
export function parseBox(raw: string, what: string): EvidenceBox {
	const parts = raw.split(',').map((p) => p.trim());
	const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : NaN));
	if (parts.length !== 4 || nums.some((n) => !Number.isSafeInteger(n)))
		throw new Error(
			`${what} is written x,y,w,h in whole pixels of the picture, such as 40,120,300,64.`
		);
	const [x, y, w, h] = nums;
	if (w < 1 || h < 1) throw new Error(`${what} needs a width and a height of at least 1 pixel.`);
	return { x, y, w, h };
}

/** `--mark kind:x,y,w,h:text`, split on the first two colons only, so the text may hold colons and commas. Numbered from `first`. */
export function parseMark(raw: string, n: number): EvidenceMark {
	const a = raw.indexOf(':');
	const b = a < 0 ? -1 : raw.indexOf(':', a + 1);
	const form = "A marker is written --mark 'kind:x,y,w,h:text' with kind bug, note or ok.";
	if (a < 0 || b < 0) throw new Error(form);
	const kind = raw.slice(0, a).trim();
	if (!EVIDENCE_MARK_KINDS.includes(kind as EvidenceMarkKind))
		throw new Error(`"${kind}" is not a marker kind. ${form}`);
	const box = parseBox(raw.slice(a + 1, b), 'A marker box');
	const text = raw.slice(b + 1).trim();
	if (!text) throw new Error(`A marker needs one line of text. ${form}`);
	if (text.length > MAX_EVIDENCE_MARK_TEXT)
		throw new Error(`A marker's text is at most ${MAX_EVIDENCE_MARK_TEXT} characters.`);
	return { n, kind: kind as EvidenceMarkKind, ...box, text };
}

/** `--redact x,y,w,h`, in pixels of the picture. */
export function parseRedact(raw: string): EvidenceBox {
	return parseBox(raw, 'A redaction box');
}

/**
 * Converts the markers beside a captured picture (CSS pixels of the page) to pixels of the picture. The ratio is the picture's pixel
 * width over the capture width. Boxes round outward (x and y down, right and bottom up), are cut at the picture's edge, and a box that
 * starts past the edge is dropped and named.
 */
export function convertSidecarMarks(
	sidecar: EvidenceSidecar,
	marks: CaptureMark[],
	picture: { width: number; height: number }
): { marks: Omit<EvidenceMark, 'n'>[]; dropped: string[] } {
	const ratio = sidecar.pixelWidth / sidecar.width;
	const out: Omit<EvidenceMark, 'n'>[] = [];
	const dropped: string[] = [];
	for (const m of marks) {
		const kind = SIDECAR_KINDS[m.kind];
		const x = Math.max(0, Math.floor(m.x * ratio));
		const y = Math.max(0, Math.floor(m.y * ratio));
		if (!kind || x >= picture.width || y >= picture.height) {
			dropped.push(`${m.n}: ${m.text}`);
			continue;
		}
		const right = Math.min(picture.width, Math.ceil((m.x + m.w) * ratio));
		const bottom = Math.min(picture.height, Math.ceil((m.y + m.h) * ratio));
		out.push({
			kind,
			x,
			y,
			w: Math.max(1, right - x),
			h: Math.max(1, bottom - y),
			text: m.text.slice(0, MAX_EVIDENCE_MARK_TEXT)
		});
	}
	return { marks: out, dropped };
}

/** The framed body: a 4 byte big-endian length N, N bytes of UTF-8 JSON, then the picture's bytes. */
export function frameBody(meta: Record<string, unknown>, picture: Uint8Array): Buffer {
	const json = Buffer.from(JSON.stringify(meta), 'utf8');
	const head = Buffer.alloc(4);
	head.writeUInt32BE(json.length, 0);
	return Buffer.concat([head, json, picture]);
}

/** The header of a PNG, or null for any other picture (the board reads the size of those itself). */
function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
	const sig = [0x89, 0x50, 0x4e, 0x47];
	if (bytes.length < 24 || sig.some((b, i) => bytes[i] !== b)) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	return { width: view.getUint32(16), height: view.getUint32(20) };
}

function readBeside<T>(file: string): T | null {
	try {
		return JSON.parse(readFileSync(file, 'utf8')) as T;
	} catch {
		return null;
	}
}

/** Reads the picture, adds the capture's markers (when they belong to this file) and the flags' markers, uploads, and returns the answer. */
export async function pushEvidence(o: EvidencePushOptions): Promise<EvidencePushResult> {
	if (!o.token)
		throw new Error('Not signed in. Run: agent-flow-board login --server <url> --org <slug>');
	if (!o.item) throw new Error('Name the plan (--item).');
	if (!o.caption.trim()) throw new Error('Say what the picture shows (--caption).');
	const flagMarks = o.marks.map((raw, i) => parseMark(raw, i + 1));
	const redact = o.redacts.map(parseRedact);
	if (redact.length > MAX_EVIDENCE_REDACTS)
		throw new Error(`A picture takes at most ${MAX_EVIDENCE_REDACTS} redaction boxes.`);
	const st = lstatSync(o.file, { throwIfNoEntry: false });
	if (!st) throw new Error(`The picture file ${o.file} does not exist.`);
	if (!st.isFile()) throw new Error(`The picture path ${o.file} is not a plain file.`);
	if (!PICTURE_TYPES.includes(extname(o.file).toLowerCase()))
		throw new Error('The picture is a .png, .jpg or .webp file.');
	if (st.size > MAX_EVIDENCE_BYTES) throw new Error('The picture is over 10 MB.');
	const bytes = readFileSync(o.file);

	// THE CAPTURE'S OWN MARKERS COME FIRST, BUT ONLY WHEN THEY BELONG TO EXACTLY THESE BYTES
	const checksum = createHash('sha256').update(bytes).digest('hex');
	const side = readBeside<EvidenceSidecar>(`${o.file}.json`);
	const beside = readBeside<{ checksum?: string; marks?: CaptureMark[] }>(`${o.file}.marks.json`);
	let fromCapture: Omit<EvidenceMark, 'n'>[] = [];
	let dropped: string[] = [];
	if (
		side &&
		beside &&
		beside.checksum === checksum &&
		Array.isArray(beside.marks) &&
		side.width > 0 &&
		side.pixelWidth > 0
	) {
		const size = pngSize(bytes) ?? { width: side.pixelWidth, height: side.pixelHeight };
		const converted = convertSidecarMarks(side, beside.marks, size);
		fromCapture = converted.marks;
		dropped = converted.dropped;
	}
	const marks: EvidenceMark[] = [
		...fromCapture.map((m, i) => ({ ...m, n: i + 1 })),
		...flagMarks.map((m, i) => ({ ...m, n: fromCapture.length + i + 1 }))
	];
	if (marks.length > MAX_EVIDENCE_MARKS)
		throw new Error(`A picture takes at most ${MAX_EVIDENCE_MARKS} markers.`);

	const meta: Record<string, unknown> = { item: o.item, caption: o.caption.trim() };
	if (marks.length) meta.marks = marks;
	if (redact.length) meta.redact = redact;
	if (o.visibility) meta.visibility = o.visibility;
	const body = frameBody(meta, bytes);
	// A fresh key for each run: the same retry inside this run (a 5xx) reuses it, a second run is a second picture
	const key = o.key ?? randomUUID();
	let last = 'The server could not be reached.';
	let res: Response | null = null;
	for (let i = 0; i < 3 && !res; i++) {
		try {
			const r = await o.fetch(`${o.server}/api/v1/orgs/${encodeURIComponent(o.org)}/evidence`, {
				method: 'POST',
				body: body as BodyInit,
				headers: {
					authorization: `Bearer ${o.token}`,
					'idempotency-key': key,
					'content-type': 'application/octet-stream'
				}
			});
			if (r.status < 500) res = r;
			else last = await failure(r);
		} catch (e) {
			last = e instanceof Error ? e.message : String(e);
		}
		if (!res && i < 2) await new Promise((r) => setTimeout(r, 500 * (i + 1)));
	}
	if (!res) throw new Error(last);
	if (!res.ok) throw new Error(await failure(res));
	const made = (await res.json()) as {
		evidence: EvidencePushResult['evidence'];
		markdown: string;
		redacted?: number;
	};
	return {
		evidence: made.evidence,
		markdown: made.markdown,
		redacted: made.redacted ?? 0,
		dropped,
		sent: marks.length
	};
}

/** The one stderr line of a finished push. */
export function evidenceSummary(r: EvidencePushResult): string {
	const parts = [
		`Evidence ${r.evidence.id}`,
		`${r.evidence.marks.length} marker${r.evidence.marks.length === 1 ? '' : 's'}`,
		`${r.redacted} area${r.redacted === 1 ? '' : 's'} redacted`
	];
	if (r.dropped.length) parts.push(`left out, past the picture's edge: ${r.dropped.join('; ')}`);
	return parts.join(', ');
}
