// HOW FILE_GET ANSWERS (AFB-20261210-1227): TEXT INLINE, A REAL PICTURE SHOWN, EVERYTHING ELSE A LINK

// IMPORTED DEP-MODULES
import { describe, expect, it } from 'vitest';
// IMPORTED MODULES
import {
	IMAGE_BASE64_MAX,
	TEXT_READ_MAX,
	base64Length,
	chooseDelivery,
	imageBytesMatch,
	readAs
} from '../../src/lib/server/mcp/fileDelivery';

// -- CONSTANTS -- //

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const GIF = new TextEncoder().encode('GIF89a......');
const HTML = new TextEncoder().encode('<!doctype html><p>not a picture</p>');

// -- TESTS -- //

describe('chooseDelivery', () => {
	it('reads a text file in pages, up to the read limit (AFB-20261210-1641)', () => {
		expect(chooseDelivery('text/markdown', 1200)).toBe('text');
		expect(chooseDelivery('application/json', 5 * 1024 * 1024)).toBe('text');
		expect(chooseDelivery('application/json', TEXT_READ_MAX)).toBe('text');
	});

	it('answers a text file over the read limit with a link', () => {
		expect(chooseDelivery('text/csv', TEXT_READ_MAX + 1)).toBe('link');
	});

	it('shows a picture whose base64 fits, and links a larger one', () => {
		expect(chooseDelivery('image/png', 400_000)).toBe('image');
		const fits = Math.floor(IMAGE_BASE64_MAX / 4) * 3;
		expect(base64Length(fits)).toBeLessThanOrEqual(IMAGE_BASE64_MAX);
		expect(chooseDelivery('image/jpeg', fits)).toBe('image');
		expect(chooseDelivery('image/jpeg', fits + 3)).toBe('link');
	});

	it('reads a PDF or Office file as a document, and links a video or a zip', () => {
		expect(chooseDelivery('application/pdf', 1000)).toBe('document');
		expect(readAs('application/pdf', 1000)).toBe('pages');
		expect(readAs('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 1000)).toBe(
			'sheets'
		);
		expect(chooseDelivery('application/pdf', TEXT_READ_MAX + 1)).toBe('link');
		expect(chooseDelivery('video/mp4', 1000)).toBe('link');
		expect(chooseDelivery('application/zip', 10)).toBe('link');
		expect(readAs('image/avif', 10)).toBe('link');
	});
});

describe('imageBytesMatch', () => {
	it('accepts bytes that are the stored type', () => {
		expect(imageBytesMatch(PNG, 'image/png')).toBe(true);
		expect(imageBytesMatch(GIF, 'image/gif')).toBe(true);
	});

	it('refuses a file named as a picture that is something else', () => {
		expect(imageBytesMatch(HTML, 'image/png')).toBe(false);
		expect(imageBytesMatch(PNG, 'image/jpeg')).toBe(false);
		expect(imageBytesMatch(HTML, 'image/gif')).toBe(false);
		expect(imageBytesMatch(new Uint8Array(), 'image/webp')).toBe(false);
	});
});
