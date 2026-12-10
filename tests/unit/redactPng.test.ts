// PNG REDACTION (AFB-20261210-1221-b): HIDDEN PIXELS CHANGE, OTHERS STAY, METADATA IS DROPPED AND HOSTILE FILES ARE REFUSED
// Every refusal is an INVALID OpError and happens from the header, before anything is inflated.

// IMPORTED DEP-MODULES
import { deflateSync, inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
// IMPORTED MODULES
import { readPngSize, redactPng } from '../../src/lib/server/ops/redactPng';

// -- CONSTANTS -- //

const SIG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CRC = (() => {
	const t = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		t[n] = c >>> 0;
	}
	return t;
})();

// -- FUNCTIONS -- //

function crc(bytes: Uint8Array) {
	let c = 0xffffffff;
	for (const v of bytes) c = CRC[(c ^ v) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array) {
	const body = new Uint8Array(4 + data.length);
	body.set(Buffer.from(type, 'ascii'));
	body.set(data, 4);
	const out = new Uint8Array(12 + data.length);
	const view = new DataView(out.buffer);
	view.setUint32(0, data.length);
	out.set(body, 4);
	view.setUint32(8 + data.length, crc(body));
	return out;
}

function ihdr(w: number, h: number, depth = 8, colorType = 2, interlace = 0) {
	const d = new Uint8Array(13);
	const v = new DataView(d.buffer);
	v.setUint32(0, w);
	v.setUint32(4, h);
	d[8] = depth;
	d[9] = colorType;
	d[12] = interlace;
	return chunk('IHDR', d);
}

function join(parts: Uint8Array[]) {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}

/** A small RGB PNG whose pixel (x, y) is (x * 10, y * 10, 7), written with the filter type of every row given. */
function makePng(
	w: number,
	h: number,
	options: { filters?: number[]; extra?: Uint8Array[]; colorType?: number; depth?: number } = {}
) {
	const colorType = options.colorType ?? 2;
	const bpp = colorType === 6 ? 4 : colorType === 0 ? 1 : 3;
	const stride = w * bpp;
	const px = new Uint8Array(h * stride);
	for (let y = 0; y < h; y++)
		for (let x = 0; x < w; x++)
			for (let k = 0; k < bpp; k++)
				px[y * stride + x * bpp + k] = k === 0 ? x * 10 : k === 1 ? y * 10 : 7;
	const rows = new Uint8Array(h * (stride + 1));
	for (let y = 0; y < h; y++) {
		const type = options.filters?.[y % options.filters.length] ?? 0;
		rows[y * (stride + 1)] = type;
		for (let i = 0; i < stride; i++) {
			const a = i >= bpp ? px[y * stride + i - bpp] : 0;
			const b = y > 0 ? px[(y - 1) * stride + i] : 0;
			const c = y > 0 && i >= bpp ? px[(y - 1) * stride + i - bpp] : 0;
			const p = a + b - c;
			const pa = Math.abs(p - a);
			const pb = Math.abs(p - b);
			const pc = Math.abs(p - c);
			const pred =
				type === 0
					? 0
					: type === 1
						? a
						: type === 2
							? b
							: type === 3
								? (a + b) >> 1
								: pa <= pb && pa <= pc
									? a
									: pb <= pc
										? b
										: c;
			rows[y * (stride + 1) + 1 + i] = (px[y * stride + i] - pred) & 0xff;
		}
	}
	const file = join([
		SIG,
		ihdr(w, h, options.depth ?? 8, colorType),
		...(options.extra ?? []),
		chunk('IDAT', deflateSync(rows)),
		chunk('IEND', new Uint8Array())
	]);
	return { file, px, stride, bpp };
}

/** The raw pixels of a PNG this module wrote (filter 0 on every row). */
function pixelsOf(file: Uint8Array, w: number, h: number, bpp: number) {
	let at = 8;
	const idat: Uint8Array[] = [];
	while (at < file.length) {
		const len = new DataView(file.buffer, file.byteOffset + at).getUint32(0);
		const type = Buffer.from(file.subarray(at + 4, at + 8)).toString('ascii');
		if (type === 'IDAT') idat.push(file.subarray(at + 8, at + 8 + len));
		at += 12 + len;
	}
	const raw = inflateSync(join(idat));
	const stride = w * bpp;
	const out = new Uint8Array(h * stride);
	for (let y = 0; y < h; y++) {
		expect(raw[y * (stride + 1)]).toBe(0);
		out.set(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), y * stride);
	}
	return out;
}

