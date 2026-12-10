// PURE PNG REDACTION FOR EVIDENCE PICTURES (AFB-20261210-1221-b): BLACK OUT BOXES AND RE-ENCODE FROM RAW ROWS, BOMB SAFE
// Nothing is trusted before the header is read: the size, the pixel format and the boxes are checked from the IHDR chunk before a
// single byte is inflated, and the inflate itself is capped at the exact length the header implies. The result is a fresh file with
// only IHDR, one IDAT and IEND, so no text chunk, profile, extra frame or trailing data of the original survives. The unredacted
// bytes are never returned by anything but the caller's own variable and are never stored by this module.

// IMPORTED TYPES
import type { EvidenceBox } from '../../shared/evidence';
// IMPORTED CONSTANTS
import { MAX_EVIDENCE_PIXELS, MAX_EVIDENCE_SIDE } from '../../shared/evidence';
// IMPORTED DEP-MODULES
import { deflate, inflate } from 'node:zlib';
import { promisify } from 'node:util';
// IMPORTED MODULES
import { OpError } from './context';

// -- CONSTANTS -- //

const inflateAsync = promisify(inflate);
const deflateAsync = promisify(deflate);
const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** Bytes per pixel of the accepted 8-bit colour types: grey, RGB, grey with alpha, RGBA. */
const BYTES_PER_PIXEL: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };
/** The colour types that carry an alpha channel as their last byte. */
const HAS_ALPHA = new Set([4, 6]);
/** The most chunks one walk reads, so a hostile file cannot keep it busy. */
const MAX_CHUNKS = 100_000;
const CRC_TABLE = (() => {
	const t = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		t[n] = c >>> 0;
	}
	return t;
})();

// -- TYPES -- //

type PngHeader = { width: number; height: number; colorType: number; bytesPerPixel: number };

// -- FUNCTIONS -- //

