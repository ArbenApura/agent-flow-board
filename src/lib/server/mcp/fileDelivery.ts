// HOW FILE_GET ANSWERS FOR ONE FILE (AFB-20261210-1227): ITS TEXT, THE PICTURE ITSELF, OR A SHORT LIVED LINK
// Pure rules, decided from the stored type and size before any byte is read. A picture is shown to the model only when its
// own bytes say it is the stored type: a file named x.png that is really something else would be refused by the model and
// break the whole conversation, so it is answered with a link instead.

// IMPORTED MODULES
import { sniffImageMime } from '../ops/imageType';

// -- CONSTANTS -- //

/** The largest text file answered inline, in bytes. */
export const TEXT_INLINE_MAX = 200 * 1024;
/** The largest picture shown to the model, measured as the base64 it becomes. */
export const IMAGE_BASE64_MAX = 5 * 1024 * 1024;

const TEXT_MIMES = new Set([
	'text/plain',
	'text/markdown',
	'text/csv',
	'text/tab-separated-values',
	'text/html',
	'application/json'
]);
const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

// -- TYPES -- //

export type Delivery = 'text' | 'image' | 'link';

// -- FUNCTIONS -- //

/** The base64 length of a number of bytes. */
export const base64Length = (bytes: number) => Math.ceil(bytes / 3) * 4;

/** How a file is answered, from its stored type and size alone. */
export function chooseDelivery(mime: string, size: number): Delivery {
	if (TEXT_MIMES.has(mime) && size <= TEXT_INLINE_MAX) return 'text';
	if (IMAGE_MIMES.has(mime) && base64Length(size) <= IMAGE_BASE64_MAX) return 'image';
	return 'link';
}

/** True when the bytes of a picture really are the stored type (GIF read here, the others by sniffImageMime). */
export function imageBytesMatch(bytes: Uint8Array, mime: string): boolean {
	if (mime === 'image/gif') {
		const head = String.fromCharCode(...bytes.subarray(0, 6));
		return head === 'GIF87a' || head === 'GIF89a';
	}
	return sniffImageMime(bytes) === mime;
}