describe('redactPng', () => {
	it('blacks out the boxes and leaves every other pixel as it was, whatever the filter type', async () => {
		for (const filters of [[0], [1], [2], [3], [4], [0, 1, 2, 3, 4]]) {
			const { file, px, stride, bpp } = makePng(12, 10, { filters });
			const out = await redactPng(file, [{ x: 2, y: 3, w: 4, h: 2 }]);
			const got = pixelsOf(out, 12, 10, bpp);
			for (let y = 0; y < 10; y++)
				for (let x = 0; x < 12; x++) {
					const hidden = x >= 2 && x < 6 && y >= 3 && y < 5;
					for (let k = 0; k < bpp; k++)
						expect(got[y * stride + x * bpp + k]).toBe(hidden ? 0 : px[y * stride + x * bpp + k]);
				}
		}
	});

	it('writes alpha 255 in a box of an RGBA picture', async () => {
		const { file, stride, bpp } = makePng(6, 4, { colorType: 6 });
		const out = await redactPng(file, [{ x: 0, y: 0, w: 6, h: 4 }]);
		const got = pixelsOf(out, 6, 4, bpp);
		for (let i = 0; i < got.length; i += 4)
			expect([...got.subarray(i, i + 4)]).toEqual([0, 0, 0, 255]);
		expect(stride).toBe(24);
	});

	it('writes a fresh file: a planted tEXt string and an unknown chunk do not survive', async () => {
		const secret = 'SECRET-TOKEN-IN-METADATA';
		const text = chunk('tEXt', Buffer.from(`Comment\0${secret}`, 'latin1'));
		const other = chunk('eXIf', Buffer.from('GPS-DATA'));
		const { file } = makePng(8, 8, { extra: [text, other] });
		expect(Buffer.from(file).includes(secret)).toBe(true);
		const out = await redactPng(file, [{ x: 0, y: 0, w: 2, h: 2 }]);
		const asText = Buffer.from(out).toString('latin1');
		expect(asText.includes(secret)).toBe(false);
		expect(asText.includes('tEXt')).toBe(false);
		expect(asText.includes('eXIf')).toBe(false);
		expect(readPngSize(out)).toEqual({ width: 8, height: 8 });
	});

	it('refuses an animated PNG', async () => {
		const actl = chunk('acTL', new Uint8Array(8));
		const { file } = makePng(8, 8, { extra: [actl] });
		await expect(redactPng(file, [{ x: 0, y: 0, w: 1, h: 1 }])).rejects.toMatchObject({
			code: 'INVALID'
		});
	});

	it('refuses a tiny file whose header claims a huge size, before inflating', async () => {
		const bomb = join([
			SIG,
			ihdr(40_000, 40_000),
			chunk('IDAT', deflateSync(new Uint8Array(8))),
			chunk('IEND', new Uint8Array())
		]);
		await expect(redactPng(bomb, [{ x: 0, y: 0, w: 1, h: 1 }])).rejects.toMatchObject({
			code: 'INVALID'
		});
		// Under the side cap but over 40 megapixels
		const wide = join([SIG, ihdr(10_000, 10_000), chunk('IEND', new Uint8Array())]);
		await expect(redactPng(wide, [{ x: 0, y: 0, w: 1, h: 1 }])).rejects.toMatchObject({
			code: 'INVALID'
		});
	});

	it('refuses data that inflates to more than the header allows', async () => {
		const big = deflateSync(new Uint8Array(1_000_000));
		const lying = join([SIG, ihdr(4, 4), chunk('IDAT', big), chunk('IEND', new Uint8Array())]);
		await expect(redactPng(lying, [{ x: 0, y: 0, w: 1, h: 1 }])).rejects.toMatchObject({
			code: 'INVALID'
		});
		// Too short is refused as well
		const short = join([
			SIG,
			ihdr(4, 4),
			chunk('IDAT', deflateSync(new Uint8Array(10))),
			chunk('IEND', new Uint8Array())
		]);
		await expect(redactPng(short, [{ x: 0, y: 0, w: 1, h: 1 }])).rejects.toMatchObject({
			code: 'INVALID'
		});
	});

	it('refuses a box that is not fully inside the picture, never clamping it', async () => {
		const { file } = makePng(8, 8);
		for (const box of [
			{ x: 5, y: 0, w: 4, h: 1 },
			{ x: 0, y: 7, w: 1, h: 2 },
			{ x: 8, y: 0, w: 1, h: 1 },
			{ x: -1, y: 0, w: 2, h: 2 }
		])
			await expect(redactPng(file, [box])).rejects.toMatchObject({ code: 'INVALID' });
		// A box that ends exactly on the last pixel is fine
		await expect(redactPng(file, [{ x: 4, y: 4, w: 4, h: 4 }])).resolves.toBeInstanceOf(Uint8Array);
	});

	it('refuses palette and 16-bit pictures and a file that is not a PNG', async () => {
		const box = [{ x: 0, y: 0, w: 1, h: 1 }];
		const palette = join([SIG, ihdr(4, 4, 8, 3), chunk('IEND', new Uint8Array())]);
		await expect(redactPng(palette, box)).rejects.toMatchObject({ code: 'INVALID' });
		const deep = join([SIG, ihdr(4, 4, 16, 2), chunk('IEND', new Uint8Array())]);
		await expect(redactPng(deep, box)).rejects.toMatchObject({ code: 'INVALID' });
		const interlaced = join([SIG, ihdr(4, 4, 8, 2, 1), chunk('IEND', new Uint8Array())]);
		await expect(redactPng(interlaced, box)).rejects.toMatchObject({ code: 'INVALID' });
		await expect(redactPng(Buffer.from('<svg></svg>'.repeat(5)), box)).rejects.toMatchObject({
			code: 'INVALID'
		});
	});
});