const u32 = (b: Uint8Array, at: number) =>
	((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
const ascii = (b: Uint8Array, at: number, n: number) =>
	String.fromCharCode(...b.subarray(at, at + n));

function crc32(parts: Uint8Array[]): number {
	let c = 0xffffffff;
	for (const p of parts)
		for (let i = 0; i < p.length; i++) c = CRC_TABLE[(c ^ p[i]) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

/** One chunk: length, type, data and the CRC over type and data. */
function chunk(type: string, data: Uint8Array): Uint8Array {
	const t = Uint8Array.from(type, (ch) => ch.charCodeAt(0));
	const out = new Uint8Array(12 + data.length);
	const view = new DataView(out.buffer);
	view.setUint32(0, data.length);
	out.set(t, 4);
	out.set(data, 8);
	view.setUint32(8 + data.length, crc32([t, data]));
	return out;
}

/** Refuses a picture above 40 megapixels or 16384 pixels a side, with a plain reason. Used for every picture type. */
export function checkEvidenceSize(width: number, height: number): void {
	if (width > MAX_EVIDENCE_SIDE || height > MAX_EVIDENCE_SIDE)
		throw new OpError(
			'INVALID',
			`The picture is larger than ${MAX_EVIDENCE_SIDE} pixels on a side. Take a smaller screenshot.`
		);
	if (width * height > MAX_EVIDENCE_PIXELS)
		throw new OpError(
			'INVALID',
			`The picture has more than ${MAX_EVIDENCE_PIXELS / 1_000_000} megapixels. Take a smaller screenshot.`
		);
}

/** Reads the signature and the IHDR chunk only. Nothing is inflated. */
function readHeader(bytes: Uint8Array): PngHeader & { depth: number; interlace: number } {
	if (bytes.byteLength < 33 || !SIGNATURE.every((v, i) => bytes[i] === v))
		throw new OpError('INVALID', 'The picture is not a PNG.');
	if (u32(bytes, 8) !== 13 || ascii(bytes, 12, 4) !== 'IHDR')
		throw new OpError('INVALID', 'The PNG header is damaged.');
	const width = u32(bytes, 16);
	const height = u32(bytes, 20);
	if (width === 0 || height === 0) throw new OpError('INVALID', 'The PNG header is damaged.');
	const colorType = bytes[25];
	return {
		width,
		height,
		colorType,
		bytesPerPixel: BYTES_PER_PIXEL[colorType] ?? 0,
		depth: bytes[24],
		interlace: bytes[28]
	};
}

/** The pixel size from the header of a PNG, for the verb to check before it decides anything else. */
export function readPngSize(bytes: Uint8Array): { width: number; height: number } {
	const h = readHeader(bytes);
	return { width: h.width, height: h.height };
}

/** Gathers the IDAT data and refuses an animated PNG. Chunk lengths are checked against what is left of the file. */
function collectData(bytes: Uint8Array): Uint8Array {
	const parts: Uint8Array[] = [];
	let at = 8;
	let ended = false;
	for (let n = 0; n < MAX_CHUNKS && at + 12 <= bytes.byteLength; n++) {
		const len = u32(bytes, at);
		const type = ascii(bytes, at + 4, 4);
		if (at + 12 + len > bytes.byteLength) throw new OpError('INVALID', 'The PNG is cut short.');
		if (type === 'acTL' || type === 'fcTL' || type === 'fdAT')
			throw new OpError('INVALID', 'Animated PNG pictures are not accepted. Send a still picture.');
		if (type === 'IDAT') parts.push(bytes.subarray(at + 8, at + 8 + len));
		at += 12 + len;
		if (type === 'IEND') {
			ended = true;
			break;
		}
	}
	if (!ended || parts.length === 0) throw new OpError('INVALID', 'The PNG is cut short.');
	let total = 0;
	for (const p of parts) total += p.length;
	const out = new Uint8Array(total);
	let o = 0;
	for (const p of parts) {
		out.set(p, o);
		o += p.length;
	}
	return out;
}

const paeth = (a: number, b: number, c: number) => {
	const p = a + b - c;
	const pa = Math.abs(p - a);
	const pb = Math.abs(p - b);
	const pc = Math.abs(p - c);
	return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

/** Undoes the five PNG filter types, row by row, into raw pixel rows. */
function unfilter(raw: Uint8Array, width: number, height: number, bpp: number): Uint8Array {
	const stride = width * bpp;
	const out = new Uint8Array(height * stride);
	for (let y = 0; y < height; y++) {
		const type = raw[y * (stride + 1)];
		if (type > 4) throw new OpError('INVALID', 'The PNG data is damaged.');
		const src = y * (stride + 1) + 1;
		const row = y * stride;
		const prev = row - stride;
		for (let i = 0; i < stride; i++) {
			const x = raw[src + i];
			const a = i >= bpp ? out[row + i - bpp] : 0;
			const b = y > 0 ? out[prev + i] : 0;
			const c = y > 0 && i >= bpp ? out[prev + i - bpp] : 0;
			let v: number;
			if (type === 0) v = x;
			else if (type === 1) v = x + a;
			else if (type === 2) v = x + b;
			else if (type === 3) v = x + ((a + b) >> 1);
			else v = x + paeth(a, b, c);
			out[row + i] = v & 0xff;
		}
	}
	return out;
}

/**
 * Blacks out the boxes of a PNG and returns a fresh PNG made from the raw rows. Only 8-bit grey, RGB, grey with alpha and RGBA
 * pictures that are not interlaced and not animated are accepted, up to 40 megapixels. Every box must lie fully inside the picture:
 * a box that does not is refused, never clamped. Everything is checked from the header before anything is inflated.
 */
export async function redactPng(bytes: Uint8Array, boxes: EvidenceBox[]): Promise<Uint8Array> {
	const head = readHeader(bytes);
	checkEvidenceSize(head.width, head.height);
	if (head.depth !== 8 || head.bytesPerPixel === 0)
		throw new OpError(
			'INVALID',
			'Redaction needs an 8-bit grey, RGB or RGBA PNG. Palette and 16-bit pictures are not accepted.'
		);
	if (head.interlace !== 0)
		throw new OpError('INVALID', 'Interlaced PNG pictures are not accepted.');
	for (const [i, b] of boxes.entries())
		if (
			!Number.isInteger(b.x) ||
			!Number.isInteger(b.y) ||
			!Number.isInteger(b.w) ||
			!Number.isInteger(b.h) ||
			b.x < 0 ||
			b.y < 0 ||
			b.w < 1 ||
			b.h < 1 ||
			b.x + b.w > head.width ||
			b.y + b.h > head.height
		)
			throw new OpError('INVALID', `Redaction box ${i + 1} is not fully inside the picture.`);
	const data = collectData(bytes);
	const bpp = head.bytesPerPixel;
	const expected = head.height * (1 + head.width * bpp);
	let raw: Uint8Array;
	try {
		raw = await inflateAsync(data, { maxOutputLength: expected });
	} catch {
		throw new OpError('INVALID', 'The PNG data is damaged or larger than its header says.');
	}
	if (raw.byteLength !== expected)
		throw new OpError('INVALID', 'The PNG data does not match its header.');
	const pixels = unfilter(raw, head.width, head.height, bpp);
	const stride = head.width * bpp;
	// A black pixel; where there is alpha it is fully opaque
	const black = new Uint8Array(bpp);
	if (HAS_ALPHA.has(head.colorType)) black[bpp - 1] = 255;
	for (const b of boxes)
		for (let y = b.y; y < b.y + b.h; y++)
			for (let x = b.x; x < b.x + b.w; x++) pixels.set(black, y * stride + x * bpp);
	// Filter 0 on every row: the rows are written as they are
	const rows = new Uint8Array(head.height * (stride + 1));
	for (let y = 0; y < head.height; y++)
		rows.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
	const packed = await deflateAsync(rows);
	const ihdr = new Uint8Array(13);
	const view = new DataView(ihdr.buffer);
	view.setUint32(0, head.width);
	view.setUint32(4, head.height);
	ihdr[8] = 8;
	ihdr[9] = head.colorType;
	const parts = [
		Uint8Array.from(SIGNATURE),
		chunk('IHDR', ihdr),
		chunk('IDAT', packed),
		chunk('IEND', new Uint8Array())
	];
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}
